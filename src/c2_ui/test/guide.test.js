import { test } from 'node:test'
import assert from 'node:assert/strict'
import { follow, placeTip, startAt } from '../src/lib/guide.js'

const steps = [{ at: 'rail', nav: true }, { at: 'hub', nav: true }, { at: 'new', nav: true }, { at: 'skills' }, { at: 'save' }]
const on = (...list) => (at) => list.includes(at)

test('starts at the furthest page step that is open', () => {
  assert.equal(startAt(steps, on('rail')), 0)
  assert.equal(startAt(steps, on('rail', 'hub')), 1)
  assert.equal(startAt(steps, on('rail', 'hub', 'new')), 2)
  assert.equal(startAt(steps, on()), 0)
})

test('never starts past the first real step, though Save is there too', () => {
  assert.equal(startAt(steps, on('rail', 'skills', 'save')), 3)
})

test('stays, moves on when the next one shows, and leads back when lost', () => {
  assert.equal(follow(steps, 1, on('rail', 'hub'), false), 1)
  assert.equal(follow(steps, 1, on('rail', 'new'), false), 2)
  assert.equal(follow(steps, 3, on('rail'), false), 3)
  assert.equal(follow(steps, 3, on('rail'), true), 0)
  assert.equal(follow(steps, 4, on('rail', 'hub'), true), 1)
})

test('the tip stays on the screen and off the element when there is room', () => {
  const view = { width: 1000, height: 700 }
  const tip = { width: 280, height: 120 }
  assert.deepEqual(placeTip({ left: 8, top: 300, width: 40, height: 40 }, tip, view), { left: 62, top: 260 })
  assert.equal(placeTip({ left: 900, top: 10, width: 80, height: 30 }, tip, view).left, 606)
  assert.equal(placeTip({ left: 100, top: 20, width: 800, height: 40 }, tip, view).top, 74)
  for (const r of [{ left: 0, top: 0, width: 1000, height: 700 }, { left: 950, top: 680, width: 40, height: 15 }, { left: -50, top: -50, width: 60, height: 60 }]) {
    const p = placeTip(r, tip, view)
    assert.ok(p.left >= 10 && p.left + 280 <= 990 && p.top >= 10 && p.top + 120 <= 690, JSON.stringify(p))
  }
})
