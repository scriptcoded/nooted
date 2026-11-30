import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { normalizeOrigin, originSlug, sameOrigin } from './origin.ts'

describe('normalizeOrigin', () => {
  it('canonicalises', () => {
    assert.equal(normalizeOrigin('https://Nooted.Example.com/'), 'https://nooted.example.com')
    assert.equal(normalizeOrigin('https://nooted.example.com:443/some/path?x=1'), 'https://nooted.example.com')
    assert.equal(normalizeOrigin('http://localhost:4800'), 'http://localhost:4800')
    assert.equal(normalizeOrigin('http://localhost:80'), 'http://localhost')
  })
  it('rejects non-http, credentials and garbage', () => {
    assert.throws(() => normalizeOrigin('ftp://x'))
    assert.throws(() => normalizeOrigin('https://user:pw@x.example'))
    assert.throws(() => normalizeOrigin('not a url'))
  })
})

describe('sameOrigin', () => {
  it('compares scheme, host and port exactly', () => {
    assert.equal(sameOrigin('https://a.example', 'https://a.example/'), true)
    assert.equal(sameOrigin('https://a.example', 'http://a.example'), false)
    assert.equal(sameOrigin('https://a.example', 'https://a.example:8443'), false)
    assert.equal(sameOrigin('https://a.example', 'https://b.example'), false)
    assert.equal(sameOrigin('https://a.example', 'nonsense'), false)
  })
})

describe('originSlug', () => {
  it('is stable, safe and distinct per origin', () => {
    const a = originSlug('https://a.example')
    assert.equal(a, originSlug('https://A.example/'))
    assert.match(a, /^[a-z0-9._-]+$/)
    const all = new Set(['https://a.example', 'http://a.example', 'https://a.example:8443', 'https://b.example', 'http://localhost:4800', 'http://localhost:4801'].map(originSlug))
    assert.equal(all.size, 6)
  })
})
