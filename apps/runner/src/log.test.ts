import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { originSlug } from './origin.ts'
import { createLogger, createRedactor, redactingSink } from './log.ts'

describe('redaction', () => {
  it('replaces registered secrets, including ones registered later', () => {
    const secrets = ['tok-abcdef']
    const r = createRedactor(() => secrets)
    assert.equal(r.redact('Bearer tok-abcdef!'), 'Bearer [redacted]!')
    secrets.push('later-secret')
    assert.equal(r.redact('x later-secret y tok-abcdef'), 'x [redacted] y [redacted]')
  })

  it('catches a secret split across output chunks', () => {
    const out: string[] = []
    const sink = redactingSink({ write: (c) => out.push(c) }, createRedactor(() => ['supersecret']))
    sink.write('key=super')
    sink.write('secret\nrest')
    sink.end?.()
    assert.equal(out.join(''), 'key=[redacted]\nrest')
  })

  it('writes per-request and runner logs redacted, mode 0600', () => {
    const dir = mkdtempSync(join(tmpdir(), 'runner-log-'))
    const log = createLogger(dir, createRedactor(() => ['s3cr3t-value']), { now: () => new Date(0) })
    const sink = log.forRequest('item1', 'agent')
    sink.write('token s3cr3t-value here\n')
    log.info('using s3cr3t-value')
    const f = join(dir, 'item1', 'agent.log')
    assert.equal(readFileSync(f, 'utf8'), 'token [redacted] here\n')
    assert.equal(statSync(f).mode & 0o777, 0o600)
    assert.match(readFileSync(join(dir, 'runner.log'), 'utf8'), /^1970-01-01T00:00:00.000Z INFO using \[redacted\]\n$/)
    assert.throws(() => log.forRequest('../x', 'a'))
  })

  it('puts a request with an origin under the origin slug, so equal item ids never share a directory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'runner-log-'))
    const log = createLogger(dir, createRedactor(() => []))
    log.forRequest('same', 'agent', 'https://a.test').write('a\n')
    log.forRequest('same', 'agent', 'https://b.test').write('b\n')
    assert.equal(readFileSync(join(dir, originSlug('https://a.test'), 'same', 'agent.log'), 'utf8'), 'a\n')
    assert.equal(readFileSync(join(dir, originSlug('https://b.test'), 'same', 'agent.log'), 'utf8'), 'b\n')
  })
})
