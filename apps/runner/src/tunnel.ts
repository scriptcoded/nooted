import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Logger, LogSink } from './log.ts'
import type { PreviewRouter } from './router.ts'
import type { RunningProcess, Spawner } from './spawn.ts'

const URL_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i

export type TunnelHandle = {
  /** Stops restarting and kills the process group; resolves once it has exited. */
  close(): Promise<void>
}

export type TunnelManager = {
  /**
   * Publishes the dev server on `port` and calls onUrl with its public address.
   *
   * Quick tunnels: runs `cloudflared tunnel --no-autoupdate --url http://127.0.0.1:<port>`, parses the first
   * trycloudflare URL from stdout/stderr and calls onUrl. If the process exits while open it is
   * restarted after a backoff and onUrl is called with the new URL.
   *
   * Preview domain (createNamedTunnelManager): routes `host`, which it requires, to the port over the shared tunnel.
   */
  open(opts: { port: number; host?: string; logSink: LogSink; onUrl(url: string): void; onExit?(code: number | null): void }): TunnelHandle
}

export function createTunnelManager(deps: {
  spawner: Spawner
  log: Logger
  binary?: string
  /** Backoff before a restart (default 2000 ms); injectable for tests. */
  sleep?: (ms: number) => Promise<void>
  backoffMs?: number
}): TunnelManager {
  const binary = deps.binary ?? 'cloudflared'
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const backoff = deps.backoffMs ?? 2000
  return {
    open({ port, logSink, onUrl, onExit }) {
      let closed = false
      let current: RunningProcess | null = null
      let loop: Promise<void>

      const runOnce = async () => {
        let urlSeen = false
        let buf = ''
        const tee: LogSink = {
          write(chunk) {
            logSink.write(chunk)
            if (urlSeen) return
            buf = (buf + chunk).slice(-2000)
            const m = URL_RE.exec(buf)
            if (m) {
              urlSeen = true
              if (!closed) onUrl(m[0])
            }
          },
          end: () => logSink.end?.(),
        }
        const proc = deps.spawner.start(binary, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], {
          cwd: process.cwd(),
          logTo: tee,
        })
        current = proc
        const res = await proc.exited.catch(() => ({ code: null, signal: null }))
        current = null
        return res.code
      }

      loop = (async () => {
        while (!closed) {
          const code = await runOnce()
          if (closed) return
          deps.log.warn(`cloudflared exited (code ${code}); restarting`)
          onExit?.(code)
          await sleep(backoff)
        }
      })()

      return {
        async close() {
          closed = true
          await current?.kill()
          await loop
        },
      }
    },
  }
}

export type SharedTunnelManager = TunnelManager & {
  /** Starts the router and the one cloudflared, restarted whenever it exits. Idempotent; open() does it too. */
  start(): Promise<void>
  /** Kills cloudflared and closes the router. */
  close(): Promise<void>
}

/** cloudflared settings from the environment that would change which tunnel runs, where to, or what gets logged. */
const OVERRIDES = ['TUNNEL_TOKEN', 'TUNNEL_TOKEN_FILE', 'TUNNEL_CRED_FILE', 'TUNNEL_CRED_CONTENTS', 'TUNNEL_URL', 'TUNNEL_LOGLEVEL']
const MAX_BACKOFF_MS = 60_000

/** One named tunnel for all previews, in front of the router that tells them apart by host name. */
export function createNamedTunnelManager(deps: {
  spawner: Spawner
  log: Logger
  router: PreviewRouter
  tunnelId: string
  credentialsFile: string
  /** A file without settings that the runner owns (and writes), so a personal ~/.cloudflared/config.yml cannot add rules. */
  configFile: string
  /** Output of the shared cloudflared, and where that is (for the per-request logs). */
  logSink: LogSink
  logFile: string
  binary?: string
  sleep?: (ms: number) => Promise<void>
  backoffMs?: number
  now?: () => number
}): SharedTunnelManager {
  const binary = deps.binary ?? 'cloudflared'
  const now = deps.now ?? Date.now
  const firstBackoff = deps.backoffMs ?? 2000
  let closed = false
  let starting: Promise<void> | null = null
  let loop: Promise<void> | null = null
  let current: RunningProcess | null = null
  let stopWaiting = () => {}
  const closing = new Promise<void>((r) => (stopWaiting = r))
  const exitListeners = new Set<(code: number | null) => void>()

  const pause = async (ms: number) => {
    if (deps.sleep) return Promise.race([deps.sleep(ms), closing])
    let timer: NodeJS.Timeout | undefined
    await Promise.race([new Promise<void>((r) => (timer = setTimeout(r, ms))), closing])
    clearTimeout(timer)
  }

  const pidFile = `${deps.configFile}.pid`

  /**
   * A runner that was killed outright leaves its cloudflared connected, with nothing behind it, and Cloudflare would keep
   * sending it some of the visitors. Only a process with our own config file and tunnel id, whose runner is gone, is stopped.
   */
  async function stopLeftover(): Promise<void> {
    let pid: number
    let runner: number
    try {
      ;[pid, runner] = readFileSync(pidFile, 'utf8').split(' ').map(Number) as [number, number]
    } catch {
      return
    }
    if (!(pid > 1)) return
    const look = async () => {
      const r = await deps.spawner.run('ps', ['-ww', '-o', 'ppid=,args=', '-p', String(pid)], { cwd: process.cwd(), timeoutMs: 5000 }).catch(() => null)
      const m = /^\s*(\d+)\s+(.*)/.exec(r?.stdout ?? '')
      return m && m[2]!.includes(deps.configFile) && m[2]!.includes(deps.tunnelId) ? { parent: Number(m[1]) } : null
    }
    const found = await look()
    if (!found) return
    if (found.parent === runner) return deps.log.warn(`Another runner (pid ${runner}) is using this state folder and its tunnel; stop one of them`)
    deps.log.warn(`Stopping the cloudflared (pid ${pid}) that an earlier runner left behind`)
    for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
      try {
        process.kill(-pid, signal)
      } catch {
        return
      }
      for (let i = 0; i < 20; i++) {
        if (!(await look())) return
        await new Promise((r) => setTimeout(r, 100))
      }
    }
  }

  async function run(): Promise<void> {
    let backoff = firstBackoff
    while (!closed) {
      const began = now()
      let code: number | null = null
      try {
        const env = { ...process.env }
        for (const k of OVERRIDES) delete env[k]
        const args = ['tunnel', '--no-autoupdate', '--config', deps.configFile, 'run', '--credentials-file', deps.credentialsFile]
        args.push('--url', `http://127.0.0.1:${deps.router.port()}`, deps.tunnelId)
        current = deps.spawner.start(binary, args, { cwd: process.cwd(), env, logTo: deps.logSink })
        writeFileSync(pidFile, `${current.pid} ${process.pid}`, { mode: 0o600 })
        code = (await current.exited).code
      } catch (e) {
        deps.log.warn(`cloudflared could not run: ${e instanceof Error ? e.message : String(e)}`)
      }
      current = null
      if (closed) return
      if (now() - began >= MAX_BACKOFF_MS) backoff = firstBackoff
      deps.log.warn(`The preview domain's cloudflared exited (code ${code}); restarting. See ${deps.logFile}`)
      for (const listener of exitListeners) listener(code)
      await pause(backoff)
      backoff = Math.min(backoff * 2, MAX_BACKOFF_MS)
    }
  }

  function start(): Promise<void> {
    return (starting ??= (async () => {
      await deps.router.start()
      if (closed) return
      mkdirSync(dirname(deps.configFile), { recursive: true })
      writeFileSync(deps.configFile, '{}\n', { mode: 0o600 })
      await stopLeftover()
      if (closed) return
      loop = run()
    })().catch((e) => {
      starting = null
      throw e
    }))
  }

  return {
    start,
    open({ port, host, logSink, onUrl, onExit }) {
      if (!host) throw new Error('A preview on the preview domain needs a host name')
      const unregister = deps.router.register(host, port)
      if (onExit) exitListeners.add(onExit)
      logSink.write(`https://${host} is served by the shared tunnel; cloudflared's output is in ${deps.logFile}\n`)
      logSink.end?.()
      if (!closed) start().catch((e) => deps.log.error(`Starting the preview domain tunnel failed: ${e instanceof Error ? e.message : String(e)}`))
      onUrl(`https://${host}`)
      return {
        async close() {
          if (onExit) exitListeners.delete(onExit)
          unregister()
        },
      }
    },
    async close() {
      closed = true
      stopWaiting()
      await starting?.catch(() => {})
      await current?.kill()
      if (loop) {
        await loop
        rmSync(pidFile, { force: true })
      }
      await deps.router.close()
    },
  }
}
