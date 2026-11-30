import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { gzipSync } from 'node:zlib'
import { createFsBlobStore } from '../blobs.ts'
import { createReportStore } from './report-store.ts'

const legacy = (note: string) => gzipSync(Buffer.from(JSON.stringify({ note, url: 'https://x' })))

describe('report store', () => {
  it('keeps two comments of one request apart, and caches each by comment id', async () => {
    const blobs = createFsBlobStore(await mkdtemp(join(tmpdir(), 'nooted-store-blobs-')))
    await blobs.put('a.json.gz', legacy('original'))
    await blobs.put('b.json.gz', legacy('follow-up'))
    let gets = 0
    const get = blobs.get
    blobs.get = (k) => (gets++, get(k))
    const store = createReportStore({ blobs })
    const original = await store.loadReport({ id: 'item-1', blobKey: 'a.json.gz' })
    const followUp = await store.loadReport({ id: 'comment-2', blobKey: 'b.json.gz' })
    assert.equal(original.kind === 'legacy' && original.note, 'original')
    assert.equal(followUp.kind === 'legacy' && followUp.note, 'follow-up')
    assert.equal(store.stats().entries, 2)
    await store.loadReport({ id: 'item-1', blobKey: 'a.json.gz' })
    await store.loadReport({ id: 'comment-2', blobKey: 'b.json.gz' })
    assert.equal(gets, 2) // second round answered from the cache
  })

  it('throws when the blob is missing', async () => {
    const blobs = createFsBlobStore(await mkdtemp(join(tmpdir(), 'nooted-store-blobs-')))
    await assert.rejects(createReportStore({ blobs }).loadReport({ id: 'x', blobKey: 'missing' }), /missing/)
  })
})
