/**
 * 多连接管理：规范化配置 → 每个连接一条懒建连接池（可选 SSH 隧道）→ 执行查询。
 *
 * 设计要点：
 *   * **每次取配置**：设置页写的是 volatile 字段，`apply` 拿到的是活引用，
 *     所以 `readBundle()` 必须在每次查询时重新读，不能缓存成常量；
 *   * **池与隧道按连接懒建**：第一次查某个连接才连库；配置指纹变了就丢掉
 *     旧池（连 SSH 一起关）重建；
 *   * **行数钳制**：拿到驱动层数组后立刻判断长度，不先把百万行 map 成对象；
 *   * **BIGINT**：交给 mysql2 的 `supportBigNumbers` 处理。
 */
import type { Pool, PoolOptions } from 'mysql2/promise'
import { createPool } from 'mysql2/promise'
import type { ConnectionConfig, LiveConfig, PluginConfig, SshConfig } from './config.js'
import { openSshTunnel, type OpenedTunnel } from './ssh.js'

/** 规范化后的一条连接（所有兜底已生效）。 */
export interface ResolvedConnection {
  /** 连接 id。 */
  id: string
  /** 展示名。 */
  name: string
  /** MySQL 主机名（从跳板机看过去的地址）。 */
  host: string
  /** MySQL 端口。 */
  port: number
  /** 登录用户。 */
  user: string
  /** 登录密码（可能来自环境变量）。 */
  password: string
  /** 默认库名；空串表示用连接的默认库。 */
  database: string
  /** 是否把大整数转成字符串。 */
  supportBigNumbers: boolean
  /** SSH 跳板配置。 */
  ssh: SshConfig
  /** 是否允许 `mysql_execute` 写这个连接。 */
  writable: boolean
  /** 是否允许无 WHERE 的 UPDATE/DELETE。 */
  allowUnsafe: boolean
  /** 单次查询返回的最大行数。 */
  maxRows: number
  /** 额外附带 JSON 段的行数上限。 */
  inlineJsonMaxRows: number
  /** 单次查询超时（毫秒）。 */
  queryTimeoutMs: number
  /** 连接池大小。 */
  connectionLimit: number
  /** 空闲连接回收时间（毫秒）。 */
  poolIdleTimeoutMs: number
}

/** 一次解析出的全部连接。 */
export interface ResolvedBundle {
  /** 连接列表；至少一条（老配置会合成一条 `default`）。 */
  connections: ResolvedConnection[]
  /** 默认连接 id。 */
  defaultId: string
  /** 全局写操作总闸。 */
  allowWrite: boolean
}

/** 一次查询的规范化结果。 */
export interface QueryOutcome {
  /** 数据行，对象形状（列名 → 值）。 */
  rows: Record<string, unknown>[]
  /** 列名。 */
  columns: string[]
  /** 是否因超过 maxRows 被截断。 */
  truncated: boolean
  /** 本次查询耗时（毫秒）。 */
  durationMs: number
}

/** 一次写执行的规范化结果。 */
export interface ExecuteOutcome {
  /** 受影响行数。 */
  affectedRows: number
  /** 实际变更行数（UPDATE）。 */
  changedRows: number
  /** 自增 id；无则 "0"。 */
  insertId: string
  /** 告警数。 */
  warnings: number
  /** 本次执行耗时（毫秒）。 */
  durationMs: number
}

/** 一个已就绪的连接执行器。 */
export interface ConnectionRunner {
  /** 执行只读 SQL。 */
  query: (sql: string, signal?: AbortSignal) => Promise<QueryOutcome>
  /** 执行写 SQL（DML/DDL）。 */
  execute: (sql: string, signal?: AbortSignal) => Promise<ExecuteOutcome>
  /** 关闭连接池与隧道。 */
  close: () => Promise<void>
  /** 隧道断开或连接池失联后为 true；下次查询应重建。 */
  isDead: () => boolean
}

/** 配置里的活引用：`{ get() }` 或普通值。 */
type MaybeLive<T> = T | { get(): T }

/**
 * 取出活引用的当前值；普通值原样返回。
 * @param value - 可能是 `{ get() }` 的配置字段。
 * @returns 当前值。
 */
export function readLive<T>(value: MaybeLive<T> | undefined): T | undefined {
  if (value === undefined) return undefined
  if (value !== null && typeof value === 'object' && typeof (value as { get?: unknown }).get === 'function') {
    return (value as { get(): T }).get()
  }
  return value as T
}

/** 正数兜底：配置里给了非法值（0 / 负数 / NaN）时退回默认值。 */
function positive(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback
}

/** 非负整数兜底：0 表示“继承全局”。 */
function nonNegative(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0
}

/** 非空字符串兜底。 */
function text(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : fallback
}

/** 布尔兜底。 */
function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/**
 * 规范化 SSH 配置。
 * @param raw - 原始 SSH 配置。
 * @returns 每个键都有值的 SSH 配置。
 */
function resolveSsh(raw: Partial<SshConfig> | undefined): SshConfig {
  return {
    enabled: bool(raw?.enabled, false),
    host: typeof raw?.host === 'string' ? raw.host.trim() : '',
    port: positive(raw?.port, 22),
    user: typeof raw?.user === 'string' ? raw.user.trim() : '',
    password: typeof raw?.password === 'string' ? raw.password : '',
    privateKeyPath: typeof raw?.privateKeyPath === 'string' ? raw.privateKeyPath.trim() : '',
    passphrase: typeof raw?.passphrase === 'string' ? raw.passphrase : '',
    remoteHost: typeof raw?.remoteHost === 'string' ? raw.remoteHost.trim() : '',
    remotePort: nonNegative(raw?.remotePort),
    readyTimeoutMs: positive(raw?.readyTimeoutMs, 15_000),
    keepaliveIntervalMs: nonNegative(raw?.keepaliveIntervalMs) || 15_000,
  }
}

/**
 * 规范化一条连接，继承全局默认值。
 * @param raw - 原始连接配置。
 * @param index - 在数组里的下标（用于生成缺省 id）。
 * @param globals - 全局默认值。
 * @returns 每个键都有值的连接。
 */
function resolveConnection(
  raw: Partial<ConnectionConfig>,
  index: number,
  globals: {
    supportBigNumbers: boolean
    maxRows: number
    inlineJsonMaxRows: number
    queryTimeoutMs: number
    connectionLimit: number
    poolIdleTimeoutMs: number
  },
  env: Record<string, string | undefined>,
): ResolvedConnection {
  const id = text(raw.id, `connection-${index + 1}`)
  const passwordEnv = text(raw.passwordEnv, '')
  const passwordFromEnv = passwordEnv.length > 0 ? env[passwordEnv] : undefined
  return {
    id,
    name: text(raw.name, id),
    host: text(raw.host, '127.0.0.1'),
    port: positive(raw.port, 3306),
    user: text(raw.user, 'root'),
    password: passwordFromEnv ?? (typeof raw.password === 'string' ? raw.password : ''),
    database: typeof raw.database === 'string' ? raw.database.trim() : '',
    supportBigNumbers: globals.supportBigNumbers,
    ssh: resolveSsh(raw.ssh),
    writable: bool(raw.writable, false),
    allowUnsafe: bool(raw.allowUnsafe, false),
    maxRows: nonNegative(raw.maxRows) || globals.maxRows,
    inlineJsonMaxRows: nonNegative(raw.inlineJsonMaxRows) || globals.inlineJsonMaxRows,
    queryTimeoutMs: nonNegative(raw.queryTimeoutMs) || globals.queryTimeoutMs,
    connectionLimit: nonNegative(raw.connectionLimit) || globals.connectionLimit,
    poolIdleTimeoutMs: nonNegative(raw.poolIdleTimeoutMs) || globals.poolIdleTimeoutMs,
  }
}

/**
 * 把部署配置（组合层普通值 / 设置页活引用）解析成规范化连接列表。
 *
 * ⚠️ 这里是 schema `.default()` 的真实替代品：DSH 不会把默认值折进 apply
 * 收到的 config，每个键都必须在这里兜一次。
 *
 * @param config - apply 收到的原始配置（可能是活引用）。
 * @param env - 环境变量来源，默认 process.env；测试可注入。
 * @returns 至少一条连接 + 默认 id。
 */
export function resolveConnections(
  config: (Partial<PluginConfig> | LiveConfig) | undefined,
  env: Record<string, string | undefined> = process.env,
): ResolvedBundle {
  const read = <K extends keyof PluginConfig>(key: K): PluginConfig[K] | undefined =>
    readLive((config as Partial<Record<K, MaybeLive<PluginConfig[K]>>> | undefined)?.[key])

  const globals = {
    supportBigNumbers: bool(read('supportBigNumbers'), true),
    maxRows: positive(read('maxRows'), 1000),
    inlineJsonMaxRows: positive(read('inlineJsonMaxRows'), 200),
    queryTimeoutMs: positive(read('queryTimeoutMs'), 30_000),
    connectionLimit: positive(read('connectionLimit'), 4),
    poolIdleTimeoutMs: positive(read('poolIdleTimeoutMs'), 30_000),
  }

  // 兼容老配置：单连接字段 + 环境变量密码。
  const legacyPasswordFromEnv = typeof env.DSH_MYSQL_QUERY_PASSWORD === 'string'
    ? env.DSH_MYSQL_QUERY_PASSWORD
    : undefined

  const rawList = read('connections')
  const list = Array.isArray(rawList)
    ? rawList.filter((item): item is ConnectionConfig => item !== null && typeof item === 'object')
    : []

  const connections: ResolvedConnection[] = list.map((raw, index) => {
    const resolved = resolveConnection(raw, index, globals, env)
    // 老部署的密码可能只配了环境变量，单连接回退时的语义保持一致。
    if (resolved.password.length === 0 && legacyPasswordFromEnv !== undefined && index === 0) {
      return { ...resolved, password: legacyPasswordFromEnv }
    }
    return resolved
  })

  if (connections.length === 0) {
    // 老配置回退：把顶层单连接字段当成一条 `default`。
    const legacy: Partial<ConnectionConfig> = {
      id: 'default',
      name: '默认连接',
    }
    const host = read('host')
    if (host !== undefined) legacy.host = host
    const port = read('port')
    if (port !== undefined) legacy.port = port
    const user = read('user')
    if (user !== undefined) legacy.user = user
    const password = legacyPasswordFromEnv ?? read('password')
    if (password !== undefined) legacy.password = password
    const database = read('database')
    if (database !== undefined) legacy.database = database
    const ssh = read('ssh')
    if (ssh !== undefined) legacy.ssh = ssh
    connections.push(resolveConnection(legacy, 0, globals, env))
  }

  // id 去重：重复的后来者加后缀，避免模型选错连接。
  const seen = new Set<string>()
  const deduped = connections.map((connection) => {
    let id = connection.id
    let suffix = 2
    while (seen.has(id)) id = `${connection.id}-${suffix++}`
    seen.add(id)
    return id === connection.id ? connection : { ...connection, id, name: connection.name === connection.id ? id : connection.name }
  })

  const requestedDefault = text(read('defaultConnection'), '')
  const defaultId = deduped.some((connection) => connection.id === requestedDefault)
    ? requestedDefault
    : deduped[0]?.id ?? ''

  return { connections: deduped, defaultId, allowWrite: bool(read('allowWrite'), false) }
}

/**
 * 按 id 选连接；省略 id 时用默认连接。
 * @param bundle - resolveConnections 的结果。
 * @param id - 模型传入的连接 id。
 * @returns 选中的连接。
 * @throws 未配置任何连接，或 id 不存在。
 */
export function pickConnection(bundle: ResolvedBundle, id?: string): ResolvedConnection {
  const wanted = typeof id === 'string' ? id.trim() : ''
  if (wanted.length > 0) {
    const found = bundle.connections.find((connection) => connection.id === wanted)
    if (found !== undefined) return found
    const available = bundle.connections.map((connection) => connection.id).join(', ')
    throw new Error(`未找到 MySQL 连接 "${wanted}"。可用连接：${available}`)
  }
  const fallback = bundle.connections.find((connection) => connection.id === bundle.defaultId)
    ?? bundle.connections[0]
  if (fallback === undefined) throw new Error('未配置任何 MySQL 连接，请在 设置 → MySQL 查询 中添加。')
  return fallback
}

/**
 * 把规范化参数拼成 mysql2 的池配置。
 * @param connection - 规范化连接。
 * @param target - 实际要连的地址（直连或本地隧道端口）。
 * @returns mysql2 池配置。
 */
export function buildPoolOptions(
  connection: ResolvedConnection,
  target: { host: string; port: number } = { host: connection.host, port: connection.port },
): PoolOptions {
  const options: PoolOptions = {
    host: target.host,
    port: target.port,
    user: connection.user,
    password: connection.password,
    supportBigNumbers: connection.supportBigNumbers,
    waitForConnections: true,
    connectionLimit: connection.connectionLimit,
    maxIdle: connection.connectionLimit,
    idleTimeout: connection.poolIdleTimeoutMs,
  }
  if (connection.database.length > 0) options.database = connection.database
  return options
}

/**
 * 建一个连接执行器：第一次 query 才建 SSH 隧道 + 连接池，close() 释放。
 * @param connection - 规范化连接。
 * @returns `{ query, close }`。
 */
export function createConnectionRunner(connection: ResolvedConnection): ConnectionRunner {
  let pool: Pool | undefined
  let tunnel: OpenedTunnel | undefined
  let opening: Promise<void> | undefined
  let closed = false
  let dead = false

  const markDead = (): void => {
    if (dead) return
    dead = true
    const current = pool
    pool = undefined
    if (current !== undefined) void current.end().catch(() => {})
  }

  const ensureOpen = async (): Promise<Pool> => {
    if (closed) throw new Error('连接已关闭。')
    if (dead) throw new Error('连接已断开，请重试。')
    if (pool !== undefined) return pool
    opening ??= (async () => {
      let target = { host: connection.host, port: connection.port }
      if (connection.ssh.enabled) {
        tunnel = await openSshTunnel(connection.ssh, connection.host, connection.port)
        target = { host: tunnel.host, port: tunnel.port }
        // SSH 掉线后池里的连接全废了：标记 dead，下次 acquire 重建。
        tunnel.onClose(markDead)
      }
      pool = createPool(buildPoolOptions(connection, target))
    })()
    try {
      await opening
    } catch (error) {
      opening = undefined
      const current = tunnel
      tunnel = undefined
      if (current !== undefined) await current.close().catch(() => {})
      throw error
    }
    if (pool === undefined) throw new Error('连接池创建失败。')
    return pool
  }

  const query = async (sql: string, signal?: AbortSignal): Promise<QueryOutcome> => {
    const current = await ensureOpen()
    const startedAt = Date.now()
    try {
      // 不给 <T> 显式泛型参数：mysql2 的 query 泛型受 QueryResult 约束，
      // 写 Record<string, unknown>[] 会编译失败；行本来就来自 SELECT。
      const [rowsResult, fields] = await current.query({
        sql,
        timeout: connection.queryTimeoutMs,
        ...(signal === undefined ? {} : { signal }),
      })
      const durationMs = Date.now() - startedAt

      const all = Array.isArray(rowsResult) ? (rowsResult as Record<string, unknown>[]) : []
      const truncated = all.length > connection.maxRows
      const rows = truncated ? all.slice(0, connection.maxRows) : all

      const columns = Array.isArray(fields)
        ? fields.map((field, index) => {
          const named = field as { name?: unknown }
          return typeof named.name === 'string' && named.name.length > 0 ? named.name : `col_${index + 1}`
        })
        : []

      return { rows, columns, truncated, durationMs }
    } catch (error) {
      if (isConnectionLost(error)) markDead()
      throw error
    }
  }

  const execute = async (sql: string, signal?: AbortSignal): Promise<ExecuteOutcome> => {
    const current = await ensureOpen()
    const startedAt = Date.now()
    try {
      const [result] = await current.query({
        sql,
        timeout: connection.queryTimeoutMs,
        ...(signal === undefined ? {} : { signal }),
      })
      // DML 回 OkPacket（affectedRows/changedRows/insertId），DDL 只有 affectedRows。
      const header = (result ?? {}) as {
        affectedRows?: unknown
        changedRows?: unknown
        insertId?: unknown
        warningStatus?: unknown
      }
      return {
        affectedRows: Number(header.affectedRows ?? 0) || 0,
        changedRows: Number(header.changedRows ?? 0) || 0,
        insertId: header.insertId === undefined || header.insertId === null ? '0' : String(header.insertId),
        warnings: Number(header.warningStatus ?? 0) || 0,
        durationMs: Date.now() - startedAt,
      }
    } catch (error) {
      if (isConnectionLost(error)) markDead()
      throw error
    }
  }

  const close = async (): Promise<void> => {
    if (closed) return
    closed = true
    const currentPool = pool
    pool = undefined
    const currentTunnel = tunnel
    tunnel = undefined
    if (currentPool !== undefined) await currentPool.end().catch(() => {})
    if (currentTunnel !== undefined) await currentTunnel.close().catch(() => {})
  }

  return { query, execute, close, isDead: () => dead || closed }
}

/**
 * 连接执行器缓存：同一个连接 id + 同一份配置指纹共用一个池。
 *
 * 设置页改了配置 → 指纹变化 → 旧池（连同 SSH 隧道）异步关闭，下次查询
 * 用新配置重建；没改的连接不受影响。
 */
export class ConnectionManager {
  private readonly runners = new Map<string, { fingerprint: string; runner: ConnectionRunner }>()
  private closing = false

  /**
   * 取连接对应的执行器，必要时重建。
   * @param connection - 规范化连接。
   * @returns 可用的执行器。
   */
  async acquire(connection: ResolvedConnection): Promise<ConnectionRunner> {
    if (this.closing) throw new Error('插件正在卸载，无法建立连接。')
    const fingerprint = fingerprintOf(connection)
    const existing = this.runners.get(connection.id)
    if (existing !== undefined && existing.fingerprint === fingerprint && !existing.runner.isDead()) {
      return existing.runner
    }

    if (existing !== undefined) {
      this.runners.delete(connection.id)
      void existing.runner.close().catch(() => {})
    }

    const runner = createConnectionRunner(connection)
    this.runners.set(connection.id, { fingerprint, runner })
    return runner
  }

  /**
   * 关掉不再存在的连接的池（配置里删掉某条连接后调用）。
   * @param ids - 当前仍存在的连接 id。
   */
  prune(ids: readonly string[]): void {
    const keep = new Set(ids)
    for (const [id, entry] of this.runners) {
      if (keep.has(id)) continue
      this.runners.delete(id)
      void entry.runner.close().catch(() => {})
    }
  }

  /** 关闭全部连接池与隧道。 */
  async close(): Promise<void> {
    this.closing = true
    const entries = [...this.runners.values()]
    this.runners.clear()
    await Promise.all(entries.map((entry) => entry.runner.close().catch(() => {})))
  }
}

/**
 * 配置指纹：用于判断某个连接的配置是否变了。
 * @param connection - 规范化连接。
 * @returns 稳定的 JSON 字符串。
 */
function fingerprintOf(connection: ResolvedConnection): string {
  return JSON.stringify(connection)
}

/**
 * 判断一个驱动层错误是否意味着连接已不可用。
 * @param error - mysql2 / net 抛出的错误。
 * @returns 是否应丢弃当前连接池。
 */
function isConnectionLost(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return code === 'ECONNRESET'
    || code === 'EPIPE'
    || code === 'ETIMEDOUT'
    || code === 'ECONNREFUSED'
    || code === 'PROTOCOL_CONNECTION_LOST'
    || code === 'PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR'
}
