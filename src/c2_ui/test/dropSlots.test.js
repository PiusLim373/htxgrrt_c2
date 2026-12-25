import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nearestSlot } from '../src/lib/dropSlots.js'

const slot = (name, left, top, right, bottom, extra = {}) => ({ name, depth: 0, rect: { left, top, right, bottom }, ...extra })
const outer = slot('outer', 0, 100, 300, 120)
const inner = slot('inner', 20, 60, 280, 80, { depth: 1 })

test('nearest slot within reach', () => {
  assert.equal(nearestSlot([outer, inner], { x: 150, y: 125 }, 40).name, 'outer')
  assert.equal(nearestSlot([outer, inner], { x: 150, y: 50 }, 40).name, 'inner')
})

test('none out of reach, above, below or beside', () => {
  assert.equal(nearestSlot([outer], { x: 150, y: 161 }, 40), null)
  assert.equal(nearestSlot([outer], { x: 341, y: 110 }, 40), null)
  assert.equal(nearestSlot([], { x: 0, y: 0 }, 40), null)
})

test('the inner lane wins over the outer one', () => {
  assert.equal(nearestSlot([outer, inner], { x: 150, y: 90 }, 40).name, 'inner')
  assert.equal(nearestSlot([inner, outer], { x: 150, y: 90 }, 40).name, 'inner')
})
