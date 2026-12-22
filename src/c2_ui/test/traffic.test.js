import { test } from 'node:test'
import assert from 'node:assert/strict'
import { heldOnMap, isRunActive } from '../src/lib/c2Traffic.js'
import { defaultName, displayName, PIN_TYPES, stopsToWaypoints } from '../src/lib/c2Pins.js'

const pin = (id, map, type = 'simple', order = 0) => ({ id, map, type, order, label: '', x: 0, y: 0 })
const pins = [pin('A', 'm1'), pin('B', 'm1'), pin('X', 'm1', 'map_switch'), pin('Xp', 'm2', 'map_switch'), pin('C', 'm2')]
const byId = new Map(pins.map((p) => [p.id, p]))
const traffic = {
  held: [
    { key: 'p:A', robot_id: 'r1', pins: ['A'] },
    { key: 'l:A|B', robot_id: 'r1', pins: ['A', 'B'] },
    { key: 'p:X+Xp', robot_id: 'r2', pins: ['X', 'Xp'] },
    { key: 'p:C', robot_id: 'r2', pins: ['C'] },
  ],
}

test('held items split by map, marked mine for the selected robot', () => {
  assert.deepEqual(heldOnMap(traffic, byId, 'm1', 'r1'), {
    pins: [{ id: 'A', mine: true }, { id: 'X', mine: false }],
    links: [{ a: 'A', b: 'B', mine: true }],
  })
  assert.deepEqual(heldOnMap(traffic, byId, 'm2', 'r1'), {
    pins: [{ id: 'Xp', mine: false }, { id: 'C', mine: false }],
    links: [],
  })
})

test('no traffic, nothing held', () => {
  assert.deepEqual(heldOnMap(null, byId, 'm1', null), { pins: [], links: [] })
})

test('a waiting run counts as running', () => {
  assert.equal(isRunActive({ state: 'waiting' }), true)
  assert.equal(isRunActive({ state: 'executing' }), true)
  assert.equal(isRunActive({ state: 'completed' }), false)
  assert.equal(isRunActive(null), false)
})

test('Staging is a pin type, numbered and sent as a staging waypoint', () => {
  assert.ok(PIN_TYPES.includes('staging'))
  const st = [pin('s1', 'm1', 'staging', 0), pin('s2', 'm1', 'staging', 1)]
  assert.deepEqual(st.map((p) => displayName(p, st)), ['Staging 1', 'Staging 2'])
  assert.equal(defaultName(st[0], st), 'Staging 1')
  assert.equal(stopsToWaypoints([{ ...st[0], name: 'Staging 1' }])[0].type, 'staging')
})
