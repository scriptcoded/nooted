import { spawn as nodeSpawn } from 'node:child_process'
import type { LogSink } from './log.ts'

/**
 * THE single wrapper for external binaries (claude, wt, git, cloudflared, sh).
 * Nothing else in the runner may import node:child_process.
 *
 * Faking in tests: Spawner is a plain object type; implement `run` and `start`
 * with canned results (record the calls in an array, return
 * `{ code: 0, stdout: '', stderr: '' }`, or a RunningProcess whose `exited` you
 * resolve yourself) and pass it wherever a `Spawner` is expected. See the
 * fake in spawn.test.ts.
 */
export type SpawnOptions = {
  cwd: string
  /** The COMPLETE environment of the child when given (callers scrub); defaults to process.env. Never logged. */
  env?: NodeJS.ProcessEnv
  /** Written to stdin, then stdin is closed. */
  input?: string
  /** run(): kill the group and report timedOut when exceeded. start(): ignored (callers manage their own timers). */
  timeoutMs?: number
  /** Receives stdout and stderr as they arrive (give it a redacting sink). */
  logTo?: LogSink
  /** run(): when aborted the process group is killed (the result then has a signal / non-zero code). */
  signal?: AbortSignal
}

export type RunResult = {
  /** Exit code; -1 when killed by a signal. */
  code: number
  stdout: string
  stderr: string
  signal: NodeJS.Signals | null
  timedOut: boolean
}

export type RunningProcess = {
  pid: number
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>
  /** Signals the whole process group (default SIGTERM), then SIGKILLs the group after a grace period. Resolves once the leader has exited. */
  kill(signal?: NodeJS.Signals): Promise<void>
}

export type Spawner = {
  /** Runs to completion, capturing output. Never rejects for a non-zero exit; rejects only if the binary cannot be spawned. */
  run(cmd: string, args: string[], opts: SpawnOptions): Promise<RunResult>
  /** Starts a long-running process as a process-group leader (detached). */
  start(cmd: string, args: string[], opts: SpawnOptions): RunningProcess
}

export const KILL_GRACE_MS = 5000

export function createSpawner(opts: { killGraceMs?: number } = {}): Spawner {
  const grace = opts.killGraceMs ?? KILL_GRACE_MS

  function launch(
    cmd: string,
    args: string[],
    o: SpawnOptions,
    onOut?: (chunk: string) => void,
    onErr?: (chunk: string) => void,
  ): RunningProcess {
    const child = nodeSpawn(cmd, args, {
      cwd: o.cwd,
      env: o.env ?? process.env,
      detached: true,
      stdio: [o.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    })
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', (code, signal) => {
        o.logTo?.end?.()
        resolve({ code, signal })
      })
    })
    // Callers that never await `exited` (start) must not hit an unhandled rejection on spawn failure.
    exited.catch(() => {})
    child.stdout?.on('data', (c: Buffer) => {
      const t = c.toString('utf8')
      onOut?.(t)
      o.logTo?.write(t)
    })
    child.stderr?.on('data', (c: Buffer) => {
      const t = c.toString('utf8')
      onErr?.(t)
      o.logTo?.write(t)
    })
    if (o.input !== undefined && child.stdin) {
      child.stdin.on('error', () => {})
      child.stdin.end(o.input)
    }
    const pid = child.pid ?? -1
    const signalGroup = (sig: NodeJS.Signals) => {
      if (pid <= 0) return
      try {
        process.kill(-pid, sig)
      } catch {
        // ESRCH: group already gone
      }
    }
    return {
      pid,
      exited,
      async kill(signal = 'SIGTERM') {
        signalGroup(signal)
        let timer: NodeJS.Timeout | undefined
        await Promise.race([
          exited.catch(() => {}),
          new Promise<void>((r) => {
            timer = setTimeout(r, grace)
          }),
        ])
        clearTimeout(timer)
        // The leader may be gone while descendants ignore SIGTERM: always finish the group off.
        signalGroup('SIGKILL')
        await exited.catch(() => {})
      },
    }
  }

  return {
    start: (cmd, args, o) => launch(cmd, args, o),
    async run(cmd, args, o) {
      let stdout = ''
      let stderr = ''
      const proc = launch(cmd, args, o, (c) => (stdout += c), (c) => (stderr += c))
      let timedOut = false
      const timer =
        o.timeoutMs === undefined
          ? undefined
          : setTimeout(() => {
              timedOut = true
              void proc.kill()
            }, o.timeoutMs)
      const onAbort = () => void proc.kill()
      if (o.signal?.aborted) onAbort()
      else o.signal?.addEventListener('abort', onAbort, { once: true })
      try {
        const { code, signal } = await proc.exited
        return { code: code ?? -1, stdout, stderr, signal, timedOut }
      } finally {
        clearTimeout(timer)
        o.signal?.removeEventListener('abort', onAbort)
      }
    },
  }
}

/** Runs `sh -c <command>` to completion. */
export function shell(spawner: Spawner, command: string, opts: SpawnOptions): Promise<RunResult> {
  return spawner.run('sh', ['-c', command], opts)
}

/** Starts `sh -c <command>` as a process-group leader. */
export function startShell(spawner: Spawner, command: string, opts: SpawnOptions): RunningProcess {
  return spawner.start('sh', ['-c', command], opts)
}
