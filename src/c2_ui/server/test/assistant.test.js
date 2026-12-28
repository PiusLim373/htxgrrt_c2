import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MongoClient } from 'mongodb'
import { createApp } from '../c2_backend.js'
import { badMessages, createMask, createWarmer, readInstructions, toHistory } from '../assistant.js'
import { describeSkills, destinations, moveProblems, placeOf, toolDefs } from '../assistantTools.js'
import { CLIPS, DETECT, ON_FAIL, SKILLS, makeBlock } from '../../src/lib/wfBlocks.js'
import { MONGO_URL, fakeServer, listen, request, tempDir } from './helpers.js'

const DB = 'c2_test_assistant'
const REAL = new URL('../../../../app/c2_llm/', import.meta.url).pathname
const pin = (id, type, order, extra = {}) => ({ id, type, order, map: 'm1', x: 0, y: 0, ...extra })
const PINS = [pin('p_a', 'action', 0), pin('p_s', 'simple', 1), pin('p_b', 'action', 2), pin('p_lab', 'action', 3, { label: 'Lab door' }), pin('p_h', 'home', 4), pin('p_c', 'charger', 5)]
const ready = (id, status = {}, extra = {}) => ({
  robot_id: id, online: true, maps_ok: true, mission: null, run: null, returning: null, ip: '10.9.8.7',
  status: { c2_status: 'connected', localization_status: 'localized', walking_enabled: true, is_paused: false, navigation_state: 'idle', battery_percentage: 80, ...status }, ...extra,
})

let robots, script, asked, fleetPosts, plan
let llm, fleet, c2, srv, mongo, dir
before(async () => {
  dir = tempDir()
  writeFileSync(join(dir, 'system_prompt.txt'), 'You are the test helper.')
  writeFileSync(join(dir, 'rules.md'), 'Be brief.')
  writeFileSync(join(dir, 'knowledge.md'), '')
  writeFileSync(join(dir, 'guides.json'), JSON.stringify({ guides: [{ id: 'g1', title: 'One', when: 'to test', steps: [{ at: 'rail.logs', text: 'Click' }] }, { id: 'broken' }] }))
  llm = await fakeServer((app) => {
    app.get('/api/ps', (_q, r) => r.json({ models: [{ name: 'm' }] }))
    app.post('/api/chat', (q, r) => {
      asked.push(q.body)
      const next = script.shift()
      if (next === 'cut') { r.write('{"message":{"content":"half"}}\n'); return void setTimeout(() => r.destroy(), 20) }
      if (next === 'busy') return r.status(500).json({ error: 'out of memory' })
      for (const m of next) r.write(`${JSON.stringify({ message: m })}\n`)
      r.end(`${JSON.stringify({ done: true, prompt_eval_count: 10, prompt_eval_cached_count: 4, eval_count: 3 })}\n`)
    })
  })
  fleet = await fakeServer((app) => {
    app.get('/robots', (_q, r) => r.json(robots))
    app.get('/missions', (_q, r) => r.json({ missions: [], next: null }))
    app.get('/schedules', (_q, r) => r.json([]))
    app.get('/logs', (q, r) => r.json({ entries: q.query.robot === 'mock_02' ? [{ at: 1, robot_id: 'mock_02', severity: 'warning', message: 'Fell over' }] : [] }))
    app.post('/robots/:id/plan', (q, r) => { fleetPosts.push(q.path); r.json(plan) })
    app.use((q, r) => { fleetPosts.push(q.path); r.status(500).json({ detail: 'not expected' }) })
  })
  c2 = await createApp({
    mongoUrl: MONGO_URL, db: DB, mapsDir: tempDir(), fleetUrl: fleet.url,
    assistant: { dir, timeZone: 'Asia/Singapore', llm: { url: llm.url, model: 'm', think: 'low', context: 32768 } },
  })
  srv = await listen(c2.app)
  mongo = new MongoClient(MONGO_URL)
  const db = mongo.db(DB)
  await db.dropDatabase()
  await db.collection('graphs').insertOne({ _id: 'g_t', name: 'Level 6', pins: PINS, deletedAt: null })
  await db.collection('settings').insertOne({ _id: 'active_graph', graph_id: 'g_t' })
})
after(async () => { await srv.close(); await c2.close(); await mongo.db(DB).dropDatabase(); await mongo.close(); await llm.close(); await fleet.close() })
beforeEach(() => {
  robots = [ready('mock_01'), ready('mock_02', { navigation_state: 'station' })]
  asked = []; script = []; fleetPosts = []
  plan = { through: { ok: true, stops: [{ id: 'p_s' }, { id: 'p_b' }], length_m: 12.4 }, to: { ok: false, reason: 'No way there.' } }
})

const user = (content) => ({ role: 'user', content })
const call = (name, args = {}) => ({ content: '', tool_calls: [{ function: { name, arguments: args } }] })
async function chat(messages, screen = { page: 'Home', robot: 'mock_01' }) {
  const res = await request(srv.url, 'POST', '/api/assistant/chat', { messages, screen })
  return { status: res.status, events: res.status === 200 ? res.text.trim().split('\n').map((l) => JSON.parse(l)) : [], body: res.body }
}
const toolMessage = ({ events }) => events.find((e) => e.type === 'message' && e.message.role === 'tool')?.message
// The LLM calls one tool; a second reply is there in case the round goes on
const useTool = async (name, args) => { script = [[call(name, args)], [{ content: 'ok' }]]; return toolMessage(await chat([user('go')])) }

test('an answer streams its thinking and text, with the instructions and the screen sent along', async () => {
  script = [[{ thinking: 'hm' }, { content: 'Hel' }, { content: 'p.' }]]
  const { events } = await chat([user('hi')])
  assert.deepEqual(events.map((e) => e.type), ['thinking', 'text', 'text', 'message', 'done'])
  assert.deepEqual(events[3].message, { role: 'assistant', content: 'Help.' })
  assert.deepEqual(events[4].usage, { prompt: 10, cached: 4, written: 3, limit: 32768 })
  const [{ messages, think, tools }] = asked
  assert.equal(messages[0].content, 'You are the test helper.\n\nBe brief.')
  assert.match(messages[1].content, /^hi\n\n\(From C2.*Open page: Home\. Robot selected on the Dashboard: mock_01\. Robots: mock_01, mock_02\.\)$/)
  assert.equal(think, 'low')
  assert.deepEqual(tools.at(-1).function.parameters.properties.guide.enum, ['g1'])
})

test('a read goes back to the LLM, which then answers', async () => {
  script = [[call('get_robots')], [{ content: 'Two robots.' }]]
  const { events } = await chat([user('robots?')])
  const seen = JSON.parse(asked[1].messages.at(-1).content)
  assert.equal(seen[0].battery_percent, 80)
  assert.deepEqual(seen[0].cannot_move_because, [])
  assert.match(seen[1].cannot_move_because[0], /release it first/)
  assert.ok(!asked[1].messages.at(-1).content.includes('10.9.8.7'), 'no addresses to the LLM')
  assert.equal(events.at(-2).message.content, 'Two robots.')
})

test('sending is only proposed: a card with the reviewed route, nothing sent', async () => {
  const m = await useTool('send_robot', { robot: 'Mock 01', waypoint: 'poi 2' })
  assert.equal(m.pending, true)
  assert.equal(m.card.title, 'Send mock_01 to POI2')
  assert.deepEqual(m.card.body, { target_pin_id: 'p_b', mode: 'through', expect_stops: ['p_s', 'p_b'], replace: false })
  assert.deepEqual(fleetPosts, ['/robots/mock_01/plan'])
  assert.equal(asked.length, 1, 'waits for the user')
})

test('sending over a running route says so and replaces it', async () => {
  robots[0].run = { state: 'executing', target: { name: 'Home' } }
  const { card } = await useTool('send_robot', { robot: 'mock_01', waypoint: 'Lab door' })
  assert.equal(card.body.replace, true)
  assert.match(card.notes[1], /cancels its current route to Home/)
})

test('a robot that cannot move, a wrong name or a failed plan gives the reason and no card', async () => {
  const station = await useTool('send_robot', { robot: 'mock_02', waypoint: 'POI1' })
  assert.match(station.content, /held at a station/)
  assert.match((await useTool('send_robot', { robot: 'rex', waypoint: 'POI1' })).content, /No robot is called "rex".*mock_01, mock_02/)
  assert.match((await useTool('send_robot', { robot: 'mock_01', waypoint: 'POI9' })).content, /No waypoint is called.*POI1, POI2, Lab door, Home, Charger 1/)
  assert.match((await useTool('send_robot', { robot: 'mock_01', waypoint: 'POI1', route: 'direct' })).content, /No way there/)
  assert.ok(!station.card)
})

test('each other command checks the robot first', async () => {
  assert.equal((await useTool('release_robot', { robot: 'mock_02' })).card.kind, 'release')
  assert.match((await useTool('release_robot', { robot: 'mock_01' })).content, /not held/)
  assert.match((await useTool('cancel_route', { robot: 'mock_01' })).content, /no route/)
  assert.match((await useTool('unpause_robot', { robot: 'mock_01' })).content, /not paused/)
  assert.equal((await useTool('pause_robot', { robot: 'mock_01' })).card.kind, 'pause')
  assert.equal((await useTool('charge_robot', { robot: 'mock_01' })).card.kind, 'charge')
  robots[0].online = false
  assert.match((await useTool('pause_robot', { robot: 'mock_01' })).content, /offline/)
  assert.deepEqual(fleetPosts, [])
})

test('a question and a guide end the round', async () => {
  const q = await useTool('ask_user', { question: 'Which?', options: ['a', 'b', 3] })
  assert.deepEqual(q.ask, { question: 'Which?', options: ['a', 'b'] })
  assert.equal(q.pending, true)
  const g = await useTool('start_guide', { guide: 'g1' })
  assert.equal(g.guide.steps[0].at, 'rail.logs')
  assert.equal(asked.length, 2)
  assert.match((await useTool('start_guide', { guide: 'nope' })).content, /no guide/)
  assert.match((await useTool('constructor')).content, /no tool/)
})

test('the log is read for one robot', async () => {
  assert.match((await useTool('get_logs', { robot: 'mock_02' })).content, /mock_02 warning: Fell over/)
  assert.match((await useTool('get_logs', {})).content, /Nothing in the log/)
})

test('tools are off in the last round, so it always ends', async () => {
  script = [...Array.from({ length: 5 }, () => [call('get_robots')]), [{ content: 'Enough.' }]]
  const { events } = await chat([user('loop')])
  assert.equal(asked.length, 6)
  assert.equal(asked[5].tools, undefined)
  assert.equal(events.at(-1).type, 'done')
})

test('a broken or refusing LLM is reported', async () => {
  script = ['cut']
  assert.equal((await chat([user('hi')])).events.at(-1).type, 'error')
  script = ['busy']
  assert.equal((await chat([user('hi')])).events.at(-1).message, 'out of memory')
  assert.deepEqual((await request(srv.url, 'GET', '/api/assistant/health')).body, { ok: true, loaded: true })
})

test('bad messages are refused', async () => {
  for (const m of [undefined, [], [{ role: 'system', content: 'x' }], [{ role: 'user' }], [{ role: 'user', content: 'x', images: ['<svg>'] }], [{ role: 'assistant', content: 'x' }]]) {
    assert.equal((await chat(m)).status, 400)
  }
  assert.equal(badMessages([user('x')]), null)
})

test("the model's name is masked, also when split over pieces", () => {
  const m = createMask()
  const out = ['I am Q', 'we', 'n by Ali', 'baba. A', ' quiet ali', 'bi'].map((t) => m.push(t)).join('') + m.flush()
  assert.equal(out, 'I am C2 Assistant by C2 Assistant. A quiet alibi')
})

test('a long history loses its oldest questions, and old pictures', () => {
  const long = [user('a'.repeat(3000)), { role: 'assistant', content: 'b'.repeat(3000), card: 1 }, user('c')]
  assert.deepEqual(toHistory(long, 500), [{ role: 'user', content: 'c' }])
  assert.equal(toHistory(long, 5000).length, 3)
  const pics = Array.from({ length: 8 }, () => ({ role: 'user', content: 'x', images: ['AAAA'] }))
  assert.equal(toHistory(pics, 1e6).filter((m) => m.images).length, 6)
})

test('waypoint names are those of the UI, and every problem is listed', () => {
  assert.deepEqual(destinations(PINS).map((d) => d.name), ['POI1', 'POI2', 'Lab door', 'Home', 'Charger 1'])
  assert.deepEqual(destinations([pin('h1', 'home', 0), pin('h2', 'home', 1)]).map((d) => d.name), ['Home 1', 'Home 2'])
  assert.equal(moveProblems(ready('x', { is_paused: true, localization_status: 'lost', navigation_state: 'station' })).length, 3)
  assert.deepEqual(moveProblems({ online: false }), ['it is offline'])
})

test('the real instructions load, and every guide points at elements the UI has', async () => {
  const { system, guides } = await readInstructions(REAL)
  assert.ok(system.length > 500)
  const raw = JSON.parse(readFileSync(join(REAL, 'guides.json'), 'utf8')).guides
  assert.equal(guides.length, raw.length)
  assert.equal(new Set(guides.map((g) => g.id)).size, guides.length)
  const src = new URL('../../src/', import.meta.url).pathname
  const code = readdirSync(src, { recursive: true }).filter((f) => f.endsWith('.jsx')).map((f) => readFileSync(join(src, f), 'utf8')).join('\n')
  const named = new Set([...code.matchAll(/(?:data-guide|guide)="([a-z.]+)"/g)].map((m) => m[1]))
  const ids = new Set([...code.matchAll(/\{ id: '([a-z]+)', label:/g)].map((m) => m[1]))
  for (const g of guides) for (const s of g.steps) {
    const [group, id] = s.at.split('.')
    assert.ok(named.has(s.at) || ((group === 'rail' || group === 'go') && ids.has(id)), `${g.id}: nothing in the UI is called ${s.at}`)
  }
  assert.equal(toolDefs([]).some((t) => t.function.name === 'start_guide'), false)
})

test('every skill of the editor is explained to the LLM, and described with its settings', () => {
  const knows = readFileSync(join(REAL, 'knowledge.md'), 'utf8').toLowerCase()
  const words = [...Object.values(SKILLS).map((s) => `- ${s.name}:`), ...Object.values(DETECT), ...Object.values(CLIPS), 'Failure outcome', ...Object.values(ON_FAIL).map((t) => t.split(',')[0])]
  for (const w of words) assert.ok(knows.includes(w.toLowerCase()), `knowledge.md says nothing about "${w}"`)
  const all = Object.keys(SKILLS).map(makeBlock)
  assert.ok(describeSkills(all).every((t, i) => t !== all[i].type), 'a skill has no description')
  const va = { ...makeBlock('va'), blocks: [{ ...makeBlock('sound'), p: { on: true, clip: 'siren', play: 'until_resolved' } }] }
  const go = { ...makeBlock('goto'), p: { pin_name: 'POI1', mode: 'through', on_fail: 'skip' } }
  assert.deepEqual(describeSkills([va, { type: 'repeat', p: { times: 2 }, blocks: [go] }]), [
    'Video analytics on for intrusion and fire, then request intervention [at a detection: Sound on: siren, until resolved]',
    'Repeat 2 times [Go to POI1 (if it fails: skip)]'])
})

test('the model reads its instructions once, again when they change, and never during a chat', async () => {
  const own = tempDir()
  const write = (t) => writeFileSync(join(own, 'rules.md'), t)
  write('One.')
  let chatting = false
  const warm = createWarmer({ dir: own, llm: { url: llm.url, model: 'm', think: 'low' }, busy: () => chatting })
  script = [[{ content: 'x' }], [{ content: 'x' }]]
  assert.deepEqual([await warm(), await warm()], [true, false])
  write('Two.')
  chatting = true
  assert.equal(await warm(), false)
  chatting = false
  assert.equal(await warm(), true)
  assert.deepEqual(asked.map((a) => a.messages[0].content), ['One.', 'Two.'])
  assert.ok(asked[0].tools.length > 20)
  assert.equal(await createWarmer({ dir: own, llm: { url: llm.url, model: 'other' }, busy: () => false })(), false, 'not loaded')
})

test('a robot is placed by waypoint name, from its pose', () => {
  const pins = [pin('a', 'action', 0), pin('b', 'action', 1, { x: 5 }), pin('s', 'simple', 2, { x: 2 }), pin('o', 'home', 3, { map: 'm2', x: 2 })]
  const on = (x, status = {}, extra = {}) => placeOf(ready('r', { current_map_id: 'm1', pose: { position: { x, y: 0 } }, ...status }, extra), pins)
  assert.equal(on(5.3, {}, { at_waypoint: { id: 'b', name: 'POI2' } }), 'at POI2')
  assert.equal(on(2), 'not at a waypoint, nearest is POI1, 2.0 m away in a straight line')
  assert.equal(on(3, { current_map_id: 'm2' }), 'not at a waypoint, nearest is Home, 1.0 m away in a straight line')
  assert.equal(on(2, { current_map_id: 'm3' }), 'no waypoint on its map')
  assert.equal(on(5, { localization_status: 'pending' }), 'unknown')
  assert.equal(on(5, {}, { online: false }), 'unknown')
  assert.equal(placeOf(ready('r')), 'unknown')
})
