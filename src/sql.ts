/**
 * 只读 SQL 校验。
 *
 * 参考实现在 Kilo 侧只做了一条 `/^\s*(SELECT|DESCRIBE|DESC|SHOW|EXPLAIN)\b/i`，
 * 那条正则挡不住 `SELECT ... ; DROP TABLE x`、`SELECT ... INTO OUTFILE '/x'`
 * 这类"以 SELECT 开头、实际会写"的语句。这里把校验升级为**先掩码再判断**：
 *
 *   1. 字符串字面量与注释一律替换成等长的空白 → 关键字判断不会被
 *      `SELECT 'DROP TABLE x'` 或 `-- DELETE ...` 误导；
 *   2. 掩码后仍出现 `;` → 判为多语句，直接拒绝（不给"第二条语句"任何机会）；
 *   3. 首关键字白名单：SELECT / DESCRIBE / DESC / SHOW / EXPLAIN / WITH；
 *      WITH 单独判定——里面出现数据修改关键字就拒，否则放行（只读 CTE）；
 *   4. 补充拒绝 SELECT INTO、FOR UPDATE / LOCK IN SHARE MODE。
 *
 * 这是纵深防御的第一层：真正的兜底是 MySQL 侧的只读账号
 * （GRANT SELECT ON db.* ），两者应当同时存在。
 */

/** 掩码结果：`masked` 用于关键字判断，`terminated` 表示末尾有分号。 */
export interface SqlMask {
  /** 字符串与注释被替换成等长空白后的文本（长度与原文一致）。 */
  masked: string
  /** 去掉末尾空白后是否以分号结尾。 */
  terminated: boolean
}

/** 校验结果：`ok` 为假时 `reason` 一定非空。 */
export interface SqlCheck {
  /** 是否允许执行。 */
  ok: boolean
  /** 拒绝原因（直接面向模型的可读文案）。 */
  reason?: string
  /** 规范化后的 SQL（已 trim），仅在 ok 时有意义。 */
  sql: string
}

/** 允许出现在语句开头的只读关键字。 */
const READONLY_KEYWORDS = new Set(['select', 'describe', 'desc', 'show', 'explain', 'with'])

/**
 * 把 SQL 里的字符串字面量与注释替换成等长空白，保留原始长度与换行。
 *
 * 为什么必须掩码：`SELECT 'a; DROP TABLE t'` 与 `-- x; DELETE ...` 里的分号
 * 不是语句分隔符，直接对原文判断会既误报又漏报。掩码后所有分号都是真分隔符。
 * @param sql - 原始 SQL。
 * @returns 掩码结果与"是否以分号结尾"。
 */
export function maskSql(sql: string): SqlMask {
  const out: string[] = []
  let quote: string | null = null
  let inLineComment = false
  let inBlockComment = false

  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i] ?? ''
    const next = sql[i + 1] ?? ''

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false
        out.push(ch)
      } else {
        out.push(' ')
      }
      continue
    }

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false
        out.push('  ')
        i += 1
      } else {
        out.push(ch === '\n' ? ch : ' ')
      }
      continue
    }

    if (quote !== null) {
      if (ch === '\\' && quote !== '`') {
        // 反斜杠转义：连同被转义字符一起掩掉。
        out.push('  ')
        i += 1
        continue
      }
      if (ch === quote) {
        if (next === quote) {
          // 双写转义（'' 或 ``）仍在字符串内。
          out.push('  ')
          i += 1
          continue
        }
        quote = null
        out.push(' ')
        continue
      }
      out.push(ch === '\n' ? ch : ' ')
      continue
    }

    if (ch === '-' && next === '-') {
      inLineComment = true
      out.push('  ')
      i += 1
      continue
    }
    if (ch === '#') {
      inLineComment = true
      out.push(' ')
      continue
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true
      out.push('  ')
      i += 1
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch
      out.push(' ')
      continue
    }

    out.push(ch)
  }

  const masked = out.join('')
  return { masked, terminated: /;\s*$/.test(masked) }
}

/**
 * 校验一条 SQL 是否属于允许的只读查询。
 * @param raw - 模型传入的原始 SQL。
 * @param allowInto - 是否放行 `SELECT ... INTO OUTFILE/DUMPFILE` 与 `INTO @var`。
 * @returns 校验结果；拒绝时 `reason` 说明原因。
 */
export function validateReadOnly(raw: string, allowInto = false): SqlCheck {
  const sql = typeof raw === 'string' ? raw.trim() : ''

  if (sql.length === 0) {
    return { ok: false, reason: 'SQL 为空。', sql }
  }
  if (sql.length > 20_000) {
    return { ok: false, reason: `SQL 过长（${sql.length} 字符，上限 20000）。`, sql }
  }

  const { masked, terminated } = maskSql(sql)
  const body = terminated ? masked.slice(0, masked.lastIndexOf(';')) : masked

  if (body.includes(';')) {
    return {
      ok: false,
      reason: '只允许单条语句：检测到分号分隔的多语句，已拒绝。请拆成多次调用。',
      sql,
    }
  }

  // 首关键字只看**第一个**词：WITH 后面跟的是 CTE 名字（任意标识符），
  // 不能靠"跳过修饰符"去猜下一个关键字——`WITH t AS (...)` 里 `t` 是名字
  // 而不是语句类型，那样会把合法的只读 CTE 判死（实测踩过）。
  const first = (body.trim().split(/\s+/)[0] ?? '').toLowerCase()

  // WITH 语句单独处理：它本身只是"定义 + 主语句"的包装，读还是写取决于
  // 里头有没有数据修改关键字。没有修改关键字就是只读（含 INSERT 反写等
  // 情况都由下面的关键字检查兜住）。
  if (first === 'with') {
    const mutating = body.match(/\b(insert|replace|delete|update|merge)\s+(?:into\b|from\b|low_priority\b|delayed\b|ignore\b|`|\w)/i)
    if (mutating) {
      return {
        ok: false,
        reason: `数据修改型 CTE（WITH ... ${(mutating[1] ?? '').toUpperCase()}）不在只读范围内，已拒绝。`,
        sql,
      }
    }
  } else if (!READONLY_KEYWORDS.has(first)) {
    return {
      ok: false,
      reason:
        `仅允许只读查询（SELECT / DESCRIBE / DESC / SHOW / EXPLAIN / WITH），` +
        `收到的首关键字是「${first || '(空)'}」。写操作请走人工 / 专用运维通道。`,
      sql,
    }
  }

  const into = body.match(/\binto\b/i)
  if (into && !allowInto) {
    return {
      ok: false,
      reason:
        'SELECT ... INTO（OUTFILE / DUMPFILE / @变量）超出只读范围，已拒绝。' +
        '确需导出请显式打开配置项 allowInto。',
      sql,
    }
  }

  const locking = body.match(/\bfor\s+(update|share)\b|\block\s+in\s+share\s+mode\b/i)
  if (locking) {
    return {
      ok: false,
      reason: `只读查询不允许加锁读（${(locking[0] ?? '').trim().toUpperCase()}），已拒绝。`,
      sql,
    }
  }

  return { ok: true, sql }
}
