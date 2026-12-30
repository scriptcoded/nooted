import assert from 'node:assert/strict'
import { test } from 'node:test'

const g = globalThis as any
const dataset: Record<string, string> = {}
g.location = { href: 'https://example.test/a' }
g.document = { documentElement: { dataset } }
g.window = { dispatchEvent: () => true, sessionStorage: {} }
g.CustomEvent = class {}
g.sessionStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
g.localStorage = g.sessionStorage

const { trigger, close, minimise, setHidden } = await import('./trigger.ts')
const { getState, setState } = await import('./state.ts')

test('the drawer opens with the draft that was kept, and starts no new report', () => {
  close()
  assert.equal(trigger(), true)
  const draft = getState().draft
  const opened = dataset.nootedOpened
  setState({ note: 'hello' })
  minimise()
  assert.equal(getState().open, false)
  assert.equal(trigger(), true)
  assert.equal(getState().draft, draft)
  assert.equal(getState().note, 'hello')
  assert.equal(dataset.nootedOpened, opened)
  // Showing now: ignored.
  assert.equal(trigger(), false)
})

test('nothing written: opening again starts a new report, with the page and time of then', () => {
  close()
  trigger()
  const first = getState().draft
  minimise()
  g.location.href = 'https://example.test/b'
  trigger()
  assert.notEqual(getState().draft, first)
  assert.equal(getState().draft!.url, 'https://example.test/b')
})

test('hiding remembers whether the drawer was open; a trigger brings it back', () => {
  close()
  trigger()
  setState({ note: 'x' })
  setHidden(true)
  assert.deepEqual([getState().open, getState().hidden, getState().note], [true, true, 'x'])
  assert.equal(trigger(), true)
  assert.deepEqual([getState().open, getState().hidden], [true, false])
})

test('trigger is ignored while a capture is being taken', () => {
  minimise()
  setState({ captureMode: { kind: 'record', startedAt: 0 } })
  assert.equal(trigger(), false)
  setState({ captureMode: undefined })
})

test('"Sent" is over once the drawer closes; a failed or waiting report stays', () => {
  for (const [phase, after] of [['sent', 'write'], ['failed', 'failed'], ['saved', 'saved']] as const) {
    setState({ open: true, phase })
    minimise()
    assert.equal(getState().phase, after)
  }
})

test('close discards the draft', () => {
  trigger()
  setState({ note: 'x' })
  close()
  assert.deepEqual([getState().open, getState().draft, getState().note, getState().phase], [false, undefined, '', 'write'])
})
