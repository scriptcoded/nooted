import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { originSlug } from './origin.ts'

/** Where process output and runner messages go. `end` flushes any buffered partial line. */
export type LogSink = {
  write(chunk: string): void
  end?(): void
}

export type Redactor = {
  /** Replaces every currently registered secret in `text` with `[redacted]`. */
  redact(text: string): string
}

/**
 * `secrets` is called on every redaction so secrets registered later (tokens
 * obtained after start-up, per-session secrets) are covered. Empty strings and
 * very short values (< 4 chars) are ignored to avoid shredding the log.
 */
export function createRedactor(secrets: () => string[]): Redactor {
  return {
    redact(text) {
      let out = text
      // Longest first so a secret that contains another is replaced whole.
      const list = [...new Set(secrets().filter((s) => s.length >= 4))].sort((a, b) => b.length - a.length)
      for (const s of list) out = out.split(s).join('[redacted]')
      return out
    },
  }
}

/** Wraps a sink so chunks are redacted per complete line (a secret split across chunks is still caught). */
export function redactingSink(inner: LogSink, redactor: Redactor): LogSink {
  let pending = ''
  return {
    write(chunk) {
      pending += chunk
      const idx = pending.lastIndexOf('\n')
      if (idx === -1) return
      const complete = pending.slice(0, idx + 1)
      pending = pending.slice(idx + 1)
      inner.write(redactor.redact(complete))
    },
    end() {
      if (pending) inner.write(redactor.redact(pending))
      pending = ''
      inner.end?.()
    },
  }
}

/** Appends to a file (creating parent dirs), mode 0600. Unredacted: wrap with redactingSink. */
export function fileSink(file: string): LogSink {
  let ready = false
  return {
    write(chunk) {
      if (!ready) {
        mkdirSync(dirname(file), { recursive: true })
        ready = true
      }
      appendFileSync(file, chunk, { mode: 0o600 })
    },
  }
}

export type Logger = {
  /** Runner-level log line (<logDir>/runner.log), timestamped, also redacted. */
  info(message: string): void
  warn(message: string): void
  error(message: string): void
  /**
   * Redacted sink writing <logDir>/<originSlug>/<itemId>/<name>.log (e.g. 'agent', 'preview', 'tunnel'), or
   * <logDir>/<itemId>/<name>.log when there is no origin (init). Pass to spawn opts.logTo.
   */
  forRequest(itemId: string, name: string, origin?: string): LogSink
}

export function createLogger(
  logDir: string,
  redactor: Redactor,
  opts: { now?: () => Date; echo?: (line: string) => void } = {},
): Logger {
  const now = opts.now ?? (() => new Date())
  const runnerSink = redactingSink(fileSink(join(logDir, 'runner.log')), redactor)
  const line = (level: string, message: string) => {
    const text = `${now().toISOString()} ${level} ${message}\n`
    runnerSink.write(text)
    opts.echo?.(redactor.redact(text))
  }
  return {
    info: (m) => line('INFO', m),
    warn: (m) => line('WARN', m),
    error: (m) => line('ERROR', m),
    forRequest(itemId, name, origin) {
      if (!/^[\w.-]+$/.test(itemId) || !/^[\w.-]+$/.test(name)) throw new Error('Invalid log path component')
      const dir = origin ? join(logDir, originSlug(origin), itemId) : join(logDir, itemId)
      return redactingSink(fileSink(join(dir, `${name}.log`)), redactor)
    },
  }
}
