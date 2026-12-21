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
export const SHELL_TOOLS = new Set(['pwsh', 'bash'])

/** 裸 mysql 客户端调用：`mysql -u…`、`mysql --host=…`。 */
const MYSQL_CLIENT = /(?:^|[\s;&|(])mysql(?:\.exe)?\s+[-/]/i

/** 其它直连数据库的命令行工具。 */
const DB_TOOLS = /\b(mysqldump|mysqladmin|mariadb|mariadb-dump|mycli)\b/i

/** `php think mysql:query` —— 参考实现里 MySQL 查询的服务端入口。 */
const THINK_MYSQL = /\bphp\s+think\s+mysql:{1,2}query\b/i

/** 数据库语句特征（仅在同时出现 docker exec / plink / ssh 时才判定为绕过）。 */
const SQL_STATEMENT = /(?:^|["'`;|&(])\s*(?:select|describe|desc|show|explain|insert|update|delete|drop|alter|truncate|create)(?=\s|$|\(|;)/i

/**
 * 远程执行链路特征。
 *
 * `ssh` / `plink` 必须是**命令位置**（行首或空白/分隔符之后），否则
 * `C:\repo\.tmp-ssh` 这类路径里的 `ssh` 会误判——本机实测踩过：
 * `node scripts/pnpm.mjs -C .tmp-ssh install` 被拦了一次。
 */
const REMOTE_EXEC = /(?:^|[\s;&|(])(?:plink(?:\.exe)?|ssh(?:\.exe)?)\s|\bdocker\s+exec\b/i

/**
 * 去掉命令里的引号包裹内容，避免 `echo "SELECT ..."` 之类的文案被误判。
 * 引号本身保留，因为 `mysql -e "…"` 的判定依赖 `mysql` 后面的空白与短横线。
 * @param command - 原始命令文本。
 * @returns 引号内容被替换成空白的文本。
 */
export function stripQuoted(command: string): string {
  const out: string[] = []
  let quote: string | null = null

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i] ?? ''
    if (quote !== null) {
      if (ch === '\\') {
        i += 1
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch
      out.push(' ')
      continue
    }
    out.push(ch)
  }

  return out.join('')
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
export function detectBypass(command: unknown): string | undefined {
  if (typeof command !== 'string' || command.trim().length === 0) return undefined

  const stripped = stripQuoted(command)

  if (MYSQL_CLIENT.test(stripped)) {
    return '检测到直接调用 mysql 客户端，已拦截。查库请使用 mysql_query 工具。'
  }
  if (DB_TOOLS.test(stripped)) {
    return '检测到 mysqldump / mysqladmin 等数据库命令行工具，已拦截。查库请使用 mysql_query 工具。'
  }
  if (THINK_MYSQL.test(command)) {
    return '检测到 php think mysql:query，已拦截。查库请使用 mysql_query 工具。'
  }
  if (REMOTE_EXEC.test(stripped) && SQL_STATEMENT.test(command)) {
    return '检测到疑似经 SSH / docker exec 绕过的数据库操作，已拦截。查库请使用 mysql_query 工具。'
  }

  return undefined
}
