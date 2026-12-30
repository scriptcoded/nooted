import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { currentUsage, DEFAULT_USAGE_SETTINGS, goHoldFor, holdFor, WEEK_MS, weeklyMark, type GoUsage, type Usage } from './usage.ts'

// The week of the design's table: Tue 29 Dec 01:00 to Tue 5 Jan 01:00, Stockholm time (UTC+1).
const local = (month: number, day: number, hour: number, minute = 0) => Date.UTC(month === 12 ? 2026 : 2027, month - 1, day, hour - 1, minute)
const RESET = local(1, 5, 1)

const usage = (weekly: number | null, five: number | null = null, fiveReset = 0): Usage => ({
  readAt: 0,
  weekly: weekly === null ? null : { percent: weekly, resetsAt: RESET },
  fiveHour: five === null ? null : { percent: five, resetsAt: fiveReset },
})
const hold = (now: number, u: Usage, settings = DEFAULT_USAGE_SETTINGS) => holdFor(u, settings, now)

describe('holdFor', () => {
  it('matches the table of the design', () => {
    const rows: [string, number, Usage, ReturnType<typeof holdFor>][] = [
      ['day 1', local(12, 29, 9), usage(20), { reason: 'weekly', until: local(12, 29, 9, 24) }],
      ['under both', local(12, 30, 13, 45), usage(34, 50, local(12, 30, 16)), null],
      ['day 2', local(12, 30, 14), usage(50), { reason: 'weekly', until: local(12, 31, 11, 48) }],
      ['the owner used more', local(12, 30, 18), usage(55), { reason: 'weekly', until: local(12, 31, 20, 12) }],
      ['both, 5-hour later', local(12, 30, 14), usage(38, 70, local(12, 30, 16, 10)), { reason: 'five_hour', until: local(12, 30, 16, 10) }],
      ['near the end', local(1, 3, 10), usage(93), { reason: 'weekly', until: local(1, 3, 12, 2) }],
      ['above the cap', local(1, 3, 10), usage(96), { reason: 'weekly', until: RESET }],
      ['under the cap', local(1, 4, 1), usage(94), null],
      ['both, weekly later', local(1, 4, 22), usage(97, 80, local(1, 5, 0, 30)), { reason: 'weekly', until: RESET }],
    ]
    for (const [name, now, u, expected] of rows) {
      const got = hold(now, u)
      assert.equal(got?.reason, expected?.reason, name)
      // The table is to the minute.
      if (expected) assert.ok(Math.abs(got!.until - expected.until) < 60_000, `${name}: ${new Date(got!.until).toISOString()}`)
    }
    assert.ok(Math.abs(weeklyMark(local(12, 30, 14), RESET, 15) - 37) < 0.1)
  })

  it('starts just after the computed time, and after the last reset of the table', () => {
    const now = local(12, 30, 14)
    const { until } = hold(now, usage(50))!
    assert.equal(hold(until, usage(50))?.until, until)
    assert.equal(hold(until + 1000, usage(50)), null)
    assert.equal(hold(RESET, usage(97, 80, local(1, 5, 0, 30))), null)
  })

  it('holds with usage exactly at a mark', () => {
    const now = local(12, 30, 14)
    assert.equal(hold(now, usage(weeklyMark(now, RESET, 15)))?.reason, 'weekly')
    assert.equal(hold(now, usage(null, 60, now + 1000))?.reason, 'five_hour')
    assert.equal(hold(now, usage(null, 59, now + 1000)), null)
  })

  it('takes a setting of 0', () => {
    const now = local(12, 30, 14)
    const even = { fiveHourMark: 60, aheadOfPace: 0 }
    assert.equal(hold(now, usage(20), even), null)
    assert.equal(hold(now, usage(25), even)?.until, RESET - WEEK_MS + 0.25 * WEEK_MS)
    assert.equal(hold(now, usage(null, 0, now + 1000), { fiveHourMark: 0, aheadOfPace: 15 })?.reason, 'five_hour')
  })

  it('does not hold with no readings or no open window', () => {
    assert.equal(holdFor(null, DEFAULT_USAGE_SETTINGS, 0), null)
    assert.equal(holdFor(undefined, DEFAULT_USAGE_SETTINGS, 0), null)
    assert.equal(hold(local(12, 30, 14), usage(null)), null)
  })

  it('counts a window past its reset as unused, and moves the week on', () => {
    const now = local(12, 30, 14)
    assert.equal(hold(now, usage(null, 90, now)), null)
    const later = currentUsage(usage(99), RESET + 2 * WEEK_MS + 1)
    assert.deepEqual(later.weekly, { percent: 0, resetsAt: RESET + 3 * WEEK_MS })
    assert.equal(hold(RESET, usage(99)), null)
  })
})

describe("goHoldFor, Go's limits", () => {
  const now = local(12, 30, 12)
  const win = (percent: number, resetsAt: number, limited?: boolean) => ({ percent, resetsAt, ...(limited ? { limited } : {}) })
  const go = (p: Partial<GoUsage>): GoUsage => ({ readAt: now, fiveHour: null, weekly: null, monthly: null, ...p })

  it('waits at 90% of any window, until its reset', () => {
    assert.equal(goHoldFor(go({ fiveHour: win(89, now + 1000), weekly: win(89, now + 2000), monthly: win(89, now + 3000) }), now), null)
    assert.deepEqual(goHoldFor(go({ fiveHour: win(90, now + 1000) }), now), { reason: 'go_five_hour', until: now + 1000 })
    assert.deepEqual(goHoldFor(go({ weekly: win(95, now + 2000) }), now), { reason: 'go_weekly', until: now + 2000 })
  })

  it('takes the window that resets last, and one that Go refuses at', () => {
    assert.deepEqual(goHoldFor(go({ fiveHour: win(99, now + 1000), monthly: win(91, now + 9000) }), now), { reason: 'go_monthly', until: now + 9000 })
    assert.deepEqual(goHoldFor(go({ weekly: win(50, now + 2000, true) }), now), { reason: 'go_weekly', until: now + 2000 })
  })

  it('counts a window past its reset, and unknown usage, as nothing', () => {
    assert.equal(goHoldFor(go({ weekly: win(100, now, true) }), now), null)
    assert.equal(goHoldFor(null, now), null)
  })
})
