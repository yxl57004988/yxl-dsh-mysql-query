import z from '@deepseek-ai/schemastery'

/**
 * 插件配置的 schema。
 *
 * 两种读法同时存在，别只看一种：
 *
 *   1. **组合层**（profile 的 `cordis.patch.yml` / 本包的 `cordis.patch.yml`）
 *      传进来的是普通值；
 *   2. **设置页**（DSH 的 Settings）改的是同一份 entry config，但宿主只把
 *      `.volatile()` 字段做成 `{ get(): T }` 活引用传给 `apply`，改完不重启。
 *      所以 `apply` 收到的 `connections` / `defaultConnection` 等是活引用，
 *      执行期必须每次 `get()` 重新读（见 `src/db.ts` 的 `readLive`）。
 *
 * 为什么不再只支持单连接：老字段（host/port/user/...）保留为**兼容回退**——
 * `connections` 为空时自动合成一条 `default` 连接，老部署改完代码即可照常跑。
 *
 * 重要（实测）：schema 的 `.default(...)` 不会折进 `apply` 收到的 config，
 * 执行期兜底全在 `src/db.ts` 的 `resolveConnections` 里；改默认值时两处一起改。
 */

/** SSH 隧道配置。`enabled` 为 false 时整段忽略。 */
export interface SshConfig {
  /** 是否经 SSH 跳板机转发到 MySQL。 */
  enabled: boolean
  /** 跳板机主机名。 */
  host: string
  /** 跳板机 SSH 端口。 */
  port: number
  /** 跳板机登录用户。 */
  user: string
  /** 跳板机登录密码；与私钥二选一。 */
  password: string
  /** 私钥文件路径（支持 `~`）；优先于密码。 */
  privateKeyPath: string
  /** 私钥口令。 */
  passphrase: string
  /**
   * 转发目标主机；留空则用连接自身的 `host`。
   * 需要「跳板机能访问、但本机访问不到」的地址时填这里。
   */
  remoteHost: string
  /** 转发目标端口；留空则用连接自身的 `port`。 */
  remotePort: number
  /** SSH 握手超时（毫秒）。 */
  readyTimeoutMs: number
  /** SSH 心跳间隔（毫秒）；0 关闭。 */
  keepaliveIntervalMs: number
}

/** 一条 MySQL 连接。 */
export interface ConnectionConfig {
  /** 连接 id：模型调用 `mysql_query` 时用它选连接；必须唯一。 */
  id: string
  /** 展示名；留空时用 id。 */
  name: string
  /** MySQL 主机名（从跳板机看过去的地址）。 */
  host: string
  /** MySQL 端口。 */
  port: number
  /** 登录用户。 */
  user: string
  /** 登录密码；推荐改用 `passwordEnv`。 */
  password: string
  /** 读取密码的环境变量名；设置后优先于 `password`。 */
  passwordEnv: string
  /** 默认库名；空串表示用连接的默认库。 */
  database: string
  /** SSH 跳板配置。 */
  ssh: SshConfig
  /**
   * 是否允许经 `mysql_execute` 写这个连接。默认 false。
   *
   * ⚠️ 只有**全局 `allowWrite` 也为 true** 时才生效；生产连接请永远保持 false。
   */
  writable: boolean
  /**
   * 是否允许没有 `WHERE` 的 `UPDATE` / `DELETE`。默认 false。
   * 只在 `writable` 为 true 时有意义；放开后仍会走高危审批。
   */
  allowUnsafe: boolean
  /** 单次查询最大行数；0 表示继承全局 `maxRows`。 */
  maxRows: number
  /** 附带 JSON 段的行数上限；0 表示继承全局。 */
  inlineJsonMaxRows: number
  /** 单次查询超时（毫秒）；0 表示继承全局。 */
  queryTimeoutMs: number
  /** 连接池大小；0 表示继承全局。 */
  connectionLimit: number
  /** 空闲连接回收时间（毫秒）；0 表示继承全局。 */
  poolIdleTimeoutMs: number
}

/** 本插件的完整配置。 */
export interface PluginConfig {
  /** 多连接列表；为空时回退到下面的单连接老字段。 */
  connections: ConnectionConfig[]
  /** 默认连接 id；留空时用第一条。 */
  defaultConnection: string

  // —— 兼容回退：单连接老配置（新部署可以完全不写） ——
  /** 老字段：MySQL 主机名。 */
  host: string
  /** 老字段：MySQL 端口。 */
  port: number
  /** 老字段：登录用户。 */
  user: string
  /** 老字段：登录密码；推荐用环境变量 `DSH_MYSQL_QUERY_PASSWORD`。 */
  password: string
  /** 老字段：默认库名。 */
  database: string
  /** 老字段：SSH 跳板配置（给单连接回退用）。 */
  ssh: SshConfig

  // —— 全局行为 ——
  /** 把超出 Number.MAX_SAFE_INTEGER 的 BIGINT 转成字符串，避免静默丢精度。 */
  supportBigNumbers: boolean
  /** 全局单次查询返回的最大行数；连接未覆盖时用它。 */
  maxRows: number
  /** 全局附带 JSON 段的行数上限；连接未覆盖时用它。 */
  inlineJsonMaxRows: number
  /** 全局单次查询超时（毫秒）；连接未覆盖时用它。 */
  queryTimeoutMs: number
  /** 全局连接池大小；连接未覆盖时用它。 */
  connectionLimit: number
  /** 全局空闲连接回收时间（毫秒）；连接未覆盖时用它。 */
  poolIdleTimeoutMs: number
  /** 是否放行 `SELECT ... INTO OUTFILE/DUMPFILE` 与 `INTO @var`。 */
  allowInto: boolean
  /** 是否拦截 pwsh / bash 里绕过本工具的查库命令。 */
  guardBypass: boolean
  /**
   * 写操作总闸。默认 false。
   *
   * 只有它为 true **且**目标连接 `writable` 为 true 时，`mysql_execute` 才可用。
   * 关着时写工具直接拒绝，连审批都不会弹。
   */
  allowWrite: boolean
}

/**
 * 设置页拿到的活引用形状。
 *
 * DSH 0.3.x 的 Loader 对 `.volatile()` 字段保留引用，profile 里改了值也不重启
 * fiber；`apply` 收到的就是这一份，必须逐字段 `get()`。
 */
export type LiveConfig = { [K in keyof PluginConfig]-?: { get(): PluginConfig[K] } }

/** SSH 子 schema。 */
const SshSchema = z.object({
  enabled: z.boolean().default(false),
  host: z.string().default(''),
  port: z.number().default(22),
  user: z.string().default(''),
  password: z.string().default(''),
  privateKeyPath: z.string().default(''),
  passphrase: z.string().default(''),
  remoteHost: z.string().default(''),
  remotePort: z.number().default(0),
  readyTimeoutMs: z.number().default(15_000),
  keepaliveIntervalMs: z.number().default(15_000),
})

/** 单条连接的 schema。 */
const ConnectionSchema = z.object({
  id: z.string().default(''),
  name: z.string().default(''),
  host: z.string().default('127.0.0.1'),
  port: z.number().default(3306),
  user: z.string().default('root'),
  password: z.string().default(''),
  passwordEnv: z.string().default(''),
  database: z.string().default(''),
  ssh: SshSchema,
  writable: z.boolean().default(false),
  allowUnsafe: z.boolean().default(false),
  maxRows: z.number().default(0),
  inlineJsonMaxRows: z.number().default(0),
  queryTimeoutMs: z.number().default(0),
  connectionLimit: z.number().default(0),
  poolIdleTimeoutMs: z.number().default(0),
})

/**
 * 把每个顶层字段都标成 volatile：设置页改完即时生效，不需要重挂载。
 *
 * 不直接写成 `z.object({...}).volatile()`：顶层 volatile 会让设置表单把整份
 * config 当成一个不可分割的值，字段级写入（`set(['connections'])`）反而不好做。
 */
function markVolatile<T extends z<any, any>>(schema: T): T {
  const dict = (schema as unknown as { dict?: Record<string, z<any, any>> }).dict
  if (dict === undefined) return schema
  for (const [key, child] of Object.entries(dict)) {
    dict[key] = child.volatile()
  }
  return schema
}

/** 字段定义（普通 schema，供类型推导与 `markVolatile` 使用）。 */
const fields = {
  connections: z.array(ConnectionSchema).default([]),
  defaultConnection: z.string().default(''),

  host: z.string().default('127.0.0.1'),
  port: z.number().default(3306),
  user: z.string().default('root'),
  password: z.string().default(''),
  database: z.string().default(''),
  ssh: SshSchema,

  supportBigNumbers: z.boolean().default(true),
  maxRows: z.number().default(1000),
  inlineJsonMaxRows: z.number().default(200),
  queryTimeoutMs: z.number().default(30_000),
  connectionLimit: z.number().default(4),
  poolIdleTimeoutMs: z.number().default(30_000),
  allowInto: z.boolean().default(false),
  guardBypass: z.boolean().default(true),
  allowWrite: z.boolean().default(false),
}

/**
 * 插件配置 schema。
 *
 * 类型上声明为「普通 schema，但 `apply` 收到 `LiveConfig`」：运行时每个字段
 * 都已 `.volatile()`，加载器给的确实是活引用。
 */
export const Config = markVolatile(z.object(fields)) as unknown as z<Partial<PluginConfig>, LiveConfig>
