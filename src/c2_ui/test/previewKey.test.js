import { test } from 'node:test'
import assert from 'node:assert/strict'
import { previewKey, toPlan } from '../src/lib/c2Preview.js'

test('previewKey ignores moves under 5 cm', () => {
  const a = previewKey({ map: 'm1', x: 1.0, y: 2.0 })
  assert.equal(previewKey({ map: 'm1', x: 1.02, y: 2.02 }), a)
  assert.notEqual(previewKey({ map: 'm1', x: 1.03, y: 2.0 }), a)   // rounds to the next 5 cm
  assert.equal(previewKey(null), '')
})

test('previewKey changes on map change', () => {
  assert.notEqual(previewKey({ map: 'm1', x: 1, y: 2 }), previewKey({ map: 'm2', x: 1, y: 2 }))
})

test('toPlan turns c2_fleet legs into stop pairs', () => {
  const s = (id, x) => ({ id, name: id, type: 'simple', map: 'm1', x, y: 0 })
  const p = toPlan({
    ok: true, reason: null, stops: [s('a', 0), s('b', 1), s('c', 2)], legs: [['a', 'b'], ['b', 'c']],
    robot_leg: [{ x: -1, y: 0 }, { x: 0, y: 0 }], length_m: 3, waypoints: [{ id: 1 }],
  })
  assert.equal(p.ok, true)
  assert.deepEqual(p.legs.map((l) => l.map((q) => q.id)), [['a', 'b'], ['b', 'c']])
  assert.equal(p.lengthM, 3)
  assert.deepEqual(p.robotLeg, [{ x: -1, y: 0 }, { x: 0, y: 0 }])
  assert.deepEqual(toPlan({ ok: false, reason: 'no way' }), { ok: false, reason: 'no way' })
  assert.equal(toPlan(null), null)
})
