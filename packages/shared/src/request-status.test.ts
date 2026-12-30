import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ACTIVITY_STATES } from './activity.ts'
import { formatHoldTime, formatRunning, previewFact, requestStatus, requestTitle, type RequestStatusInput } from './request-status.ts'

// The hold times are shown in the viewer's zone, so the tests fix one.
process.env.TZ = 'Europe/Stockholm'

const NOW = 1_000_000_000
const act = (state: string, extra: object = {}) => ({ state, detail: null, since: NOW - 192_000, heartbeatAt: NOW - 1000, stale: false, ...extra })
const view = (over: Partial<RequestStatusInput>) =>
  requestStatus({ status: 'in_progress', activity: null, previewUrl: 'https://p.test', previewStatus: 'ready', round: 2, now: NOW, ...over })

describe('requestStatus', () => {
  it('asks for a reply, and to start when nothing has been said', () => {
    const q = view({ status: 'new', activity: act('waiting'), round: null })
    assert.deepEqual([q.kind, q.icon, q.title, q.main, q.approve, q.group], ['question', 'turn', 'Your turn: answer the agent', 'start', null, 'needs_you'])
    const s = view({ status: 'new', round: null })
    assert.deepEqual([s.kind, s.title, s.main, s.group], ['start', 'Your turn: start the work', 'start', 'needs_you'])
  })

  it('shows work with its elapsed time, and blocks Approve with the reason', () => {
    const w = view({ activity: act('implementing') })
    assert.deepEqual([w.icon, w.title, w.text], ['spinner', 'The agent is making the change', 'Round 2, running for 3 min 12 s. Nothing for you to do.'])
    assert.equal(w.approve, 'blocked')
    assert.equal(w.hint, 'You can approve when the agent is done. The preview may break while it works.')
    assert.equal(w.group, 'agent')
    assert.equal(view({ activity: act('queued') }).text, 'Round 2, waiting for 3 min 12 s. Nothing for you to do.')
    assert.equal(view({ activity: act('implementing'), round: null }).text, 'Running for 3 min 12 s. Nothing for you to do.')
  })

  it('asks to try the round, by what the preview can do', () => {
    const r = view({ activity: act('waiting') })
    assert.deepEqual([r.icon, r.title, r.main, r.approve], ['turn', 'Your turn: try round 2', 'open_preview', 'offered'])
    assert.equal(r.placeholder, 'Or say what’s still off, and round 3 starts')
    assert.equal(view({ activity: act('waiting'), round: null }).title, 'Your turn: try the change')
    const none = view({ activity: act('waiting'), previewUrl: null, previewStatus: null })
    assert.deepEqual([none.title, none.main, none.approve], ['Your turn: review round 2', null, 'offered'])
    const connecting = view({ activity: act('waiting'), previewStatus: 'connecting' })
    assert.deepEqual([connecting.icon, connecting.main], ['wait', null])
    const broken = view({ activity: act('waiting'), previewStatus: 'unreachable' })
    assert.deepEqual([broken.kind, broken.icon, broken.main, broken.approve], ['attention', 'alert', 'ask_restart', 'regardless'])
  })

  it('says what needs attention', () => {
    const a = view({ activity: act('needs_attention', { detail: 'The preview did not start' }) })
    assert.deepEqual([a.title, a.main, a.approve, a.group], ['Needs attention: the preview did not start', 'retry', 'regardless', 'needs_you'])
    assert.equal(view({ activity: act('needs_attention', { detail: 'Needs your attention' }) }).title, 'Needs attention')
    assert.equal(view({ status: 'new', activity: act('needs_attention') }).approve, null)
  })

  it('never looks busy, or like your turn, when the runner is silent', () => {
    for (const state of ACTIVITY_STATES) {
      for (const status of ['new', 'in_progress', 'approved']) {
        const v = view({ status, activity: act(state, { stale: true, heartbeatAt: NOW - 180_000 }) })
        assert.equal(v.title, 'Runner not responding')
        assert.match(v.text, /^Last seen 3m ago\./)
        assert.equal(v.icon, 'alert')
      }
    }
  })

  it('approved: waits, then shows what runs, and offers nothing', () => {
    for (const activity of [null, act('waiting'), act('testing'), act('releasing')]) {
      const v = view({ status: 'approved', activity })
      assert.equal(v.kind, 'approved')
      assert.equal(v.main, null)
      assert.equal(v.approve, null)
    }
    assert.equal(view({ status: 'approved', activity: act('testing') }).title, 'The tests are running')
  })

  it('done: only says what is known about deployments', () => {
    assert.equal(view({ status: 'done' }).title, 'Done')
    const plain = view({ status: 'done', merged: true })
    assert.deepEqual([plain.title, plain.group], ['Merged', 'done'])
    assert.doesNotMatch(plain.title + plain.text, /dev|production/i)
    const dep = (release: 'github_release' | 'push_to_main', devLive: boolean, productionLive: boolean) => view({ status: 'done', deployment: { release, devLive, productionLive } })
    assert.deepEqual(
      [dep('github_release', true, false).title, dep('github_release', true, false).text, dep('github_release', true, false).group],
      ['Merged and live on dev', 'Goes to production with the next GitHub release.', 'dev_only'],
    )
    const push = dep('push_to_main', true, false)
    assert.equal(push.title, 'Merged, releasing to production')
    assert.notEqual(push.group, 'dev_only')
    assert.doesNotMatch(push.text, /GitHub/)
    assert.deepEqual([dep('push_to_main', true, true).title, dep('github_release', true, true).group], ['Live in production', 'production'])
  })

  it('done: words and groups every release model and value', () => {
    const rows = [
      ['github_release', false, false, 'Merged', 'done'],
      ['github_release', true, false, 'Merged and live on dev', 'dev_only'],
      ['github_release', false, true, 'Live in production', 'production'],
      ['github_release', true, true, 'Live in production', 'production'],
      ['push_to_main', false, false, 'Merged, releasing to production', 'done'],
      ['push_to_main', true, false, 'Merged, releasing to production', 'done'],
      ['push_to_main', false, true, 'Live in production', 'production'],
      ['push_to_main', true, true, 'Live in production', 'production'],
    ] as const
    for (const [release, devLive, productionLive, title, group] of rows) {
      const v = view({ status: 'done', merged: true, deployment: { release, devLive, productionLive } })
      assert.deepEqual([v.title, v.group], [title, group], `${release} ${devLive} ${productionLive}`)
    }
  })

  it('uses yellow only for a turn and the alert only when something is wrong', () => {
    for (const status of ['new', 'in_progress', 'approved', 'done', 'dismissed']) {
      for (const activity of [null, ...ACTIVITY_STATES.map((s) => act(s))]) {
        const v = view({ status, activity })
        assert.equal(v.icon === 'turn', v.title.startsWith('Your turn'), v.title)
        assert.equal(v.icon === 'alert', v.title.startsWith('Needs attention'), v.title)
        assert.ok(v.title)
      }
    }
  })
})

it('formatRunning', () => {
  assert.deepEqual([-5, 12_000, 192_000, 3_900_000].map(formatRunning), ['0 s', '12 s', '3 min 12 s', '1 h 5 min'])
})

it('previewFact leaves finished requests alone', () => {
  assert.equal(previewFact({ status: 'in_progress', previewUrl: 'x', previewStatus: 'ready' }), 'Preview running')
  assert.equal(previewFact({ status: 'done', previewUrl: 'x', previewStatus: 'ready' }), null)
  assert.equal(previewFact({ status: 'new', previewUrl: null }), null)
})

it('requestTitle takes the first sentence', () => {
  assert.equal(requestTitle('The discard pile is hard to see on small phones [1]. I keep snapping the wrong card.'), 'The discard pile is hard to see on small phones')
  assert.equal(requestTitle('Hi! Make it pink\nplease'), 'Hi! Make it pink')
  assert.equal(requestTitle('Move v1.2 down'), 'Move v1.2 down')
  assert.equal(requestTitle('[1] [2]'), 'Request without text')
  assert.equal(requestTitle('x'.repeat(300)).length, 110)
})

describe('a held request', () => {
  // Wednesday 30 Dec 2026, 14:00 in Stockholm.
  const at = (month: number, day: number, hour: number, minute = 0) => Date.UTC(month === 12 ? 2026 : 2027, month - 1, day, hour - 1, minute)
  const now = at(12, 30, 14)
  const held = (holdUntil: number, over: Partial<RequestStatusInput> = {}, extra: object = {}) =>
    view({ activity: act('held', { heartbeatAt: now - 1000, holdReason: 'weekly', holdUntil, ...extra }), now, ...over })

  it('says when, to the hour for the week and to the minute for the 5-hour limit', () => {
    assert.equal(held(at(12, 30, 16, 10), {}, { holdReason: 'five_hour' }).title, 'Waiting until around 16:10')
    assert.equal(held(at(12, 30, 15, 38)).title, 'Waiting until around 16:00')
    assert.equal(held(at(12, 31, 11, 48)).title, 'Waiting until tomorrow, around 12:00')
    assert.equal(held(at(12, 31, 23, 40)).title, 'Waiting until Friday, around 00:00')
    assert.equal(held(at(1, 5, 1)).title, 'Waiting until Tuesday, around 01:00')
    assert.equal(held(at(1, 6, 13)).title, 'Waiting until next Wednesday, around 13:00')
    assert.equal(formatHoldTime(at(12, 30, 23, 45), 'weekly', now), 'tomorrow, around 00:00')
    // A monthly limit of Go can be weeks away, and its time is exact.
    assert.equal(formatHoldTime(at(1, 14, 10, 40), 'go_monthly', now), 'on 14 January, around 10:40')
  })

  it('waits in its own group and says why in plain words', () => {
    const v = held(at(1, 6, 23))
    assert.deepEqual([v.kind, v.icon, v.group], ['held', 'wait', 'waiting'])
    assert.equal(v.text, 'Round 2 starts by itself then. The agent has a weekly limit, and a lot of it is already used, so new work is being spread out. You can still comment.')
    assert.deepEqual([v.main, v.approve], ['open_preview', 'offered'])
    assert.equal(held(at(1, 1, 10), { releaseFailed: true }).approve, null)
  })

  it('offers no approval before a round has been reviewed', () => {
    const first = held(at(12, 31, 10), { round: 1, previewUrl: null, previewStatus: null })
    assert.deepEqual([first.approve, first.main], [null, null])
    assert.match(first.text, /^Round 1 starts by itself then\./)
    const reply = held(at(12, 30, 16, 10), { status: 'new', round: null, previewUrl: null }, { holdReason: 'five_hour' })
    assert.match(reply.text, /^The agent replies by itself then\. The agent has a limit that resets every few hours/)
    assert.deepEqual([reply.main, reply.approve], ['start', null])
  })

  it('past its time, run anyway, and a silent runner', () => {
    assert.equal(held(now - 1).title, 'Waiting, starting soon')
    const run = held(at(12, 31, 10), {}, { runAnyway: true })
    assert.deepEqual([run.title, run.text, run.runAnyway], ['Starting now', 'Round 2 starts now.', 'pressed'])
    assert.equal(held(at(12, 31, 10)).runAnyway, 'offered')
    const silent = held(at(12, 31, 10), {}, { stale: true })
    assert.equal(silent.title, 'Runner not responding')
    assert.doesNotMatch(silent.title + silent.text, /until/)
  })

  it('held by a pause says so, without a time or a way to run it', () => {
    const paused = (over: Partial<RequestStatusInput> = {}) => held(0, over, { holdReason: 'paused', holdUntil: null })
    const v = paused()
    assert.deepEqual([v.title, v.kind, v.group, v.runAnyway, v.approve], ['Paused', 'held', 'waiting', null, 'offered'])
    assert.equal(v.text, 'Agent work is paused. Round 2 starts when an admin resumes. You can still comment.')
    assert.equal(paused({ status: 'new', round: null, previewUrl: null }).text, 'Agent work is paused. The agent replies when an admin resumes. You can still comment.')
  })

  it('gives way to approval and the finished states', () => {
    assert.equal(held(at(12, 31, 10), { status: 'approved' }).title, 'Approved')
    assert.equal(held(at(12, 31, 10), { status: 'done' }).kind, 'done')
  })

  it('never shows figures', () => {
    for (const holdReason of ['weekly', 'five_hour']) {
      for (const status of ['new', 'in_progress']) {
        for (const extra of [{}, { runAnyway: true }]) {
          const v = held(at(12, 31, 10), { status }, { holdReason, ...extra })
          assert.doesNotMatch(`${v.title} ${v.text} ${v.placeholder}`, /%|pace|mark/i)
        }
      }
    }
  })
})

describe('what the box says about the agent’s reply', () => {
  const fields = { question: null, options: null, summary: null }
  const at = (reply: object | null, status = 'new', state: string | null = 'waiting') =>
    requestStatus({ status, activity: state ? { state, stale: false } : null, previewUrl: 'https://p.example.com/', reply: reply && { ...fields, ...reply }, round: 2, now: 0 })

  it('shows the question, also for an agent that reports nothing', () => {
    for (const state of ['waiting', null]) {
      const view = at({ question: 'Which one?' }, 'new', state)
      assert.deepEqual([view.kind, view.title, view.text], ['question', 'Your turn: answer the agent', 'Which one?'])
    }
  })

  it('offers to start when there is a reply and no question', () => {
    assert.deepEqual([at({ summary: 'Moves the deck.' }).title, at({ summary: 'Moves the deck.' }).text], ['Your turn: start work, or comment', 'Moves the deck.'])
    assert.deepEqual([at({}).kind, at({}).text], ['start', 'The agent replied.'])
  })

  it('shows the question or the plan line in a review', () => {
    assert.equal(at({ summary: 'Moved the count.' }, 'in_progress').text, 'Moved the count.')
    assert.equal(at({ question: 'And the count?', summary: 'Moved.' }, 'in_progress').text, 'And the count?')
    assert.equal(at({}, 'in_progress').text, 'The agent replied.')
    assert.equal(at(null, 'in_progress').text, '')
  })
})
