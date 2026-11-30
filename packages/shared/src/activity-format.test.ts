import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { formatElapsed, formatElapsedShort, formatLastSeen } from './activity-format.ts'

describe('activity-format', () => {
  it('formats elapsed time', () => {
    assert.equal(formatElapsed(0), '0s')
    assert.equal(formatElapsed(14_999), '14s')
    assert.equal(formatElapsed(134_000), '2m 14s')
    assert.equal(formatElapsed(3_900_000), '1h 5m')
    assert.equal(formatElapsed(-5000), '0s')
  })
  it('formats short elapsed time', () => {
    assert.equal(formatElapsedShort(-1), '<1m')
    assert.equal(formatElapsedShort(59_000), '<1m')
    assert.equal(formatElapsedShort(180_000), '3m')
    assert.equal(formatElapsedShort(3_900_000), '1h 5m')
  })
  it('formats last seen', () => {
    assert.equal(formatLastSeen(-1), 'just now')
    assert.equal(formatLastSeen(9_000), 'just now')
    assert.equal(formatLastSeen(45_000), '45s ago')
    assert.equal(formatLastSeen(180_000), '3m ago')
    assert.equal(formatLastSeen(7_300_000), '2h ago')
    assert.equal(formatLastSeen(3 * 86_400_000), '3d ago')
  })
})
