import assert from 'node:assert/strict'
import { test } from 'node:test'
import { splitComment } from './comment.ts'

test('plain text is one part', () => {
  assert.deepEqual(splitComment('hello', 0), [{ text: 'hello' }])
})

test('known tokens become images', () => {
  assert.deepEqual(splitComment('a [img1] b [img2]', 2), [{ text: 'a ' }, { img: 1 }, { text: ' b ' }, { img: 2 }])
})

test('unknown or zero tokens stay literal', () => {
  assert.deepEqual(splitComment('[img3] [img0] [img1]', 1), [{ text: '[img3] [img0] ' }, { img: 1 }])
})

test('html is left as text', () => {
  assert.deepEqual(splitComment('<img src=x onerror=alert(1)>', 1), [{ text: '<img src=x onerror=alert(1)>' }])
})
