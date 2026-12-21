/**
 * 写 SQL 校验（`mysql_execute` 专用）。
 *
 * 与只读的 `src/sql.ts` 分开：这里允许 DML/DDL，但把"服务器级/权限级/文件级"
 * 的高危语句挡在外面，并把"高危但开发有时确实需要"的语句标成 `destructive`，
 * 交给 `tools/pre-execute` 走人工审批。
 *
 * 仍然是**文本层**校验：真正的权限边界是 MySQL 账号。生产连接请用只读账号，
 * 可写连接只建议用于开发库。
 */
import { maskSql } from './sql.js'

/** 允许作为写语句首关键字的关键字。 */
const WRITE_KEYWORDS = new Set([
  'insert',
  'update',
  'delete',
  'replace',
  'create',
  'alter',
  'drop',
  'truncate',
  'rename',
])

/**
 * 无论账号权限如何都不该由本工具执行的语句。
 *
 * 这些是"服务器/权限/文件"级操作：开发环境通常也用不到，误触代价却很大。
 */
const BLOCKED: readonly { pattern: RegExp; label: string }[] = [
  { pattern: /\bdrop\s+(database|schema)\b/i, label: 'DROP DATABASE/SCHEMA' },
  { pattern: /\b(create|alter|drop)\s+(user|role|server)\b/i, label: 'USER/ROLE/SERVER 管理' },
  { pattern: /\bgrant\b|\brevoke\b/i, label: 'GRANT/REVOKE' },
  { pattern: /\bset\s+(global|persist)\b/i, label: 'SET GLOBAL/PERSIST' },
  { pattern: /\bload\s+data\b/i, label: 'LOAD DATA' },
  { pattern: /\binto\s+(outfile|dumpfile)\b/i, label: 'INTO OUTFILE/DUMPFILE' },
  { pattern: /\b(install|uninstall)\s+(plugin|component)\b/i, label: '插件安装/卸载' },
  { pattern: /\b(create|alter|drop)\s+(event|tablespace)\b/i, label: 'EVENT/TABLESPACE 管理' },
  { pattern: /\bkill\b/i, label: 'KILL' },
  { pattern: /\bshutdown\b/i, label: 'SHUTDOWN' },
  { pattern: /\bflush\b/i, label: 'FLUSH' },
  { pattern: /\breset\s+(master|slave|replica|binary|query\s+cache)\b/i, label: 'RESET' },
]

/** 写 SQL 校验结果。 */
export interface WriteCheck {
  /** 是否允许执行。 */
  ok: boolean
  /** 拒绝原因；`ok` 为假时非空。 */
  reason?: string
  /** 规范化后的 SQL（已 trim）。 */
  sql: string
  /** 首关键字（小写）；空语句时为空串。 */
  command: string
  /**
   * 是否属于高危语句：`DROP` / `TRUNCATE` / 没有 `WHERE` 的 `UPDATE`、`DELETE`。
   * 为 true 时即使 `ok` 也为 true，调用方仍应走人工审批。
   */
  destructive: boolean
}

/** 上限与只读工具保持一致，避免超长 SQL 打满日志/内存。 */
const MAX_SQL_LENGTH = 20_000

/**
 * 校验一条写 SQL。
 *
 * @param raw - 模型传入的原始 SQL。
 * @param options - `allowUnsafe` 为 true 时放行无 `WHERE` 的 UPDATE/DELETE。
 * @returns 校验结果；`destructive` 供审批层使用。
 */
export function validateWrite(raw: string, options: { allowUnsafe?: boolean } = {}): WriteCheck {
  const sql = typeof raw === 'string' ? raw.trim() : ''
  const empty: WriteCheck = { ok: false, reason: 'SQL 为空。', sql, command: '', destructive: false }
  if (sql.length === 0) return empty
  if (sql.length > MAX_SQL_LENGTH) {
    return {
      ok: false,
      reason: `SQL 过长（${sql.length} 字符，上限 ${MAX_SQL_LENGTH}）。`,
      sql,
      command: '',
      destructive: false,
    }
  }

  const { masked, terminated } = maskSql(sql)
  const body = terminated ? masked.slice(0, masked.lastIndexOf(';')) : masked

  if (body.includes(';')) {
    return {
      ok: false,
      reason: 'mysql_execute 只允许单条语句：检测到分号分隔的多语句，已拒绝。请拆成多次调用。',
      sql,
      command: '',
      destructive: false,
    }
  }

  const command = (body.trim().split(/\s+/)[0] ?? '').toLowerCase()
  if (!WRITE_KEYWORDS.has(command)) {
    return {
      ok: false,
      reason:
        `mysql_execute 只允许写语句（${[...WRITE_KEYWORDS].join(' / ')}），` +
        `收到的首关键字是「${command || '(空)'}」。查询请使用 mysql_query。`,
      sql,
      command,
      destructive: false,
    }
  }

  for (const blocked of BLOCKED) {
    if (blocked.pattern.test(body)) {
      return {
        ok: false,
        reason: `${blocked.label} 不在 mysql_execute 的允许范围内，已拒绝。`,
        sql,
        command,
        destructive: false,
      }
    }
  }

  const noWhere = (command === 'update' || command === 'delete') && !/\bwhere\b/i.test(body)
  if (noWhere && options.allowUnsafe !== true) {
    return {
      ok: false,
      reason:
        `无 WHERE 的 ${command.toUpperCase()} 默认拒绝。` +
        '确需全表操作，请在连接设置里打开 allowUnsafe；即使打开也会走高危审批。',
      sql,
      command,
      destructive: true,
    }
  }

  const alterDrop = command === 'alter'
    && /\bdrop\s+(column|index|foreign\s+key|primary\s+key|partition)\b/i.test(body)
  const destructive = command === 'drop' || command === 'truncate' || noWhere || alterDrop
  return { ok: true, sql, command, destructive }
}
