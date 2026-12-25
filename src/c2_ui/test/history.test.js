import { test } from 'node:test'
import assert from 'node:assert/strict'
import { change, redo, replace, startHistory, undo } from '../src/lib/history.js'

test('undo and redo walk the changes; a new change drops the redo', () => {
  let h = change(change(startHistory('a'), 'b'), 'c')
  h = undo(h)
  assert.equal(h.value, 'b')
  assert.equal(redo(h).value, 'c')
  h = change(h, 'd')
  assert.equal(redo(h).value, 'd')
  assert.equal(undo(undo(undo(h))).value, 'a')
})

test('quick changes to one field are one step', () => {
  let h = startHistory('')
  h = change(h, 'p', { key: 'name', now: 0 })
  h = change(h, 'pa', { key: 'name', now: 100 })
  h = change(h, 'pat', { key: 'other', now: 200 })
  h = change(h, 'patr', { key: 'other', now: 5000 })
  assert.equal(undo(h).value, 'pat')
  assert.equal(undo(undo(h)).value, 'pa')
  assert.equal(undo(undo(undo(h))).value, '')
})

test('typing after an undo starts a new step', () => {
  let h = change(startHistory('a'), 'ab', { key: 'k', now: 0 })
  h = change(undo(h), 'ax', { key: 'k', now: 10 })
  assert.equal(undo(h).value, 'a')
})

test('the same value is no step; replace adds none', () => {
  const h = startHistory('a')
  assert.equal(change(h, 'a'), h)
  assert.equal(replace(change(h, 'b'), 'B').value, 'B')
  assert.equal(undo(replace(change(h, 'b'), 'B')).value, 'a')
})
