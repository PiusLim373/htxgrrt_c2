import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { MongoClient } from 'mongodb'
import { createTools, toolDefs } from '../assistantTools.js'
import { cleanWhen, nextStarts, whenProblem, whenText } from '../scheduleTimes.js'
import { whenText as uiWhenText } from '../../src/lib/calendar.js'
import { MONGO_URL, fakeServer } from './helpers.js'

const DB = 'c2_test_assistant_missions'
const TZ = 'Asia/Singapore'
const pin = (id, order, type = 'action') => ({ id, type, order, map: 'm1', x: 0, y: 0 })
const goto = (id, to, name) => ({ id, type: 'goto', p: { pin: to, pin_name: name, mode: 'through' } })
const PATROL = {
  _id: 'w_p', name: 'Patrol', graph_id: 'g_t', robot_type: 'quadruped', priority: 60,
  blocks: [{ id: 'b_r', type: 'repeat', p: { times: 2 }, blocks: [goto('b_1', 'p_1', 'POI1'), { id: 'b_ph', type: 'photos', p: {} }, goto('b_2', 'p_2', 'POI2')] }],
}
const cand = (robot_id, why = null, extra = {}) => ({ robot_id, type: 'quadruped', battery: 80, why, length_m: 3, able: true, missing: [], ...extra })
const live = (no, extra = {}) => ({ _id: `m_${no}`, mission_id: `m_${no}`, no, name: 'Patrol', workflow_id: 'w_p', state: 'running', robot_id: 'mock_01', need: null, at: 'b_2', done: 1, total: 3, blocks: PATROL.blocks, steps: { b_1: 'done' }, events: [], created_at: no, ...extra })
const needs = (kind, text) => ({ state: 'paused', need: { kind, text, at: 1000, block_id: 'b_2' } })
const daily = { repeat: 'daily', days: [], from: '2026-01-01', until: null, time: '22:00', every_min: null, to_time: null }
const sched = (id, name, extra = {}) => ({ id, name, workflow_id: 'w_p', pins: {}, robot_id: null, priority: 60, enabled: true, when: daily, skip: [], last: null, next: 1, ...extra })

let fleet, mongo, db, run, ranked, schedules, calls
before(async () => {
  fleet = await fakeServer((app) => {
    app.use((q, _r, next) => { calls.push(`${q.method} ${q.path}`); next() })
    app.get('/robots', (_q, r) => r.json(['mock_01', 'mock_02'].map((robot_id) => ({ robot_id, online: true, maps_ok: true, mission: null, run: null, status: { c2_status: 'connected', localization_status: 'localized', navigation_state: 'idle', battery_percentage: 80 } }))))
    app.post('/missions/candidates', (_q, r) => r.json(ranked))
    app.get('/missions/:id', async (q, r) => r.json(await db.collection('missions').findOne({ _id: q.params.id })))
    app.get('/schedules', (_q, r) => r.json(schedules))
    app.get('/logs', (_q, r) => r.json({ entries: [{ at: 990, robot_id: 'mock_01', severity: 'error', message: 'Path blocked' }] }))
    app.use((_q, r) => r.status(500).json({ detail: 'not expected' }))
  })
  mongo = new MongoClient(MONGO_URL)
  db = mongo.db(DB)
  run = createTools({ fleetUrl: fleet.url, db, timeZone: TZ, guides: [] })
})
after(async () => { await db.dropDatabase(); await mongo.close(); await fleet.close() })
beforeEach(async () => {
  calls = []; ranked = [cand('mock_01'), cand('mock_02')]; schedules = []
  await db.dropDatabase()
  await db.collection('graphs').insertOne({ _id: 'g_t', name: 'L6', deletedAt: null, pins: [pin('p_1', 0), pin('p_2', 1), pin('p_3', 2)] })
  await db.collection('settings').insertOne({ _id: 'active_graph', graph_id: 'g_t' })
  await db.collection('workflows').insertOne(structuredClone(PATROL))
})
const missions = (...list) => db.collection('missions').insertMany(list)

// The user's rule: the LLM never edits workflows, maps or graphs. A new tool must be added here on purpose.
test('the LLM has only these tools, and none of them changes anything by itself', async () => {
  const names = toolDefs([{ id: 'g', when: 'x' }]).map((t) => t.function.name).sort()
  assert.deepEqual(names, [
    'ask_user', 'camera_photo', 'cancel_mission', 'cancel_route', 'change_schedule', 'charge_robot', 'continue_mission', 'create_schedule', 'get_logs', 'get_mission', 'get_missions',
    'get_robots', 'get_schedules', 'get_waypoints', 'get_workflows', 'offer_mission_choices', 'pause_mission', 'pause_robot', 'release_robot', 'send_robot',
    'show_camera', 'show_photos', 'skip_scheduled_start', 'start_guide', 'start_mission', 'start_schedule_now', 'unpause_robot'])
  assert.ok(!names.some((n) => /delete|remove/.test(n) || (/workflow|graph|map|waypoint/.test(n) && !n.startsWith('get_'))))

  await missions(live(1), live(2, { name: 'Other', ...needs('failed', 'x') }))
  schedules = [sched('s_1', 'Nightly')]
  const all = ['workflows', 'graphs', 'settings', 'missions']
  const read = () => Promise.all(all.map((c) => db.collection(c).find().toArray()))
  const was = await read()
  const args = { robot: 'mock_01', waypoint: 'POI1', mission: 'Patrol #1', schedule: 'Nightly', workflow: 'Patrol', time: '10:00', repeat: 'daily', summary: 's', on: false, waypoints: [{ from: 'POI2', to: 'POI3' }] }
  for (const n of names) await run(n, args)
  assert.deepEqual(await read(), was)
  const allowed = /^(GET .*|POST \/missions\/candidates|POST \/robots\/mock_01\/plan)$/
  assert.deepEqual(calls.filter((c) => !allowed.test(c)), [])
})

test('starting a mission: who runs it, or why it waits', async () => {
  const best = await run('start_mission', { workflow: 'patrol' })
  assert.equal(best.pending, true)
  assert.equal(best.card.label, 'Start')
  assert.deepEqual(best.card.body, { workflow_id: 'w_p', pins: {}, robot_id: null, priority: 60 })
  assert.deepEqual(best.card.notes, ['Best robot now: mock_01', 'Goes to POI1 and POI2'])
  ranked = [cand('mock_01'), cand('mock_02', 'battery 5%, needs 20%')]
  const wait = (await run('start_mission', { workflow: 'Patrol', robot: 'mock 02' })).card
  assert.equal(wait.label, 'Add to queue')
  assert.equal(wait.body.robot_id, 'mock_02')
  assert.match(wait.notes[0], /queue for mock_02: battery 5%/)
  ranked = [cand('mock_01', 'offline', { able: false }), cand('mock_02', null, { type: 'wheeled' })]
  assert.match((await run('start_mission', { workflow: 'Patrol' })).content, /No robot can run Patrol/)
  assert.match((await run('start_mission', { workflow: 'Patrol', robot: 'mock_01' })).content, /can't run Patrol: offline/)
  assert.match((await run('start_mission', { workflow: 'Laundry' })).content, /No workflow.*Workflows: Patrol/)
})

test('other waypoints count for one mission only', async () => {
  const { card } = await run('start_mission', { workflow: 'Patrol', waypoints: [{ from: 'poi 2', to: 'POI3' }] })
  assert.deepEqual(card.body.pins, { b_2: 'p_3' })
  assert.deepEqual(card.notes.slice(1), ['Goes to POI1 and POI3', 'POI3 instead of POI2, only for this mission'])
  assert.match((await run('start_mission', { workflow: 'Patrol', waypoints: [{ from: 'POI3', to: 'POI1' }] })).content, /doesn't go to "POI3". It goes to POI1 and POI2/)
  assert.match((await run('start_mission', { workflow: 'Patrol', waypoints: [{ from: 'POI1', to: 'Moon' }] })).content, /No waypoint is called "Moon"/)
})

test('missions are found by label, number, name or robot, and doubles are asked about', async () => {
  await missions(live(1), live(2, { robot_id: 'mock_02' }), live(3, { state: 'completed' }))
  for (const mission of ['Patrol #1', '#1', '1', 'mock_01']) assert.equal((await run('pause_mission', { mission })).card.mission_id, 'm_1', mission)
  assert.match((await run('pause_mission', { mission: 'patrol' })).content, /2 missions match.*Patrol #1 \(running\), Patrol #2/)
  assert.match((await run('cancel_mission', { mission: 'Patrol #3' })).content, /is over: completed/)
  assert.match((await run('cancel_mission', { mission: 'Cleaning' })).content, /No mission going on/)
})

test('pausing goes at once; continuing, skipping and cancelling wait for the user', async () => {
  await missions(live(1), live(2, { state: 'paused' }), live(3, { state: 'queued', robot_id: null }))
  assert.equal((await run('pause_mission', { mission: '1' })).card.auto, true)
  assert.match((await run('pause_mission', { mission: '2' })).content, /not running/)
  assert.match((await run('continue_mission', { mission: '1', skip: true })).content, /pause it first/)
  assert.match((await run('continue_mission', { mission: '3' })).content, /waits in the queue/)
  const on = (await run('continue_mission', { mission: '2' })).card
  assert.deepEqual(on.actions, [{ do: 'resume', label: 'Continue' }])
  assert.match(on.notes[0], /goes on with "Go to POI2"/)
  const skip = (await run('continue_mission', { mission: '2', skip: true, reason: 'door shut' })).card
  assert.deepEqual([skip.actions[0].do, skip.why], ['skip', 'door shut'])
  assert.deepEqual((await run('cancel_mission', { mission: '1' })).card.actions, [{ do: 'cancel', label: 'Cancel mission' }])
  assert.ok(!(await run('cancel_mission', { mission: '1' })).card.auto)
})

test('an intervention is explained and can be answered', async () => {
  await missions(live(1, needs('failed', 'Go to POI2 failed: path blocked')), live(2, { ...needs('ask', 'Door open?'), robot_id: 'mock_02' }))
  const facts = JSON.parse((await run('get_mission', { mission: '1' })).content)
  assert.equal(facts.waits_for_operator, 'Go to POI2 failed: path blocked')
  assert.equal(facts.held_up_at, 'Go to POI2')
  assert.match(facts.robot_warnings[0], /Path blocked/)
  assert.equal(facts.robot_now.robot, 'mock_01')
  assert.match(facts.next, /offer_mission_choices/)
  const { card } = await run('offer_mission_choices', { mission: '1', summary: 'Something is in the way.' })
  assert.deepEqual(card.actions.map((a) => a.label), ['Retry', 'Go to next skill', 'Cancel mission'])
  assert.equal(card.notes[0], 'Something is in the way.')
  assert.deepEqual((await run('offer_mission_choices', { mission: '2', summary: 's' })).card.actions.map((a) => a.label), ['Continue', 'Cancel mission'])
  assert.equal((await run('continue_mission', { mission: '1' })).card.actions[0].label, 'Retry')
})

test('intrusion and fire alerts are explained, but only answered on the Missions page', async () => {
  await missions(live(1, { ...needs('anomaly', 'Fire detected'), anomalies: [{ kind: 'fire', at: 1000 }] }))
  const facts = JSON.parse((await run('get_mission', { mission: '1' })).content)
  assert.match(facts.next, /Missions page only/)
  assert.match(facts.alerts[0], /^fire at/)
  for (const [tool, args] of [['offer_mission_choices', { summary: 's' }], ['continue_mission', {}], ['continue_mission', { skip: true }], ['cancel_mission', {}]]) {
    const out = await run(tool, { mission: '1', ...args })
    assert.ok(!out.card && /Missions page only/.test(out.content), tool)
  }
})

test('a new schedule shows its rule and next starts', async () => {
  schedules = [sched('s_1', 'Patrol')]
  const { card } = await run('create_schedule', { workflow: 'Patrol', weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], time: '22:00', robot: 'mock_02' })
  assert.equal(card.body.name, 'Patrol 2')
  assert.equal(card.body.robot_id, 'mock_02')
  assert.equal(card.body.enabled, true)
  assert.deepEqual(card.body.when, { repeat: 'weekly', days: [0, 1, 2, 3, 4], from: card.body.when.from, until: null, time: '22:00', every_min: null, to_time: null })
  assert.equal(card.notes[0], 'Every Mon, Tue, Wed, Thu and Fri at 22:00')
  assert.equal(card.notes.at(-1).match(/22:00/g).length, 3)
  assert.doesNotMatch(card.notes.at(-1), /Sat|Sun/)
  assert.match((await run('create_schedule', { workflow: 'Patrol', time: '9:00' })).content, /How often/)
  assert.match((await run('create_schedule', { workflow: 'Patrol', time: '09:00', repeat: 'once', first_date: '2020-01-01' })).content, /already passed/)
  assert.match((await run('create_schedule', { workflow: 'Patrol', time: '25:00', repeat: 'daily' })).content, /start time/)
})

test('changing a schedule keeps the rest and shows old and new', async () => {
  const [skipped] = nextStarts(daily, TZ, 1)
  schedules = [sched('s_1', 'Nightly', { pins: { b_2: 'p_3' }, skip: [skipped] })]
  const later = (await run('change_schedule', { schedule: 'nightly', time: '23:00' })).card
  assert.equal(later.schedule_id, 's_1')
  assert.deepEqual(later.body, { name: 'Nightly', workflow_id: 'w_p', pins: { b_2: 'p_3' }, robot_id: null, priority: 60, enabled: true, when: { ...daily, time: '23:00' } })
  assert.equal(later.notes[0], 'When: Every day at 22:00 → Every day at 23:00')
  assert.ok(later.notes.includes('Starts skipped before are no longer skipped'))
  const who = (await run('change_schedule', { schedule: 'Nightly', robot: 'mock_02' })).card
  assert.deepEqual([who.body.robot_id, who.body.when, who.notes[0]], ['mock_02', daily, 'Robot: best robot → mock_02'])
  const off = (await run('change_schedule', { schedule: 'Nightly', on: false })).card
  assert.deepEqual([off.label, off.body.enabled], ['Turn off', false])
  const days = (await run('change_schedule', { schedule: 'Nightly', weekdays: ['Sun'] })).card
  assert.deepEqual([days.body.when.repeat, days.body.when.days], ['weekly', [6]])
  assert.match((await run('change_schedule', { schedule: 'Nightly', time: '22:00' })).content, /Nothing would change/)
})

test('a finished schedule needs a new date before it is turned on', async () => {
  schedules = [sched('s_1', 'Old', { enabled: false, when: { ...daily, repeat: 'once' } })]
  assert.match((await run('change_schedule', { schedule: 'Old', on: true })).content, /already passed/)
  assert.ok((await run('change_schedule', { schedule: 'Old', on: true, first_date: '2099-01-01' })).card)
})

test('schedules with the same name are told apart', async () => {
  schedules = [sched('s_1', 'New'), sched('s_2', 'New', { when: { ...daily, time: '08:00' } }), sched('s_3', 'New', { when: { ...daily, time: '08:00' } })]
  const names = JSON.parse((await run('get_schedules')).content).map((s) => s.schedule)
  assert.deepEqual(names, ['New (Every day at 22:00)', 'New (Every day at 08:00), number 1', 'New (Every day at 08:00), number 2'])
  assert.match((await run('change_schedule', { schedule: 'New', on: false })).content, /3 schedules are called/)
  assert.equal((await run('change_schedule', { schedule: names[2], on: false })).card.schedule_id, 's_3')
})

test('one start is skipped, or put back', async () => {
  const [a, b, c] = nextStarts(daily, TZ, 3)
  schedules = [sched('s_1', 'Nightly', { skip: [b] }), sched('s_2', 'Often', { when: { ...daily, time: '08:00', every_min: 60, to_time: '10:00' } }), sched('s_3', 'Off', { enabled: false })]
  const first = (await run('skip_scheduled_start', { schedule: 'Nightly' })).card
  assert.deepEqual([first.at, first.skip], [a, true])
  const date = new Date(c * 1000 + 8 * 3600e3).toJSON().slice(0, 10)
  assert.equal((await run('skip_scheduled_start', { schedule: 'Nightly', date })).card.at, c)
  const back = (await run('skip_scheduled_start', { schedule: 'Nightly', put_back: true })).card
  assert.deepEqual([back.at, back.skip], [b, false])
  assert.match((await run('skip_scheduled_start', { schedule: 'Often', date })).content, /3 times that day: 08:00, 09:00, 10:00/)
  assert.ok((await run('skip_scheduled_start', { schedule: 'Often', date, time: '9:00' })).card)
  assert.match((await run('skip_scheduled_start', { schedule: 'Off' })).content, /is off/)
})

test('starting a schedule early offers to keep or skip the planned start', async () => {
  const [next] = nextStarts(daily, TZ, 1)
  schedules = [sched('s_1', 'Nightly', { pins: { b_2: 'p_3' }, robot_id: 'mock_02' })]
  const { card } = await run('start_schedule_now', { schedule: 'Nightly' })
  assert.deepEqual(card.actions.map((a) => a.do), ['keep', 'skip'])
  assert.deepEqual(card.body, { workflow_id: 'w_p', pins: { b_2: 'p_3' }, robot_id: 'mock_02', priority: 60 })
  assert.deepEqual([card.planned.schedule_id, card.planned.at], ['s_1', next])
  schedules = [sched('s_1', 'Nightly', { enabled: false })]
  assert.equal((await run('start_schedule_now', { schedule: 'Nightly' })).card.actions, undefined, 'nothing planned, nothing to choose')
})

test('schedule times: worded as in the UI, checked, and in the time zone', () => {
  const rules = [daily, { ...daily, repeat: 'once' }, { ...daily, repeat: 'weekly', days: [0, 4], until: '2026-12-31' }, { ...daily, repeat: 'monthly', days: [1, 15], every_min: 30, to_time: '23:00' }]
  for (const w of rules) { assert.equal(whenText(w), uiWhenText(w)); assert.equal(whenProblem(w), null) }
  assert.match(whenProblem({ ...daily, from: '2026-02-30' }), /first_date/)
  assert.match(whenProblem(cleanWhen({ ...daily, repeat: 'weekly' })), /at least one day/)
  assert.match(whenProblem({ ...daily, every_min: 30, to_time: '21:00' }), /after time/)
  const now = Date.parse('2026-06-01T15:00:00Z') / 1000   // 23:00 in Singapore
  assert.deepEqual(nextStarts(daily, TZ, 2, undefined, now).map((t) => new Date(t * 1000).toJSON()), ['2026-06-02T14:00:00.000Z', '2026-06-03T14:00:00.000Z'])
  const summer = { ...daily, time: '09:00' }
  assert.deepEqual(['2026-01-10', '2026-07-10'].map((d) => new Date(nextStarts(summer, 'Europe/London', 1, undefined, Date.parse(d) / 1000)[0] * 1000).toJSON().slice(11, 13)), ['09', '08'])
})
