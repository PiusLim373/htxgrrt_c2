import { test } from 'node:test'
import assert from 'node:assert/strict'
import { changedPins, duration, groups, linkNote, logLines, missionQuery, needCards, photosOnRobot, resolutionOf, runsOf, startProblems, stateOf, stepState, withPins } from '../src/lib/missionView.js'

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

// A repeat of two laps, with video analytics watching: the anomaly stopped the second Go to
const watched = () => {
  const blocks = [
    { id: 'v', type: 'va', p: {}, blocks: [{ id: 's', type: 'sound', p: {} }] },
    { id: 'r', type: 'repeat', p: { times: 2 }, blocks: [goto('a', 'p1'), { id: 'ph', type: 'photos', p: {} }] },
  ]
  const e = (at, text, block_id, laps = [], also = []) => ({ at, text, severity: 'info', block_id, laps, also })
  return {
    state: 'running', at: 'ph', blocks, laps: { r: 2 },
    events: [
      e(1, 'Created', null), e(2, 'Lap 1 of 2', 'r', [1]), e(3, 'Arrived', 'a', [1]), e(4, 'Taken', 'ph', [1]), e(5, 'Lap 2 of 2', 'r', [2]),
      e(6, 'Fire', 'v', [], ['a']), e(7, 'Sound on', 's'), e(8, 'Retried', 'a', [2], ['v']), e(9, 'Arrived', 'a', [2]),
    ],
  }
}

test('the log names each line’s skill, and a line can be about two', () => {
  const log = logLines(watched())
  assert.deepEqual(log[0], { ...log[0], name: 'Mission', type: null, blocks: [], lap: '' })
  assert.deepEqual([log[7].name, log[7].type, log[7].blocks, log[7].lap], ['Go to waypoint', 'goto', ['a', 'v'], 'Lap 2'])
  assert.deepEqual(logLines({ blocks: [], events: [{ at: 1, text: 'x', block_id: 'gone' }] })[0].name, 'Mission')
  const old = { state: 'completed', blocks: [goto('a', 'p1')], events: ['Arrived at X', 'Completed'].map((text, i) => ({ at: i, text, block_id: 'a' })) }
  assert.deepEqual(logLines(old).map((l) => l.name), ['Go to waypoint', 'Mission'])
  assert.deepEqual([...runsOf(old, 'a').lines], [0])
})

test('the lines of a skill, and when each of its runs finished', () => {
  const m = watched()
  const a = runsOf(m, 'a')
  assert.deepEqual([...a.lines], [2, 5, 7, 8])
  assert.deepEqual(a.runs, [{ lap: 'Lap 1', at: 3, line: 2, going: false }, { lap: 'Lap 2', at: 9, line: 8, going: false }])
  assert.deepEqual(runsOf(m, 'ph').runs.map((r) => [r.lap, r.going]), [['Lap 1', false], ['Lap 2', true]])   // now, nothing logged yet
  assert.deepEqual(runsOf(m, 'r').runs.map((r) => [r.lap, r.at, r.going]), [['Lap 1', 4, false], ['Lap 2', 9, true]])
  assert.deepEqual([...runsOf(m, 'v').lines], [5, 6, 7])   // with what its lane did
  assert.deepEqual(runsOf(m, 'v').runs, [{ lap: '', at: 7, line: 6, going: false }])
  assert.deepEqual(runsOf({ ...m, events: [] }, 'v').runs, [])
})

test('laps of a repeat inside a repeat', () => {
  const inner = { id: 'i', type: 'repeat', p: { times: 2 }, blocks: [{ id: 'w', type: 'wait', p: {} }] }
  const e = (at, laps) => ({ at, text: 't', severity: 'info', block_id: 'w', laps, also: [] })
  const m = { state: 'completed', at: 'w', blocks: [{ id: 'o', type: 'repeat', p: { times: 2 }, blocks: [inner] }], laps: {}, events: [e(1, [1, 1]), e(2, [1, 2]), e(3, [2, 1])] }
  assert.deepEqual(runsOf(m, 'w').runs.map((r) => r.lap), ['Lap 1.1', 'Lap 1.2', 'Lap 2.1'])
  assert.deepEqual(runsOf(m, 'o').runs.map((r) => [r.lap, r.at]), [['Lap 1', 2], ['Lap 2', 3]])
})

test('missions from before laps were kept', () => {
  const m = { state: 'completed', at: 'a', blocks: [goto('a', 'p1')], laps: {}, events: [{ at: 1, text: 'x', severity: 'info', block_id: 'a' }] }
  assert.deepEqual(runsOf(m, 'a').runs, [{ lap: '', at: 1, line: 0, going: false }])
})

test('what the operator chose, and why', () => {
  assert.deepEqual(resolutionOf('Retried by the operator: officer: no uniform'), { how: 'Retry', why: 'officer: no uniform' })
  assert.deepEqual(resolutionOf('Go to POI2 skipped by the operator'), { how: 'Skip', why: '' })
  assert.deepEqual(resolutionOf('Continued by the operator'), { how: 'Continue', why: '' })
  assert.equal(resolutionOf('Take photos failed, skipped: no camera'), null)
  const log = (...texts) => logLines({ blocks: [], events: texts.map((text) => ({ at: 1, text, also: [] })) }).map((l) => l.resolution?.how ?? null)
  assert.deepEqual(log('Created', 'Cancelled by the operator'), [null, null])     // nothing was asked
  assert.deepEqual(log('Request intervention: Fire', 'Cancelled by the operator'), [null, 'Cancel mission'])
})
