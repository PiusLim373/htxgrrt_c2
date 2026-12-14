import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAPS_OUT_OF_DATE, commandBlocker } from '../src/lib/c2Blocker.js'

const robot = (over = {}) => ({
  robot_id: 'go2_01', online: true, maps_ok: true, cameras: [], status: { c2_status: 'connected' }, ...over,
})

test('commandBlocker mirrors c2_fleet', () => {
  assert.equal(commandBlocker(null, 'pause'), 'unknown robot')
  assert.equal(commandBlocker(robot({ online: false }), 'cancel'), 'robot is offline')
  assert.equal(commandBlocker(robot({ status: { c2_status: 'bypassed' } }), 'pause'), 'robot is not connected to C2')
  assert.equal(commandBlocker(robot({ maps_ok: false }), 'navplan'), MAPS_OUT_OF_DATE)
  assert.equal(commandBlocker(robot({ maps_ok: null }), 'relocalize'), MAPS_OUT_OF_DATE)
  assert.equal(commandBlocker(robot(), 'photos'), 'this robot has no cameras')
  assert.equal(MAPS_OUT_OF_DATE, 'Maps out of date: restart the robot stack')
})

test('pause and cancel ignore the maps', () => {
  assert.equal(commandBlocker(robot({ maps_ok: false }), 'pause'), null)
  assert.equal(commandBlocker(robot({ maps_ok: false }), 'cancel'), null)
  assert.equal(commandBlocker(robot({ cameras: ['front'] }), 'photos'), null)
})
