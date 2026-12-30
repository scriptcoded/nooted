import assert from 'node:assert/strict'
import { it } from 'node:test'
import { splitRounds, type StatusEvent } from './rounds.ts'

const person = (at: number) => ({ authorKind: 'user', createdAt: at })
const agent = (at: number) => ({ authorKind: 'agent', createdAt: at })
const event = (at: number, from: string, to: string, byKind: 'user' | 'agent' = 'user'): StatusEvent => ({ at, from, to, byKind, by: 'x' })
const shape = (t: ReturnType<typeof splitRounds>) => ({ request: t.request.map((e) => e.at), rounds: t.rounds.map((r) => ({ n: r.n, at: r.entries.map((e) => e.at), answeredAt: r.answeredAt })) })

it('without a recorded start everything is one conversation', () => {
  assert.deepEqual(shape(splitRounds([person(1), agent(2), person(3), agent(4)], [])), { request: [1, 2, 3, 4], rounds: [] })
})

it('the discussion belongs to the request; a person’s comment after an answer starts the next round', () => {
  const comments = [person(1), agent(2), person(3), agent(5), person(6), person(7), agent(8)]
  assert.deepEqual(shape(splitRounds(comments, [event(4, 'new', 'in_progress')])), {
    request: [1, 2, 3],
    rounds: [
      { n: 1, at: [4, 5], answeredAt: 5 },
      { n: 2, at: [6, 7, 8], answeredAt: 8 },
    ],
  })
})

it('a comment while the agent works stays in the running round', () => {
  assert.deepEqual(shape(splitRounds([person(1), person(3), agent(4)], [event(2, 'new', 'in_progress')])).rounds, [{ n: 1, at: [2, 3, 4], answeredAt: 4 }])
})

it('an answer sent together with Start work stays in the request', () => {
  assert.deepEqual(shape(splitRounds([person(1), person(2)], [event(2, 'new', 'in_progress')])), { request: [1, 2], rounds: [{ n: 1, at: [2], answeredAt: null }] })
})

it('approving and a withdrawn approval stay in their round', () => {
  const events = [event(2, 'new', 'in_progress'), event(4, 'in_progress', 'approved'), event(5, 'approved', 'in_progress', 'agent')]
  assert.deepEqual(shape(splitRounds([person(1), agent(3), agent(5)], events)).rounds, [{ n: 1, at: [2, 3, 4, 5, 5], answeredAt: 5 }])
})
