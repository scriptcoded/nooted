import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { classifyTunnelAnswer, waitForTunnel } from './tunnel-ready.ts'
import type { TunnelAnswer } from './tunnel-ready.ts'

const ans = (status: number, headers: Record<string, string> = {}, text = ''): TunnelAnswer => ({ kind: 'answer', status, headers, text })

describe('classifyTunnelAnswer', () => {
  it('knows when the tunnel is not connected yet', () => {
    assert.equal(classifyTunnelAnswer(ans(530)), 'not_connected')
    assert.equal(classifyTunnelAnswer(ans(502, { 'cf-ray': 'a' })), 'not_connected')
    assert.equal(classifyTunnelAnswer(ans(503, { server: 'cloudflare' })), 'not_connected')
    assert.equal(classifyTunnelAnswer(ans(504, { server: 'Cloudflare' })), 'not_connected')
    assert.equal(classifyTunnelAnswer(ans(404, {}, 'error code: 1033')), 'not_connected')
    assert.equal(classifyTunnelAnswer(ans(500, {}, '<h1>Cloudflare Tunnel error</h1>')), 'not_connected')
  })
  it('treats any other answer as up and a failed request as unreachable', () => {
    for (const s of [200, 301, 404, 500]) assert.equal(classifyTunnelAnswer(ans(s)), 'up')
    assert.equal(classifyTunnelAnswer(ans(502)), 'up')
    assert.equal(classifyTunnelAnswer(ans(200, { 'cf-ray': 'a' }, 'error code: 1033')), 'up', 'a success is never "not connected"')
    assert.equal(classifyTunnelAnswer({ kind: 'error', message: 'ENOTFOUND' }), 'unreachable')
  })
})

describe('waitForTunnel', () => {
  it('returns ready after the first good answer, with no real waiting', async () => {
    let n = 0
    const f = (async () => (++n < 3 ? new Response('x', { status: 530 }) : new Response('ok'))) as unknown as typeof fetch
    assert.equal(await waitForTunnel({ url: 'https://x', fetch: f, sleep: async () => {}, now: () => 0 }), 'ready')
    assert.equal(n, 3)
  })
  it('times out after the configured time', async () => {
    let n = 0
    const f = (async () => (++n, new Response('x', { status: 530 }))) as unknown as typeof fetch
    assert.equal(await waitForTunnel({ url: 'https://x', fetch: f, sleep: async () => {}, now: () => 0, timeoutMs: 9000, intervalMs: 3000 }), 'timeout')
    assert.equal(n, 4)
  })
  it('is cancelled by the signal, even with a hung request, leaving no timer', async () => {
    const ac = new AbortController()
    const f = (() => new Promise<Response>(() => {})) as unknown as typeof fetch
    const p = waitForTunnel({ url: 'https://x', fetch: f, signal: ac.signal })
    ac.abort()
    assert.equal(await p, 'cancelled')
    const ac2 = new AbortController()
    const g = (async () => new Response('x', { status: 530 })) as unknown as typeof fetch
    const p2 = waitForTunnel({ url: 'https://x', fetch: g, signal: ac2.signal, intervalMs: 60_000 })
    setTimeout(() => ac2.abort(), 20)
    assert.equal(await p2, 'cancelled')
  })
})

describe('a preview domain router\'s own pages', () => {
  it('are not the app answering', () => {
    assert.equal(classifyTunnelAnswer(ans(404, { 'x-nooted-router': 'no-preview' })), 'not_connected')
    assert.equal(classifyTunnelAnswer(ans(502, { 'x-nooted-router': 'unavailable' })), 'not_connected')
  })
})
