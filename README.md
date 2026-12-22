# yxl-dsh-mysql-query

给 DeepSeek Harness（DSH）的 **MySQL 查询/写操作工具**：查询走 `mysql_query`（永远只读），
写操作走 `mysql_execute`（默认禁用，两级开关 + 高危审批）；禁止用 shell 绕过。
支持**多连接**、**SSH 隧道**，并在 **设置 → MySQL 查询** 里配置——保存即生效，不用重启。

## 按 DSH 版本选择标签（重要）

| 你的 DSH 版本 | 插件版本 / 标签 | 安装命令 |
|---|---|---|
| 0.3.x | `0.3.0` / `v0.3.0` | `dsh plugin --profile <profile> add "github:yxl57004988/yxl-dsh-mysql-query#v0.3.0"` |
| 0.2.x | `0.2.1` / `v0.2.1` | `dsh plugin --profile <profile> add "github:yxl57004988/yxl-dsh-mysql-query#v0.2.1"` |

> 请按上表带上 `#v...` 标签；不带标签会安装默认分支，可能与你当前的 DSH 版本不匹配并被 `engines.dsh` 拒绝。

## 版本与兼容性

当前仓库是 **DSH 0.3.x 线**：

- 插件版本：`0.3.0`
- 支持的 DSH：`>=0.3.0-alpha.1 <0.4.0-0`
- 已验证：`0.3.0-alpha.1`、`0.3.0-rc.1`、`0.3.0-rc.2`、`0.3.0-rc.3`、`0.3.0-rc.4`
  （在独立 `DSH_HOME` 的 web profile 中逐版本安装，确认 host 插件加载成功、
  **设置 → MySQL 查询** 页面正常渲染）
- 依赖：Cordis `4.2.x`、schemastery `3.20.x`

说明：

- 0.3 线的以上 5 个公开版本已逐个验证；其他版本未逐测，安装时由 `engines.dsh` 做版本检查。

DSH 0.2.x 线仍使用旧标签：请安装 `v0.2.1`（插件 `0.2.1`，支持
`>=0.2.1-rc.2 <0.3.0-0`）。两条线使用不同标签发布，不会混用，请按 DSH 版本选择对应的 tag 安装。

## 安装（GitHub，非 npm）

本插件不发布到 npm，直接用 GitHub 标签安装。DSH 0.3.x 线请安装 `v0.3.0`（需满足上面的支持范围）：

```powershell
dsh plugin --profile <profile> add "github:yxl57004988/yxl-dsh-mysql-query#v0.3.0"
```

也可以固定到完整 commit（便于复现）：

```powershell
dsh plugin --profile <profile> add "github:yxl57004988/yxl-dsh-mysql-query#<40位commit>"
```

安装后确认：

```powershell
dsh --profile <profile> --dump-config | Select-String "yxl-dsh-mysql-query"
```

patch 里条目的 id 和包名都是 `yxl-dsh-mysql-query`。不要同时用 profile patch 注入（`file:///`）和 `dsh plugin add` 挂载同一个插件，否则会挂载两遍。

## 功能

| 能力 | 说明 |
|---|---|
| 只读校验 | 掩码式白名单：SELECT / DESCRIBE / DESC / SHOW / EXPLAIN / WITH；拒绝多语句、写型 CTE、`SELECT ... INTO`、`FOR UPDATE` |
| 写操作 | `mysql_execute`：默认禁用；需全局 `allowWrite` + 连接 `writable`；DROP/TRUNCATE/无 WHERE 的 UPDATE/DELETE 走 DSH 人工审批 |
| 多连接 | `connections[]`；工具参数 `connection` 选 id，查询省略用默认，写操作必须显式指定 |
| SSH 隧道 | 每条连接可单独启用；支持密码、私钥文件、口令；在 127.0.0.1 开临时转发端口 |
| 设置页 | **设置 → MySQL 查询**：增删连接、设默认、SSH 字段、全局写总闸、连接级可写开关、资源上限；写回 profile 的 `cordis.patch.yml` |
| 行数钳制 | `maxRows`（默认 1000），超出标记 `truncated` |
| 输出体积 | 超过 `inlineJsonMaxRows`（默认 200）只给文本表、省掉 JSON 段 |
| 超时 | `queryTimeoutMs` 驱动层硬兜底 + 转发 DSH 的 `exec.signal` |
| 大整数 | BIGINT 超出安全整数范围时以十进制字符串返回 |
| 绕过拦截 | 拦 `pwsh` / `bash` 里直连查库（mysql 客户端、mysqldump、`php think mysql:query`、经 plink/ssh/docker exec 的查库） |
| 连接自检 | `mysql_test_connection` 工具：连上执行 `SELECT VERSION()`，返回耗时与错误 |

## 结构

| 文件 | 作用 |
|---|---|
| `src/index.ts` | host 半边：注册 `mysql_query` / `mysql_test_connection` / `mysql_execute` + 绕过拦截 + 写审批 |
| `src/config.ts` | schemastery schema；字段全部 `.volatile()`，设置页改完即时生效 |
| `src/db.ts` | 多连接解析、按连接懒建池、配置指纹变化即重建、连接管理器、`execute()` |
| `src/ssh.ts` | ssh2 隧道：本地 TCP 端口 → `forwardOut` → 跳板机背后的 MySQL |
| `src/sql.ts` | 只读校验：掩码字符串/注释，再判首关键字、多语句、`INTO`、加锁读 |
| `src/sql-write.ts` | 写 SQL 校验：白名单、危险语句、无 WHERE、`destructive` 标记 |
| `src/guard.ts` | 绕过拦截（`detectBypass`） |
| `client/client.js` | 浏览器半边：设置页 UI；构建时拷成 `lib/client.js`（`__ModuleLoader__` 包装） |
| `scripts/build-client.mjs` | 复制并校验 client 产物 |
| `locale/` | 插件展示元数据（中英文标题与描述） |
| `icon.svg` | 插件图标 |
| `lib/` | 构建产物（随仓库提交，DSH 直接加载这里） |

## 配置

### 推荐：在设置页里配

1. 打开 **设置 → MySQL 查询**；
2. 「新增连接」，填 id / 主机 / 端口 / 用户 / 密码（或环境变量名）/ 库；
3. 需要跳板机时勾选 **SSH 隧道**，填跳板机与私钥/密码；
4. 点 **保存**——下一次查询就按新配置建池，不需要重启。

页面写的是 profile 的 `cordis.patch.yml`（由 DSH 的 settings 服务落盘），
所以也可以在 Settings 之外直接改 YAML；两种方式等价，但**别在设置页保存的
同时手改同一段配置**：设置页保存会整值替换 `connections` 数组。

### 组合层示例

```yaml
- id: yxl-dsh-mysql-query
  name: 'yxl-dsh-mysql-query'
  config:
    connections:
      - id: prod
        name: 生产库
        host: db.example.com
        port: 3306
        user: readonly
        passwordEnv: DSH_MYSQL_PROD_PASSWORD
        database: app
        writable: false          # 生产：永远 false
        allowUnsafe: false
        ssh:
          enabled: true
          host: jump.example.com
          port: 22
          user: deploy
          privateKeyPath: ~/.ssh/id_ed25519
      - id: dev
        name: 开发库
        host: 127.0.0.1
        user: dev
        passwordEnv: DSH_MYSQL_DEV_PASSWORD
        database: dev
        writable: true           # 只有开发库打开
        allowUnsafe: false       # 无 WHERE 仍拒绝
    defaultConnection: prod
    allowWrite: false            # 全局总闸；关着时 mysql_execute 完全不可用
    maxRows: 1000
    inlineJsonMaxRows: 200
    queryTimeoutMs: 30000
    connectionLimit: 4
    poolIdleTimeoutMs: 30000
    allowInto: false             # 是否放行 SELECT ... INTO OUTFILE / @var
    guardBypass: true            # 是否拦截 pwsh/bash 绕过
```

连接里把 `maxRows` / `inlineJsonMaxRows` / `queryTimeoutMs` / `connectionLimit` /
`poolIdleTimeoutMs` 写成 `0` 表示继承全局值。

**兼容老配置**：`connections` 为空时，顶层 `host/port/user/password/database/ssh`
会合成一条 id 为 `default` 的连接。所以老的 profile 配置不改也能继续跑；
设置页第一次打开会把这条老配置填成草稿，核对后保存即完成迁移。

**schema 默认值不会替你兜底**（实测）：DSH 不把 `.default()` 折进 `apply`
收到的 config，所以执行期兜底全在 `src/db.ts` 的 `resolveConnections` 里。
**加配置项时两处一起改**。

## SSH 隧道怎么工作的

```
mysql2 pool ──TCP──> 127.0.0.1:<随机端口> ──ssh2 forwardOut──> 跳板机 ──> MySQL
```

- 每条连接一个隧道；池里开几条 MySQL 连接就建几条 SSH channel，互不串包；
- 隧道与连接池都是**懒建**：第一次查询某连接才连，配置变了就关旧的重建；
- `remoteHost` / `remotePort` 留空时用连接自身的 `host` / `port`（即「从跳板机
  看过去的地址」）；
- 认证顺序：私钥（`privateKeyPath` + 可选 `passphrase`）→ 密码 → `SSH_AUTH_SOCK`；
- 私钥路径支持 `~`；SSH 握手超时默认 15s，心跳默认 15s。

## 写操作（默认关闭）

`mysql_query` **永远只读**。写操作是独立工具 `mysql_execute`，默认不可用，需要同时满足：

1. **全局** `allowWrite: true`（设置页顶部的总闸）；
2. 目标连接 **`writable: true`**（每张连接卡片底部的开关）；
3. 调用时**显式传 `connection`**，不能落到默认连接。

关闭时 `mysql_execute` **不会注册**（模型看不到）；打开后 Host 会动态注册，
但已存在的会话仍受 DSH 工具清单快照限制，需要新开一个会话才能看到。

### SQL 策略

- 只允许单条语句；多语句拒绝（需要多条时请拆成多次调用）。
- 写白名单：`INSERT / UPDATE / DELETE / REPLACE / CREATE / ALTER / DROP / TRUNCATE / RENAME`。
- 永久拒绝服务器/权限/文件级语句：`DROP DATABASE/SCHEMA`、`GRANT/REVOKE`、
  `SET GLOBAL/PERSIST`、`LOAD DATA`、`INTO OUTFILE/DUMPFILE`、`KILL`、`SHUTDOWN`、
  `FLUSH`、`RESET`、`CREATE/ALTER/DROP USER/ROLE/SERVER/EVENT/TABLESPACE`、
  `INSTALL/UNINSTALL PLUGIN`。
- `UPDATE` / `DELETE` 没有 `WHERE` 默认拒绝；确需全表操作时打开连接级
  `allowUnsafe: true`（仍会走高危审批）。
- `DROP` / `TRUNCATE` / 无 WHERE 的 `UPDATE/DELETE` / `ALTER ... DROP ...`
  标记为 `destructive`，由 `tools/pre-execute` 返回 `ask`，交给 DSH 人工审批；
  没有审批服务时 `ask` 会降级为拒绝。
- 不做事务：每条写语句自动提交；需要跨语句事务时后续再加。

### ⚠️ 这不是权限边界

文本层校验只能降低误操作概率，**不能替代 MySQL 授权**。生产连接请永远
`writable: false`，并使用只读账号；可写连接只建议指向开发库，且账号只授权
开发 schema。

## 开发

```powershell
pnpm install
pnpm build        # 产出 lib/index.js + lib/client.js
pnpm typecheck
pnpm test         # vitest
pnpm smoke        # 产物形状校验
pnpm check        # 纯函数行为校验
```

`lib/` 会随仓库提交，DSH 从 GitHub 安装时直接加载这里，不需要在用户机器上构建。

## 安全说明（重要）

本插件是**纵深防御的第一层**，不是唯一一层：

1. **SQL 文本校验**：查询白名单/掩码；写操作白名单/危险语句/无 WHERE；
2. **两级开关 + 审批**：写操作还要全局 `allowWrite` + 连接 `writable`，高危语句 `ask`；
3. **绕过拦截**在 shell 命令层拦截；
4. **真正的兜底在 MySQL 侧** —— 生产连接请配**只读账号**，可写连接只给开发库：

   ```sql
   CREATE USER 'dsh_ro'@'%' IDENTIFIED BY '...';
   GRANT SELECT, SHOW VIEW ON app.* TO 'dsh_ro'@'%';
   ```

5. **密码是明文**：设置页/`cordis.patch.yml` 里的密码都是明文落盘。能用
   `passwordEnv`（连接级）或 `DSH_MYSQL_QUERY_PASSWORD`（老配置）就别写密码。
6. **SSH 主机密钥默认不校验**：ssh2 默认接受任何主机密钥。跳板机应在可信网络内；
   需要更强保证时，后续可加 `hostFingerprint` 白名单（当前版本未实现）。

## 已知限制

- 不做事务；`CALL` / `SET` 不接受。
- 文本层 SQL 校验不是权限边界，生产环境必须使用只读账号。
- SSH 主机密钥默认不校验；密码/私钥口令明文落盘。
- 写工具打开后，已有会话需要新开会话才能看到 `mysql_execute`。
- 仅支持 MySQL；其他数据库需要另行实现。

## License

[MIT](./LICENSE)
