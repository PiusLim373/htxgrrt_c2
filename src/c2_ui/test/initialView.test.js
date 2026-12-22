import { test } from 'node:test'
import assert from 'node:assert/strict'
import { initialView } from '../src/lib/c2View.js'

test('the Dashboard opens Stacked when every map is lined up', () => {
  assert.equal(initialView({ mapCount: 3, notJoined: [] }), 'stacked')
  assert.equal(initialView({ mapCount: 1, notJoined: [] }), 'stacked')
})

test('a map not lined up yet opens Overview instead', () => {
  assert.equal(initialView({ mapCount: 3, notJoined: ['m3'] }), 'overview')
})

test('other robots are carried onto the stacked base map; unjoined maps are left out', async () => {
  const { othersOnto } = await import('../src/lib/c2View.js')
  const frames = new Map([['A', { turn: 0, tx: 0, ty: 0 }], ['B', { turn: Math.PI / 2, tx: 10, ty: 0 }]])
  const poses = [
    { robot_id: 'r1', map: 'A', position: { x: 1, y: 2 }, yaw: 0.5, color: '#fff' },
    { robot_id: 'r2', map: 'B', position: { x: 1, y: 0 }, yaw: 0, color: '#fff' },
    { robot_id: 'r3', map: 'C', position: { x: 0, y: 0 }, yaw: 0, color: '#fff' },
  ]
  const out = othersOnto(poses, frames)
  assert.deepEqual(out.map((o) => o.robot_id), ['r1', 'r2'])
  assert.deepEqual(out[0].position, { x: 1, y: 2 })
  assert.ok(Math.abs(out[1].position.x - 10) < 1e-9 && Math.abs(out[1].position.y - 1) < 1e-9)
  assert.ok(Math.abs(out[1].yaw - Math.PI / 2) < 1e-9)
})
