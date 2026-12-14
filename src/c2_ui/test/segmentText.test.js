import { test } from 'node:test'
import assert from 'node:assert/strict'
import { segmentText } from '../src/lib/c2Preview.js'

const wp = (id, map_id) => ({ id, map_id })
const label = (m) => ({ a: 'Room A', b: 'Room B' })[m] ?? m

test('segmentText names the map by its label and counts the segment', () => {
  const s1 = { waypoints: [wp(1, 'a'), wp(2, 'a')], end_action: 'map_switching' }
  const s2 = { waypoints: [wp(3, 'b')], end_action: 'idle' }
  const route = { route_segments: [s1, s2] }
  assert.equal(segmentText(route, s1, label), '1/2 · Room A · ends map_switching')
  assert.equal(segmentText(route, s2, label), '2/2 · Room B · ends idle')
})

test('segmentText without a route or segment', () => {
  assert.equal(segmentText(null, { waypoints: [wp(1, 'a')], end_action: 'idle' }, label), 'Room A · ends idle')
  assert.equal(segmentText(null, null, label), '')
  assert.equal(segmentText(null, { waypoints: [] }, label), '')
})
