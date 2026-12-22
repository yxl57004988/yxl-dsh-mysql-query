import z from "@deepseek-ai/schemastery";
import { PoolOptions } from "mysql2/promise";
import { Context } from "@deepseek-ai/cordis";
//#region src/config.d.ts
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
interface SshConfig {
  /** 是否经 SSH 跳板机转发到 MySQL。 */
  enabled: boolean;
  /** 跳板机主机名。 */
  host: string;
  /** 跳板机 SSH 端口。 */
  port: number;
  /** 跳板机登录用户。 */
  user: string;
  /** 跳板机登录密码；与私钥二选一。 */
  password: string;
  /** 私钥文件路径（支持 `~`）；优先于密码。 */
  privateKeyPath: string;
  /** 私钥口令。 */
  passphrase: string;
  /**
   * 转发目标主机；留空则用连接自身的 `host`。
   * 需要「跳板机能访问、但本机访问不到」的地址时填这里。
   */
  remoteHost: string;
  /** 转发目标端口；留空则用连接自身的 `port`。 */
  remotePort: number;
  /** SSH 握手超时（毫秒）。 */
  readyTimeoutMs: number;
  /** SSH 心跳间隔（毫秒）；0 关闭。 */
  keepaliveIntervalMs: number;
}
/** 一条 MySQL 连接。 */
interface ConnectionConfig {
  /** 连接 id：模型调用 `mysql_query` 时用它选连接；必须唯一。 */
  id: string;
  /** 展示名；留空时用 id。 */
  name: string;
  /** MySQL 主机名（从跳板机看过去的地址）。 */
  host: string;
  /** MySQL 端口。 */
  port: number;
  /** 登录用户。 */
  user: string;
  /** 登录密码；推荐改用 `passwordEnv`。 */
  password: string;
  /** 读取密码的环境变量名；设置后优先于 `password`。 */
  passwordEnv: string;
  /** 默认库名；空串表示用连接的默认库。 */
  database: string;
  /** SSH 跳板配置。 */
  ssh: SshConfig;
  /**
   * 是否允许经 `mysql_execute` 写这个连接。默认 false。
   *
   * ⚠️ 只有**全局 `allowWrite` 也为 true** 时才生效；生产连接请永远保持 false。
   */
  writable: boolean;
  /**
   * 是否允许没有 `WHERE` 的 `UPDATE` / `DELETE`。默认 false。
   * 只在 `writable` 为 true 时有意义；放开后仍会走高危审批。
   */
  allowUnsafe: boolean;
  /** 单次查询最大行数；0 表示继承全局 `maxRows`。 */
  maxRows: number;
  /** 附带 JSON 段的行数上限；0 表示继承全局。 */
  inlineJsonMaxRows: number;
  /** 单次查询超时（毫秒）；0 表示继承全局。 */
  queryTimeoutMs: number;
  /** 连接池大小；0 表示继承全局。 */
  connectionLimit: number;
  /** 空闲连接回收时间（毫秒）；0 表示继承全局。 */
  poolIdleTimeoutMs: number;
}
/** 本插件的完整配置。 */
interface PluginConfig {
  /** 多连接列表；为空时回退到下面的单连接老字段。 */
  connections: ConnectionConfig[];
  /** 默认连接 id；留空时用第一条。 */
  defaultConnection: string;
  /** 老字段：MySQL 主机名。 */
  host: string;
  /** 老字段：MySQL 端口。 */
  port: number;
  /** 老字段：登录用户。 */
  user: string;
  /** 老字段：登录密码；推荐用环境变量 `DSH_MYSQL_QUERY_PASSWORD`。 */
  password: string;
  /** 老字段：默认库名。 */
  database: string;
  /** 老字段：SSH 跳板配置（给单连接回退用）。 */
  ssh: SshConfig;
  /** 把超出 Number.MAX_SAFE_INTEGER 的 BIGINT 转成字符串，避免静默丢精度。 */
  supportBigNumbers: boolean;
  /** 全局单次查询返回的最大行数；连接未覆盖时用它。 */
  maxRows: number;
  /** 全局附带 JSON 段的行数上限；连接未覆盖时用它。 */
  inlineJsonMaxRows: number;
  /** 全局单次查询超时（毫秒）；连接未覆盖时用它。 */
  queryTimeoutMs: number;
  /** 全局连接池大小；连接未覆盖时用它。 */
  connectionLimit: number;
  /** 全局空闲连接回收时间（毫秒）；连接未覆盖时用它。 */
  poolIdleTimeoutMs: number;
  /** 是否放行 `SELECT ... INTO OUTFILE/DUMPFILE` 与 `INTO @var`。 */
  allowInto: boolean;
  /** 是否拦截 pwsh / bash 里绕过本工具的查库命令。 */
  guardBypass: boolean;
  /**
   * 写操作总闸。默认 false。
   *
   * 只有它为 true **且**目标连接 `writable` 为 true 时，`mysql_execute` 才可用。
   * 关着时写工具直接拒绝，连审批都不会弹。
   */
  allowWrite: boolean;
}
/**
 * 设置页拿到的活引用形状。
 *
 * DSH 0.3.x 的 Loader 对 `.volatile()` 字段保留引用，profile 里改了值也不重启
 * fiber；`apply` 收到的就是这一份，必须逐字段 `get()`。
 */
type LiveConfig = { [K in keyof PluginConfig]-?: {
  get(): PluginConfig[K];
}; };
/**
 * 插件配置 schema。
 *
 * 类型上声明为「普通 schema，但 `apply` 收到 `LiveConfig`」：运行时每个字段
 * 都已 `.volatile()`，加载器给的确实是活引用。
 */
export declare const Config: z<Partial<PluginConfig>, LiveConfig>;
//#endregion
//#region src/sql.d.ts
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
interface SqlMask {
  /** 字符串与注释被替换成等长空白后的文本（长度与原文一致）。 */
  masked: string;
  /** 去掉末尾空白后是否以分号结尾。 */
  terminated: boolean;
}
/** 校验结果：`ok` 为假时 `reason` 一定非空。 */
interface SqlCheck {
  /** 是否允许执行。 */
  ok: boolean;
  /** 拒绝原因（直接面向模型的可读文案）。 */
  reason?: string;
  /** 规范化后的 SQL（已 trim），仅在 ok 时有意义。 */
  sql: string;
}
/**
 * 把 SQL 里的字符串字面量与注释替换成等长空白，保留原始长度与换行。
 *
 * 为什么必须掩码：`SELECT 'a; DROP TABLE t'` 与 `-- x; DELETE ...` 里的分号
 * 不是语句分隔符，直接对原文判断会既误报又漏报。掩码后所有分号都是真分隔符。
 * @param sql - 原始 SQL。
 * @returns 掩码结果与"是否以分号结尾"。
 */
export declare function maskSql(sql: string): SqlMask;
/**
 * 校验一条 SQL 是否属于允许的只读查询。
 * @param raw - 模型传入的原始 SQL。
 * @param allowInto - 是否放行 `SELECT ... INTO OUTFILE/DUMPFILE` 与 `INTO @var`。
 * @returns 校验结果；拒绝时 `reason` 说明原因。
 */
export declare function validateReadOnly(raw: string, allowInto?: boolean): SqlCheck;
//#endregion
//#region src/sql-write.d.ts
/** 写 SQL 校验结果。 */
interface WriteCheck {
  /** 是否允许执行。 */
  ok: boolean;
  /** 拒绝原因；`ok` 为假时非空。 */
  reason?: string;
  /** 规范化后的 SQL（已 trim）。 */
  sql: string;
  /** 首关键字（小写）；空语句时为空串。 */
  command: string;
  /**
   * 是否属于高危语句：`DROP` / `TRUNCATE` / 没有 `WHERE` 的 `UPDATE`、`DELETE`。
   * 为 true 时即使 `ok` 也为 true，调用方仍应走人工审批。
   */
  destructive: boolean;
}
/**
 * 校验一条写 SQL。
 *
 * @param raw - 模型传入的原始 SQL。
 * @param options - `allowUnsafe` 为 true 时放行无 `WHERE` 的 UPDATE/DELETE。
 * @returns 校验结果；`destructive` 供审批层使用。
 */
export declare function validateWrite(raw: string, options?: {
  allowUnsafe?: boolean;
}): WriteCheck;
//#endregion
//#region src/guard.d.ts
/**
 * 绕过拦截：数据库查询的唯一入口必须是 `mysql_query` 工具。
 *
 * 思路来自早期 Kilo 风格插件的 `isBypassingDBQuery`，差别只有两点：
 *   1. 挂载点从 Kilo 的 `tool.execute.before` 换成 DSH 的 `tools/pre-execute`；
 *   2. 观察的工具名从 `bash` / `shell` 换成 DSH 的 shell 工具 `pwsh` / `bash`。
 *
 * 它只拦"用命令行客户端直连数据库"这一种绕过：真去拦任意含 SELECT 的命令
 * 会误伤 `grep -r SELECT app/` 这类无害操作。校验本身在 src/sql.ts。
 */
/** DSH 侧需要观察的 shell 工具名。 */
export declare const SHELL_TOOLS: Set<string>;
/**
 * 去掉命令里的引号包裹内容，避免 `echo "SELECT ..."` 之类的文案被误判。
 * 引号本身保留，因为 `mysql -e "…"` 的判定依赖 `mysql` 后面的空白与短横线。
 * @param command - 原始命令文本。
 * @returns 引号内容被替换成空白的文本。
 */
export declare function stripQuoted(command: string): string;
/**
 * 判断一条 shell 命令是否在绕过 mysql_query 直查数据库。
 *
 * 判定同时看两个视图，这是刻意的：
 *   * **原文** —— SQL 关键字常被引号包着（`docker exec x sh -c "SELECT 1"`），
 *     把引号内容抹掉就什么都看不见了；
 *   * **抹掉引号内容后的文本** —— `mysql -u…` 这种客户端调用特征在原文里
 *     可能只是 `echo "mysql -u root"` 的普通文本，必须要求它出现在
 *     真正会被执行的位置。
 *
 * 单独看任一视图都会漏：实测 `docker exec php83-fpm sh -c "SELECT 1"` 与
 * `plink … "docker exec … mysql -e 'SELECT 1'"` 两条都从"只看抹除版"漏了过去。
 * @param command - 模型传给 pwsh / bash 的命令文本。
 * @returns 命中时返回可读的拦截原因，否则返回 undefined。
 */
export declare function detectBypass(command: unknown): string | undefined;
//#endregion
//#region src/db.d.ts
/** 规范化后的一条连接（所有兜底已生效）。 */
interface ResolvedConnection {
  /** 连接 id。 */
  id: string;
  /** 展示名。 */
  name: string;
  /** MySQL 主机名（从跳板机看过去的地址）。 */
  host: string;
  /** MySQL 端口。 */
  port: number;
  /** 登录用户。 */
  user: string;
  /** 登录密码（可能来自环境变量）。 */
  password: string;
  /** 默认库名；空串表示用连接的默认库。 */
  database: string;
  /** 是否把大整数转成字符串。 */
  supportBigNumbers: boolean;
  /** SSH 跳板配置。 */
  ssh: SshConfig;
  /** 是否允许 `mysql_execute` 写这个连接。 */
  writable: boolean;
  /** 是否允许无 WHERE 的 UPDATE/DELETE。 */
  allowUnsafe: boolean;
  /** 单次查询返回的最大行数。 */
  maxRows: number;
  /** 额外附带 JSON 段的行数上限。 */
  inlineJsonMaxRows: number;
  /** 单次查询超时（毫秒）。 */
  queryTimeoutMs: number;
  /** 连接池大小。 */
  connectionLimit: number;
  /** 空闲连接回收时间（毫秒）。 */
  poolIdleTimeoutMs: number;
}
/** 一次解析出的全部连接。 */
interface ResolvedBundle {
  /** 连接列表；至少一条（老配置会合成一条 `default`）。 */
  connections: ResolvedConnection[];
  /** 默认连接 id。 */
  defaultId: string;
  /** 全局写操作总闸。 */
  allowWrite: boolean;
}
/** 一次查询的规范化结果。 */
interface QueryOutcome {
  /** 数据行，对象形状（列名 → 值）。 */
  rows: Record<string, unknown>[];
  /** 列名。 */
  columns: string[];
  /** 是否因超过 maxRows 被截断。 */
  truncated: boolean;
  /** 本次查询耗时（毫秒）。 */
  durationMs: number;
}
/** 一次写执行的规范化结果。 */
interface ExecuteOutcome {
  /** 受影响行数。 */
  affectedRows: number;
  /** 实际变更行数（UPDATE）。 */
  changedRows: number;
  /** 自增 id；无则 "0"。 */
  insertId: string;
  /** 告警数。 */
  warnings: number;
  /** 本次执行耗时（毫秒）。 */
  durationMs: number;
}
/** 一个已就绪的连接执行器。 */
interface ConnectionRunner {
  /** 执行只读 SQL。 */
  query: (sql: string, signal?: AbortSignal) => Promise<QueryOutcome>;
  /** 执行写 SQL（DML/DDL）。 */
  execute: (sql: string, signal?: AbortSignal) => Promise<ExecuteOutcome>;
  /** 关闭连接池与隧道。 */
  close: () => Promise<void>;
  /** 隧道断开或连接池失联后为 true；下次查询应重建。 */
  isDead: () => boolean;
}
/** 配置里的活引用：`{ get() }` 或普通值。 */
type MaybeLive<T> = T | {
  get(): T;
};
/**
 * 取出活引用的当前值；普通值原样返回。
 * @param value - 可能是 `{ get() }` 的配置字段。
 * @returns 当前值。
 */
export declare function readLive<T>(value: MaybeLive<T> | undefined): T | undefined;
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
export declare function resolveConnections(config: (Partial<PluginConfig> | LiveConfig) | undefined, env?: Record<string, string | undefined>): ResolvedBundle;
/**
 * 按 id 选连接；省略 id 时用默认连接。
 * @param bundle - resolveConnections 的结果。
 * @param id - 模型传入的连接 id。
 * @returns 选中的连接。
 * @throws 未配置任何连接，或 id 不存在。
 */
export declare function pickConnection(bundle: ResolvedBundle, id?: string): ResolvedConnection;
/**
 * 把规范化参数拼成 mysql2 的池配置。
 * @param connection - 规范化连接。
 * @param target - 实际要连的地址（直连或本地隧道端口）。
 * @returns mysql2 池配置。
 */
export declare function buildPoolOptions(connection: ResolvedConnection, target?: {
  host: string;
  port: number;
}): PoolOptions;
/**
 * 建一个连接执行器：第一次 query 才建 SSH 隧道 + 连接池，close() 释放。
 * @param connection - 规范化连接。
 * @returns `{ query, close }`。
 */
export declare function createConnectionRunner(connection: ResolvedConnection): ConnectionRunner;
/**
 * 连接执行器缓存：同一个连接 id + 同一份配置指纹共用一个池。
 *
 * 设置页改了配置 → 指纹变化 → 旧池（连同 SSH 隧道）异步关闭，下次查询
 * 用新配置重建；没改的连接不受影响。
 */
export declare class ConnectionManager {
  private readonly runners;
  private closing;
  /**
   * 取连接对应的执行器，必要时重建。
   * @param connection - 规范化连接。
   * @returns 可用的执行器。
   */
  acquire(connection: ResolvedConnection): Promise<ConnectionRunner>;
  /**
   * 关掉不再存在的连接的池（配置里删掉某条连接后调用）。
   * @param ids - 当前仍存在的连接 id。
   */
  prune(ids: readonly string[]): void;
  /** 关闭全部连接池与隧道。 */
  close(): Promise<void>;
}
//#endregion
//#region src/ssh.d.ts
/** 一条已打开的隧道。 */
interface OpenedTunnel {
  /** 本地监听地址，永远是 127.0.0.1。 */
  host: string;
  /** 本地监听端口。 */
  port: number;
  /** 关闭本地监听与 SSH 连接；可重复调用。 */
  close: () => Promise<void>;
  /**
   * 订阅“隧道已断开”（SSH 掉线或主动 close）。
   * @param listener - 断开时回调。
   * @returns 取消订阅的函数。
   */
  onClose: (listener: () => void) => () => void;
}
/**
 * 打开一条到 `remoteHost:remotePort` 的本地转发隧道。
 *
 * @param ssh - 规范化后的 SSH 配置（`enabled` 必须为 true）。
 * @param fallbackHost - 转发目标主机；`ssh.remoteHost` 为空时用它（通常是连接自身的 host）。
 * @param fallbackPort - 转发目标端口；`ssh.remotePort` 为 0 时用它。
 * @returns 本地监听地址 + 关闭函数 + 断开订阅。
 */
export declare function openSshTunnel(ssh: SshConfig, fallbackHost: string, fallbackPort: number): Promise<OpenedTunnel>;
//#endregion
//#region src/index.d.ts
declare module '@deepseek-ai/cordis' {
  interface Events {
    /** Loader 在 volatile 配置更新后广播；写工具据此动态注册/注销。 */
    'loader/volatile-update'(paths: readonly (readonly string[])[]): void;
  }
}
/** Loader 条目的显示名。 */
export declare const name = "yxl-dsh-mysql-query";
/** 需要的服务；DSH 等它们就绪后才执行 apply。 */
export declare const inject: string[];
/** 校验开关：只保留 schema 表达不了的兜底语义（缺省即默认）。 */
export interface QueryPolicy {
  /** 是否放行 SELECT INTO。 */
  allowInto: boolean;
  /** 是否拦截 pwsh / bash 绕过查库。 */
  guardBypass: boolean;
  /** 写操作总闸。 */
  allowWrite: boolean;
}
/**
 * 解析校验开关的兜底值。
 *
 * `guardBypass` / `allowInto` 也可能是设置页给的活引用，所以先解一层。
 * @param config - apply 收到的原始配置。
 * @returns 生效的开关。
 */
export declare function resolvePolicy(config: (Partial<PluginConfig> | LiveConfig) | undefined): QueryPolicy;
/**
 * 本插件用到的 lossless-JSON 值类型。
 *
 * 为什么不从 `@deepseek-ai/dsh-util-values` 直接 import JsonValue：那是
 * dsh-tools 的传递依赖，不是本插件的直接依赖，直接引用会变成"靠提升碰运气"
 * 的隐式依赖（也算 unlisted dependency）。这里本地定义，等价且自包含。
 */
export type JsonValue = string | number | boolean | null | JsonValue[] | {
  [key: string]: JsonValue;
};
/**
 * 内部的结果集形状：行是**数组**（与 columns 对齐），与工具返回值里
 * 面向 JSON 的 `Record<string, JsonValue>[]` 形状不同。
 */
interface RawOutcome {
  /** 每行一个数组，下标与 columns 对齐。 */
  rows: unknown[];
  /** 列名。 */
  columns: string[];
  /** 是否被 maxRows 截断。 */
  truncated: boolean;
  /** 查询耗时（毫秒）。 */
  durationMs: number;
}
/**
 * 把结果集渲染成对齐的文本表（+ 小结果集附 JSON）。
 * @param outcome - 查询结果。
 * @param inlineJsonMaxRows - 附带 JSON 段的行数上限。
 * @param connectionLabel - 连接标识，渲染在首行。
 * @returns 面向模型的文本。
 */
export declare function formatOutcome(outcome: RawOutcome, inlineJsonMaxRows?: number, connectionLabel?: string): string;
/**
 * 注册 `mysql_query` / `mysql_test_connection`，并挂上绕过拦截。
 * @param ctx - 携带 `tools` 注册表的插件上下文。
 * @param config - 部署配置（多数字段是设置页可改的活引用）。
 */
export declare function apply(ctx: Context, config: (Partial<PluginConfig> | LiveConfig) | undefined): void;
//#endregion
export type { ConnectionConfig, ConnectionRunner, ExecuteOutcome, LiveConfig, OpenedTunnel, PluginConfig, QueryOutcome, ResolvedBundle, ResolvedConnection, SqlCheck, SqlMask, SshConfig, WriteCheck };
//# sourceMappingURL=index.d.ts.map