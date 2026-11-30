import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { sniffImageType } from './image-type.ts'

describe('sniffImageType', () => {
  it('detects PNG, JPEG and WebP', () => {
    assert.equal(sniffImageType(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), 'image/png')
    assert.equal(sniffImageType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg')
    assert.equal(sniffImageType(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), 'image/webp')
  })
  it('rejects everything else', () => {
    assert.equal(sniffImageType(Buffer.from('GIF89a')), null)
    assert.equal(sniffImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), null)
    assert.equal(sniffImageType(Buffer.from('RIFF\0\0\0\0WAVE')), null)
    assert.equal(sniffImageType(new Uint8Array()), null)
  })
})
