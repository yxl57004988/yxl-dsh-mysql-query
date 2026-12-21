window.__ModuleLoader__.load({
	id: "yxl-dsh-mysql-query",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		const React = require("react");
		const h = React.createElement;

		/**
		 * 设置页（浏览器半边）：在 设置 → MySQL 查询 里管理多条连接与 SSH 隧道。
		 *
		 * 数据面不经过自定义 RPC：DSH 的 `ctx.configForms` 已经把 host 侧 entry
		 * config 的 volatile 字段投影成可读写表单，写回就是 profile 的
		 * cordis.patch.yml。host 半边每次查询都重新读这份配置，所以保存后立即生效。
		 *
		 * 命名空间 = Ready Loader 条目的 id。用 patch 注入时可能是 `yxl-dsh-mysql-query`，
		 * 由 bundle 装载时也可能是 `include:yxl-dsh-mysql-query`，因此不硬编码：先按候选
		 * 名找，再按 schema 特征（connections + defaultConnection）兜底。
		 */

		/** 本页的字典命名空间。 */
		const NS = "settings.yxlMysqlQuery";

		const zh = {
			title: "MySQL 查询",
			description: "管理多条 MySQL 连接与 SSH 隧道。保存后立即生效，无需重启。",
			add: "新增连接",
			remove: "删除",
			makeDefault: "设为默认",
			defaultBadge: "默认",
			sshBadge: "SSH",
			save: "保存",
			discard: "放弃修改",
			saving: "保存中…",
			saved: "已保存，下一次查询即生效。",
			dirty: "有未保存的修改",
			loading: "正在读取设置…",
			missing: "没有找到 yxl-dsh-mysql-query 的配置条目：请确认插件已加载。",
			noConnections: "还没有连接。点「新增连接」创建第一条。",
			migrated: "已从旧版单连接配置生成草稿，核对后保存即可。",
			connection: "连接",
			name: "名称",
			id: "连接 ID",
			idHint: "模型调用 mysql_query 时用这个值选择连接，必须唯一。",
			host: "主机",
			port: "端口",
			user: "用户名",
			password: "密码",
			passwordHint: "留空表示无密码；也可以改用右侧的环境变量名。",
			passwordEnv: "密码环境变量",
			database: "数据库",
			databaseHint: "留空则用连接本身的默认库。",
			advanced: "高级",
			maxRows: "最大行数",
			inlineJsonMaxRows: "JSON 段行数上限",
			queryTimeoutMs: "查询超时（毫秒）",
			connectionLimit: "连接池大小",
			poolIdleTimeoutMs: "空闲回收（毫秒）",
			inheritHint: "0 = 继承全局默认",
			ssh: "SSH 隧道",
			sshEnable: "经 SSH 跳板机连接",
			sshHost: "跳板机",
			sshPort: "SSH 端口",
			sshUser: "SSH 用户",
			sshPassword: "SSH 密码",
			sshKey: "私钥路径",
			sshKeyHint: "支持 ~；填了私钥就忽略密码。",
			sshPassphrase: "私钥口令",
			sshRemoteHost: "目标主机",
			sshRemotePort: "目标端口",
			sshRemoteHint: "留空则用上面的 MySQL 主机/端口（从跳板机看过去）。",
			sshTimeout: "握手超时（毫秒）",
			sshKeepalive: "心跳间隔（毫秒）",
			allowWrite: "允许写操作（危险）",
			allowWriteHint: "总闸：关闭时 mysql_execute 完全不可用；打开后仍要求连接自身「可写」。",
			writable: "允许写操作（危险）",
			writableHint: "只建议开发库打开；生产连接请保持关闭。",
			allowUnsafe: "允许无 WHERE 的 UPDATE/DELETE",
			allowUnsafeHint: "放开后仍会走 DSH 高危审批。",
			writeBadge: "可写",
			writeWarning: "⚠️ 本插件只做文本层校验，不是权限边界；生产库请使用只读账号。",
			resource: "查询资源",
			saveFailed: "保存失败：{message}",
			loadFailed: "读取设置失败：{message}",
			required: "{field}不能为空",
			invalidPort: "{field}必须是 1–65535 的整数",
			duplicateId: "连接 ID 重复：{id}",
			sshNeedsCredential: "连接 {id} 启用了 SSH，但既没有密码也没有私钥路径",
			sshNeedsHost: "连接 {id} 启用了 SSH，但没有填跳板机地址或用户",
			unavailable: "设置当前不可写（可能被更高层配置覆盖）。",
			confirmRemove: "确定删除连接 {id}？",
			emptyDefault: "默认连接",
			sourceNote: "配置保存在 profile 的 cordis.patch.yml；密码为明文，建议改用环境变量。",
		};

		const en = {
			title: "MySQL query",
			description: "Manage multiple MySQL connections and SSH tunnels. Changes apply immediately.",
			add: "Add connection",
			remove: "Remove",
			makeDefault: "Set default",
			defaultBadge: "Default",
			sshBadge: "SSH",
			save: "Save",
			discard: "Discard",
			saving: "Saving…",
			saved: "Saved. The next query uses the new settings.",
			dirty: "Unsaved changes",
			loading: "Loading settings…",
			missing: "No yxl-dsh-mysql-query configuration entry found. Check that the plugin is loaded.",
			noConnections: "No connections yet. Use “Add connection” to create one.",
			migrated: "A draft was created from the legacy single-connection settings. Review and save.",
			connection: "Connection",
			name: "Name",
			id: "Connection ID",
			idHint: "The model uses this value to choose a connection. Must be unique.",
			host: "Host",
			port: "Port",
			user: "User",
			password: "Password",
			passwordHint: "Leave empty for no password, or use the environment variable.",
			passwordEnv: "Password env var",
			database: "Database",
			databaseHint: "Empty uses the connection’s default database.",
			advanced: "Advanced",
			maxRows: "Max rows",
			inlineJsonMaxRows: "JSON rows limit",
			queryTimeoutMs: "Query timeout (ms)",
			connectionLimit: "Pool size",
			poolIdleTimeoutMs: "Idle timeout (ms)",
			inheritHint: "0 = inherit the global default",
			ssh: "SSH tunnel",
			sshEnable: "Connect through an SSH jump host",
			sshHost: "Jump host",
			sshPort: "SSH port",
			sshUser: "SSH user",
			sshPassword: "SSH password",
			sshKey: "Private key path",
			sshKeyHint: "Supports ~. A key path takes precedence over the password.",
			sshPassphrase: "Key passphrase",
			sshRemoteHost: "Target host",
			sshRemotePort: "Target port",
			sshRemoteHint: "Empty uses the MySQL host/port above, as seen from the jump host.",
			sshTimeout: "Handshake timeout (ms)",
			sshKeepalive: "Keepalive (ms)",
			allowWrite: "Enable write operations (dangerous)",
			allowWriteHint: "Master switch: mysql_execute is unavailable while off. When on, each connection still needs its own writable flag.",
			writable: "Allow write operations (dangerous)",
			writableHint: "Only enable for development databases; keep production connections off.",
			allowUnsafe: "Allow UPDATE/DELETE without WHERE",
			allowUnsafeHint: "Still goes through DSH destructive-statement approval.",
			writeBadge: "Writable",
			writeWarning: "⚠️ This plugin only validates SQL text; it is not a permission boundary. Use a read-only account for production.",
			resource: "Query resources",
			saveFailed: "Save failed: {message}",
			loadFailed: "Cannot read settings: {message}",
			required: "{field} is required",
			invalidPort: "{field} must be an integer between 1 and 65535",
			duplicateId: "Duplicate connection ID: {id}",
			sshNeedsCredential: "Connection {id} enables SSH but has neither a password nor a private key",
			sshNeedsHost: "Connection {id} enables SSH but has no jump host or user",
			unavailable: "Settings are read-only right now (a higher configuration layer may override them).",
			confirmRemove: "Remove connection {id}?",
			emptyDefault: "Default connection",
			sourceNote: "Stored in the profile’s cordis.patch.yml. Passwords are plain text; prefer environment variables.",
		};

		/** Host 侧入口 id 的两种可能写法；找不到时再按 schema 特征兜底。 */
		const NS_CANDIDATES = ["yxl-dsh-mysql-query", "include:yxl-dsh-mysql-query"];

		/**
		 * 极简快照 store：满足 hook 渲染需要的 getSnapshot/subscribe 契约。
		 * @param initial - 初始快照。
		 * @returns 可读、可订阅、可写的 store。
		 */
		function createStore(initial) {
			let snapshot = initial;
			const listeners = new Set();
			return {
				getSnapshot: () => snapshot,
				subscribe: (listener) => {
					listeners.add(listener);
					return () => {
						listeners.delete(listener);
					};
				},
				set(next) {
					snapshot = next;
					for (const listener of [...listeners]) listener();
				},
			};
		}

		/**
		 * 在 schema JSON 里找 `connections` + `defaultConnection` 两个键。
		 * @param node - 反序列化后的 schemastery 节点。
		 * @returns 是否命中。
		 */
		function looksLikeMysqlConfig(node) {
			if (node === null || typeof node !== "object") return false;
			const dict = node.dict;
			if (dict !== null && typeof dict === "object" && dict.connections !== undefined && dict.defaultConnection !== undefined) {
				return true;
			}
			for (const child of Object.values(node)) {
				if (looksLikeMysqlConfig(child)) return true;
			}
			return false;
		}

		/**
		 * 从 describe 视图里认出本插件的命名空间。
		 * @param namespaces - Host 报告的命名空间视图。
		 * @returns 命名空间 id；找不到返回 undefined。
		 */
		function findNamespace(namespaces) {
			for (const candidate of NS_CANDIDATES) {
				const hit = namespaces.find((row) => row.ns === candidate);
				if (hit !== undefined) return hit.ns;
			}
			for (const row of namespaces) {
				if (looksLikeMysqlConfig(row.schema)) return row.ns;
			}
			return undefined;
		}

		/** 一条空连接的草稿（字段集合与 host 侧 schema 对齐）。 */
		function blankConnection(id) {
			return {
				id,
				name: "",
				host: "127.0.0.1",
				port: 3306,
				user: "root",
				password: "",
				passwordEnv: "",
				database: "",
				ssh: {
					enabled: false,
					host: "",
					port: 22,
					user: "",
					password: "",
					privateKeyPath: "",
					passphrase: "",
					remoteHost: "",
					remotePort: 0,
					readyTimeoutMs: 15000,
					keepaliveIntervalMs: 15000,
				},
				writable: false,
				allowUnsafe: false,
				maxRows: 0,
				inlineJsonMaxRows: 0,
				queryTimeoutMs: 0,
				connectionLimit: 0,
				poolIdleTimeoutMs: 0,
			};
		}

		/**
		 * 把 Host 给的值补成完整草稿对象（schema 默认值 + 缺失字段）。
		 * @param value - 快照里的连接。
		 * @param index - 下标。
		 * @returns 完整连接草稿。
		 */
		function normalizeDraft(value, index) {
			const base = blankConnection(`connection-${index + 1}`);
			const row = value !== null && typeof value === "object" ? value : {};
			const ssh = row.ssh !== null && typeof row.ssh === "object" ? row.ssh : {};
			return {
				...base,
				...row,
				id: typeof row.id === "string" && row.id.length > 0 ? row.id : base.id,
				port: Number(row.port) > 0 ? Number(row.port) : base.port,
				writable: row.writable === true,
				allowUnsafe: row.allowUnsafe === true,
				ssh: {
					...base.ssh,
					...ssh,
					port: Number(ssh.port) > 0 ? Number(ssh.port) : base.ssh.port,
					readyTimeoutMs: Number(ssh.readyTimeoutMs) > 0 ? Number(ssh.readyTimeoutMs) : base.ssh.readyTimeoutMs,
					keepaliveIntervalMs: Number(ssh.keepaliveIntervalMs) > 0 ? Number(ssh.keepaliveIntervalMs) : base.ssh.keepaliveIntervalMs,
				},
			};
		}

		/**
		 * 由快照生成草稿：`connections` 为空时从旧版单连接字段迁移一条。
		 * @param value - 快照里的配置值。
		 * @returns `{ connections, defaultId, allowWrite, migrated }`。
		 */
		function draftFromValue(value) {
			const source = value !== null && typeof value === "object" ? value : {};
			const list = Array.isArray(source.connections) ? source.connections : [];
			const allowWrite = source.allowWrite === true;
			if (list.length > 0) {
				const connections = list.map(normalizeDraft);
				const wanted = typeof source.defaultConnection === "string" ? source.defaultConnection : "";
				const defaultId = connections.some((row) => row.id === wanted) ? wanted : connections[0].id;
				return { connections, defaultId, allowWrite, migrated: false };
			}
			const legacy = normalizeDraft({
				id: "default",
				name: "默认连接",
				host: source.host,
				port: source.port,
				user: source.user,
				password: source.password,
				database: source.database,
				ssh: source.ssh,
			}, 0);
			return { connections: [legacy], defaultId: legacy.id, allowWrite, migrated: true };
		}

		/**
		 * 校验草稿。
		 * @param connections - 草稿连接数组。
		 * @param t - 字典。
		 * @returns 错误文案列表；空数组表示通过。
		 */
		function validateDraft(connections, t) {
			const errors = [];
			const seen = new Set();
			const portOk = (value) => Number.isInteger(value) && value >= 1 && value <= 65535;
			for (const row of connections) {
				const id = String(row.id ?? "").trim();
				if (id.length === 0) errors.push(t("required", { field: t("id") }));
				else if (seen.has(id)) errors.push(t("duplicateId", { id }));
				else seen.add(id);
				if (String(row.host ?? "").trim().length === 0) errors.push(t("required", { field: `${id || t("connection")} ${t("host")}` }));
				if (String(row.user ?? "").trim().length === 0) errors.push(t("required", { field: `${id || t("connection")} ${t("user")}` }));
				if (!portOk(Number(row.port))) errors.push(t("invalidPort", { field: `${id || t("connection")} ${t("port")}` }));
				if (row.ssh && row.ssh.enabled) {
					if (String(row.ssh.host ?? "").trim().length === 0 || String(row.ssh.user ?? "").trim().length === 0) {
						errors.push(t("sshNeedsHost", { id }));
					}
					if (String(row.ssh.password ?? "").length === 0 && String(row.ssh.privateKeyPath ?? "").trim().length === 0) {
						errors.push(t("sshNeedsCredential", { id }));
					}
					if (row.ssh.port !== 0 && !portOk(Number(row.ssh.port))) errors.push(t("invalidPort", { field: `${id} SSH ${t("port")}` }));
				}
			}
			return errors;
		}

		/**
		 * 只保留 schema 认识的字段，并把数字字段收成 number。
		 * @param row - 草稿连接。
		 * @returns 可写回配置的对象。
		 */
		function toConfigConnection(row) {
			const ssh = row.ssh ?? {};
			const num = (value) => {
				const parsed = Number(value);
				return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
			};
			return {
				id: String(row.id ?? "").trim(),
				name: String(row.name ?? "").trim(),
				host: String(row.host ?? "").trim(),
				port: num(row.port),
				user: String(row.user ?? "").trim(),
				password: String(row.password ?? ""),
				passwordEnv: String(row.passwordEnv ?? "").trim(),
				database: String(row.database ?? "").trim(),
				ssh: {
					enabled: ssh.enabled === true,
					host: String(ssh.host ?? "").trim(),
					port: num(ssh.port),
					user: String(ssh.user ?? "").trim(),
					password: String(ssh.password ?? ""),
					privateKeyPath: String(ssh.privateKeyPath ?? "").trim(),
					passphrase: String(ssh.passphrase ?? ""),
					remoteHost: String(ssh.remoteHost ?? "").trim(),
					remotePort: num(ssh.remotePort),
					readyTimeoutMs: num(ssh.readyTimeoutMs),
					keepaliveIntervalMs: num(ssh.keepaliveIntervalMs),
				},
				writable: row.writable === true,
				allowUnsafe: row.allowUnsafe === true,
				maxRows: num(row.maxRows),
				inlineJsonMaxRows: num(row.inlineJsonMaxRows),
				queryTimeoutMs: num(row.queryTimeoutMs),
				connectionLimit: num(row.connectionLimit),
				poolIdleTimeoutMs: num(row.poolIdleTimeoutMs),
			};
		}

		/** 把连接草稿里改动的字段对齐到 Host 的 schema。 */
		class PageController {
			/**
			 * @param ctx - 浏览器插件上下文（需要 slots / locale / configForms）。
			 */
			constructor(ctx) {
				this.ctx = ctx;
				this.describe = ctx.configForms.describe();
				this.form = undefined;
				this.namespace = undefined;
				this.offForm = undefined;
				this.error = undefined;
				this.store = createStore({
					status: "loading",
					value: undefined,
					revision: undefined,
					writable: false,
					namespace: undefined,
					error: undefined,
				});
				this.offDescribe = this.describe.subscribe(() => this.sync());
				this.sync();
				this.describe.ensure().catch((error) => {
					this.error = error instanceof Error ? error.message : String(error);
					this.publish();
				});
			}

			/** 重新对齐 describe 视图与表单订阅。 */
			sync() {
				const snapshot = this.describe.getSnapshot();
				const view = snapshot.view;
				const namespaces = view === undefined ? [] : view.namespaces;
				const next = view === undefined ? undefined : findNamespace(namespaces);
				if (next !== this.namespace) {
					if (this.offForm !== undefined) {
						this.offForm();
						this.offForm = undefined;
					}
					this.namespace = next;
					this.form = next === undefined ? undefined : this.ctx.configForms.get(next);
					if (this.form !== undefined) {
						this.offForm = this.form.subscribe(() => this.publish());
					}
				}
				this.publish();
			}

			/** 把当前状态写进 store。 */
			publish() {
				const describe = this.describe.getSnapshot();
				const form = this.form === undefined ? undefined : this.form.getSnapshot();
				let status;
				if (this.namespace === undefined) {
					status = describe.status === "ready" ? "missing" : describe.status;
				} else if (form === undefined) {
					status = "loading";
				} else {
					status = form.status;
				}
				this.store.set({
					status,
					value: form === undefined ? undefined : form.value,
					revision: form === undefined ? undefined : form.revision,
					writable: form === undefined ? false : form.writable === true,
					namespace: this.namespace,
					error: describe.error ?? this.error ?? undefined,
				});
			}

			/**
			 * 保存整份连接列表。
			 * @param connections - 已规范化的连接数组。
			 * @param defaultConnection - 默认连接 id。
			 * @returns 保存完成后的 Promise。
			 */
			async save(connections, defaultConnection, allowWrite) {
				if (this.form === undefined) throw new Error("配置表单尚未就绪。");
				const snapshot = this.form.getSnapshot();
				const accepted = await this.form.mutate([
					{ op: "set", path: ["connections"], value: connections },
					{ op: "set", path: ["defaultConnection"], value: defaultConnection },
					{ op: "set", path: ["allowWrite"], value: allowWrite === true },
				], snapshot.revision);
				if (accepted === false) throw new Error("Host 拒绝了这次写入（可能是配置被更高层覆盖或版本冲突）。");
			}

			/** 释放订阅。 */
			dispose() {
				if (this.offDescribe !== undefined) this.offDescribe();
				if (this.offForm !== undefined) this.offForm();
			}

			/**
			 * 传给页面组件的注入面。
			 * @returns hooks + 动作。
			 */
			inject() {
				return {
					hooks: { mysqlQuerySettings: this.store },
					save: (connections, defaultConnection, allowWrite) => this.save(connections, defaultConnection, allowWrite),
				};
			}
		}

		/** 小组件：带标签的输入行。 */
		function Field(props) {
			return h("label", { className: "mq-field" }, h("span", { className: "mq-label" }, props.label), props.children);
		}

		/**
		 * 文本输入。
		 * @param props - value/onChange/placeholder 等标准属性。
		 * @returns input 元素。
		 */
		function TextInput(props) {
			const { onChange, ...rest } = props;
			return h("input", {
				...rest,
				className: "mq-input",
				onChange: (event) => onChange(event.target.value),
			});
		}

		/**
		 * 数字输入：空串写成 0（= 继承全局）。
		 * @param props - value/onChange 等标准属性。
		 * @returns number input 元素。
		 */
		function NumberInput(props) {
			const { onChange, value, ...rest } = props;
			return h("input", {
				...rest,
				className: "mq-input",
				type: "number",
				value: value === 0 || value === undefined || value === null ? "" : String(value),
				placeholder: "0",
				onChange: (event) => {
					const raw = event.target.value;
					onChange(raw === "" ? 0 : Number(raw));
				},
			});
		}

		/** 开关。 */
		function Checkbox(props) {
			return h("label", { className: "mq-check" }, h("input", {
				type: "checkbox",
				checked: props.checked === true,
				onChange: (event) => props.onChange(event.target.checked),
			}), h("span", null, props.children));
		}

		/** 连接卡片。 */
		function ConnectionCard(props) {
			const { row, index, t, defaultId, setDefaultId, update, remove } = props;
			const ssh = row.ssh;
			const patchSsh = (patch) => update(index, { ssh: { ...ssh, ...patch } });
			return h("section", { className: "mq-card" },
				h("header", { className: "mq-card-head" },
					h("div", { className: "mq-card-title" },
						h("span", { className: "mq-index" }, `#${index + 1}`),
						h("span", { className: "mq-title-text" }, row.name || row.id || t("connection")),
						row.id === defaultId ? h("span", { className: "mq-tag mq-tag-default" }, t("defaultBadge")) : null,
						ssh.enabled ? h("span", { className: "mq-tag" }, t("sshBadge")) : null,
						row.writable ? h("span", { className: "mq-tag mq-tag-danger" }, t("writeBadge")) : null,
					),
					h("div", { className: "mq-card-actions" },
						row.id === defaultId
							? null
							: h("button", { type: "button", className: "mq-btn mq-btn-ghost", onClick: () => setDefaultId(row.id) }, t("makeDefault")),
						h("button", { type: "button", className: "mq-btn mq-btn-danger", onClick: () => remove(index) }, t("remove")),
					),
				),
				h("div", { className: "mq-grid" },
					h(Field, { label: t("name") }, h(TextInput, {
						value: row.name,
						placeholder: t("name"),
						onChange: (value) => update(index, { name: value }),
					})),
					h(Field, { label: t("id") }, h(TextInput, {
						value: row.id,
						placeholder: "prod",
						onChange: (value) => update(index, { id: value }),
					})),
					h(Field, { label: t("host") }, h(TextInput, {
						value: row.host,
						placeholder: "127.0.0.1",
						onChange: (value) => update(index, { host: value }),
					})),
					h(Field, { label: t("port") }, h(NumberInput, {
						value: row.port,
						onChange: (value) => update(index, { port: value }),
					})),
					h(Field, { label: t("user") }, h(TextInput, {
						value: row.user,
						placeholder: "root",
						onChange: (value) => update(index, { user: value }),
					})),
					h(Field, { label: t("password") }, h(TextInput, {
						value: row.password,
						type: "password",
						placeholder: t("passwordHint"),
						onChange: (value) => update(index, { password: value }),
					})),
					h(Field, { label: t("passwordEnv") }, h(TextInput, {
						value: row.passwordEnv,
						placeholder: "MYSQL_PASSWORD",
						onChange: (value) => update(index, { passwordEnv: value }),
					})),
					h(Field, { label: t("database") }, h(TextInput, {
						value: row.database,
						placeholder: t("databaseHint"),
						onChange: (value) => update(index, { database: value }),
					})),
				),
				h("p", { className: "mq-hint" }, t("idHint")),
				h("details", { className: "mq-details" },
					h("summary", null, t("advanced")),
					h("div", { className: "mq-grid mq-grid-advanced" },
						h(Field, { label: t("maxRows") }, h(NumberInput, {
							value: row.maxRows,
							onChange: (value) => update(index, { maxRows: value }),
						})),
						h(Field, { label: t("inlineJsonMaxRows") }, h(NumberInput, {
							value: row.inlineJsonMaxRows,
							onChange: (value) => update(index, { inlineJsonMaxRows: value }),
						})),
						h(Field, { label: t("queryTimeoutMs") }, h(NumberInput, {
							value: row.queryTimeoutMs,
							onChange: (value) => update(index, { queryTimeoutMs: value }),
						})),
						h(Field, { label: t("connectionLimit") }, h(NumberInput, {
							value: row.connectionLimit,
							onChange: (value) => update(index, { connectionLimit: value }),
						})),
						h(Field, { label: t("poolIdleTimeoutMs") }, h(NumberInput, {
							value: row.poolIdleTimeoutMs,
							onChange: (value) => update(index, { poolIdleTimeoutMs: value }),
						})),
					),
					h("p", { className: "mq-hint" }, t("inheritHint")),
				),
				h("div", { className: "mq-ssh" },
					h("div", { className: "mq-ssh-head" },
						h(Checkbox, { checked: ssh.enabled, onChange: (checked) => patchSsh({ enabled: checked }) }, t("sshEnable")),
					),
					ssh.enabled
						? h("div", { className: "mq-grid" },
							h(Field, { label: t("sshHost") }, h(TextInput, {
								value: ssh.host,
								placeholder: "db.example.com",
								onChange: (value) => patchSsh({ host: value }),
							})),
							h(Field, { label: t("sshPort") }, h(NumberInput, {
								value: ssh.port,
								onChange: (value) => patchSsh({ port: value }),
							})),
							h(Field, { label: t("sshUser") }, h(TextInput, {
								value: ssh.user,
								placeholder: "root",
								onChange: (value) => patchSsh({ user: value }),
							})),
							h(Field, { label: t("sshPassword") }, h(TextInput, {
								value: ssh.password,
								type: "password",
								onChange: (value) => patchSsh({ password: value }),
							})),
							h(Field, { label: t("sshKey") }, h(TextInput, {
								value: ssh.privateKeyPath,
								placeholder: "~/.ssh/id_ed25519",
								onChange: (value) => patchSsh({ privateKeyPath: value }),
							})),
							h(Field, { label: t("sshPassphrase") }, h(TextInput, {
								value: ssh.passphrase,
								type: "password",
								onChange: (value) => patchSsh({ passphrase: value }),
							})),
							h(Field, { label: t("sshRemoteHost") }, h(TextInput, {
								value: ssh.remoteHost,
								placeholder: t("sshRemoteHint"),
								onChange: (value) => patchSsh({ remoteHost: value }),
							})),
							h(Field, { label: t("sshRemotePort") }, h(NumberInput, {
								value: ssh.remotePort,
								onChange: (value) => patchSsh({ remotePort: value }),
							})),
							h(Field, { label: t("sshTimeout") }, h(NumberInput, {
								value: ssh.readyTimeoutMs,
								onChange: (value) => patchSsh({ readyTimeoutMs: value }),
							})),
							h(Field, { label: t("sshKeepalive") }, h(NumberInput, {
								value: ssh.keepaliveIntervalMs,
								onChange: (value) => patchSsh({ keepaliveIntervalMs: value }),
							})),
						)
						: null,
					ssh.enabled ? h("p", { className: "mq-hint" }, t("sshKeyHint"), " ", t("sshRemoteHint")) : null,
				),
				h("div", { className: "mq-write" },
					h("div", { className: "mq-write-head" },
						h(Checkbox, {
							checked: row.writable,
							onChange: (checked) => update(index, { writable: checked }),
						}, t("writable")),
						row.writable ? h("span", { className: "mq-tag mq-tag-danger" }, t("writeBadge")) : null,
					),
					h("p", { className: "mq-hint" }, t("writableHint")),
					row.writable
						? h("div", { className: "mq-write-unsafe" },
							h(Checkbox, {
								checked: row.allowUnsafe,
								onChange: (checked) => update(index, { allowUnsafe: checked }),
							}, t("allowUnsafe")),
							h("p", { className: "mq-hint" }, t("allowUnsafeHint")),
						)
						: null,
				),
			);
		}

		/**
		 * 设置页主体。
		 * @param props - 注入面 + slot owner props。
		 * @returns 页面。
		 */
		function MySQLSettingsPage(props) {
			const t = typeof props.t === "function" ? props.t : (key) => key;
			const state = props.useMysqlQuerySettings((snapshot) => snapshot);
			const [draft, setDraft] = React.useState(null);
			const [defaultId, setDefaultId] = React.useState("");
			const [allowWrite, setAllowWrite] = React.useState(false);
			const [migrated, setMigrated] = React.useState(false);
			const [baseline, setBaseline] = React.useState("");
			const [notice, setNotice] = React.useState(null);
			const [saving, setSaving] = React.useState(false);
			const seeded = React.useRef(undefined);

			React.useEffect(() => {
				if (state.status !== "ready" || state.value === undefined) return;
				const stamp = `${state.revision ?? ""}:${state.namespace ?? ""}`;
				if (seeded.current === stamp) return;
				seeded.current = stamp;
				const seededDraft = draftFromValue(state.value);
				setDraft(seededDraft.connections);
				setDefaultId(seededDraft.defaultId);
				setAllowWrite(seededDraft.allowWrite);
				setMigrated(seededDraft.migrated);
				setBaseline(JSON.stringify({ connections: seededDraft.connections, allowWrite: seededDraft.allowWrite }));
				setNotice(null);
			}, [state.status, state.revision, state.namespace]);

			if (state.status === "loading") {
				return h("div", { className: "mq-page" }, h("h2", { className: "mq-title" }, t("title")), h("p", { className: "mq-hint" }, t("loading")));
			}
			if (state.status === "missing" || state.status === "unavailable") {
				const message = state.status === "missing" ? t("missing") : t("unavailable");
				return h("div", { className: "mq-page" }, h("h2", { className: "mq-title" }, t("title")), h("p", { className: "mq-hint" }, message), state.error ? h("p", { className: "mq-error" }, state.error) : null);
			}
			if (Array.isArray(draft) === false) {
				return h("div", { className: "mq-page" }, h("h2", { className: "mq-title" }, t("title")), h("p", { className: "mq-hint" }, t("loading")));
			}

			const dirty = JSON.stringify({ connections: draft, allowWrite }) !== baseline;
			const readonly = state.writable !== true;
			const update = (index, patch) => {
				setDraft((prev) => prev.map((row, at) => (at === index ? { ...row, ...patch } : row)));
				// 改的正好是默认连接的 id 时，默认选择要跟着走，否则保存会落到第一条。
				if (patch.id !== undefined && draft[index] !== undefined && defaultId === draft[index].id) {
					setDefaultId(patch.id);
				}
			};
			const remove = (index) => {
				const target = draft[index];
				if (target === undefined) return;
				if (typeof window !== "undefined" && window.confirm !== undefined) {
					if (!window.confirm(t("confirmRemove", { id: target.id || `#${index + 1}` }))) return;
				}
				const next = draft.filter((_row, at) => at !== index);
				setDraft(next);
				if (defaultId === target.id) setDefaultId(next[0] === undefined ? "" : next[0].id);
			};
			const add = () => {
				let index = draft.length + 1;
				while (draft.some((row) => row.id === `connection-${index}`)) index += 1;
				const created = blankConnection(`connection-${index}`);
				setDraft([...draft, created]);
				if (defaultId.length === 0) setDefaultId(created.id);
			};
			const setDefault = (id) => setDefaultId(id);
			const discard = () => {
				const next = draftFromValue(state.value);
				setDraft(next.connections);
				setDefaultId(next.defaultId);
				setAllowWrite(next.allowWrite);
				setBaseline(JSON.stringify({ connections: next.connections, allowWrite: next.allowWrite }));
				setNotice(null);
				seeded.current = `${state.revision ?? ""}:${state.namespace ?? ""}`;
			};
			const save = async () => {
				const errors = validateDraft(draft, t);
				if (errors.length > 0) {
					setNotice({ kind: "error", text: errors[0] });
					return;
				}
				setSaving(true);
				setNotice(null);
				try {
					const connections = draft.map(toConfigConnection);
					const chosen = connections.some((row) => row.id === defaultId) ? defaultId : connections[0].id;
					await props.save(connections, chosen, allowWrite);
					setBaseline(JSON.stringify({ connections: draft, allowWrite }));
					setMigrated(false);
					setNotice({ kind: "ok", text: t("saved") });
				} catch (error) {
					setNotice({ kind: "error", text: t("saveFailed", { message: error instanceof Error ? error.message : String(error) }) });
				} finally {
					setSaving(false);
				}
			};

			return h("div", { className: "mq-page" },
				h("header", { className: "mq-page-head" },
					h("div", null,
						h("h2", { className: "mq-title" }, t("title")),
						h("p", { className: "mq-sub" }, t("description")),
					),
					h("div", { className: "mq-page-actions" },
						dirty ? h("span", { className: "mq-dirty" }, t("dirty")) : null,
						h("button", { type: "button", className: "mq-btn mq-btn-ghost", onClick: add, disabled: readonly || saving }, t("add")),
					),
				),
				h("div", { className: "mq-write-global" },
					h("div", { className: "mq-write-head" },
						h(Checkbox, { checked: allowWrite, onChange: setAllowWrite }, t("allowWrite")),
						allowWrite ? h("span", { className: "mq-tag mq-tag-danger" }, t("writeBadge")) : null,
					),
					h("p", { className: "mq-hint" }, t("allowWriteHint")),
					h("p", { className: "mq-warning" }, t("writeWarning")),
				),
				migrated ? h("p", { className: "mq-notice" }, t("migrated")) : null,
				draft.length === 0
					? h("p", { className: "mq-hint mq-empty" }, t("noConnections"))
					: draft.map((row, index) => h(ConnectionCard, {
						key: `conn-${index}`,
						row,
						index,
						t,
						defaultId,
						setDefaultId: setDefault,
						update,
						remove,
					})),
				notice === null ? null : h("p", { className: notice.kind === "error" ? "mq-error" : "mq-notice" }, notice.text),
				h("footer", { className: "mq-footer" },
					h("p", { className: "mq-hint mq-source" }, t("sourceNote")),
					h("div", { className: "mq-footer-actions" },
						h("button", { type: "button", className: "mq-btn mq-btn-ghost", onClick: discard, disabled: !dirty || saving }, t("discard")),
						h("button", { type: "button", className: "mq-btn mq-btn-primary", onClick: save, disabled: readonly || saving || !dirty }, saving ? t("saving") : t("save")),
					),
				),
			);
		}

		/** 注入的服务（cordis fiber inject）。 */
		const inject = ["slots", "locale", "configForms"];

		/**
		 * 注册设置页。
		 * @param ctx - 浏览器插件上下文。
		 */
		function apply(ctx) {
			const t = ctx.locale.bind(NS);
			ctx.effect(() => ctx.locale.register(NS, { zh, en }), "yxl-dsh-mysql-query: dictionaries");
			const controller = new PageController(ctx);
			ctx.effect(() => () => controller.dispose(), "yxl-dsh-mysql-query: settings subscriptions");
			ctx.effect(() => ctx.slots.inject("settings.section", () => ctx.slots.register({
				name: "settings.section",
				id: "yxl-dsh-mysql-query",
				order: 60,
				label: () => t("title"),
				locale: NS,
				inject: () => controller.inject(),
			}, MySQLSettingsPage)), "yxl-dsh-mysql-query: settings page");
			// 页面样式只注入一次；卸载时由 client-modules 清理 data-plugin 样式。
			ctx.effect(() => injectStyles(), "yxl-dsh-mysql-query: styles");
		}

		/** 页面样式（跟随 DSH 的语义色变量，缺省用中性色）。 */
		function injectStyles() {
			if (typeof document === "undefined") return () => {};
			const id = "yxl-dsh-mysql-query/settings.css";
			const existing = document.querySelector(`style[data-plugin-css="${id}"]`);
			// HMR 可能复用同一个 style 标签：先删旧的再挂新的，避免新样式类不生效。
			if (existing !== null) existing.remove();
			const style = document.createElement("style");
			style.dataset.plugin = "yxl-dsh-mysql-query";
			style.dataset.pluginCss = id;
			style.textContent = `
.mq-page{display:flex;flex-direction:column;gap:14px;font-size:13px;line-height:1.55;color:var(--dsw-alias-label-primary,#f9fafb)}
.mq-title{margin:0;font-size:16px;font-weight:600}
.mq-sub{margin:4px 0 0;color:var(--dsw-alias-label-tertiary,#8b909a);font-size:12px}
.mq-page-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap}
.mq-page-actions{display:flex;align-items:center;gap:10px}
.mq-card{border:1px solid var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l2,#ffffff1f));border-radius:10px;background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-2,#1f2023));padding:14px;display:flex;flex-direction:column;gap:12px}
.mq-card-head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.mq-card-title{display:flex;align-items:center;gap:8px;min-width:0}
.mq-index{font-family:ui-monospace,Consolas,monospace;color:var(--dsw-alias-label-tertiary,#8b909a);font-size:12px}
.mq-title-text{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mq-tag{font-size:11px;line-height:16px;padding:0 7px;border-radius:999px;background:var(--dsw-alias-bg-layer-3,#2a2b2f);color:var(--dsw-alias-label-secondary,#cbd0d8)}
.mq-tag-default{background:color-mix(in srgb,var(--dsw-alias-link,#4d8dfa) 18%,transparent);color:var(--dsw-alias-link,#4d8dfa)}
.mq-tag-danger{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#ff6b6b) 18%,transparent);color:var(--dsw-alias-state-error-primary,#ff6b6b)}
.mq-write-global{border:1px solid color-mix(in srgb,var(--dsw-alias-state-warn-label,#e2b25a) 35%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-warn-label,#e2b25a) 8%,transparent);padding:10px 12px;border-radius:8px;display:flex;flex-direction:column;gap:6px}
.mq-write-head{display:flex;align-items:center;justify-content:space-between;gap:10px}
.mq-warning{margin:0;color:var(--dsw-alias-state-warn-label,#e2b25a);font-size:12px}
.mq-card-actions{display:flex;gap:6px}
.mq-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px}
.mq-grid-advanced{grid-template-columns:repeat(auto-fit,minmax(160px,1fr));margin-top:10px}
.mq-field{display:flex;flex-direction:column;gap:4px;min-width:0}
.mq-label{font-size:12px;color:var(--dsw-alias-label-tertiary,#8b909a)}
.mq-input{width:100%;box-sizing:border-box;padding:6px 8px;border:1px solid var(--dsw-alias-border-l2,#ffffff1f);border-radius:6px;background:var(--dsw-alias-bg-layer-1,#151517);color:var(--dsw-alias-label-primary,#f9fafb);font:inherit}
.mq-input::placeholder{color:var(--dsw-alias-label-tertiary,#8b909a)}
.mq-input:focus{outline:2px solid var(--dsw-alias-link,#4d8dfa);outline-offset:1px;border-color:transparent}
.mq-check{display:inline-flex;align-items:center;gap:7px;cursor:pointer;font-weight:500}
.mq-hint{margin:0;color:var(--dsw-alias-label-tertiary,#8b909a);font-size:12px}
.mq-error{margin:0;color:var(--dsw-alias-state-error-primary,#ff6b6b);font-size:12px;white-space:pre-wrap}
.mq-notice{margin:0;color:var(--dsw-alias-state-success-primary,#4ade80);font-size:12px}
.mq-details{border-top:1px dashed var(--dsw-alias-border-l2,#ffffff1f);padding-top:10px}
.mq-details summary{cursor:pointer;color:var(--dsw-alias-label-secondary,#cbd0d8);font-size:12px;font-weight:500}
.mq-ssh{border-top:1px dashed var(--dsw-alias-border-l2,#ffffff1f);padding-top:10px;display:flex;flex-direction:column;gap:10px}
.mq-ssh-head{display:flex;align-items:center;justify-content:space-between}
.mq-write{border-top:1px dashed var(--dsw-alias-border-l2,#ffffff1f);padding-top:10px;display:flex;flex-direction:column;gap:8px}
.mq-write-unsafe{display:flex;flex-direction:column;gap:4px;padding-left:24px}
.mq-empty{padding:18px;border:1px dashed var(--dsw-alias-border-l2,#ffffff1f);border-radius:10px;text-align:center}
.mq-footer{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;border-top:1px solid var(--dsw-alias-border-l2,#ffffff1f);padding-top:12px}
.mq-footer-actions{display:flex;gap:8px}
.mq-source{max-width:56ch}
.mq-btn{font:inherit;font-size:12px;line-height:20px;padding:4px 10px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2,#ffffff1f);background:var(--dsw-alias-bg-layer-2,#1f2023);color:var(--dsw-alias-label-primary,#f9fafb);cursor:pointer}
.mq-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-3,#2a2b2f)}
.mq-btn:disabled{opacity:.5;cursor:not-allowed}
.mq-btn-primary{background:var(--dsw-alias-button-info-fill,#2b6cf6);border-color:transparent;color:#fff}
.mq-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-info-hover,#1d5ce0)}
.mq-btn-danger{color:var(--dsw-alias-state-error-primary,#ff6b6b)}
.mq-dirty{font-size:12px;color:var(--dsw-alias-state-warn-label,#e2b25a)}
`;
			document.head.appendChild(style);
			return () => {
				style.remove();
			};
		}

		exports.NS = NS;
		exports.apply = apply;
		exports.inject = inject;
		// 纯函数给构建冒烟脚本用：不进 UI，也不影响宿主。
		exports.__test = {
			blankConnection,
			draftFromValue,
			findNamespace,
			looksLikeMysqlConfig,
			toConfigConnection,
			validateDraft,
		};
		return module.exports;
	}
});
