import { defineTool } from "@deepseek-ai/dsh-tools";
import z from "@deepseek-ai/schemastery";
import { createPool } from "mysql2/promise";
import { createServer } from "node:net";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { Client } from "ssh2";
//#region src/config.ts
/** SSH 子 schema。 */
const SshSchema = z.object({
	enabled: z.boolean().default(false),
	host: z.string().default(""),
	port: z.number().default(22),
	user: z.string().default(""),
	password: z.string().default(""),
	privateKeyPath: z.string().default(""),
	passphrase: z.string().default(""),
	remoteHost: z.string().default(""),
	remotePort: z.number().default(0),
	readyTimeoutMs: z.number().default(15e3),
	keepaliveIntervalMs: z.number().default(15e3)
});
/** 单条连接的 schema。 */
const ConnectionSchema = z.object({
	id: z.string().default(""),
	name: z.string().default(""),
	host: z.string().default("127.0.0.1"),
	port: z.number().default(3306),
	user: z.string().default("root"),
	password: z.string().default(""),
	passwordEnv: z.string().default(""),
	database: z.string().default(""),
	ssh: SshSchema,
	writable: z.boolean().default(false),
	allowUnsafe: z.boolean().default(false),
	maxRows: z.number().default(0),
	inlineJsonMaxRows: z.number().default(0),
	queryTimeoutMs: z.number().default(0),
	connectionLimit: z.number().default(0),
	poolIdleTimeoutMs: z.number().default(0)
});
/**
* 把每个顶层字段都标成 volatile：设置页改完即时生效，不需要重挂载。
*
* 不直接写成 `z.object({...}).volatile()`：顶层 volatile 会让设置表单把整份
* config 当成一个不可分割的值，字段级写入（`set(['connections'])`）反而不好做。
*/
function markVolatile(schema) {
	const dict = schema.dict;
	if (dict === void 0) return schema;
	for (const [key, child] of Object.entries(dict)) dict[key] = child.volatile();
	return schema;
}
/** 字段定义（普通 schema，供类型推导与 `markVolatile` 使用）。 */
const fields = {
	connections: z.array(ConnectionSchema).default([]),
	defaultConnection: z.string().default(""),
	host: z.string().default("127.0.0.1"),
	port: z.number().default(3306),
	user: z.string().default("root"),
	password: z.string().default(""),
	database: z.string().default(""),
	ssh: SshSchema,
	supportBigNumbers: z.boolean().default(true),
	maxRows: z.number().default(1e3),
	inlineJsonMaxRows: z.number().default(200),
	queryTimeoutMs: z.number().default(3e4),
	connectionLimit: z.number().default(4),
	poolIdleTimeoutMs: z.number().default(3e4),
	allowInto: z.boolean().default(false),
	guardBypass: z.boolean().default(true),
	allowWrite: z.boolean().default(false)
};
/**
* 插件配置 schema。
*
* 类型上声明为「普通 schema，但 `apply` 收到 `LiveConfig`」：运行时每个字段
* 都已 `.volatile()`，加载器给的确实是活引用。
*/
const Config = markVolatile(z.object(fields));
//#endregion
//#region src/ssh.ts
/**
* SSH 隧道：在本机开一个临时 TCP 端口，把连到它的流量经 ssh2 转发到
* 跳板机背后的 MySQL。
*
* 为什么不用 mysql2 的 `stream` 选项：那是**一个**流实例，连接池里的每条
* 连接都会复用它——第二条连接一建就串包。改成「本地端口 + 每 accept 一条
* 转发通道」后，mysql2 只是普通 TCP 客户端，池开几条连接就建几条 SSH
* channel，互不影响。
*
* 生命周期：`openSshTunnel()` 返回的 `close()` 会关掉本地 server、断开
* SSH 客户端；调用方（连接管理器）在配置变化 / 插件卸载时调用它。
*/
/**
* 把私钥路径展开成绝对路径（支持 `~` 与相对当前目录）。
* @param path - 配置里的私钥路径。
* @returns 可直接读的绝对路径。
*/
function expandHome(path) {
	const trimmed = path.trim();
	if (trimmed === "~") return homedir();
	if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) return resolve(homedir(), trimmed.slice(2));
	return isAbsolute(trimmed) ? trimmed : resolve(process.cwd(), trimmed);
}
/**
* 建立 SSH 连接。
* @param ssh - 规范化后的 SSH 配置。
* @returns 已 ready 的 ssh2 客户端。
*/
async function connectSsh(ssh) {
	const client = new Client();
	const timeoutMs = ssh.readyTimeoutMs > 0 ? ssh.readyTimeoutMs : 15e3;
	const options = {
		host: ssh.host,
		port: ssh.port > 0 ? ssh.port : 22,
		username: ssh.user,
		readyTimeout: timeoutMs
	};
	if (ssh.keepaliveIntervalMs > 0) options.keepaliveInterval = ssh.keepaliveIntervalMs;
	if (ssh.privateKeyPath.trim().length > 0) {
		const keyPath = expandHome(ssh.privateKeyPath);
		try {
			options.privateKey = await readFile(keyPath);
		} catch (error) {
			throw new Error(`读取 SSH 私钥失败（${keyPath}）：${error instanceof Error ? error.message : String(error)}`);
		}
		if (ssh.passphrase.length > 0) options.passphrase = ssh.passphrase;
	} else if (ssh.password.length > 0) options.password = ssh.password;
	else if (process.env.SSH_AUTH_SOCK) options.agent = process.env.SSH_AUTH_SOCK;
	else throw new Error("SSH 隧道缺少凭据：请填写密码、私钥路径，或提供 SSH agent。");
	await new Promise((resolveReady, reject) => {
		let settled = false;
		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			client.end();
			reject(/* @__PURE__ */ new Error(`SSH 连接超时（${timeoutMs}ms）：${ssh.user}@${ssh.host}:${options.port}`));
		}, timeoutMs);
		client.once("ready", () => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolveReady();
		});
		client.once("error", (error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			reject(/* @__PURE__ */ new Error(`SSH 连接失败（${ssh.user}@${ssh.host}:${options.port}）：${error.message}`));
		});
		try {
			client.connect(options);
		} catch (error) {
			clearTimeout(timer);
			if (!settled) {
				settled = true;
				reject(/* @__PURE__ */ new Error(`SSH 连接失败：${error instanceof Error ? error.message : String(error)}`));
			}
		}
	});
	return client;
}
/**
* 打开一条到 `remoteHost:remotePort` 的本地转发隧道。
*
* @param ssh - 规范化后的 SSH 配置（`enabled` 必须为 true）。
* @param fallbackHost - 转发目标主机；`ssh.remoteHost` 为空时用它（通常是连接自身的 host）。
* @param fallbackPort - 转发目标端口；`ssh.remotePort` 为 0 时用它。
* @returns 本地监听地址 + 关闭函数 + 断开订阅。
*/
async function openSshTunnel(ssh, fallbackHost, fallbackPort) {
	const targetHost = ssh.remoteHost.trim().length > 0 ? ssh.remoteHost.trim() : fallbackHost;
	const targetPort = ssh.remotePort > 0 ? ssh.remotePort : fallbackPort;
	const client = await connectSsh(ssh);
	const sockets = /* @__PURE__ */ new Set();
	const closeListeners = /* @__PURE__ */ new Set();
	let disposed = false;
	const notifyClosed = () => {
		for (const listener of closeListeners) try {
			listener();
		} catch {}
		closeListeners.clear();
	};
	/**
	* 关闭本地监听 + SSH 连接，并把“已断开”通知出去。
	* @param fromClient - 由 SSH 客户端自己的 close 事件触发时，不再回头 end()。
	*/
	const dispose = async (fromClient = false) => {
		if (disposed) return;
		disposed = true;
		for (const socket of sockets) socket.destroy();
		sockets.clear();
		await new Promise((resolveClose) => server.close(() => resolveClose()));
		if (!fromClient) client.end();
		notifyClosed();
	};
	const server = createServer((socket) => {
		sockets.add(socket);
		socket.once("close", () => sockets.delete(socket));
		socket.on("error", () => socket.destroy());
		client.forwardOut(socket.remoteAddress ?? "127.0.0.1", socket.remotePort ?? 0, targetHost, targetPort, (error, stream) => {
			if (error) {
				socket.destroy();
				return;
			}
			stream.on("error", () => {
				stream.destroy();
				socket.destroy();
			});
			socket.on("close", () => stream.destroy());
			stream.pipe(socket);
			socket.pipe(stream);
		});
	});
	await new Promise((resolveListen, reject) => {
		server.once("error", (error) => reject(/* @__PURE__ */ new Error(`本地转发端口监听失败：${error.message}`)));
		server.listen(0, "127.0.0.1", () => resolveListen());
	});
	client.once("close", () => {
		dispose(true);
	});
	client.on("error", () => {});
	const address = server.address();
	if (address === null || typeof address === "string") {
		server.close();
		client.end();
		throw new Error("本地转发端口监听失败：没有拿到端口。");
	}
	const close = async () => {
		await dispose(false);
	};
	return {
		host: "127.0.0.1",
		port: address.port,
		close,
		onClose(listener) {
			if (disposed) {
				listener();
				return () => {};
			}
			closeListeners.add(listener);
			return () => {
				closeListeners.delete(listener);
			};
		}
	};
}
//#endregion
//#region src/db.ts
/**
* 取出活引用的当前值；普通值原样返回。
* @param value - 可能是 `{ get() }` 的配置字段。
* @returns 当前值。
*/
function readLive(value) {
	if (value === void 0) return void 0;
	if (value !== null && typeof value === "object" && typeof value.get === "function") return value.get();
	return value;
}
/** 正数兜底：配置里给了非法值（0 / 负数 / NaN）时退回默认值。 */
function positive(value, fallback) {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}
/** 非负整数兜底：0 表示“继承全局”。 */
function nonNegative(value) {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}
/** 非空字符串兜底。 */
function text(value, fallback) {
	if (typeof value !== "string") return fallback;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : fallback;
}
/** 布尔兜底。 */
function bool(value, fallback) {
	return typeof value === "boolean" ? value : fallback;
}
/**
* 规范化 SSH 配置。
* @param raw - 原始 SSH 配置。
* @returns 每个键都有值的 SSH 配置。
*/
function resolveSsh(raw) {
	return {
		enabled: bool(raw?.enabled, false),
		host: typeof raw?.host === "string" ? raw.host.trim() : "",
		port: positive(raw?.port, 22),
		user: typeof raw?.user === "string" ? raw.user.trim() : "",
		password: typeof raw?.password === "string" ? raw.password : "",
		privateKeyPath: typeof raw?.privateKeyPath === "string" ? raw.privateKeyPath.trim() : "",
		passphrase: typeof raw?.passphrase === "string" ? raw.passphrase : "",
		remoteHost: typeof raw?.remoteHost === "string" ? raw.remoteHost.trim() : "",
		remotePort: nonNegative(raw?.remotePort),
		readyTimeoutMs: positive(raw?.readyTimeoutMs, 15e3),
		keepaliveIntervalMs: nonNegative(raw?.keepaliveIntervalMs) || 15e3
	};
}
/**
* 规范化一条连接，继承全局默认值。
* @param raw - 原始连接配置。
* @param index - 在数组里的下标（用于生成缺省 id）。
* @param globals - 全局默认值。
* @returns 每个键都有值的连接。
*/
function resolveConnection(raw, index, globals, env) {
	const id = text(raw.id, `connection-${index + 1}`);
	const passwordEnv = text(raw.passwordEnv, "");
	const passwordFromEnv = passwordEnv.length > 0 ? env[passwordEnv] : void 0;
	return {
		id,
		name: text(raw.name, id),
		host: text(raw.host, "127.0.0.1"),
		port: positive(raw.port, 3306),
		user: text(raw.user, "root"),
		password: passwordFromEnv ?? (typeof raw.password === "string" ? raw.password : ""),
		database: typeof raw.database === "string" ? raw.database.trim() : "",
		supportBigNumbers: globals.supportBigNumbers,
		ssh: resolveSsh(raw.ssh),
		writable: bool(raw.writable, false),
		allowUnsafe: bool(raw.allowUnsafe, false),
		maxRows: nonNegative(raw.maxRows) || globals.maxRows,
		inlineJsonMaxRows: nonNegative(raw.inlineJsonMaxRows) || globals.inlineJsonMaxRows,
		queryTimeoutMs: nonNegative(raw.queryTimeoutMs) || globals.queryTimeoutMs,
		connectionLimit: nonNegative(raw.connectionLimit) || globals.connectionLimit,
		poolIdleTimeoutMs: nonNegative(raw.poolIdleTimeoutMs) || globals.poolIdleTimeoutMs
	};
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
function resolveConnections(config, env = process.env) {
	const read = (key) => readLive(config?.[key]);
	const globals = {
		supportBigNumbers: bool(read("supportBigNumbers"), true),
		maxRows: positive(read("maxRows"), 1e3),
		inlineJsonMaxRows: positive(read("inlineJsonMaxRows"), 200),
		queryTimeoutMs: positive(read("queryTimeoutMs"), 3e4),
		connectionLimit: positive(read("connectionLimit"), 4),
		poolIdleTimeoutMs: positive(read("poolIdleTimeoutMs"), 3e4)
	};
	const legacyPasswordFromEnv = typeof env.DSH_MYSQL_QUERY_PASSWORD === "string" ? env.DSH_MYSQL_QUERY_PASSWORD : void 0;
	const rawList = read("connections");
	const connections = (Array.isArray(rawList) ? rawList.filter((item) => item !== null && typeof item === "object") : []).map((raw, index) => {
		const resolved = resolveConnection(raw, index, globals, env);
		if (resolved.password.length === 0 && legacyPasswordFromEnv !== void 0 && index === 0) return {
			...resolved,
			password: legacyPasswordFromEnv
		};
		return resolved;
	});
	if (connections.length === 0) {
		const legacy = {
			id: "default",
			name: "默认连接"
		};
		const host = read("host");
		if (host !== void 0) legacy.host = host;
		const port = read("port");
		if (port !== void 0) legacy.port = port;
		const user = read("user");
		if (user !== void 0) legacy.user = user;
		const password = legacyPasswordFromEnv ?? read("password");
		if (password !== void 0) legacy.password = password;
		const database = read("database");
		if (database !== void 0) legacy.database = database;
		const ssh = read("ssh");
		if (ssh !== void 0) legacy.ssh = ssh;
		connections.push(resolveConnection(legacy, 0, globals, env));
	}
	const seen = /* @__PURE__ */ new Set();
	const deduped = connections.map((connection) => {
		let id = connection.id;
		let suffix = 2;
		while (seen.has(id)) id = `${connection.id}-${suffix++}`;
		seen.add(id);
		return id === connection.id ? connection : {
			...connection,
			id,
			name: connection.name === connection.id ? id : connection.name
		};
	});
	const requestedDefault = text(read("defaultConnection"), "");
	return {
		connections: deduped,
		defaultId: deduped.some((connection) => connection.id === requestedDefault) ? requestedDefault : deduped[0]?.id ?? "",
		allowWrite: bool(read("allowWrite"), false)
	};
}
/**
* 按 id 选连接；省略 id 时用默认连接。
* @param bundle - resolveConnections 的结果。
* @param id - 模型传入的连接 id。
* @returns 选中的连接。
* @throws 未配置任何连接，或 id 不存在。
*/
function pickConnection(bundle, id) {
	const wanted = typeof id === "string" ? id.trim() : "";
	if (wanted.length > 0) {
		const found = bundle.connections.find((connection) => connection.id === wanted);
		if (found !== void 0) return found;
		const available = bundle.connections.map((connection) => connection.id).join(", ");
		throw new Error(`未找到 MySQL 连接 "${wanted}"。可用连接：${available}`);
	}
	const fallback = bundle.connections.find((connection) => connection.id === bundle.defaultId) ?? bundle.connections[0];
	if (fallback === void 0) throw new Error("未配置任何 MySQL 连接，请在 设置 → MySQL 查询 中添加。");
	return fallback;
}
/**
* 把规范化参数拼成 mysql2 的池配置。
* @param connection - 规范化连接。
* @param target - 实际要连的地址（直连或本地隧道端口）。
* @returns mysql2 池配置。
*/
function buildPoolOptions(connection, target = {
	host: connection.host,
	port: connection.port
}) {
	const options = {
		host: target.host,
		port: target.port,
		user: connection.user,
		password: connection.password,
		supportBigNumbers: connection.supportBigNumbers,
		waitForConnections: true,
		connectionLimit: connection.connectionLimit,
		maxIdle: connection.connectionLimit,
		idleTimeout: connection.poolIdleTimeoutMs
	};
	if (connection.database.length > 0) options.database = connection.database;
	return options;
}
/**
* 建一个连接执行器：第一次 query 才建 SSH 隧道 + 连接池，close() 释放。
* @param connection - 规范化连接。
* @returns `{ query, close }`。
*/
function createConnectionRunner(connection) {
	let pool;
	let tunnel;
	let opening;
	let closed = false;
	let dead = false;
	const markDead = () => {
		if (dead) return;
		dead = true;
		const current = pool;
		pool = void 0;
		if (current !== void 0) current.end().catch(() => {});
	};
	const ensureOpen = async () => {
		if (closed) throw new Error("连接已关闭。");
		if (dead) throw new Error("连接已断开，请重试。");
		if (pool !== void 0) return pool;
		opening ??= (async () => {
			let target = {
				host: connection.host,
				port: connection.port
			};
			if (connection.ssh.enabled) {
				tunnel = await openSshTunnel(connection.ssh, connection.host, connection.port);
				target = {
					host: tunnel.host,
					port: tunnel.port
				};
				tunnel.onClose(markDead);
			}
			pool = createPool(buildPoolOptions(connection, target));
		})();
		try {
			await opening;
		} catch (error) {
			opening = void 0;
			const current = tunnel;
			tunnel = void 0;
			if (current !== void 0) await current.close().catch(() => {});
			throw error;
		}
		if (pool === void 0) throw new Error("连接池创建失败。");
		return pool;
	};
	const query = async (sql, signal) => {
		const current = await ensureOpen();
		const startedAt = Date.now();
		try {
			const [rowsResult, fields] = await current.query({
				sql,
				timeout: connection.queryTimeoutMs,
				...signal === void 0 ? {} : { signal }
			});
			const durationMs = Date.now() - startedAt;
			const all = Array.isArray(rowsResult) ? rowsResult : [];
			const truncated = all.length > connection.maxRows;
			return {
				rows: truncated ? all.slice(0, connection.maxRows) : all,
				columns: Array.isArray(fields) ? fields.map((field, index) => {
					const named = field;
					return typeof named.name === "string" && named.name.length > 0 ? named.name : `col_${index + 1}`;
				}) : [],
				truncated,
				durationMs
			};
		} catch (error) {
			if (isConnectionLost(error)) markDead();
			throw error;
		}
	};
	const execute = async (sql, signal) => {
		const current = await ensureOpen();
		const startedAt = Date.now();
		try {
			const [result] = await current.query({
				sql,
				timeout: connection.queryTimeoutMs,
				...signal === void 0 ? {} : { signal }
			});
			const header = result ?? {};
			return {
				affectedRows: Number(header.affectedRows ?? 0) || 0,
				changedRows: Number(header.changedRows ?? 0) || 0,
				insertId: header.insertId === void 0 || header.insertId === null ? "0" : String(header.insertId),
				warnings: Number(header.warningStatus ?? 0) || 0,
				durationMs: Date.now() - startedAt
			};
		} catch (error) {
			if (isConnectionLost(error)) markDead();
			throw error;
		}
	};
	const close = async () => {
		if (closed) return;
		closed = true;
		const currentPool = pool;
		pool = void 0;
		const currentTunnel = tunnel;
		tunnel = void 0;
		if (currentPool !== void 0) await currentPool.end().catch(() => {});
		if (currentTunnel !== void 0) await currentTunnel.close().catch(() => {});
	};
	return {
		query,
		execute,
		close,
		isDead: () => dead || closed
	};
}
/**
* 连接执行器缓存：同一个连接 id + 同一份配置指纹共用一个池。
*
* 设置页改了配置 → 指纹变化 → 旧池（连同 SSH 隧道）异步关闭，下次查询
* 用新配置重建；没改的连接不受影响。
*/
var ConnectionManager = class {
	runners = /* @__PURE__ */ new Map();
	closing = false;
	/**
	* 取连接对应的执行器，必要时重建。
	* @param connection - 规范化连接。
	* @returns 可用的执行器。
	*/
	async acquire(connection) {
		if (this.closing) throw new Error("插件正在卸载，无法建立连接。");
		const fingerprint = fingerprintOf(connection);
		const existing = this.runners.get(connection.id);
		if (existing !== void 0 && existing.fingerprint === fingerprint && !existing.runner.isDead()) return existing.runner;
		if (existing !== void 0) {
			this.runners.delete(connection.id);
			existing.runner.close().catch(() => {});
		}
		const runner = createConnectionRunner(connection);
		this.runners.set(connection.id, {
			fingerprint,
			runner
		});
		return runner;
	}
	/**
	* 关掉不再存在的连接的池（配置里删掉某条连接后调用）。
	* @param ids - 当前仍存在的连接 id。
	*/
	prune(ids) {
		const keep = new Set(ids);
		for (const [id, entry] of this.runners) {
			if (keep.has(id)) continue;
			this.runners.delete(id);
			entry.runner.close().catch(() => {});
		}
	}
	/** 关闭全部连接池与隧道。 */
	async close() {
		this.closing = true;
		const entries = [...this.runners.values()];
		this.runners.clear();
		await Promise.all(entries.map((entry) => entry.runner.close().catch(() => {})));
	}
};
/**
* 配置指纹：用于判断某个连接的配置是否变了。
* @param connection - 规范化连接。
* @returns 稳定的 JSON 字符串。
*/
function fingerprintOf(connection) {
	return JSON.stringify(connection);
}
/**
* 判断一个驱动层错误是否意味着连接已不可用。
* @param error - mysql2 / net 抛出的错误。
* @returns 是否应丢弃当前连接池。
*/
function isConnectionLost(error) {
	const code = error?.code;
	return code === "ECONNRESET" || code === "EPIPE" || code === "ETIMEDOUT" || code === "ECONNREFUSED" || code === "PROTOCOL_CONNECTION_LOST" || code === "PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR";
}
//#endregion
//#region src/guard.ts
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
const SHELL_TOOLS = /* @__PURE__ */ new Set(["pwsh", "bash"]);
/** 裸 mysql 客户端调用：`mysql -u…`、`mysql --host=…`。 */
const MYSQL_CLIENT = /(?:^|[\s;&|(])mysql(?:\.exe)?\s+[-/]/i;
/** 其它直连数据库的命令行工具。 */
const DB_TOOLS = /\b(mysqldump|mysqladmin|mariadb|mariadb-dump|mycli)\b/i;
/** `php think mysql:query` —— 参考实现里 MySQL 查询的服务端入口。 */
const THINK_MYSQL = /\bphp\s+think\s+mysql:{1,2}query\b/i;
/** 数据库语句特征（仅在同时出现 docker exec / plink / ssh 时才判定为绕过）。 */
const SQL_STATEMENT = /(?:^|["'`;|&(])\s*(?:select|describe|desc|show|explain|insert|update|delete|drop|alter|truncate|create)(?=\s|$|\(|;)/i;
/**
* 远程执行链路特征。
*
* `ssh` / `plink` 必须是**命令位置**（行首或空白/分隔符之后），否则
* `C:\repo\.tmp-ssh` 这类路径里的 `ssh` 会误判——本机实测踩过：
* `node scripts/pnpm.mjs -C .tmp-ssh install` 被拦了一次。
*/
const REMOTE_EXEC = /(?:^|[\s;&|(])(?:plink(?:\.exe)?|ssh(?:\.exe)?)\s|\bdocker\s+exec\b/i;
/**
* 去掉命令里的引号包裹内容，避免 `echo "SELECT ..."` 之类的文案被误判。
* 引号本身保留，因为 `mysql -e "…"` 的判定依赖 `mysql` 后面的空白与短横线。
* @param command - 原始命令文本。
* @returns 引号内容被替换成空白的文本。
*/
function stripQuoted(command) {
	const out = [];
	let quote = null;
	for (let i = 0; i < command.length; i += 1) {
		const ch = command[i] ?? "";
		if (quote !== null) {
			if (ch === "\\") {
				i += 1;
				continue;
			}
			if (ch === quote) quote = null;
			continue;
		}
		if (ch === "'" || ch === "\"" || ch === "`") {
			quote = ch;
			out.push(" ");
			continue;
		}
		out.push(ch);
	}
	return out.join("");
}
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
function detectBypass(command) {
	if (typeof command !== "string" || command.trim().length === 0) return void 0;
	const stripped = stripQuoted(command);
	if (MYSQL_CLIENT.test(stripped)) return "检测到直接调用 mysql 客户端，已拦截。查库请使用 mysql_query 工具。";
	if (DB_TOOLS.test(stripped)) return "检测到 mysqldump / mysqladmin 等数据库命令行工具，已拦截。查库请使用 mysql_query 工具。";
	if (THINK_MYSQL.test(command)) return "检测到 php think mysql:query，已拦截。查库请使用 mysql_query 工具。";
	if (REMOTE_EXEC.test(stripped) && SQL_STATEMENT.test(command)) return "检测到疑似经 SSH / docker exec 绕过的数据库操作，已拦截。查库请使用 mysql_query 工具。";
}
//#endregion
//#region src/sql.ts
/** 允许出现在语句开头的只读关键字。 */
const READONLY_KEYWORDS = /* @__PURE__ */ new Set([
	"select",
	"describe",
	"desc",
	"show",
	"explain",
	"with"
]);
/**
* 把 SQL 里的字符串字面量与注释替换成等长空白，保留原始长度与换行。
*
* 为什么必须掩码：`SELECT 'a; DROP TABLE t'` 与 `-- x; DELETE ...` 里的分号
* 不是语句分隔符，直接对原文判断会既误报又漏报。掩码后所有分号都是真分隔符。
* @param sql - 原始 SQL。
* @returns 掩码结果与"是否以分号结尾"。
*/
function maskSql(sql) {
	const out = [];
	let quote = null;
	let inLineComment = false;
	let inBlockComment = false;
	for (let i = 0; i < sql.length; i += 1) {
		const ch = sql[i] ?? "";
		const next = sql[i + 1] ?? "";
		if (inLineComment) {
			if (ch === "\n") {
				inLineComment = false;
				out.push(ch);
			} else out.push(" ");
			continue;
		}
		if (inBlockComment) {
			if (ch === "*" && next === "/") {
				inBlockComment = false;
				out.push("  ");
				i += 1;
			} else out.push(ch === "\n" ? ch : " ");
			continue;
		}
		if (quote !== null) {
			if (ch === "\\" && quote !== "`") {
				out.push("  ");
				i += 1;
				continue;
			}
			if (ch === quote) {
				if (next === quote) {
					out.push("  ");
					i += 1;
					continue;
				}
				quote = null;
				out.push(" ");
				continue;
			}
			out.push(ch === "\n" ? ch : " ");
			continue;
		}
		if (ch === "-" && next === "-") {
			inLineComment = true;
			out.push("  ");
			i += 1;
			continue;
		}
		if (ch === "#") {
			inLineComment = true;
			out.push(" ");
			continue;
		}
		if (ch === "/" && next === "*") {
			inBlockComment = true;
			out.push("  ");
			i += 1;
			continue;
		}
		if (ch === "'" || ch === "\"" || ch === "`") {
			quote = ch;
			out.push(" ");
			continue;
		}
		out.push(ch);
	}
	const masked = out.join("");
	return {
		masked,
		terminated: /;\s*$/.test(masked)
	};
}
/**
* 校验一条 SQL 是否属于允许的只读查询。
* @param raw - 模型传入的原始 SQL。
* @param allowInto - 是否放行 `SELECT ... INTO OUTFILE/DUMPFILE` 与 `INTO @var`。
* @returns 校验结果；拒绝时 `reason` 说明原因。
*/
function validateReadOnly(raw, allowInto = false) {
	const sql = typeof raw === "string" ? raw.trim() : "";
	if (sql.length === 0) return {
		ok: false,
		reason: "SQL 为空。",
		sql
	};
	if (sql.length > 2e4) return {
		ok: false,
		reason: `SQL 过长（${sql.length} 字符，上限 20000）。`,
		sql
	};
	const { masked, terminated } = maskSql(sql);
	const body = terminated ? masked.slice(0, masked.lastIndexOf(";")) : masked;
	if (body.includes(";")) return {
		ok: false,
		reason: "只允许单条语句：检测到分号分隔的多语句，已拒绝。请拆成多次调用。",
		sql
	};
	const first = (body.trim().split(/\s+/)[0] ?? "").toLowerCase();
	if (first === "with") {
		const mutating = body.match(/\b(insert|replace|delete|update|merge)\s+(?:into\b|from\b|low_priority\b|delayed\b|ignore\b|`|\w)/i);
		if (mutating) return {
			ok: false,
			reason: `数据修改型 CTE（WITH ... ${(mutating[1] ?? "").toUpperCase()}）不在只读范围内，已拒绝。`,
			sql
		};
	} else if (!READONLY_KEYWORDS.has(first)) return {
		ok: false,
		reason: `仅允许只读查询（SELECT / DESCRIBE / DESC / SHOW / EXPLAIN / WITH），收到的首关键字是「${first || "(空)"}」。写操作请走人工 / 专用运维通道。`,
		sql
	};
	if (body.match(/\binto\b/i) && !allowInto) return {
		ok: false,
		reason: "SELECT ... INTO（OUTFILE / DUMPFILE / @变量）超出只读范围，已拒绝。确需导出请显式打开配置项 allowInto。",
		sql
	};
	const locking = body.match(/\bfor\s+(update|share)\b|\block\s+in\s+share\s+mode\b/i);
	if (locking) return {
		ok: false,
		reason: `只读查询不允许加锁读（${(locking[0] ?? "").trim().toUpperCase()}），已拒绝。`,
		sql
	};
	return {
		ok: true,
		sql
	};
}
//#endregion
//#region src/sql-write.ts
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
/** 允许作为写语句首关键字的关键字。 */
const WRITE_KEYWORDS = /* @__PURE__ */ new Set([
	"insert",
	"update",
	"delete",
	"replace",
	"create",
	"alter",
	"drop",
	"truncate",
	"rename"
]);
/**
* 无论账号权限如何都不该由本工具执行的语句。
*
* 这些是"服务器/权限/文件"级操作：开发环境通常也用不到，误触代价却很大。
*/
const BLOCKED = [
	{
		pattern: /\bdrop\s+(database|schema)\b/i,
		label: "DROP DATABASE/SCHEMA"
	},
	{
		pattern: /\b(create|alter|drop)\s+(user|role|server)\b/i,
		label: "USER/ROLE/SERVER 管理"
	},
	{
		pattern: /\bgrant\b|\brevoke\b/i,
		label: "GRANT/REVOKE"
	},
	{
		pattern: /\bset\s+(global|persist)\b/i,
		label: "SET GLOBAL/PERSIST"
	},
	{
		pattern: /\bload\s+data\b/i,
		label: "LOAD DATA"
	},
	{
		pattern: /\binto\s+(outfile|dumpfile)\b/i,
		label: "INTO OUTFILE/DUMPFILE"
	},
	{
		pattern: /\b(install|uninstall)\s+(plugin|component)\b/i,
		label: "插件安装/卸载"
	},
	{
		pattern: /\b(create|alter|drop)\s+(event|tablespace)\b/i,
		label: "EVENT/TABLESPACE 管理"
	},
	{
		pattern: /\bkill\b/i,
		label: "KILL"
	},
	{
		pattern: /\bshutdown\b/i,
		label: "SHUTDOWN"
	},
	{
		pattern: /\bflush\b/i,
		label: "FLUSH"
	},
	{
		pattern: /\breset\s+(master|slave|replica|binary|query\s+cache)\b/i,
		label: "RESET"
	}
];
/** 上限与只读工具保持一致，避免超长 SQL 打满日志/内存。 */
const MAX_SQL_LENGTH = 2e4;
/**
* 校验一条写 SQL。
*
* @param raw - 模型传入的原始 SQL。
* @param options - `allowUnsafe` 为 true 时放行无 `WHERE` 的 UPDATE/DELETE。
* @returns 校验结果；`destructive` 供审批层使用。
*/
function validateWrite(raw, options = {}) {
	const sql = typeof raw === "string" ? raw.trim() : "";
	const empty = {
		ok: false,
		reason: "SQL 为空。",
		sql,
		command: "",
		destructive: false
	};
	if (sql.length === 0) return empty;
	if (sql.length > MAX_SQL_LENGTH) return {
		ok: false,
		reason: `SQL 过长（${sql.length} 字符，上限 ${MAX_SQL_LENGTH}）。`,
		sql,
		command: "",
		destructive: false
	};
	const { masked, terminated } = maskSql(sql);
	const body = terminated ? masked.slice(0, masked.lastIndexOf(";")) : masked;
	if (body.includes(";")) return {
		ok: false,
		reason: "mysql_execute 只允许单条语句：检测到分号分隔的多语句，已拒绝。请拆成多次调用。",
		sql,
		command: "",
		destructive: false
	};
	const command = (body.trim().split(/\s+/)[0] ?? "").toLowerCase();
	if (!WRITE_KEYWORDS.has(command)) return {
		ok: false,
		reason: `mysql_execute 只允许写语句（${[...WRITE_KEYWORDS].join(" / ")}），收到的首关键字是「${command || "(空)"}」。查询请使用 mysql_query。`,
		sql,
		command,
		destructive: false
	};
	for (const blocked of BLOCKED) if (blocked.pattern.test(body)) return {
		ok: false,
		reason: `${blocked.label} 不在 mysql_execute 的允许范围内，已拒绝。`,
		sql,
		command,
		destructive: false
	};
	const noWhere = (command === "update" || command === "delete") && !/\bwhere\b/i.test(body);
	if (noWhere && options.allowUnsafe !== true) return {
		ok: false,
		reason: `无 WHERE 的 ${command.toUpperCase()} 默认拒绝。确需全表操作，请在连接设置里打开 allowUnsafe；即使打开也会走高危审批。`,
		sql,
		command,
		destructive: true
	};
	const alterDrop = command === "alter" && /\bdrop\s+(column|index|foreign\s+key|primary\s+key|partition)\b/i.test(body);
	return {
		ok: true,
		sql,
		command,
		destructive: command === "drop" || command === "truncate" || noWhere || alterDrop
	};
}
//#endregion
//#region src/index.ts
/** Loader 条目的显示名。 */
const name = "yxl-dsh-mysql-query";
/** 需要的服务；DSH 等它们就绪后才执行 apply。 */
const inject = ["tools"];
/**
* 解析校验开关的兜底值。
*
* `guardBypass` / `allowInto` 也可能是设置页给的活引用，所以先解一层。
* @param config - apply 收到的原始配置。
* @returns 生效的开关。
*/
function resolvePolicy(config) {
	return {
		allowInto: readBoolean(config, "allowInto", false),
		guardBypass: readBoolean(config, "guardBypass", true),
		allowWrite: readBoolean(config, "allowWrite", false)
	};
}
/**
* 读一个可能是活引用的布尔字段。
* @param config - 原始配置。
* @param key - 字段名。
* @param fallback - 缺省值。
* @returns 布尔值。
*/
function readBoolean(config, key, fallback) {
	const raw = config?.[key];
	if (typeof raw === "boolean") return raw;
	if (raw !== null && typeof raw === "object" && typeof raw.get === "function") {
		const value = raw.get();
		return typeof value === "boolean" ? value : fallback;
	}
	return fallback;
}
/** 结果里最多内联的字符数，超过就把 row 截断并标记，避免灌爆模型的上下文。 */
const MAX_CELL_CHARS = 2e3;
/**
* 递归把 BigInt / Date / Buffer 换成可 JSON 化的值。
* @param value - 任意查询结果值。
* @returns 可安全 JSON 化的等价结构。
*/
function jsonSafe(value) {
	if (value === null || value === void 0) return null;
	if (typeof value === "bigint") return value.toString();
	if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
	if (value instanceof Date) return value.toISOString();
	if (Buffer.isBuffer(value)) return `<Buffer ${value.length}B>`;
	if (Array.isArray(value)) return value.map((item) => jsonSafe(item));
	if (typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, jsonSafe(inner)]));
	return String(value);
}
/**
* 把单元格渲染成内联文本，超长截断。
* @param value - 单元格原始值。
* @returns 可直接内联的字符串。
*/
function cell(value) {
	if (value === null) return "NULL";
	if (value === void 0) return "";
	if (value instanceof Date) return value.toISOString();
	if (Buffer.isBuffer(value)) return `<Buffer ${value.length}B>`;
	if (typeof value === "bigint") return value.toString();
	if (typeof value === "object") {
		const json = JSON.stringify(jsonSafe(value));
		return json === void 0 ? String(value) : json;
	}
	const raw = String(value);
	return raw.length > MAX_CELL_CHARS ? `${raw.slice(0, MAX_CELL_CHARS)}…（已截断，共 ${raw.length} 字符）` : raw;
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
function readCell(row, column, index) {
	if (Array.isArray(row)) return row[index] ?? null;
	if (row !== null && typeof row === "object") {
		const value = row[column];
		return value === void 0 ? null : value;
	}
	return null;
}
/**
* 把结果集渲染成对齐的文本表（+ 小结果集附 JSON）。
* @param outcome - 查询结果。
* @param inlineJsonMaxRows - 附带 JSON 段的行数上限。
* @param connectionLabel - 连接标识，渲染在首行。
* @returns 面向模型的文本。
*/
function formatOutcome(outcome, inlineJsonMaxRows = 200, connectionLabel) {
	const { rows, truncated, durationMs } = outcome;
	const columns = outcome.columns.length > 0 ? outcome.columns : uniqueColumns(rows);
	const lines = [`${connectionLabel === void 0 ? "" : `连接：${connectionLabel}；`}共 ${rows.length} 行，耗时 ${durationMs}ms${truncated ? "（已按 maxRows 截断）" : ""}`];
	if (rows.length > 0 && columns.length > 0) {
		lines.push("", columns.join(" | "), columns.map((column) => "-".repeat(Math.max(1, column.length))).join("-+-"));
		for (const row of rows) lines.push(columns.map((column, index) => cell(readCell(row, column, index))).join(" | "));
	}
	if (rows.length > 0) {
		if (rows.length <= inlineJsonMaxRows) {
			const projected = rows.map((row) => Object.fromEntries(columns.map((column, index) => [column, jsonSafe(readCell(row, column, index))])));
			lines.push("", "JSON:", JSON.stringify(jsonSafe(projected)));
		} else lines.push("", `（${rows.length} 行超过 inlineJsonMaxRows=${inlineJsonMaxRows}，已省略 JSON 段；需要精确取值请用 WHERE / LIMIT 收窄结果集。）`);
	}
	return lines.join("\n");
}
/**
* 从对象行里收集列名，保持首次出现的顺序。
* @param rows - 数据行。
* @returns 列名列表；行不是对象时返回空数组。
*/
function uniqueColumns(rows) {
	const seen = /* @__PURE__ */ new Set();
	for (const row of rows) {
		if (row === null || typeof row !== "object" || Array.isArray(row)) continue;
		for (const key of Object.keys(row)) seen.add(key);
	}
	return [...seen];
}
/**
* 注册 `mysql_query` / `mysql_test_connection`，并挂上绕过拦截。
* @param ctx - 携带 `tools` 注册表的插件上下文。
* @param config - 部署配置（多数字段是设置页可改的活引用）。
*/
function apply(ctx, config) {
	/** 每次调用重新解析：设置页改 allowInto / guardBypass 也是即时生效的。 */
	const policyAt = () => resolvePolicy(config);
	const manager = new ConnectionManager();
	/** 每次调用都重新读配置：设置页保存后无需重启。 */
	const readBundle = () => {
		const bundle = resolveConnections(config);
		manager.prune(bundle.connections.map((connection) => connection.id));
		return bundle;
	};
	const connectionIds = () => readBundle().connections.map((connection) => connection.id).join(", ");
	ctx.tools.register(defineTool({
		name: "mysql_query",
		description: "执行 MySQL 只读查询。仅允许 SELECT / DESCRIBE / DESC / SHOW / EXPLAIN / WITH，每次调用只执行一条语句（分号分隔的多语句会被拒绝），需要多条请拆成多次调用。拒绝写型 CTE、SELECT INTO 与加锁读。返回行数、列名与 JSON 结果集。支持多连接：用 connection 参数选择连接 id（见 设置 → MySQL 查询），省略则用默认连接。写操作请使用 mysql_execute（若已在设置里启用）；本工具永远只读。【强约束】这是查询数据库的唯一入口，禁止用 pwsh / bash 调 mysql 客户端、mysqldump 或经 SSH / docker exec 查库，越界调用会被本插件拦截。",
		parameters: {
			sql: {
				type: "string",
				required: true,
				description: "单条 MySQL 只读 SQL（不要用分号拼接多条），例如 'DESCRIBE user'、'SELECT * FROM user LIMIT 10'"
			},
			connection: {
				type: "string",
				description: "连接 id；省略用默认连接。可用 id 以 设置 → MySQL 查询 里的列表为准。"
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					connection: {
						type: "string",
						required: true
					},
					rowCount: {
						type: "number",
						required: true
					},
					columns: {
						type: "array",
						items: { type: "string" },
						required: true
					},
					rows: {
						type: "array",
						items: {
							type: "object",
							additionalProperties: true
						},
						required: true
					},
					truncated: {
						type: "boolean",
						required: true
					},
					durationMs: {
						type: "number",
						required: true
					}
				}
			},
			render: (_args, value) => {
				const outcome = value;
				return [{
					type: "text",
					text: formatOutcome(outcome, inlineJsonRowsFor(config, outcome.connection), outcome.connection)
				}];
			}
		},
		async execute(args, exec) {
			const checked = validateReadOnly(args.sql, policyAt().allowInto);
			if (!checked.ok) throw new Error(checked.reason ?? "SQL 校验未通过。");
			const selected = pickConnection(readBundle(), args.connection);
			const outcome = await (await manager.acquire(selected)).query(checked.sql, exec.signal);
			const rows = jsonSafe(outcome.rows);
			return {
				connection: selected.id,
				rowCount: rows.length,
				columns: outcome.columns,
				rows,
				truncated: outcome.truncated,
				durationMs: outcome.durationMs
			};
		}
	}));
	ctx.tools.register(defineTool({
		name: "mysql_test_connection",
		description: "测试一条 MySQL 连接（含 SSH 隧道）是否可用：连上后执行 SELECT VERSION()，返回成功与否、耗时和错误原因。连接由 设置 → MySQL 查询 维护；省略 connection 则测默认连接。排查\"查询失败是网络/隧道还是 SQL\"时先用它。",
		parameters: { connection: {
			type: "string",
			description: "连接 id；省略测默认连接。"
		} },
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					ok: {
						type: "boolean",
						required: true
					},
					connection: {
						type: "string",
						required: true
					},
					latencyMs: {
						type: "number",
						required: true
					},
					version: { type: "string" },
					error: { type: "string" }
				}
			},
			render: (_args, value) => [{
				type: "text",
				text: value.ok ? `连接 ${value.connection} 正常（${value.latencyMs}ms，MySQL ${value.version ?? "版本未知"}）` : `连接 ${value.connection} 失败（${value.latencyMs}ms）：${value.error ?? "未知错误"}`
			}]
		},
		async execute(args) {
			const selected = pickConnection(readBundle(), args.connection);
			const startedAt = Date.now();
			try {
				const first = (await (await manager.acquire(selected)).query("SELECT VERSION() AS version")).rows[0];
				const version = first?.version === void 0 ? "" : String(first.version);
				return {
					ok: true,
					connection: selected.id,
					latencyMs: Date.now() - startedAt,
					version
				};
			} catch (error) {
				return {
					ok: false,
					connection: selected.id,
					latencyMs: Date.now() - startedAt,
					error: error instanceof Error ? error.message : String(error)
				};
			}
		}
	}));
	const registerWriteTool = () => ctx.tools.register(defineTool({
		name: "mysql_execute",
		description: "执行 MySQL 写操作（INSERT / UPDATE / DELETE / REPLACE / CREATE / ALTER / DROP / TRUNCATE / RENAME）。每次调用只执行一条语句（分号分隔的多语句会被拒绝），需要多条请拆成多次调用。【默认禁用】只有全局 allowWrite=true 且 connection 指定的连接 writable=true 时才可用；必须显式指定 connection，不允许落到默认连接。DROP / TRUNCATE / 无 WHERE 的 UPDATE/DELETE 会走 DSH 人工审批。⚠️ 本插件只做文本层校验，不是数据库权限边界；生产连接请使用只读账号，可写连接只建议用于开发库。",
		parameters: {
			sql: {
				type: "string",
				required: true,
				description: "单条写 SQL（不要多条语句）。例如 \"UPDATE t SET a=1 WHERE id=2\"。"
			},
			connection: {
				type: "string",
				required: true,
				description: "连接 id；必须是设置里标记为可写（writable）的连接。"
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					connection: {
						type: "string",
						required: true
					},
					command: {
						type: "string",
						required: true
					},
					affectedRows: {
						type: "number",
						required: true
					},
					changedRows: {
						type: "number",
						required: true
					},
					insertId: {
						type: "string",
						required: true
					},
					warnings: {
						type: "number",
						required: true
					},
					durationMs: {
						type: "number",
						required: true
					}
				}
			},
			render: (_args, value) => [{
				type: "text",
				text: `连接 ${value.connection} 执行 ${value.command}：影响 ${value.affectedRows} 行（变更 ${value.changedRows}），insertId=${value.insertId}，告警 ${value.warnings}，耗时 ${value.durationMs}ms`
			}]
		},
		async execute(args, exec) {
			const bundle = readBundle();
			if (!bundle.allowWrite) throw new Error("写操作未启用：请先在 设置 → MySQL 查询 打开全局 allowWrite。");
			const wanted = typeof args.connection === "string" ? args.connection.trim() : "";
			if (wanted.length === 0) throw new Error("mysql_execute 必须显式指定 connection，不能落到默认连接。");
			const selected = bundle.connections.find((connection) => connection.id === wanted);
			if (selected === void 0) {
				const available = bundle.connections.map((connection) => connection.id).join(", ");
				throw new Error(`未找到 MySQL 连接 "${wanted}"。可用连接：${available}`);
			}
			if (!selected.writable) throw new Error(`连接 "${wanted}" 未开启可写（writable=false），拒绝写操作。`);
			const checked = validateWrite(args.sql, { allowUnsafe: selected.allowUnsafe });
			if (!checked.ok) throw new Error(checked.reason ?? "写 SQL 校验未通过。");
			const outcome = await (await manager.acquire(selected)).execute(checked.sql, exec.signal);
			return {
				connection: selected.id,
				command: checked.command.toUpperCase(),
				...outcome
			};
		}
	}));
	/**
	* 只在全局 allowWrite=true 时注册写工具。
	*
	* 关着时让模型**看不到** mysql_execute，比“注册一个永远拒绝的工具”更不容易误导。
	* 设置页保存会触发 `loader/volatile-update`，这里跟着注册/注销；已存在的会话
	* 仍受 DSH 工具清单快照限制，需要新会话才能看到。
	*/
	let writeToolDisposer;
	const syncWriteTool = () => {
		let enabled = false;
		try {
			enabled = readBundle().allowWrite;
		} catch {
			enabled = false;
		}
		if (enabled && writeToolDisposer === void 0) writeToolDisposer = registerWriteTool();
		else if (!enabled && writeToolDisposer !== void 0) {
			const dispose = writeToolDisposer;
			writeToolDisposer = void 0;
			dispose();
		}
	};
	syncWriteTool();
	ctx.on("loader/volatile-update", syncWriteTool);
	ctx.effect(() => () => {
		if (writeToolDisposer !== void 0) {
			const dispose = writeToolDisposer;
			writeToolDisposer = void 0;
			dispose();
		}
	}, "yxl-dsh-mysql-query: write tool lifecycle");
	ctx.on("tools/pre-execute", async (exec, next) => {
		if (exec.name === "mysql_execute") {
			const args = exec.arguments;
			let bundle;
			try {
				bundle = readBundle();
			} catch (error) {
				return {
					kind: "deny",
					reason: `读取连接配置失败：${error instanceof Error ? error.message : String(error)}`
				};
			}
			if (!bundle.allowWrite) return {
				kind: "deny",
				reason: "写操作未启用：请先在 设置 → MySQL 查询 打开全局 allowWrite。"
			};
			const id = typeof args?.connection === "string" ? args.connection.trim() : "";
			if (id.length === 0) return {
				kind: "deny",
				reason: "mysql_execute 必须显式指定 connection，不能落到默认连接。"
			};
			const selected = bundle.connections.find((connection) => connection.id === id);
			if (selected === void 0) return {
				kind: "deny",
				reason: `未找到 MySQL 连接 "${id}"，拒绝写操作。`
			};
			if (!selected.writable) return {
				kind: "deny",
				reason: `连接 "${id}" 未开启可写（writable=false），拒绝写操作。`
			};
			const checked = validateWrite(typeof args?.sql === "string" ? args.sql : "", { allowUnsafe: selected.allowUnsafe });
			if (!checked.ok) return {
				kind: "deny",
				reason: checked.reason ?? "写 SQL 校验未通过。"
			};
			if (checked.destructive) return {
				kind: "ask",
				reason: `mysql_execute: ${checked.command.toUpperCase()} on ${selected.id}`,
				displayReason: {
					en: `Run a potentially destructive ${checked.command.toUpperCase()} on MySQL connection "${selected.id}". Continue?`,
					zh: `将在 MySQL 连接「${selected.id}」上执行高危语句（${checked.command.toUpperCase()}）。确认继续？`
				}
			};
			return next();
		}
		if (!policyAt().guardBypass) return next();
		if (!SHELL_TOOLS.has(exec.name)) return next();
		const args = exec.arguments;
		const reason = detectBypass(args?.command);
		return reason === void 0 ? next() : {
			kind: "deny",
			reason
		};
	});
	ctx.effect(() => {
		const current = policyAt();
		const writable = current.allowWrite ? readBundle().connections.filter((connection) => connection.writable).map((connection) => connection.id).join(",") || "none" : "off";
		console.log(`[yxl-dsh-mysql-query] loaded (${connectionIds()}; 设置页可增删连接，SSH 隧道按连接启用； guard: ${current.guardBypass ? "on" : "off"}, write: ${current.allowWrite ? `on [${writable}]` : "off"})`);
		return () => {
			manager.close().catch((error) => {
				console.warn("[yxl-dsh-mysql-query] 关闭连接失败：", error);
			});
		};
	}, "yxl-dsh-mysql-query: connection lifecycle");
}
/**
* 取某条连接配置的 `inlineJsonMaxRows`，供渲染层决定是否附 JSON 段。
* @param config - 插件配置。
* @param connectionId - 结果里带的连接 id。
* @returns 该连接生效的行数上限。
*/
function inlineJsonRowsFor(config, connectionId) {
	return resolveConnections(config).connections.find((connection) => connection.id === connectionId)?.inlineJsonMaxRows ?? 200;
}
//#endregion
export { Config, ConnectionManager, SHELL_TOOLS, apply, buildPoolOptions, createConnectionRunner, detectBypass, formatOutcome, inject, maskSql, name, openSshTunnel, pickConnection, readLive, resolveConnections, resolvePolicy, stripQuoted, validateReadOnly, validateWrite };

//# sourceMappingURL=index.js.map