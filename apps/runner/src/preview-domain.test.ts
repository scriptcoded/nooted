import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { checkPreviewDomain, previewHostFor, previewName, readTunnelId } from './preview-domain.ts'
import { createStateStore, requestKey } from './state.ts'

const dir = mkdtempSync(join(tmpdir(), 'preview-domain-'))
after(() => rmSync(dir, { recursive: true, force: true }))

const TUNNEL_ID = '0b5c6f2a-1d3e-4a7b-9c8d-2e4f6a8b0c1d'
const ORIGIN = 'https://nooted.test'

describe('preview names', () => {
  it('are nooted- plus 26 base32 characters carrying all 16 random bytes', () => {
    assert.equal(previewName(() => new Uint8Array(16)), `nooted-${'a'.repeat(26)}`)
    // The last character holds the 3 bits left over.
    assert.equal(previewName(() => new Uint8Array(16).fill(255)), `nooted-${'7'.repeat(25)}4`)
    let asked = 0
    previewName((n) => new Uint8Array((asked = n)))
    assert.equal(asked, 16)
    for (let i = 0; i < 16; i++) {
      for (let bit = 0; bit < 8; bit++) {
        const bytes = new Uint8Array(16)
        bytes[i] = 1 << bit
        assert.notEqual(previewName(() => bytes), `nooted-${'a'.repeat(26)}`, `byte ${i} bit ${bit} is lost`)
      }
    }
  })

  it('do not repeat', () => {
    const names = new Set(Array.from({ length: 1000 }, () => previewName()))
    assert.equal(names.size, 1000)
    for (const n of names) assert.match(n, /^nooted-[a-z2-7]{26}$/)
  })

  it('are added to a request from an old state file, kept, and replaced when the domain changes', () => {
    const file = join(dir, 'state.json')
    const key = requestKey(ORIGIN, 'r1')
    writeFileSync(file, JSON.stringify({ version: 2, projects: {}, requests: { [key]: { origin: ORIGIN, itemId: 'r1', phase: 'review', previewUrl: null } } }))
    const state = createStateStore(file)
    state.load()
    assert.equal(state.get(key)!.previewHost, undefined)
    assert.equal(previewHostFor(state, undefined, key), undefined)
    const host = previewHostFor(state, 'a.example.com', key)!
    assert.match(host, /^nooted-[a-z2-7]{26}\.a\.example\.com$/)
    assert.equal(previewHostFor(state, 'a.example.com', key), host)
    const reread = createStateStore(file)
    reread.load()
    assert.equal(reread.get(key)!.previewHost, host)
    assert.match(previewHostFor(reread, 'example.com', key)!, /^nooted-[a-z2-7]{26}\.example\.com$/)
  })
})

describe('readTunnelId', () => {
  const write = (text: string) => {
    const file = join(dir, `cred-${Math.random().toString(36).slice(2)}.json`)
    writeFileSync(file, text)
    return file
  }
  it('reads the id and never quotes the file in errors', () => {
    assert.equal(readTunnelId(write(JSON.stringify({ TunnelID: TUNNEL_ID, TunnelSecret: 'c2VjcmV0' }))), TUNNEL_ID)
    for (const text of ['{"TunnelSecret": "c2VjcmV0"', '{"TunnelSecret":"c2VjcmV0"}', '{"TunnelID":"c2VjcmV0"}', 'null', 'c2VjcmV0']) {
      assert.throws(
        () => readTunnelId(write(text)),
        (e: Error) => !e.message.includes('c2VjcmV0'),
      )
    }
    assert.throws(() => readTunnelId(join(dir, 'missing.json')), /cannot be read \(ENOENT\)/)
  })
})

describe('domain check', () => {
  type Reply = (nonce: string) => Response | Error
  const dnsFailure = () => Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } })
  const own: Reply = (nonce) => new Response(nonce, { headers: { 'x-nooted-router': 'check', 'x-nooted-check': nonce } })
  const otherRunner: Reply = () => new Response('There is no preview here.\n', { status: 404, headers: { 'x-nooted-router': 'no-preview' } })
  const notConnected: Reply = () => new Response('error code: 1033', { status: 530 })

  async function check(replies: Reply[], opts: { signal?: AbortSignal; sleep?: () => Promise<void> } = {}) {
    const logs: string[] = []
    const urls: string[] = []
    let nonce = ''
    let registered = 0
    await checkPreviewDomain({
      domain: 'example.com',
      tunnelId: TUNNEL_ID,
      logFile: '/logs/tunnel.log',
      signal: opts.signal ?? new AbortController().signal,
      router: {
        registerCheck: (_host, n) => {
          nonce = n
          registered++
          return () => void registered--
        },
      },
      log: { info: (m) => logs.push(`INFO ${m}`), warn: (m) => logs.push(`WARN ${m}`) },
      sleep: opts.sleep ?? (async () => {}),
      attempts: 3,
      fetch: (async (url: string) => {
        urls.push(url)
        const r = replies[Math.min(urls.length, replies.length) - 1]!(nonce)
        if (r instanceof Error) throw r
        return r
      }) as unknown as typeof fetch,
    })
    assert.equal(registered, 0, 'the check name is removed again')
    return { logs, urls }
  }

  it('passes when this runner answers, also after a slow start', async () => {
    const r = await check([notConnected, own])
    assert.deepEqual(r.logs, ['INFO Preview domain example.com reaches this runner'])
    assert.equal(r.urls.length, 2)
    assert.match(r.urls[0]!, /^https:\/\/nooted-[a-z2-7]{26}\.example\.com\/$/)
  })

  it('warns once, saying what is wrong', async () => {
    const cases: [Reply, RegExp][] = [
      [dnsFailure, /^WARN \*\.example\.com does not resolve\. Add a proxied CNAME record with name \* .*0b5c6f2a-.*\.cfargotunnel\.com/],
      [notConnected, /^WARN The tunnel is not connected.*\/logs\/tunnel\.log/],
      [otherRunner, /^WARN Another Nooted runner is connected to the same tunnel/],
      [() => new Response('parked', { status: 200 }), /^WARN Something else answered.*HTTP 200/],
      [() => Object.assign(new TypeError('fetch failed'), { cause: { code: 'CERT_HAS_EXPIRED' } }), /^WARN Something else answered.*CERT_HAS_EXPIRED/],
    ]
    for (const [reply, expected] of cases) {
      const r = await check([reply])
      assert.equal(r.logs.length, 1)
      assert.match(r.logs[0]!, expected)
      assert.equal(r.urls.length, 3)
    }
  })

  it('warns about another runner even when a later try reaches this one', async () => {
    const r = await check([otherRunner, own])
    assert.match(r.logs.join(), /Another Nooted runner/)
    assert.equal(r.logs.length, 1)
  })

  it('stops silently when aborted', async () => {
    const ac = new AbortController()
    const r = await check([notConnected], { signal: ac.signal, sleep: async () => ac.abort() })
    assert.deepEqual(r.logs, [])
    assert.equal(r.urls.length, 1)
  })
})
