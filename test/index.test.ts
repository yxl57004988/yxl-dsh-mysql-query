import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { apply, formatOutcome, inject, name } from '../src/index.js'
import { maskSql, validateReadOnly } from '../src/sql.js'
import { validateWrite } from '../src/sql-write.js'
import { detectBypass, stripQuoted } from '../src/guard.js'
import { resolveConnections, pickConnection } from '../src/db.js'

/**
 * 这些用例覆盖那些“只在运行时才暴露”的坑——掩码漏判、BigInt 序列化、guard 误报。
 * scripts/smoke.mjs 在产物层再兜一道。
 */

describe('plugin manifest', () => {
  it('暴露 Loader 需要的具名导出', () => {
    expect(name).toBe('yxl-dsh-mysql-query')
    expect(inject).toContain('tools')
  })
})

describe('maskSql', () => {
  it('掩掉字符串字面量后不残留关键字', () => {
    const { masked } = maskSql("SELECT 'DROP TABLE x' FROM t")
    expect(masked).not.toMatch(/DROP/i)
    expect(masked).toMatch(/SELECT/i)
  })

  it('掩掉注释后不残留关键字', () => {
    expect(maskSql('SELECT 1 -- DELETE FROM t').masked).not.toMatch(/DELETE/i)
    expect(maskSql('SELECT 1 /* UPDATE t */').masked).not.toMatch(/UPDATE/i)
  })

  it('保留长度与换行（掩码不改变结构）', () => {
    const sql = "SELECT '\n' FROM t"
    expect(maskSql(sql).masked).toHaveLength(sql.length)
  })

  it('识别末尾分号', () => {
    expect(maskSql('SELECT 1;').terminated).toBe(true)
    expect(maskSql('SELECT 1  ').terminated).toBe(false)
  })
})

describe('validateReadOnly', () => {
  it.each([
    'SELECT * FROM user LIMIT 10',
    'select 1',
    'DESCRIBE user',
    'DESC user',
    'SHOW TABLES',
    'EXPLAIN SELECT 1',
    'WITH t AS (SELECT 1) SELECT * FROM t',
    'SELECT * FROM t;',
  ])('放行只读语句：%s', (sql) => {
    expect(validateReadOnly(sql).ok).toBe(true)
  })

  it.each([
    ['UPDATE t SET a = 1', '写操作'],
    ['DELETE FROM t', '写操作'],
    ['DROP TABLE t', '写操作'],
    ['INSERT INTO t VALUES (1)', '写操作'],
  ])('拒绝非只读语句：%s', (sql) => {
    expect(validateReadOnly(sql).ok).toBe(false)
  })

  it('拒绝多语句', () => {
    const result = validateReadOnly('SELECT 1; DROP TABLE t')
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('单条语句')
  })

  it('拒绝写型 CTE', () => {
    const result = validateReadOnly('WITH x AS (SELECT 1) DELETE FROM t')
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('CTE')
  })

  it('只读 CTE 必须放行（列名/表名含写关键字也不行）', () => {
    expect(validateReadOnly('WITH t AS (SELECT 1) SELECT * FROM t').ok).toBe(true)
    expect(validateReadOnly('SELECT updated_at, deleted_at FROM t').ok).toBe(true)
    expect(validateReadOnly('SELECT * FROM insert_log').ok).toBe(true)
  })

  it('默认拒绝 SELECT INTO，allowInto 时放行', () => {
    expect(validateReadOnly("SELECT a FROM t INTO OUTFILE '/tmp/x'").ok).toBe(false)
    expect(validateReadOnly("SELECT a FROM t INTO OUTFILE '/tmp/x'", true).ok).toBe(true)
    expect(validateReadOnly('SELECT a INTO @v FROM t').ok).toBe(false)
  })

  it('拒绝加锁读', () => {
    expect(validateReadOnly('SELECT * FROM t FOR UPDATE').ok).toBe(false)
    expect(validateReadOnly('SELECT * FROM t LOCK IN SHARE MODE').ok).toBe(false)
  })

  it('空 SQL 被拒', () => {
    expect(validateReadOnly('   ').ok).toBe(false)
  })

  it('字符串里的分号不算多语句', () => {
    expect(validateReadOnly("SELECT 'a; b' AS s").ok).toBe(true)
  })

  it('对超长 SQL 给出明确的拒绝理由', () => {
    const result = validateReadOnly(`SELECT '${'x'.repeat(20_001)}'`)
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('过长')
  })
})

describe('validateWrite', () => {
  it.each([
    'INSERT INTO t VALUES (1)',
    'UPDATE t SET a = 1 WHERE id = 2',
    'DELETE FROM t WHERE id = 2',
    'REPLACE INTO t VALUES (1)',
    'CREATE TABLE t (id INT)',
    'ALTER TABLE t ADD COLUMN a INT',
    'RENAME TABLE a TO b',
  ])('放行普通写语句：%s', (sql) => {
    const result = validateWrite(sql)
    expect(result.ok).toBe(true)
    expect(result.destructive).toBe(false)
  })

  it('DROP / TRUNCATE 放行但标记 destructive', () => {
    expect(validateWrite('DROP TABLE t').destructive).toBe(true)
    expect(validateWrite('TRUNCATE TABLE t').destructive).toBe(true)
  })

  it('无 WHERE 的 UPDATE/DELETE 默认拒绝', () => {
    expect(validateWrite('UPDATE t SET a = 1').ok).toBe(false)
    expect(validateWrite('DELETE FROM t').ok).toBe(false)
    const unsafe = validateWrite('DELETE FROM t', { allowUnsafe: true })
    expect(unsafe.ok).toBe(true)
    expect(unsafe.destructive).toBe(true)
  })

  it('拒绝服务器级/权限级语句', () => {
    for (const sql of [
      'DROP DATABASE app',
      'GRANT ALL ON *.* TO x',
      'SET GLOBAL max_connections = 1',
      'LOAD DATA INFILE "/x" INTO TABLE t',
      'KILL 1',
      'CREATE USER x',
    ]) {
      expect(validateWrite(sql).ok).toBe(false)
    }
  })

  it('拒绝多语句与非写语句', () => {
    expect(validateWrite('INSERT INTO t VALUES (1); DROP TABLE t').ok).toBe(false)
    expect(validateWrite('SELECT 1').ok).toBe(false)
    expect(validateWrite('').ok).toBe(false)
  })

  it('注释/字符串里的关键字不误判', () => {
    const result = validateWrite("INSERT INTO t VALUES ('DROP TABLE x')")
    expect(result.ok).toBe(true)
    expect(result.destructive).toBe(false)
  })
})


describe('stripQuoted / detectBypass', () => {
  it('引号内容被抹掉', () => {
    expect(stripQuoted('echo "SELECT * FROM t"')).not.toMatch(/SELECT/i)
  })

  it('拦截 mysql 客户端', () => {
    expect(detectBypass('mysql -u root -p db -e "SELECT 1"')).toBeDefined()
    expect(detectBypass('mysql.exe --host=127.0.0.1 db')).toBeDefined()
  })

  it('拦截 mysqldump / mysqladmin', () => {
    expect(detectBypass('mysqldump -u root db > dump.sql')).toBeDefined()
    expect(detectBypass('mysqladmin status')).toBeDefined()
  })

  it('拦截 php think mysql:query', () => {
    expect(detectBypass('php think mysql:query "SELECT 1"')).toBeDefined()
  })

  it('拦截经 plink / docker exec 的查库（SQL 在引号里也要命中）', () => {
    expect(detectBypass('plink -batch root@192.0.2.1 "docker exec php83-fpm mysql -e \'SELECT 1\'"')).toBeDefined()
    expect(detectBypass('docker exec php83-fpm sh -c "SELECT 1"')).toBeDefined()
    expect(detectBypass("ssh root@host 'mysql -e \"SHOW TABLES\"'")).toBeDefined()
  })

  it('不误伤普通命令', () => {
    expect(detectBypass('grep -rn "SELECT" app/')).toBeUndefined()
    expect(detectBypass('ls -la')).toBeUndefined()
    expect(detectBypass('git status')).toBeUndefined()
    expect(detectBypass('npm run build')).toBeUndefined()
    expect(detectBypass('')).toBeUndefined()
    expect(detectBypass(undefined)).toBeUndefined()
  })

  it('不误伤路径里的 ssh 与 PowerShell 的 Select-Object', () => {
    expect(detectBypass('node scripts/pnpm.mjs -C .tmp-ssh install')).toBeUndefined()
    expect(detectBypass('ssh -V')).toBeUndefined()
    expect(detectBypass('Get-Process | Select-Object Name')).toBeUndefined()
  })
})

/** 测试里给局部配置用的宽松类型（生产调用由 Config schema 兜底）。 */
const loose = (value: unknown): Parameters<typeof resolveConnections>[0] =>
  value as Parameters<typeof resolveConnections>[0]

describe('resolveConnections', () => {
  it('缺省 host/port/user（老配置回退为一条 default）', () => {
    const bundle = resolveConnections(undefined, {})
    expect(bundle.connections).toHaveLength(1)
    const connection = bundle.connections[0]!
    expect(connection.id).toBe('default')
    expect(connection.host).toBe('127.0.0.1')
    expect(connection.port).toBe(3306)
    expect(connection.user).toBe('root')
    expect(connection.password).toBe('')
    expect(connection.maxRows).toBe(1000)
    expect(connection.inlineJsonMaxRows).toBe(200)
    expect(connection.queryTimeoutMs).toBe(30_000)
  })

  it('非法数值回退到默认值', () => {
    const connection = resolveConnections({ port: 0, maxRows: -5, queryTimeoutMs: Number.NaN }, {}).connections[0]!
    expect(connection.port).toBe(3306)
    expect(connection.maxRows).toBe(1000)
    expect(connection.queryTimeoutMs).toBe(30_000)
  })

  it('环境变量优先于配置里的密码', () => {
    expect(resolveConnections({ password: 'from-config' }, { DSH_MYSQL_QUERY_PASSWORD: 'from-env' }).connections[0]!.password).toBe('from-env')
    expect(resolveConnections({ password: 'from-config' }, {}).connections[0]!.password).toBe('from-config')
  })

  it('纯空白的字符串按未设置处理', () => {
    const bundle = resolveConnections({ host: '   ', database: '  ' }, {})
    expect(bundle.connections[0]!.host).toBe('127.0.0.1')
    expect(bundle.connections[0]!.database).toBe('')
  })

  it('多连接 + 默认连接 + 连接级覆盖', () => {
    const bundle = resolveConnections(loose({
      connections: [
        { id: 'prod', host: '192.0.2.1', ssh: { enabled: true, host: 'jump', user: 'ops', password: 'p' } },
        { id: 'test', host: '192.0.2.2', maxRows: 20, passwordEnv: 'PW' },
      ],
      defaultConnection: 'test',
      maxRows: 500,
    }), { PW: 'secret' })
    expect(bundle.connections).toHaveLength(2)
    expect(bundle.defaultId).toBe('test')
    expect(bundle.connections[1]!.maxRows).toBe(20)
    expect(bundle.connections[0]!.maxRows).toBe(500)
    expect(bundle.connections[1]!.password).toBe('secret')
    expect(bundle.connections[0]!.ssh.enabled).toBe(true)
  })

  it('活引用配置在调用时解引用', () => {
    const bundle = resolveConnections(loose({
      connections: { get: () => [{ id: 'live', host: '198.51.100.1' }] },
      defaultConnection: { get: () => 'live' },
      maxRows: { get: () => 9 },
    }), {})
    expect(bundle.connections[0]!.id).toBe('live')
    expect(bundle.connections[0]!.maxRows).toBe(9)
    expect(bundle.defaultId).toBe('live')
  })

  it('pickConnection 未知 id 时列出可用连接', () => {
    const bundle = resolveConnections(loose({ connections: [{ id: 'prod' }, { id: 'test' }] }), {})
    expect(pickConnection(bundle, 'prod').id).toBe('prod')
    expect(pickConnection(bundle).id).toBe('prod')
    expect(() => pickConnection(bundle, 'nope')).toThrow(/prod/)
  })
})

describe('formatOutcome', () => {
  // 回归：mysql2 给的行是**对象**（列名 → 值），不是数组。
  // 上一版按数组下标取值，结果每格都 undefined、整表输出 null。
  it('从对象行取值，不输出 null', () => {
    const text = formatOutcome({
      rows: [{ Database: 'app' }, { Database: 'mysql' }],
      columns: ['Database'],
      truncated: false,
      durationMs: 4,
    })
    expect(text).toContain('app')
    expect(text).toContain('mysql')
    expect(text).not.toContain('Database | Database')  // 表头只出现一次
    expect(text).toContain('"Database":"app"')
  })

  it('驱动没回 fields 时从对象行的键兜底列名', () => {
    const text = formatOutcome({
      rows: [{ id: 1, name: '张三' }],
      columns: [],
      truncated: false,
      durationMs: 1,
    })
    expect(text).toContain('id | name')
    expect(text).toContain('张三')
  })

  it('BigInt / Date / NULL 不崩', () => {
    const text = formatOutcome({
      rows: [{ id: 10n, note: null, at: new Date('2026-01-02T03:04:05Z') }],
      columns: ['id', 'note', 'at'],
      truncated: false,
      durationMs: 12,
    })
    expect(text).toContain('10')
    expect(text).not.toContain('10n')
    expect(text).toContain('NULL')
    expect(text).toContain('2026-01-02T03:04:05.000Z')
  })

  it('超出 inlineJsonMaxRows 时省略 JSON 段（控制回给模型的体积）', () => {
    const rows = Array.from({ length: 5 }, (_value, index) => ({ id: index + 1 }))
    const small = formatOutcome({ rows, columns: ['id'], truncated: false, durationMs: 1 }, 10)
    expect(small).toContain('JSON:')

    const big = formatOutcome({ rows, columns: ['id'], truncated: false, durationMs: 1 }, 2)
    expect(big).not.toContain('JSON:')
    expect(big).toContain('inlineJsonMaxRows')
  })

  it('空结果集不报错', () => {
    expect(formatOutcome({ rows: [], columns: [], truncated: false, durationMs: 3 })).toContain('共 0 行')
  })

  it('truncated 有标记', () => {
    expect(formatOutcome({ rows: [{ a: 1 }], columns: ['a'], truncated: true, durationMs: 1 })).toContain('截断')
  })
})

interface RegisteredTool {
  readonly name: string
  readonly description: string
  execute(args: { sql: string; connection?: string }, exec: { signal?: AbortSignal }): Promise<unknown>
  output: { render(args: unknown, value: unknown): { type: string; text: string }[] }
}

type PreExecute = (exec: { name: string; arguments?: Record<string, unknown> }, next: () => unknown) => unknown

/** 最小假上下文：只实现本插件真正用到的三个成员。 */
function fakeContext(): { ctx: Context; registered: RegisteredTool[]; listeners: PreExecute[] } {
  const registered: RegisteredTool[] = []
  const listeners: PreExecute[] = []
  const fake = {
    tools: { register: (tool: RegisteredTool) => { registered.push(tool) } },
    on: (event: string, listener: PreExecute) => { if (event === 'tools/pre-execute') listeners.push(listener) },
    effect: (fn: () => unknown) => { fn(); return () => {} },
  }
  return { ctx: fake as unknown as Context, registered, listeners }
}

describe('apply', () => {
  it('默认只注册查询/自检工具，写工具默认不出现', () => {
    const { ctx, registered, listeners } = fakeContext()
    apply(ctx, { guardBypass: true })

    expect(registered.map((tool) => tool.name)).toEqual(['mysql_query', 'mysql_test_connection'])
    expect(registered[0]?.description).toContain('只读')
    expect(registered[0]?.description).toContain('一条语句')
    expect(registered[0]?.description).toContain('拆成多次调用')
    expect(listeners).toHaveLength(1)
  })

  it('allowWrite=true 时才注册 mysql_execute', () => {
    const { ctx, registered } = fakeContext()
    apply(ctx, {
      allowWrite: true,
      connections: [{ id: 'dev', host: 'db', writable: true }],
    } as unknown as Parameters<typeof apply>[1])
    expect(registered.map((tool) => tool.name)).toContain('mysql_execute')
    const execute = registered.find((tool) => tool.name === 'mysql_execute')
    expect(execute?.description).toContain('默认禁用')
    expect(execute?.description).toContain('拆成多次调用')
  })

  it('guardBypass=false 时监听仍存在，但直接放行', async () => {
    const { ctx, listeners } = fakeContext()
    apply(ctx, { guardBypass: false })
    expect(listeners).toHaveLength(1)
    let allowed = false
    const verdict = await listeners[0]!(
      { name: 'pwsh', arguments: { command: 'mysql -u root -e "SELECT 1"' } },
      () => { allowed = true; return 'next' },
    )
    expect(allowed).toBe(true)
    expect(verdict).toBe('next')
  })

  it('校验失败时 execute 抛错而不是返回错误对象', async () => {
    const { ctx, registered } = fakeContext()
    apply(ctx, {})
    await expect(registered[0]!.execute({ sql: 'DROP TABLE t' }, {})).rejects.toThrow()
  })

  it('渲染层能处理 BigInt 与连接标识', () => {
    const { ctx, registered } = fakeContext()
    apply(ctx, {})
    const blocks = registered[0]!.output.render(undefined, {
      connection: 'default',
      rowCount: 1,
      columns: ['id'],
      rows: [[10n]],
      truncated: false,
      durationMs: 1,
    })
    expect(blocks[0]?.text).toContain('10')
    expect(blocks[0]?.text).toContain('连接：default')
  })

  it('mysql_execute：全局 allowWrite=false 时直接拒绝', async () => {
    const { ctx, listeners } = fakeContext()
    apply(ctx, {})
    const verdict = await listeners[0]!(
      { name: 'mysql_execute', arguments: { sql: 'UPDATE t SET a=1 WHERE id=1', connection: 'default' } },
      () => 'next',
    ) as { kind: string; reason?: string }
    expect(verdict.kind).toBe('deny')
    expect(verdict.reason).toContain('allowWrite')
  })

  it('mysql_execute：连接未 writable 时拒绝', async () => {
    const { ctx, listeners } = fakeContext()
    apply(ctx, {
      allowWrite: true,
      connections: [{ id: 'dev', host: 'db', writable: false }],
    } as unknown as Parameters<typeof apply>[1])
    const verdict = await listeners[0]!(
      { name: 'mysql_execute', arguments: { sql: 'INSERT INTO t VALUES (1)', connection: 'dev' } },
      () => 'next',
    ) as { kind: string; reason?: string }
    expect(verdict.kind).toBe('deny')
    expect(verdict.reason).toContain('writable')
  })

  it('mysql_execute：可写连接 + 普通 INSERT 放行，DROP 走 ask', async () => {
    const { ctx, listeners } = fakeContext()
    apply(ctx, {
      allowWrite: true,
      connections: [{ id: 'dev', host: 'db', writable: true }],
    } as unknown as Parameters<typeof apply>[1])
    const insert = await listeners[0]!(
      { name: 'mysql_execute', arguments: { sql: 'INSERT INTO t VALUES (1)', connection: 'dev' } },
      () => 'next',
    )
    expect(insert).toBe('next')
    const drop = await listeners[0]!(
      { name: 'mysql_execute', arguments: { sql: 'DROP TABLE t', connection: 'dev' } },
      () => 'next',
    ) as { kind: string }
    expect(drop.kind).toBe('ask')
  })

  it('mysql_execute：无 WHERE 默认拒绝，allowUnsafe 后走 ask', async () => {
    const { ctx, listeners } = fakeContext()
    apply(ctx, {
      allowWrite: true,
      connections: [{ id: 'dev', host: 'db', writable: true, allowUnsafe: false }],
    } as unknown as Parameters<typeof apply>[1])
    const denied = await listeners[0]!(
      { name: 'mysql_execute', arguments: { sql: 'DELETE FROM t', connection: 'dev' } },
      () => 'next',
    ) as { kind: string }
    expect(denied.kind).toBe('deny')

    const { ctx: ctx2, listeners: listeners2 } = fakeContext()
    apply(ctx2, {
      allowWrite: true,
      connections: [{ id: 'dev', host: 'db', writable: true, allowUnsafe: true }],
    } as unknown as Parameters<typeof apply>[1])
    const asked = await listeners2[0]!(
      { name: 'mysql_execute', arguments: { sql: 'DELETE FROM t', connection: 'dev' } },
      () => 'next',
    ) as { kind: string }
    expect(asked.kind).toBe('ask')
  })
})
