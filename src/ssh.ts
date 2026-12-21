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
import { createServer, type Server, type Socket } from 'node:net'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, resolve } from 'node:path'
import { Client } from 'ssh2'
import type { ConnectConfig } from 'ssh2'
import type { SshConfig } from './config.js'

/** 一条已打开的隧道。 */
export interface OpenedTunnel {
  /** 本地监听地址，永远是 127.0.0.1。 */
  host: string
  /** 本地监听端口。 */
  port: number
  /** 关闭本地监听与 SSH 连接；可重复调用。 */
  close: () => Promise<void>
  /**
   * 订阅“隧道已断开”（SSH 掉线或主动 close）。
   * @param listener - 断开时回调。
   * @returns 取消订阅的函数。
   */
  onClose: (listener: () => void) => () => void
}

/**
 * 把私钥路径展开成绝对路径（支持 `~` 与相对当前目录）。
 * @param path - 配置里的私钥路径。
 * @returns 可直接读的绝对路径。
 */
function expandHome(path: string): string {
  const trimmed = path.trim()
  if (trimmed === '~') return homedir()
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return resolve(homedir(), trimmed.slice(2))
  }
  return isAbsolute(trimmed) ? trimmed : resolve(process.cwd(), trimmed)
}

/**
 * 建立 SSH 连接。
 * @param ssh - 规范化后的 SSH 配置。
 * @returns 已 ready 的 ssh2 客户端。
 */
async function connectSsh(ssh: SshConfig): Promise<Client> {
  const client = new Client()
  const timeoutMs = ssh.readyTimeoutMs > 0 ? ssh.readyTimeoutMs : 15_000

  const options: ConnectConfig = {
    host: ssh.host,
    port: ssh.port > 0 ? ssh.port : 22,
    username: ssh.user,
    readyTimeout: timeoutMs,
  }
  if (ssh.keepaliveIntervalMs > 0) options.keepaliveInterval = ssh.keepaliveIntervalMs

  if (ssh.privateKeyPath.trim().length > 0) {
    const keyPath = expandHome(ssh.privateKeyPath)
    try {
      options.privateKey = await readFile(keyPath)
    } catch (error) {
      throw new Error(`读取 SSH 私钥失败（${keyPath}）：${error instanceof Error ? error.message : String(error)}`)
    }
    if (ssh.passphrase.length > 0) options.passphrase = ssh.passphrase
  } else if (ssh.password.length > 0) {
    options.password = ssh.password
  } else if (process.env.SSH_AUTH_SOCK) {
    options.agent = process.env.SSH_AUTH_SOCK
  } else {
    throw new Error('SSH 隧道缺少凭据：请填写密码、私钥路径，或提供 SSH agent。')
  }

  await new Promise<void>((resolveReady, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      client.end()
      reject(new Error(`SSH 连接超时（${timeoutMs}ms）：${ssh.user}@${ssh.host}:${options.port}`))
    }, timeoutMs)

    client.once('ready', () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolveReady()
    })
    client.once('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(new Error(`SSH 连接失败（${ssh.user}@${ssh.host}:${options.port}）：${error.message}`))
    })

    try {
      client.connect(options)
    } catch (error) {
      clearTimeout(timer)
      if (!settled) {
        settled = true
        reject(new Error(`SSH 连接失败：${error instanceof Error ? error.message : String(error)}`))
      }
    }
  })

  return client
}

/**
 * 打开一条到 `remoteHost:remotePort` 的本地转发隧道。
 *
 * @param ssh - 规范化后的 SSH 配置（`enabled` 必须为 true）。
 * @param fallbackHost - 转发目标主机；`ssh.remoteHost` 为空时用它（通常是连接自身的 host）。
 * @param fallbackPort - 转发目标端口；`ssh.remotePort` 为 0 时用它。
 * @returns 本地监听地址 + 关闭函数 + 断开订阅。
 */
export async function openSshTunnel(
  ssh: SshConfig,
  fallbackHost: string,
  fallbackPort: number,
): Promise<OpenedTunnel> {
  const targetHost = ssh.remoteHost.trim().length > 0 ? ssh.remoteHost.trim() : fallbackHost
  const targetPort = ssh.remotePort > 0 ? ssh.remotePort : fallbackPort

  const client = await connectSsh(ssh)
  const sockets = new Set<Socket>()
  const closeListeners = new Set<() => void>()
  let disposed = false

  const notifyClosed = (): void => {
    for (const listener of closeListeners) {
      try {
        listener()
      } catch {
        // 监听器的问题不该影响隧道清理。
      }
    }
    closeListeners.clear()
  }

  /**
   * 关闭本地监听 + SSH 连接，并把“已断开”通知出去。
   * @param fromClient - 由 SSH 客户端自己的 close 事件触发时，不再回头 end()。
   */
  const dispose = async (fromClient = false): Promise<void> => {
    if (disposed) return
    disposed = true
    for (const socket of sockets) socket.destroy()
    sockets.clear()
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
    if (!fromClient) client.end()
    notifyClosed()
  }

  const server: Server = createServer((socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    socket.on('error', () => socket.destroy())

    client.forwardOut(socket.remoteAddress ?? '127.0.0.1', socket.remotePort ?? 0, targetHost, targetPort, (error, stream) => {
      if (error) {
        socket.destroy()
        return
      }
      stream.on('error', () => {
        stream.destroy()
        socket.destroy()
      })
      socket.on('close', () => stream.destroy())
      stream.pipe(socket)
      socket.pipe(stream)
    })
  })

  await new Promise<void>((resolveListen, reject) => {
    server.once('error', (error) => reject(new Error(`本地转发端口监听失败：${error.message}`)))
    server.listen(0, '127.0.0.1', () => resolveListen())
  })

  // 注册在 server 就绪之后：dispose 会引用 server，避免 SSH 立刻断开时
  // 触发暂时性死区（TDZ）。
  client.once('close', () => {
    void dispose(true)
  })
  client.on('error', () => {
    // 连接期的错误由 connectSsh 处理；这里只吞掉 ready 之后的异步错误，
    // 真正的状态变化由 close 事件通知。
  })

  const address = server.address()
  if (address === null || typeof address === 'string') {
    server.close()
    client.end()
    throw new Error('本地转发端口监听失败：没有拿到端口。')
  }

  const close = async (): Promise<void> => {
    await dispose(false)
  }

  return {
    host: '127.0.0.1',
    port: address.port,
    close,
    onClose(listener) {
      if (disposed) {
        listener()
        return () => {}
      }
      closeListeners.add(listener)
      return () => {
        closeListeners.delete(listener)
      }
    },
  }
}
