import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NO_ROBOT, pickSelected } from '../src/lib/c2Select.js'

const robots = [{ robot_id: 'a', online: false }, { robot_id: 'b', online: true }]

test('the chosen robot, else the first online one', () => {
  assert.equal(pickSelected(robots, 'a').robot_id, 'a')
  assert.equal(pickSelected(robots, null).robot_id, 'b')
  assert.equal(pickSelected(robots, 'gone').robot_id, 'b')
})

test('deselected stays deselected', () => {
  assert.equal(pickSelected(robots, NO_ROBOT), null)
})
