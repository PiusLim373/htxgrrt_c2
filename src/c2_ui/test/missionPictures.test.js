import { test } from 'node:test'
import assert from 'node:assert/strict'
import { countsOf, picturesOf } from '../src/lib/missionPictures.js'

const line = (at, text, block_id, laps = [], also = []) => ({ at, text, severity: 'info', block_id, laps, also })
const blocks = [
  { id: 'v', type: 'va', p: { on: true }, blocks: [] },
  { id: 'r', type: 'repeat', p: { times: 2 }, blocks: [{ id: 'g', type: 'goto', p: {} }, { id: 'ph', type: 'photos', p: {} }] },
]
const shot = (n, at) => ({ key: `shot_${n}`, at, block_id: 'ph', count: 2, place: 'POI1' })
const anomaly = (n, at, extra) => ({ n, at, kind: 'fire', va: 'v', image: `incident_${n}`, place: 'P', ...extra })
const mission = () => ({
  blocks, shots: [shot(1, 10), shot(2, 40)],
  anomalies: [anomaly(1, 21), anomaly(2, 50, { image: null })],
  events: [
    line(5, 'Going to X', 'g', [1]), line(10.2, '2 photos taken at POI1', 'ph', [1]),
    line(20, 'Going to X', 'g', [2]), line(21.1, 'Request intervention: Fire detected at P', 'v', [], ['g']),
    line(30, 'Retried by the operator: Testing', 'g', [2], ['v']), line(40.3, '2 photos taken at POI1', 'ph', [2]),
    line(50, 'Fire detected at P', 'v'),
  ],
})
const files = { shot_1: { snapshots: ['shot_1_front.jpg', 'shot_1_rear.jpg'] }, incident_1: { snapshots: ['incident_1_incident.jpg'] } }

test('photos are with the skill that took them, a part for every lap, newest first', () => {
  const { ph } = picturesOf(mission(), files)
  assert.deepEqual(ph.map((g) => [g.lap, g.at, g.files.map((f) => f.camera)]), [['Lap 2 of 2', 40, []], ['Lap 1 of 2', 10, ['front', 'rear']]])
  assert.deepEqual(countsOf(ph), { photos: 4, anomalies: 0 })
})

test('an anomaly is with what flagged it and with the skill it held up, and how it was resolved', () => {
  const { v, g } = picturesOf(mission(), files)
  assert.deepEqual(g.map((x) => [x.n, x.lap, x.held, x.files.length, x.resolution]), [[1, 'Lap 2 of 2', 'g', 1, { how: 'Retry', why: 'Testing' }]])
  assert.deepEqual(v.map((x) => [x.n, x.held, x.lap]), [[2, null, ''], [1, 'g', 'Lap 2 of 2']])   // a reported one holds up nothing
  assert.deepEqual(countsOf(v), { photos: 0, anomalies: 2 })
  assert.deepEqual(countsOf(undefined), { photos: 0, anomalies: 0 })
})

test('missions from before laps were logged, or with a cut log, still show their pictures', () => {
  const old = mission()
  old.events = old.events.map(({ also, laps, ...e }) => e)
  assert.deepEqual(picturesOf(old, files).ph.map((g) => g.lap), ['', ''])
  const cut = { ...mission(), events: mission().events.slice(4) }
  assert.deepEqual(picturesOf(cut, files).ph.map((g) => g.lap), ['Lap 2 of 2', ''])   // not the lap of a later shot
})
