/**
 * Host 半边：把 MySQL 只读查询做成 DSH 的工具，并守住"唯一入口"。
 *
 * 与最初版本相比，执行链路的两个关键变化：
 *
 *   1. **多连接**：配置里是 `connections[]`；工具参数 `connection` 选连接，
 *      省略时用 `defaultConnection`。老的单连接字段仍作为回退。
 *   2. **SSH 隧道**：连接可带 `ssh` 段，查询时在 127.0.0.1 开临时转发端口，
 *      mysql2 照常连本地端口（见 src/ssh.ts 里为什么不用 mysql2 的 stream）。
 *
 * 设置页（浏览器半边）改的是同一份 entry config，字段已标 `.volatile()`：
 * 保存后不重启，下一次查询就按新配置重建连接池。
 *
 * 硬约定（踩了就加载失败）：
 *   * `name` / `inject` / `apply` 必须是**具名导出**，不能写成 default；
 *   * DSH 不会把 schema 的 `.default()` 折进 config，执行期兜底全在
 *     `resolveConnections` 与 `resolvePolicy` 里。
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { Config, type LiveConfig, type PluginConfig } from './config.js'
import { ConnectionManager, pickConnection, resolveConnections } from './db.js'
import { detectBypass, SHELL_TOOLS } from './guard.js'
import { validateReadOnly } from './sql.js'
import { validateWrite } from './sql-write.js'

declare module '@deepseek-ai/cordis' {
  interface Events {
    /** Loader 在 volatile 配置更新后广播；写工具据此动态注册/注销。 */
    'loader/volatile-update'(paths: readonly (readonly string[])[]): void
  }
}

/** Loader 条目的显示名。 */
export const name = 'yxl-dsh-mysql-query'

/** 需要的服务；DSH 等它们就绪后才执行 apply。 */
export const inject = ['tools']

export { Config }
export type { PluginConfig, LiveConfig, ConnectionConfig, SshConfig } from './config.js'

// 纯函数再导出：让 `import(...'lib/index.js')` 就能断言语义，
// 不必为了测试去单独构建源码（本仓库的 scripts/smoke.mjs 走的是产物层）。
export { maskSql, validateReadOnly } from './sql.js'
export type { SqlCheck, SqlMask } from './sql.js'
export { validateWrite } from './sql-write.js'
export type { WriteCheck } from './sql-write.js'
export { detectBypass, stripQuoted, SHELL_TOOLS } from './guard.js'
export {
  buildPoolOptions,
  ConnectionManager,
  createConnectionRunner,
  pickConnection,
  readLive,
  resolveConnections,
} from './db.js'
export type {
  ConnectionRunner,
  ExecuteOutcome,
  QueryOutcome,
  ResolvedBundle,
  ResolvedConnection,
} from './db.js'
export { openSshTunnel } from './ssh.js'
export type { OpenedTunnel } from './ssh.js'

/** 校验开关：只保留 schema 表达不了的兜底语义（缺省即默认）。 */
export interface QueryPolicy {
  /** 是否放行 SELECT INTO。 */
  allowInto: boolean
  /** 是否拦截 pwsh / bash 绕过查库。 */
  guardBypass: boolean
  /** 写操作总闸。 */
  allowWrite: boolean
}

/**
 * 解析校验开关的兜底值。
 *
 * `guardBypass` / `allowInto` 也可能是设置页给的活引用，所以先解一层。
 * @param config - apply 收到的原始配置。
 * @returns 生效的开关。
 */
export function resolvePolicy(config: (Partial<PluginConfig> | LiveConfig) | undefined): QueryPolicy {
  return {
    allowInto: readBoolean(config, 'allowInto', false),
    guardBypass: readBoolean(config, 'guardBypass', true),
    allowWrite: readBoolean(config, 'allowWrite', false),
  }
}

/**
 * 读一个可能是活引用的布尔字段。
 * @param config - 原始配置。
 * @param key - 字段名。
 * @param fallback - 缺省值。
 * @returns 布尔值。
 */
function readBoolean(
  config: (Partial<PluginConfig> | LiveConfig) | undefined,
  key: 'allowInto' | 'guardBypass' | 'allowWrite',
  fallback: boolean,
): boolean {
  const raw = (config as Partial<Record<typeof key, boolean | { get(): boolean }>> | undefined)?.[key]
  if (typeof raw === 'boolean') return raw
  if (raw !== null && typeof raw === 'object' && typeof raw.get === 'function') {
    const value = raw.get()
    return typeof value === 'boolean' ? value : fallback
  }
  return fallback
}

/** 结果里最多内联的字符数，超过就把 row 截断并标记，避免灌爆模型的上下文。 */
const MAX_CELL_CHARS = 2_000

/**
 * 本插件用到的 lossless-JSON 值类型。
 *
 * 为什么不从 `@deepseek-ai/dsh-util-values` 直接 import JsonValue：那是
 * dsh-tools 的传递依赖，不是本插件的直接依赖，直接引用会变成"靠提升碰运气"
 * 的隐式依赖（也算 unlisted dependency）。这里本地定义，等价且自包含。
 */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }

/**
 * 递归把 BigInt / Date / Buffer 换成可 JSON 化的值。
 * @param value - 任意查询结果值。
 * @returns 可安全 JSON 化的等价结构。
 */
function jsonSafe(value: unknown): JsonValue {
  if (value === null || value === undefined) return null
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  if (value instanceof Date) return value.toISOString()
  if (Buffer.isBuffer(value)) return `<Buffer ${value.length}B>`
  if (Array.isArray(value)) return value.map((item) => jsonSafe(item))
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, jsonSafe(inner)]))
  }
  return String(value)
}

/**
 * 把单元格渲染成内联文本，超长截断。
 * @param value - 单元格原始值。
 * @returns 可直接内联的字符串。
 */
function cell(value: unknown): string {
  if (value === null) return 'NULL'
  if (value === undefined) return ''
  if (value instanceof Date) return value.toISOString()
  if (Buffer.isBuffer(value)) return `<Buffer ${value.length}B>`
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'object') {
    const json = JSON.stringify(jsonSafe(value))
    return json === undefined ? String(value) : json
  }

  const raw = String(value)
  return raw.length > MAX_CELL_CHARS
    ? `${raw.slice(0, MAX_CELL_CHARS)}…（已截断，共 ${raw.length} 字符）`
    : raw
}

/**
 * 内部的结果集形状：行是**数组**（与 columns 对齐），与工具返回值里
 * 面向 JSON 的 `Record<string, JsonValue>[]` 形状不同。
 */
interface RawOutcome {
  /** 每行一个数组，下标与 columns 对齐。 */
  rows: unknown[]
  /** 列名。 */
  columns: string[]
  /** 是否被 maxRows 截断。 */
  truncated: boolean
  /** 查询耗时（毫秒）。 */
  durationMs: number
}

/**
 * 从一行里取出某列的值。
 *
 * 行是 **mysql2 给的对象**（列名 → 值）；这里额外兼容数组行，纯粹是为了
 * 让渲染层的单元测试能直接喂数组。**不要再假设行是数组**。
 * @param row - 一行数据。
 * @param column - 列名。
 * @param index - 列下标（数组行时使用）。
 * @returns 该列的值；取不到返回 null。
 */
function readCell(row: unknown, column: string, index: number): unknown {
  if (Array.isArray(row)) return row[index] ?? null
  if (row !== null && typeof row === 'object') {
    const value = (row as Record<string, unknown>)[column]
    return value === undefined ? null : value
  }
  return null
}

/**
 * 把结果集渲染成对齐的文本表（+ 小结果集附 JSON）。
 * @param outcome - 查询结果。
 * @param inlineJsonMaxRows - 附带 JSON 段的行数上限。
 * @param connectionLabel - 连接标识，渲染在首行。
 * @returns 面向模型的文本。
 */
export function formatOutcome(outcome: RawOutcome, inlineJsonMaxRows = 200, connectionLabel?: string): string {
  const { rows, truncated, durationMs } = outcome

  const columns = outcome.columns.length > 0
    ? outcome.columns
    : uniqueColumns(rows)

  const prefix = connectionLabel === undefined ? '' : `连接：${connectionLabel}；`
  const lines = [`${prefix}共 ${rows.length} 行，耗时 ${durationMs}ms${truncated ? '（已按 maxRows 截断）' : ''}`]

  if (rows.length > 0 && columns.length > 0) {
    lines.push('', columns.join(' | '), columns.map((column) => '-'.repeat(Math.max(1, column.length))).join('-+-'))
    for (const row of rows) {
      lines.push(columns.map((column, index) => cell(readCell(row, column, index))).join(' | '))
    }
  }

  if (rows.length > 0) {
    if (rows.length <= inlineJsonMaxRows) {
      const projected = rows.map((row) => Object.fromEntries(
        columns.map((column, index) => [column, jsonSafe(readCell(row, column, index))]),
      ))
      lines.push('', 'JSON:', JSON.stringify(jsonSafe(projected)))
    } else {
      lines.push(
        '',
        `（${rows.length} 行超过 inlineJsonMaxRows=${inlineJsonMaxRows}，已省略 JSON 段；` +
        '需要精确取值请用 WHERE / LIMIT 收窄结果集。）',
      )
    }
  }

  return lines.join('\n')
}

/**
 * 从对象行里收集列名，保持首次出现的顺序。
 * @param rows - 数据行。
 * @returns 列名列表；行不是对象时返回空数组。
 */
function uniqueColumns(rows: unknown[]): string[] {
  const seen = new Set<string>()
  for (const row of rows) {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) continue
    for (const key of Object.keys(row)) seen.add(key)
  }
  return [...seen]
}

/**
 * 注册 `mysql_query` / `mysql_test_connection`，并挂上绕过拦截。
 * @param ctx - 携带 `tools` 注册表的插件上下文。
 * @param config - 部署配置（多数字段是设置页可改的活引用）。
 */
export function apply(ctx: Context, config: (Partial<PluginConfig> | LiveConfig) | undefined): void {
  /** 每次调用重新解析：设置页改 allowInto / guardBypass 也是即时生效的。 */
  const policyAt = () => resolvePolicy(config)
  const manager = new ConnectionManager()

  /** 每次调用都重新读配置：设置页保存后无需重启。 */
  const readBundle = () => {
    const bundle = resolveConnections(config)
    manager.prune(bundle.connections.map((connection) => connection.id))
    return bundle
  }

  const connectionIds = () => readBundle().connections.map((connection) => connection.id).join(', ')

  ctx.tools.register(defineTool({
    name: 'mysql_query',
    description:
      '执行 MySQL 只读查询。仅允许 SELECT / DESCRIBE / DESC / SHOW / EXPLAIN / WITH，' +
      '每次调用只执行一条语句（分号分隔的多语句会被拒绝），需要多条请拆成多次调用。' +
      '拒绝写型 CTE、SELECT INTO 与加锁读。返回行数、列名与 JSON 结果集。' +
      '支持多连接：用 connection 参数选择连接 id（见 设置 → MySQL 查询），省略则用默认连接。' +
      '写操作请使用 mysql_execute（若已在设置里启用）；本工具永远只读。' +
      '【强约束】这是查询数据库的唯一入口，禁止用 pwsh / bash 调 mysql 客户端、' +
      'mysqldump 或经 SSH / docker exec 查库，越界调用会被本插件拦截。',
    parameters: {
      sql: {
        type: 'string',
        required: true,
        description: "单条 MySQL 只读 SQL（不要用分号拼接多条），例如 'DESCRIBE user'、'SELECT * FROM user LIMIT 10'",
      },
      connection: {
        type: 'string',
        description: '连接 id；省略用默认连接。可用 id 以 设置 → MySQL 查询 里的列表为准。',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          connection: { type: 'string', required: true },
          rowCount: { type: 'number', required: true },
          columns: { type: 'array', items: { type: 'string' }, required: true },
          rows: { type: 'array', items: { type: 'object', additionalProperties: true }, required: true },
          truncated: { type: 'boolean', required: true },
          durationMs: { type: 'number', required: true },
        },
      },
      render: (_args, value) => {
        const outcome = value as unknown as RawOutcome & { connection?: string }
        return [{
          type: 'text',
          text: formatOutcome(outcome, inlineJsonRowsFor(config, outcome.connection), outcome.connection),
        }]
      },
    },
    async execute(args, exec) {
      const checked = validateReadOnly(args.sql, policyAt().allowInto)
      // 校验失败走抛错：execute 的契约是"只返回 canonical JSON 值"，
      // 把错误对象当成值返回会被当成正常结果，模型看不出失败。
      if (!checked.ok) throw new Error(checked.reason ?? 'SQL 校验未通过。')

      const bundle = readBundle()
      const selected = pickConnection(bundle, args.connection)
      const runner = await manager.acquire(selected)
      const outcome = await runner.query(checked.sql, exec.signal)
      const rows = jsonSafe(outcome.rows) as Record<string, JsonValue>[]
      return {
        connection: selected.id,
        rowCount: rows.length,
        columns: outcome.columns,
        rows,
        truncated: outcome.truncated,
        durationMs: outcome.durationMs,
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'mysql_test_connection',
    description:
      '测试一条 MySQL 连接（含 SSH 隧道）是否可用：连上后执行 SELECT VERSION()，' +
      '返回成功与否、耗时和错误原因。连接由 设置 → MySQL 查询 维护；省略 connection 则测默认连接。' +
      '排查"查询失败是网络/隧道还是 SQL"时先用它。',
    parameters: {
      connection: {
        type: 'string',
        description: '连接 id；省略测默认连接。',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          connection: { type: 'string', required: true },
          latencyMs: { type: 'number', required: true },
          version: { type: 'string' },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.ok
          ? `连接 ${value.connection} 正常（${value.latencyMs}ms，MySQL ${value.version ?? '版本未知'}）`
          : `连接 ${value.connection} 失败（${value.latencyMs}ms）：${value.error ?? '未知错误'}`,
      }],
    },
    async execute(args) {
      const bundle = readBundle()
      const selected = pickConnection(bundle, args.connection)
      const startedAt = Date.now()
      try {
        const runner = await manager.acquire(selected)
        const outcome = await runner.query('SELECT VERSION() AS version')
        const first = outcome.rows[0] as Record<string, unknown> | undefined
        const version = first?.version === undefined ? '' : String(first.version)
        return {
          ok: true,
          connection: selected.id,
          latencyMs: Date.now() - startedAt,
          version,
        }
      } catch (error) {
        return {
          ok: false,
          connection: selected.id,
          latencyMs: Date.now() - startedAt,
          error: error instanceof Error ? error.message : String(error),
        }
      }
    },
  }))

  const registerWriteTool = () => ctx.tools.register(defineTool({
    name: 'mysql_execute',
    description:
      '执行 MySQL 写操作（INSERT / UPDATE / DELETE / REPLACE / CREATE / ALTER / DROP / TRUNCATE / RENAME）。' +
      '每次调用只执行一条语句（分号分隔的多语句会被拒绝），需要多条请拆成多次调用。' +
      '【默认禁用】只有全局 allowWrite=true 且 connection 指定的连接 writable=true 时才可用；' +
      '必须显式指定 connection，不允许落到默认连接。' +
      'DROP / TRUNCATE / 无 WHERE 的 UPDATE/DELETE 会走 DSH 人工审批。' +
      '⚠️ 本插件只做文本层校验，不是数据库权限边界；生产连接请使用只读账号，可写连接只建议用于开发库。',
    parameters: {
      sql: {
        type: 'string',
        required: true,
        description: '单条写 SQL（不要多条语句）。例如 "UPDATE t SET a=1 WHERE id=2"。',
      },
      connection: {
        type: 'string',
        required: true,
        description: '连接 id；必须是设置里标记为可写（writable）的连接。',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          connection: { type: 'string', required: true },
          command: { type: 'string', required: true },
          affectedRows: { type: 'number', required: true },
          changedRows: { type: 'number', required: true },
          insertId: { type: 'string', required: true },
          warnings: { type: 'number', required: true },
          durationMs: { type: 'number', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text:
          `连接 ${value.connection} 执行 ${value.command}：影响 ${value.affectedRows} 行` +
          `（变更 ${value.changedRows}），insertId=${value.insertId}，告警 ${value.warnings}，` +
          `耗时 ${value.durationMs}ms`,
      }],
    },
    async execute(args, exec) {
      const bundle = readBundle()
      if (!bundle.allowWrite) {
        throw new Error('写操作未启用：请先在 设置 → MySQL 查询 打开全局 allowWrite。')
      }
      const wanted = typeof args.connection === 'string' ? args.connection.trim() : ''
      if (wanted.length === 0) {
        throw new Error('mysql_execute 必须显式指定 connection，不能落到默认连接。')
      }
      const selected = bundle.connections.find((connection) => connection.id === wanted)
      if (selected === undefined) {
        const available = bundle.connections.map((connection) => connection.id).join(', ')
        throw new Error(`未找到 MySQL 连接 "${wanted}"。可用连接：${available}`)
      }
      if (!selected.writable) {
        throw new Error(`连接 "${wanted}" 未开启可写（writable=false），拒绝写操作。`)
      }

      const checked = validateWrite(args.sql, { allowUnsafe: selected.allowUnsafe })
      if (!checked.ok) throw new Error(checked.reason ?? '写 SQL 校验未通过。')

      const runner = await manager.acquire(selected)
      const outcome = await runner.execute(checked.sql, exec.signal)
      return {
        connection: selected.id,
        command: checked.command.toUpperCase(),
        ...outcome,
      }
    },
  }))

  /**
   * 只在全局 allowWrite=true 时注册写工具。
   *
   * 关着时让模型**看不到** mysql_execute，比“注册一个永远拒绝的工具”更不容易误导。
   * 设置页保存会触发 `loader/volatile-update`，这里跟着注册/注销；已存在的会话
   * 仍受 DSH 工具清单快照限制，需要新会话才能看到。
   */
  let writeToolDisposer: (() => void) | undefined
  const syncWriteTool = (): void => {
    let enabled = false
    try {
      enabled = readBundle().allowWrite
    } catch {
      enabled = false
    }
    if (enabled && writeToolDisposer === undefined) {
      writeToolDisposer = registerWriteTool()
    } else if (!enabled && writeToolDisposer !== undefined) {
      const dispose = writeToolDisposer
      writeToolDisposer = undefined
      dispose()
    }
  }
  syncWriteTool()
  ctx.on('loader/volatile-update', syncWriteTool)
  ctx.effect(() => () => {
    if (writeToolDisposer !== undefined) {
      const dispose = writeToolDisposer
      writeToolDisposer = undefined
      dispose()
    }
  }, 'yxl-dsh-mysql-query: write tool lifecycle')

  // 始终注册监听：guardBypass 是 volatile 字段，可能在设置页被随时切换。
  // 关掉时让监听直接 next()，比“加载时不注册”更符合即时生效的语义。
  ctx.on('tools/pre-execute', async (exec, next) => {
    // 写工具：先做两级门禁与 SQL 校验（不合格直接 deny），高危再 ask。
    if (exec.name === 'mysql_execute') {
      const args = exec.arguments as { sql?: unknown; connection?: unknown } | undefined
      let bundle
      try {
        bundle = readBundle()
      } catch (error) {
        return { kind: 'deny', reason: `读取连接配置失败：${error instanceof Error ? error.message : String(error)}` }
      }
      if (!bundle.allowWrite) {
        return { kind: 'deny', reason: '写操作未启用：请先在 设置 → MySQL 查询 打开全局 allowWrite。' }
      }
      const id = typeof args?.connection === 'string' ? args.connection.trim() : ''
      if (id.length === 0) {
        return { kind: 'deny', reason: 'mysql_execute 必须显式指定 connection，不能落到默认连接。' }
      }
      const selected = bundle.connections.find((connection) => connection.id === id)
      if (selected === undefined) {
        return { kind: 'deny', reason: `未找到 MySQL 连接 "${id}"，拒绝写操作。` }
      }
      if (!selected.writable) {
        return { kind: 'deny', reason: `连接 "${id}" 未开启可写（writable=false），拒绝写操作。` }
      }
      const sql = typeof args?.sql === 'string' ? args.sql : ''
      const checked = validateWrite(sql, { allowUnsafe: selected.allowUnsafe })
      if (!checked.ok) {
        return { kind: 'deny', reason: checked.reason ?? '写 SQL 校验未通过。' }
      }
      if (checked.destructive) {
        return {
          kind: 'ask',
          reason: `mysql_execute: ${checked.command.toUpperCase()} on ${selected.id}`,
          displayReason: {
            en: `Run a potentially destructive ${checked.command.toUpperCase()} on MySQL connection "${selected.id}". Continue?`,
            zh: `将在 MySQL 连接「${selected.id}」上执行高危语句（${checked.command.toUpperCase()}）。确认继续？`,
          },
        }
      }
      return next()
    }

    if (!policyAt().guardBypass) return next()
    if (!SHELL_TOOLS.has(exec.name)) return next()
    // exec.arguments 在类型上是 unknown：模型参数是先校验再落库的，
    // 这里只是读一个可选字段，取不到就放行。
    const args = exec.arguments as { command?: unknown } | undefined
    const reason = detectBypass(args?.command)
    return reason === undefined ? next() : { kind: 'deny', reason }
  })

  ctx.effect(() => {
    const current = policyAt()
    const writable = current.allowWrite
      ? readBundle().connections.filter((connection) => connection.writable).map((connection) => connection.id).join(',') || 'none'
      : 'off'
    console.log(
      `[yxl-dsh-mysql-query] loaded (${connectionIds()}; 设置页可增删连接，SSH 隧道按连接启用；` +
      ` guard: ${current.guardBypass ? 'on' : 'off'}, write: ${current.allowWrite ? `on [${writable}]` : 'off'})`,
    )
    return () => {
      void manager.close().catch((error: unknown) => {
        console.warn('[yxl-dsh-mysql-query] 关闭连接失败：', error)
      })
    }
  }, 'yxl-dsh-mysql-query: connection lifecycle')
}

/**
 * 取某条连接配置的 `inlineJsonMaxRows`，供渲染层决定是否附 JSON 段。
 * @param config - 插件配置。
 * @param connectionId - 结果里带的连接 id。
 * @returns 该连接生效的行数上限。
 */
function inlineJsonRowsFor(
  config: (Partial<PluginConfig> | LiveConfig) | undefined,
  connectionId: string | undefined,
): number {
  const bundle = resolveConnections(config)
  const selected = bundle.connections.find((connection) => connection.id === connectionId)
  return selected?.inlineJsonMaxRows ?? 200
}
