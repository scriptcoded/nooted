import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_PLACE, dragTo, edgeOf, nudge, shown, type Place } from './place.ts'

const bar = { bar: 420, side: 352, mode: 176 }
const desk = { w: 1280, h: 800, ...bar }
const phone = { w: 390, h: 844, ...bar, side: 392 }
const at = (edge: NonNullable<Place['edge']>, right = 100, low = 100) => ({ edge, right, low })
/** The bar on the bottom edge, 100 from the right: centre at (970, 775). */
const fromBottom = { from: at('bottom'), cx: 970, cy: 775 }

test('starts at the bottom, and at the top on a phone', () => {
  assert.equal(edgeOf(DEFAULT_PLACE, desk), 'bottom')
  assert.equal(edgeOf(DEFAULT_PLACE, phone), 'top')
})

test('a place on a side is not used on a narrow screen, nor forgotten', () => {
  const place: Place = { edge: 'left', right: 10, low: 50 }
  assert.equal(edgeOf(place, phone), 'top')
  assert.equal(edgeOf({ ...place, edge: 'bottom' }, phone), 'bottom')
  assert.equal(edgeOf(place, { ...phone, w: 844, h: 390 }), 'top')
  assert.equal(edgeOf(place, desk), 'left')
})

test('stays inside the page when the window shrinks', () => {
  assert.deepEqual(shown({ edge: 'bottom', right: 5000, low: 5000 }, desk, 'bar'), { edge: 'bottom', right: 860, low: 448 })
  assert.equal(shown({ edge: 'bottom', right: 5000, low: 0 }, desk, 'tab', 90).right, 1190)
})

test('dragging along the edge follows the pointer and stops at the corner', () => {
  assert.deepEqual(dragTo(fromBottom, -200, -10, desk, 'bar'), at('bottom', 300))
  assert.deepEqual(dragTo(fromBottom, 150, 0, desk, 'bar'), at('bottom', 0))
  // Well past the corner it is on the next edge.
  assert.equal(dragTo(fromBottom, 500, 0, desk, 'bar').edge, 'right')
})

test('dragging near another edge docks there, centred on the bar', () => {
  assert.deepEqual(dragTo(fromBottom, 330, -400, desk, 'bar'), { edge: 'right', right: 100, low: 249 })
  assert.equal(dragTo(fromBottom, 0, -760, desk, 'bar').edge, 'top')
  assert.equal(dragTo(fromBottom, -900, -300, desk, 'bar').edge, 'left')
})

test('a phone only docks at the top and bottom', () => {
  const drag = { from: { edge: 'top' as const, right: 0, low: 0 }, cx: 195, cy: 28 }
  assert.equal(dragTo(drag, -190, 300, phone, 'bar').edge, 'top')
  assert.equal(dragTo(drag, 190, 500, phone, 'bar').edge, 'bottom')
})

test('arrow keys move along the edge, then around the corner', () => {
  let place = at('bottom', 40)
  place = nudge(place, 'ArrowRight', desk, 'bar')!
  assert.deepEqual(place, at('bottom', 16))
  place = nudge(place, 'ArrowRight', desk, 'bar')!
  assert.equal(place.right, 0)
  place = nudge(place, 'ArrowRight', desk, 'bar')!
  assert.deepEqual(place, { edge: 'right', right: 0, low: 0 })
  place = nudge(place, 'ArrowUp', desk, 'bar')!
  assert.deepEqual(place, { edge: 'right', right: 0, low: 24 })
  place = nudge({ ...place, low: 448 }, 'ArrowUp', desk, 'bar')!
  assert.deepEqual(place, { edge: 'top', right: 0, low: 448 })
  assert.deepEqual(nudge(at('left', 5, 0), 'ArrowDown', desk, 'bar'), { edge: 'bottom', right: 860, low: 0 })
})

test('arrow keys across the page go to the opposite edge and keep the place along it', () => {
  assert.deepEqual(nudge(at('bottom', 300), 'ArrowUp', desk, 'bar'), at('top', 300))
  assert.deepEqual(nudge(at('left', 0, 200), 'ArrowRight', desk, 'bar'), at('right', 0, 200))
})

test('other keys, and sideways on a phone, do nothing', () => {
  assert.equal(nudge(at('bottom'), 'Enter', desk, 'bar'), null)
  assert.equal(nudge(at('top'), 'ArrowLeft', phone, 'bar'), null)
  assert.equal(nudge(at('top'), 'ArrowDown', phone, 'bar')!.edge, 'bottom')
})
