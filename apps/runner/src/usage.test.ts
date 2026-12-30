import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { currentUsage, DEFAULT_USAGE_SETTINGS, holdFor } from '@nooted/shared/usage'
import { createSpawner } from './spawn.ts'
import { createUsageReader, parseRateLimitEvent, parseUsageReport } from './usage.ts'

// Captured from `claude -p /usage` (2.1.358), with the text and everything about the account left out.
const CAPTURED = readFileSync(join(import.meta.dirname, '__fixtures__/usage.jsonl'), 'utf8')
const FIVE = Date.parse('2026-12-30T15:10:00Z')
const WEEK = Date.parse('2027-01-05T00:00:00Z')
const NOW = Date.parse('2026-12-30T13:00:00Z')

const dirs: string[] = []
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))

/** A claude that records its arguments and then does what `body` says. */
function stub(body: string) {
  const dir = mkdtempSync(join(tmpdir(), 'stub-usage-'))
  dirs.push(dir)
  const binary = join(dir, 'claude')
  const calls = join(dir, 'calls')
  writeFileSync(binary, `#!/usr/bin/env node\nrequire('fs').appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + '\\n')\n${body}\n`)
  chmodSync(binary, 0o755)
  const read = () => readFileSync(calls, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[])
  return { dir, binary, calls: read }
}
const print = (text: string) => `process.stdout.write(${JSON.stringify(text)})`

describe('reading the usage', () => {
  const spawner = createSpawner({ killGraceMs: 300 })
  const reader = (s: ReturnType<typeof stub>, over: Partial<Parameters<typeof createUsageReader>[0]> = {}) =>
    createUsageReader({ spawner, binary: s.binary, cwd: s.dir, env: { PATH: process.env.PATH }, now: () => NOW, ...over })

  it('reads both windows from the captured output, once for checks close together', async () => {
    const s = stub(print(CAPTURED))
    let now = NOW
    const r = reader(s, { now: () => now })
    const expected = { readAt: NOW, fiveHour: { percent: 72, resetsAt: FIVE }, weekly: { percent: 38, resetsAt: WEEK } }
    assert.deepEqual(await Promise.all([r.read(), r.read()]), [expected, expected])
    assert.equal(s.calls().length, 1)
    assert.ok(s.calls()[0]!.includes('--no-session-persistence') && s.calls()[0]!.includes('/usage') && s.calls()[0]!.includes('--strict-mcp-config'))
    // A clock that stepped back half a second still reuses the reading.
    now -= 500
    await r.read()
    assert.equal(s.calls().length, 1)
    now += 31_000
    await r.read()
    assert.equal(s.calls().length, 2)
  })

  it('gives nothing for a missing report, garbage, a timeout or no binary, and warns once', async () => {
    const warns: string[] = []
    let now = NOW
    const log = { warn: (m: string) => void warns.push(m) }
    for (const [body, extra] of [
      [print('{"type":"result","subtype":"success"}\n'), {}],
      [print('not json at all\n{broken\n'), {}],
      ['setTimeout(() => {}, 30000)', { timeoutMs: 400 }],
    ] as const) {
      assert.equal(await reader(stub(body), extra).read(), null)
    }
    assert.equal(await createUsageReader({ spawner, binary: '/nonexistent/claude', cwd: tmpdir(), env: {}, log }).read(), null)
    const s = stub('')
    const r = reader(s, { log, now: () => now })
    await r.read()
    now += 60_000
    await r.read()
    assert.equal(s.calls().length, 2)
    assert.equal(warns.length, 2)
  })

  it('takes a report without an open window, and none without a plan', () => {
    const report = (limits: unknown) => JSON.stringify({ type: 'assistant', usage_report: { rate_limits: limits === undefined ? null : { limits } } })
    assert.equal(parseUsageReport(report(undefined), NOW), null)
    assert.equal(parseUsageReport(report([]), NOW), null)
    assert.deepEqual(parseUsageReport(report([{ kind: 'session', percent: 0, resets_at: null }, { kind: 'weekly_opus', percent: 99, resets_at: null }]), NOW), {
      readAt: NOW,
      fiveHour: null,
      weekly: null,
    })
  })

  it('counts a window past its reset as unused', () => {
    const usage = parseUsageReport(CAPTURED, NOW)!
    assert.equal(holdFor(usage, DEFAULT_USAGE_SETTINGS, NOW)?.reason, 'five_hour')
    assert.equal(currentUsage(usage, FIVE).fiveHour, null)
    assert.equal(holdFor(usage, DEFAULT_USAGE_SETTINGS, FIVE), null)
  })
})

// MADE UP: no real rate_limit_event has been captured yet, so these are guesses at its shape.
describe('rate_limit_event (made-up examples)', () => {
  const s = 1_800_000_000
  it('reads windows keyed by name, with a fraction and epoch seconds', () => {
    const event = { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.72, resets_at: s }, seven_day: { utilization: 0.38, resets_at: s + 5 } } } }
    assert.deepEqual(parseRateLimitEvent(event), { fiveHour: { percent: 72, resetsAt: s * 1000 }, weekly: { percent: 38, resetsAt: (s + 5) * 1000 } })
  })

  it('reads a list with percentages and ISO times, and one window on its own', () => {
    const iso = '2027-01-05T00:00:00Z'
    assert.deepEqual(parseRateLimitEvent({ unifiedWindows: [{ kind: 'weekly_all', percent: 38, resets_at: iso }] }), { weekly: { percent: 38, resetsAt: WEEK } })
    assert.deepEqual(parseRateLimitEvent({ rate_limit_info: { rateLimitType: 'five_hour', utilization: 72, resetsAt: s } }), { fiveHour: { percent: 72, resetsAt: s * 1000 } })
  })

  it('gives nothing for what it does not understand', () => {
    for (const event of [
      null,
      {},
      { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', resetsAt: s } },
      { rate_limit_info: { rateLimitType: 'seven_day_opus', utilization: 1, resetsAt: s } },
      { unifiedWindows: { five_hour: { utilization: 'high', resets_at: s } } },
    ]) {
      assert.equal(parseRateLimitEvent(event), null, JSON.stringify(event))
    }
  })
})
