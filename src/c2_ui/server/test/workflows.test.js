import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { MongoClient } from 'mongodb'
import { createApp } from '../c2_backend.js'
import { MONGO_URL, TEST_DB, listen, request, tempDir } from './helpers.js'

let c2, srv, mongo
before(async () => {
  c2 = await createApp({ mongoUrl: MONGO_URL, db: TEST_DB, mapsDir: tempDir(), fleetUrl: 'http://127.0.0.1:1' })
  srv = await listen(c2.app)
  mongo = new MongoClient(MONGO_URL)
})
after(async () => { await srv.close(); await c2.close(); await mongo.close() })
beforeEach(() => mongo.db(TEST_DB).collection('workflows').deleteMany({}))

const put = (body, id = 'w_a') => request(srv.url, 'PUT', `/api/c2/workflows/${id}`, body)
const list = async () => (await request(srv.url, 'GET', '/api/c2/workflows')).body
const wf = (blocks, extra = {}) => ({ name: 'Patrol, north', graph_id: 'g_a', priority: 50, blocks, ...extra })
const goto = (id, p = {}) => ({ id, type: 'goto', p: { pin: 'pin_1', pin_name: 'Lobby', mode: 'through', on_fail: 'intervene', ...p } })
const sound = (id) => ({ id, type: 'sound', p: { on: true, clip: 'siren', play: 'until_resolved' } })
const va = (id, blocks) => ({ id, type: 'va', p: { on: true, detect: ['intrusion'], next: 'intervene' }, blocks })
const one = [sound('b_1')]
const repeat = (id, blocks) => ({ id, type: 'repeat', p: { times: 3 }, blocks })

test('workflow round-trips with nested lanes', async () => {
  const blocks = [va('b_1', [sound('b_2')]), repeat('b_3', [goto('b_4'), { id: 'b_5', type: 'wait', p: { sec: 30 } }])]
  assert.equal((await put(wf(blocks))).status, 200)
  const [w] = await list()
  assert.equal(w.id, 'w_a')
  assert.equal(w.name, 'Patrol, north')
  assert.deepEqual(w.blocks, blocks)
  assert.ok(w.updatedAt)
})

test('incomplete workflow saves', async () => {
  const blocks = [goto('b_1', { pin: null, pin_name: '' }), { id: 'b_2', type: 'ask', p: { text: '' } }, repeat('b_3', [])]
  assert.equal((await put(wf(blocks))).status, 200)
})

test('empty workflow is refused, and a saved one cannot be emptied', async () => {
  const res = await put(wf([]))
  assert.equal(res.status, 400)
  assert.equal(res.body.error, 'add at least one skill')
  assert.deepEqual(await list(), [])
  await put(wf(one))
  assert.equal((await put(wf([]))).status, 400)
  assert.deepEqual((await list())[0].blocks, one)
})

test('bad blocks are refused', async () => {
  let deep = goto('b_0')
  for (let i = 1; i < 7; i++) deep = repeat(`b_${i}`, [deep])
  const bad = {
    type: [{ id: 'b_1', type: 'dance', p: {} }],
    duplicate: [goto('b_1'), goto('b_1')],
    deep: [deep],
    'goto in va lane': [va('b_1', [goto('b_2')])],
    'lane on goto': [{ ...goto('b_1'), blocks: [] }],
    'no lane on repeat': [{ id: 'b_1', type: 'repeat', p: { times: 2 } }],
    mode: [goto('b_1', { mode: 'fly' })],
    pin: [goto('b_1', { pin: { $ne: 1 } })],
  }
  for (const [why, blocks] of Object.entries(bad)) assert.equal((await put(wf(blocks))).status, 400, why)
  assert.deepEqual(await list(), [])
})

test('bad name, graph, priority or id is refused', async () => {
  assert.equal((await put(wf(one, { name: '  ' }))).status, 400)
  assert.equal((await put(wf(one, { graph_id: null }))).status, 400)
  assert.equal((await put(wf(one, { priority: 101 }))).status, 400)
  assert.equal((await put(wf(one), 'x')).status, 400)
})

test('unknown settings are dropped', async () => {
  await put(wf([goto('b_1', { extra: 1 })], { extra: 1 }))
  const [w] = await list()
  assert.equal(w.extra, undefined)
  assert.equal(w.blocks[0].p.extra, undefined)
})

test('delete, then 404', async () => {
  await put(wf(one))
  assert.equal((await request(srv.url, 'DELETE', '/api/c2/workflows/w_a')).status, 204)
  assert.equal((await request(srv.url, 'DELETE', '/api/c2/workflows/w_a')).status, 404)
})

test('robot type is kept, any robot by default', async () => {
  await put(wf(one))
  assert.equal((await list())[0].robot_type, null)
  await put(wf(one, { robot_type: 'quadruped' }))
  assert.equal((await list())[0].robot_type, 'quadruped')
  assert.equal((await put(wf(one, { robot_type: { $ne: 1 } }))).status, 400)
})

test('the last edited workflow comes first', async () => {
  await put(wf(one), 'w_a')
  await put(wf(one), 'w_b')
  await new Promise((r) => setTimeout(r, 5))
  await put(wf(one), 'w_a')
  assert.deepEqual((await list()).map((w) => w.id), ['w_a', 'w_b'])
})
