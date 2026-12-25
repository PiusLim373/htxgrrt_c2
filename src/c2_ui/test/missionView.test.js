import { test } from 'node:test'
import assert from 'node:assert/strict'
import { changedPins, duration, groups, linkNote, missionQuery, needCards, photosOnRobot, startProblems, stateOf, stepState, withPins } from '../src/lib/missionView.js'

const goto = (id, pin) => ({ id, type: 'goto', p: { pin, pin_name: 'X', mode: 'through', on_fail: 'fail' } })
const graph = { name: 'G', pins: [{ id: 'p1', type: 'action' }, { id: 'p2', type: 'home' }] }

test('lists by what needs someone', () => {
  const ms = [{ state: 'paused', need: { kind: 'ask' } }, { state: 'paused' }, { state: 'running' }, { state: 'failed' }]
  assert.deepEqual(groups(ms).map((g) => [g.id, g.items.length]), [['needs', 1], ['running', 2], ['ended', 1]])
  assert.equal(stateOf(ms[0]).label, 'Request Intervention')
  assert.equal(stateOf(ms[1]).label, 'Paused')
})

test('repeat shows its lap while inside, done after', () => {
  const rep = { id: 'r', type: 'repeat', p: { times: 3 }, blocks: [goto('a', 'p1')] }
  const m = { state: 'running', blocks: [rep, goto('b', 'p2')], at: 'a', laps: { r: 2 }, steps: { a: 'running' } }
  assert.deepEqual(stepState(m, rep), { state: 'running', text: 'Lap 2 of 3' })
  assert.deepEqual(stepState({ ...m, at: 'b' }, rep), { state: 'done' })
  assert.equal(stepState({ ...m, laps: {} }, rep), null)
  assert.deepEqual(stepState({ ...m, state: 'completed' }, rep), { state: 'done' })
  assert.equal(stepState(m, m.blocks[1]), null)
})

test('waypoints chosen for a mission', () => {
  const wf = { blocks: [goto('a', 'gone'), { id: 'r', type: 'repeat', p: { times: 2 }, blocks: [goto('b', 'p1')] }] }
  assert.deepEqual(startProblems(wf, {}, graph), { waypoints: 1, others: 0, empty: false })
  assert.deepEqual(startProblems(wf, { a: 'p2' }, graph), { waypoints: 0, others: 0, empty: false })
  assert.equal(withPins(wf.blocks, { b: 'p2' })[1].blocks[0].p.pin, 'p2')
  assert.deepEqual(changedPins(wf, { a: 'p2', b: 'p1', old: 'p1' }), { a: 'p2' })
})

test('durations and history filters', () => {
  assert.deepEqual([5, 65, 3720].map(duration), ['5 s', '1 min 5 s', '1 h 2 min'])
  const f = { robots: ['r1'], states: ['failed'], workflow: 'w_1', text: ' #3 ', since: new Date(1000), until: null }
  assert.equal(missionQuery(f, { limit: 5 }), 'robot=r1&state=failed&workflow=w_1&q=%233&since=1&limit=5')
  assert.equal(missionQuery({ ...f, robots: [], states: ['completed', 'failed', 'cancelled'], workflow: '', text: '', since: null }), '')
})

test('intervention cards: newest first, hidden ones stay away until the mission asks again', () => {
  const m = (id, at) => ({ mission_id: id, need: at ? { at, text: 'x' } : null })
  const ms = [m('a', 1), m('b', 5), m('c', 0), m('d', 3), m('e', 4)]
  const out = needCards(ms, new Set())
  assert.deepEqual([out.cards.map((c) => c.m.mission_id), out.more], [['b', 'e', 'd'], 1])
  const hidden = new Set([out.cards[0].key])
  assert.deepEqual(needCards(ms, hidden).cards.map((c) => c.m.mission_id), ['e', 'd', 'a'])
  assert.equal(needCards([m('b', 9)], hidden).cards.length, 1)
})

const onRobot = { mission_id: 'm', state: 'running', robot_id: 'r1', sent: true, wish: null, owed: false, offline_since: null }
const HEARD = new Date(2026, 11, 25, 14, 2).getTime() / 1000

test('last heard line when offline', () => {
  assert.equal(linkNote(onRobot), null)
  assert.match(linkNote({ ...onRobot, offline_since: HEARD }), /^Last heard from r1 at 14:02\./)
  assert.equal(linkNote({ ...onRobot, state: 'completed', offline_since: HEARD }), null)
  assert.equal(linkNote({ ...onRobot, state: 'queued', robot_id: null, sent: false }), null)
})

test('sending line', () => {
  assert.equal(linkNote({ ...onRobot, sent: false }), 'Sending to r1')
  assert.equal(linkNote({ ...onRobot, sent: false, offline_since: HEARD }), 'Sending to r1 once it is back. Last heard from it at 14:02.')
})

test('pausing when back line', () => {
  assert.equal(linkNote({ ...onRobot, wish: 'pause', offline_since: HEARD }), 'Pausing when r1 is back. Last heard from it at 14:02.')
  assert.equal(linkNote({ ...onRobot, wish: 'pause' }), 'Pausing when r1 is back.')
})

test('cancelled, and the robot has not heard it', () => {
  assert.match(linkNote({ ...onRobot, state: 'cancelled', owed: true }), /^r1 has not confirmed/)
  // Records from before the robots ran missions themselves
  assert.equal(linkNote({ state: 'cancelled', robot_id: 'r1' }), null)
})

test('photos still on the robot', () => {
  const m = {
    shots: [{ key: 'shot_1', count: 2 }, { key: 'shot_2', count: 2 }], uploaded: ['shot_1'],
    anomalies: [{ image: 'incident_1' }, { image: null }],
  }
  assert.equal(photosOnRobot(m), 3)
  assert.equal(photosOnRobot({ ...m, uploaded: ['shot_1', 'shot_2', 'incident_1'] }), 0)
  assert.equal(photosOnRobot({ shots: m.shots, anomalies: [], uploaded: null }), 0)
})
