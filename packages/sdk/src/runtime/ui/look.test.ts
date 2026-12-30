import assert from 'node:assert/strict'
import { test } from 'node:test'
import { look, lookName, type LookInput } from './look.ts'

const token = { token: 't', expiresAt: 1, user: { name: 'A', email: 'a@example.com' } }
const base: LookInput = { phase: 'write', token, previewMode: false, pending: 0, note: '', online: true }
const see = (patch: Partial<LookInput>) => look({ ...base, ...patch })
const draft = { note: '', captures: [{}, {}] as never[], lastN: 2, openedAt: 1, url: 'https://example.test/' }

test('writing: the form, and a draft is named', () => {
  assert.deepEqual(see({}), { bar: 'Request a change', sub: '', writing: true })
  assert.equal(see({ note: 'x' }).sub, 'Draft')
  assert.equal(see({ note: '  ' }).sub, '')
  assert.equal(see({ draft }).sub, 'Draft')
  assert.equal(see({ pending: 2 }).sub, '2 waiting to send')
  assert.equal(lookName({ ...base, note: 'x' }), 'nooted: Request a change, draft kept')
  assert.equal(lookName(base), 'nooted: Request a change')
})

test('signed out: sign in is the one thing to do, and never sends an unsent draft', () => {
  const s = see({ token: null, note: 'x' })
  assert.equal(s.writing, false)
  assert.equal(s.act?.action, 'sign_in')
  assert.equal(s.main?.action, 'sign_in')
  assert.equal(s.sub, 'Draft kept')
  assert.equal(see({ token: null }).sub, 'Sign in first')
  assert.equal(see({ token: null, editing: true }).writing, true)
})

test('the sign-in ended while sending: signing in sends', () => {
  const s = see({ phase: 'expired', token: null, note: 'x' })
  assert.equal(s.bar, 'You’re signed out')
  assert.equal(s.act?.label, 'Sign in')
  assert.equal(s.main?.label, 'Sign in and send')
  assert.equal(s.main?.action, 'sign_in_and_send')
})

test('sending counts the captures and can be cancelled', () => {
  const s = see({ phase: 'sending', draft })
  assert.equal(s.sub, '2 captures')
  assert.equal(s.icon, 'spin')
  assert.deepEqual(s.others, [{ label: 'Cancel', action: 'cancel' }])
  assert.equal(s.act, undefined)
})

test('failed: try again in the bar, and it says who is at fault', () => {
  assert.equal(see({ phase: 'failed', note: 'x' }).act?.label, 'Try again')
  assert.match(see({ phase: 'failed', note: 'x' }).body!, /didn’t answer/)
  assert.match(see({ phase: 'failed', note: 'x', failure: 'refused' }).body!, /didn’t accept/)
})

test('waiting: offline and an unreachable server are told apart; Edit only while the report is at hand', () => {
  const offline = see({ phase: 'saved', online: false, pending: 1, saved: draft })
  assert.equal(offline.sub, 'You’re offline')
  assert.equal(offline.body, 'You’re offline. Your request is sent by itself when you’re back.')
  assert.deepEqual(offline.others?.map((o) => o.action), ['edit', 'another'])
  assert.equal(see({ phase: 'saved', pending: 2 }).body, 'nooted isn’t answering. Your 2 requests are sent by themselves when it’s back.')
  assert.deepEqual(see({ phase: 'saved', pending: 1 }).others?.map((o) => o.action), ['another'])
  assert.equal(see({ phase: 'saved', pending: 1, token: null }).act?.action, 'sign_in_and_send')
})

test('a preview needs no sign-in, says where the report goes, and says when access ended', () => {
  assert.equal(see({ previewMode: true, token: null }).writing, true)
  assert.equal(see({ previewMode: true }).sub, 'On the request you’re reviewing')
  const ended = see({ previewMode: true, previewExpired: true, token: null, note: 'x' })
  assert.equal(ended.bar, 'Access ended')
  assert.match(ended.body!, /still here/)
  assert.equal(ended.act, undefined)
  assert.equal(see({ previewMode: true, previewExpired: true, token: null, note: 'x', editing: true }).writing, true)
})
