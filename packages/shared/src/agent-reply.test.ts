import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { replyFields, replyOptions } from './agent-reply-schema.ts'
import { agentName, currentReply } from './agent-reply.ts'

const agent = (id: string, at: number, more: object = {}) => ({ id, authorKind: 'agent', createdAt: at, ...more })
const person = (id: string, at: number) => ({ id, authorKind: 'user', createdAt: at })
const options = [{ label: 'A' }, { label: 'B' }]

describe('currentReply', () => {
  it('keeps the question when a note without fields follows it', () => {
    const r = currentReply([person('r', 1), agent('a', 2, { question: 'Which?', options, summary: 'Moves it' }), agent('n', 3)])
    assert.deepEqual(r, { askedIn: 'a', question: 'Which?', options, summary: 'Moves it' })
  })

  it('takes the newest question', () => {
    assert.equal(currentReply([agent('a', 1, { question: 'One?' }), agent('b', 2, { question: 'Two?' })])!.question, 'Two?')
  })

  it('drops everything a person has answered, or started', () => {
    const asked = agent('a', 2, { question: 'Which?' })
    assert.equal(currentReply([person('r', 1), asked, person('c', 3)]), null)
    assert.equal(currentReply([person('r', 1), asked], [{ from: 'new', to: 'in_progress', at: 3 }]), null)
    // Reopening is not an answer.
    assert.equal(currentReply([person('r', 1), asked], [{ from: 'dismissed', to: 'new', at: 3 }])!.question, 'Which?')
  })

  it('is an empty reply for a comment without fields', () => {
    assert.deepEqual(currentReply([person('r', 1), agent('a', 2)]), { askedIn: null, question: null, options: null, summary: null })
    assert.equal(currentReply([person('r', 1)]), null)
  })
})

describe('the limits', () => {
  it('takes 2 to 4 different options with one recommendation at most', () => {
    assert.ok(replyOptions.safeParse([{ label: 'A', note: 'why', recommended: true }, { label: 'B' }]).success)
    for (const bad of [
      [{ label: 'A' }],
      ['A', 'B', 'C', 'D', 'E'].map((label) => ({ label })),
      [{ label: 'A' }, { label: 'A' }],
      [{ label: 'A', recommended: true }, { label: 'B', recommended: true }],
      [{ label: 'A\nB' }, { label: 'C' }],
      [{ label: 'x'.repeat(61) }, { label: 'C' }],
    ]) {
      assert.ok(!replyOptions.safeParse(bad).success, JSON.stringify(bad))
    }
  })

  it('keeps title, question and summary to one short line', () => {
    assert.ok(!replyFields.title.safeParse('x'.repeat(81)).success)
    assert.ok(!replyFields.question.safeParse('one\ntwo').success)
    assert.equal(replyFields.summary.parse('  trimmed  '), 'trimmed')
  })
})

describe('agentName', () => {
  it('never says Nooted runner', () => {
    assert.equal(agentName('Nooted runner'), 'Claude Code')
    assert.equal(agentName('Nooted runner', 'Other'), 'Other')
    assert.equal(agentName('My agent', null), 'My agent')
  })
})
