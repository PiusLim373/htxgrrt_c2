import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pickAt } from '../src/lib/c2Pick.js'

const pins = [{ id: 'p1', x: 100, y: 100 }, { id: 'p2', x: 300, y: 100 }]
const robots = [{ id: 'r1', x: 104, y: 98 }, { id: 'r2', x: 200, y: 300 }]
const px = { pinPx: 16, robotPx: 20 }

test('a robot standing on a waypoint gives both, so the user can choose', () => {
  assert.deepEqual(pickAt({ x: 102, y: 100 }, pins, robots, px), { pin: 'p1', robot: 'r1' })
})

test('a robot alone or a waypoint alone gives just that one', () => {
  assert.deepEqual(pickAt({ x: 202, y: 298 }, pins, robots, px), { pin: null, robot: 'r2' })
  assert.deepEqual(pickAt({ x: 300, y: 104 }, pins, robots, px), { pin: 'p2', robot: null })
  assert.deepEqual(pickAt({ x: 500, y: 500 }, pins, robots, px), { pin: null, robot: null })
})

test('the nearest one wins when two robots overlap', () => {
  const two = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 10, y: 0 }]
  assert.equal(pickAt({ x: 8, y: 0 }, [], two, px).robot, 'b')
})
