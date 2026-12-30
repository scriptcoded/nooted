import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ACTIVITY_DETAIL_MAX, ACTIVITY_LABELS, ACTIVITY_STALE_MS, ACTIVITY_STATES, WORKING_STATES, isActivityState, isWorkingState } from './activity.ts'

describe('activity', () => {
  it('accepts exactly the defined states', () => {
    for (const s of ACTIVITY_STATES) assert.ok(isActivityState(s))
    for (const s of ['clear', 'Thinking', '', null, 3, undefined]) assert.ok(!isActivityState(s))
  })
  it('working states are a subset, excluding queued, waiting, needs_attention and held', () => {
    for (const s of WORKING_STATES) assert.ok(isActivityState(s) && isWorkingState(s))
    for (const s of ['queued', 'waiting', 'needs_attention', 'held']) assert.ok(!isWorkingState(s))
    assert.equal(WORKING_STATES.length + 4, ACTIVITY_STATES.length)
  })
  it('has a label for each state', () => {
    assert.deepEqual(Object.keys(ACTIVITY_LABELS), [...ACTIVITY_STATES])
    assert.equal(ACTIVITY_LABELS.starting_preview, 'Starting the preview')
  })
  it('exposes the limits', () => {
    assert.equal(ACTIVITY_DETAIL_MAX, 120)
    assert.equal(ACTIVITY_STALE_MS, 60_000)
  })
})
