import type { Logger, LogSink } from './log.ts'
import type { RunningProcess, Spawner } from './spawn.ts'

const URL_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i

export type TunnelHandle = {
  /** Stops restarting and kills the process group; resolves once it has exited. */
  close(): Promise<void>
}

export type TunnelManager = {
  /**
   * Runs `cloudflared tunnel --no-autoupdate --url http://127.0.0.1:<port>`, parses the first
   * trycloudflare URL from stdout/stderr and calls onUrl. If the process exits while open it is
   * restarted after a backoff and onUrl is called with the new URL.
   */
  open(opts: { port: number; logSink: LogSink; onUrl(url: string): void; onExit?(code: number | null): void }): TunnelHandle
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
