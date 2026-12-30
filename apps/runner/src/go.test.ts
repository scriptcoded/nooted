import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { createGoAccess, fetchGoUsage, GO_USAGE_URL, goCost, goKeyFile, isPeak, parseGoUsage, readGoKey, removeGoKey, writeGoKey } from './go.ts'

const dir = mkdtempSync(join(tmpdir(), 'go-'))
after(() => rmSync(dir, { recursive: true, force: true }))

const meter = (percent: number, status = 'ok') => ({ status, percent, resetsAt: '2027-01-04T00:00:00.000Z' })
const body = { usage: { rolling: meter(12), weekly: meter(91), monthly: meter(100, 'rate-limited') } }
const resetsAt = Date.parse('2027-01-04T00:00:00.000Z')
const answer = (status: number, json: unknown = body) => (async () => new Response(JSON.stringify(json), { status })) as typeof fetch

describe('the Go key', () => {
  it('is kept in a file only its owner can read, and can be removed', () => {
    const file = goKeyFile(join(dir, 'config'))
    assert.equal(readGoKey(file), null)
    writeGoKey(file, 'oc_sk_one')
    writeGoKey(file, 'oc_sk_two')
    assert.equal(readGoKey(file), 'oc_sk_two')
    assert.equal(statSync(file).mode & 0o777, 0o600)
    assert.equal(readFileSync(file, 'utf8'), 'oc_sk_two\n')
    assert.equal(removeGoKey(file), true)
    assert.equal(removeGoKey(file), false)
  })
})

describe("Go's usage", () => {
  it('reads the three meters', () => {
    assert.deepEqual(parseGoUsage(body, 7), {
      readAt: 7,
      fiveHour: { percent: 12, resetsAt },
      weekly: { percent: 91, resetsAt },
      monthly: { percent: 100, resetsAt, limited: true },
    })
    for (const bad of [null, {}, { usage: {} }, { usage: { rolling: { percent: '1', resetsAt: 'x' } } }, { usage: { weekly: { percent: 1, resetsAt: 'soon' } } }]) {
      assert.equal(parseGoUsage(bad, 1), null, JSON.stringify(bad))
    }
  })

  it('asks with the key, and says when the key is not taken', async () => {
    let asked: [string, string | null] | null = null
    const read = await fetchGoUsage('oc_sk_k', {
      fetch: (async (url, init) => {
        asked = [String(url), new Headers(init?.headers).get('authorization')]
        return new Response(JSON.stringify(body))
      }) as typeof fetch,
    })
    assert.equal(read.kind, 'ok')
    assert.deepEqual(asked, [GO_USAGE_URL, 'Bearer oc_sk_k'])
    assert.deepEqual(await fetchGoUsage('k', { fetch: answer(401) }), { kind: 'rejected', status: 401 })
    assert.deepEqual(await fetchGoUsage('k', { fetch: answer(403) }), { kind: 'rejected', status: 403 })
    assert.equal((await fetchGoUsage('k', { fetch: answer(500) })).kind, 'failed')
    const thrown = await fetchGoUsage('oc_sk_secret', { fetch: (async () => Promise.reject(new Error('no route for oc_sk_secret'))) as typeof fetch })
    assert.deepEqual(thrown, { kind: 'failed', problem: 'no route for [redacted]' })
  })

  it('shares a reading for 30 seconds, and reads again for another key', async () => {
    let calls = 0
    let clock = 1000
    const warnings: string[] = []
    const access = createGoAccess({
      keyFile: join(dir, 'shared.key'),
      configDir: dir,
      now: () => clock,
      log: { warn: (m) => warnings.push(m) },
      fetch: (async () => (calls++, new Response('', { status: 500 }))) as typeof fetch,
    })
    await access.usage('a')
    await access.usage('a')
    assert.equal(calls, 1)
    await access.usage('b')
    clock += 30_000
    await access.usage('b')
    assert.equal(calls, 3)
    assert.equal(warnings.length, 1)
  })
})

describe('the cost of a Go turn', () => {
  // Wednesday 30 December 2026.
  const noon = Date.UTC(2026, 11, 30, 12)
  const result = (modelUsage: object) => [{ type: 'result', modelUsage }]
  const million = { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadInputTokens: 1_000_000, cacheCreationInputTokens: 1_000_000 }

  it('is counted from the tokens at list price, with cache writes as input', () => {
    assert.equal(goCost(result({ 'deepseek-v4.1-flash': million }), noon, noon).toFixed(3), '0.903')
    // A model that isn't listed is not free.
    assert.equal(goCost(result({ 'something-else': million }), noon, noon).toFixed(3), '0.903')
    assert.equal(goCost([], noon, noon), 0)
  })

  it('is double when the turn starts or ends in peak hours', () => {
    const peak = Date.UTC(2026, 11, 30, 7)
    assert.equal(goCost(result({ 'deepseek-v4.1-flash': million }), peak, noon).toFixed(3), '1.806')
    assert.deepEqual([0, 1, 3, 4, 5, 6, 9, 10].map((h) => isPeak(Date.UTC(2026, 11, 30, h))), [false, true, true, false, false, true, true, false])
    assert.equal(isPeak(Date.UTC(2027, 0, 2, 7)), false)
  })

  it('is counted from the single messages of a turn without a result', () => {
    const message = (id: string) => ({ type: 'assistant', message: { id, model: 'deepseek-v4.1-flash', usage: { input_tokens: 1_000_000, output_tokens: 0 } } })
    assert.equal(goCost([message('a'), message('a'), message('b')], noon, noon).toFixed(3), '0.300')
  })
})
