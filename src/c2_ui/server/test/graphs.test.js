import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { MongoClient } from 'mongodb'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createApp } from '../c2_backend.js'
import { mapYamlText } from '../mapStore.js'
import { MONGO_URL, TEST_DB, listen, request, tempDir } from './helpers.js'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
let c2, srv, mongo

// Graph maps must exist in the store: A and B are written there.
function writeMap(dir, id) {
  writeFileSync(join(dir, `${id}.png`), Buffer.from('png'))
  writeFileSync(join(dir, `${id}.yaml`), mapYamlText({ mapId: id, name: 'm', createdAt: 'x', resolution: 0.05, origin: [0, 0, 0] }))
}

before(async () => {
  const mapsDir = tempDir()
  writeMap(mapsDir, A)
  writeMap(mapsDir, B)
  c2 = await createApp({ mongoUrl: MONGO_URL, db: TEST_DB, mapsDir, fleetUrl: 'http://127.0.0.1:1' })
  srv = await listen(c2.app)
  mongo = new MongoClient(MONGO_URL)
})
after(async () => { await srv.close(); await c2.close(); await mongo.close() })
beforeEach(async () => {
  await mongo.db(TEST_DB).collection('graphs').deleteMany({})
  await mongo.db(TEST_DB).collection('settings').deleteMany({})
})

const put = (id, body) => request(srv.url, 'PUT', `/api/c2/graphs/${id}`, body)
const pin = (id, map, extra = {}) => ({ id, type: 'simple', map, x: 1, y: 2, ...extra })

test('graph with map names is refused', async () => {
  const res = await put('g_a', { name: 'a', maps: ['alice_lv1'], pins: [] })
  assert.equal(res.status, 400)
  assert.match(res.body.error, /map_id/)
})

test('graph with map_ids round-trips', async () => {
  const res = await put('g_a', {
    name: 'a', maps: [A, B],
    pins: [pin('pin_1', A), pin('pin_2', B, { type: 'map_switch', pair: 'pin_3' }), pin('pin_3', A, { type: 'map_switch', pair: 'pin_2' })],
    links: ['pin_1|pin_3'], rotations: { [A]: 90 }, alignments: { [`${B}|${A}`]: { turn: 0.1, tx: 1, ty: 2, score: 0.9 } },
    hiddenPois: [`poi_3@${A}`],
  })
  assert.equal(res.status, 200)
  const list = (await request(srv.url, 'GET', '/api/c2/graphs')).body
  assert.equal(list.length, 1)
  assert.deepEqual(list[0].maps, [A, B])
  assert.deepEqual(list[0].rotations, { [A]: 90 })
  assert.deepEqual(list[0].hiddenPois, [`poi_3@${A}`])
})

test('auto match round-trips; another word is refused', async () => {
  const pair = (match) => ['lead', match].map((m, i) => pin(`pin_${i}`, [A, B][i], { type: 'map_switch', pair: `pin_${1 - i}`, match: m }))
  assert.equal((await put('g_a', { name: 'a', maps: [A, B], pins: pair('follow') })).status, 200)
  const [g] = (await request(srv.url, 'GET', '/api/c2/graphs')).body
  assert.deepEqual(g.pins.map((p) => p.match), ['lead', 'follow'])
  assert.equal((await put('g_a', { name: 'a', maps: [A, B], pins: pair('yes') })).status, 400)
})

test('charger and staging pins save', async () => {
  const pins = [pin('pin_1', A, { type: 'charger' }), pin('pin_2', A, { type: 'staging' })]
  assert.equal((await put('g_a', { name: 'a', maps: [A], pins })).status, 200)
  assert.equal((await put('g_a', { name: 'a', maps: [A], pins: [pin('pin_1', A, { type: 'dock' })] })).status, 400)
})

test('pin on a map outside the graph is refused', async () => {
  const res = await put('g_a', { name: 'a', maps: [A], pins: [pin('pin_1', B)] })
  assert.equal(res.status, 400)
})

test('rotation keyed by a name is refused', async () => {
  const res = await put('g_a', { name: 'a', maps: [A], pins: [], rotations: { alice_lv1: 90 } })
  assert.equal(res.status, 400)
})

test('mapping POI id with a map name is refused', async () => {
  const res = await put('g_a', { name: 'a', maps: [A], pins: [pin('poi_3@alice_lv1', A)] })
  assert.equal(res.status, 400)
})

test('removed pins are kept as deleted', async () => {
  await put('g_a', { name: 'a', maps: [A], pins: [pin('pin_1', A), pin('pin_2', A)] })
  const res = await put('g_a', { name: 'a', maps: [A], pins: [pin('pin_1', A)] })
  assert.equal(res.body.deletedPins, 1)
})

// -- active graph and delete ---------------------------------------------------

const active = () => request(srv.url, 'GET', '/api/c2/active-graph')
const activate = (graph_id) => request(srv.url, 'PUT', '/api/c2/active-graph', { graph_id })
const del = (id) => request(srv.url, 'DELETE', `/api/c2/graphs/${id}`)

test('no active graph at first', async () => {
  assert.deepEqual((await active()).body, { graph_id: null, name: null })
})

test('active graph round trip', async () => {
  await put('g_a', { name: 'site_a', maps: [A], pins: [] })
  assert.equal((await activate('g_a')).status, 200)
  assert.deepEqual((await active()).body, { graph_id: 'g_a', name: 'site_a' })
  const doc = await mongo.db(TEST_DB).collection('settings').findOne({ _id: 'active_graph' })
  assert.equal(doc.graph_id, 'g_a')
})

test('activating an unknown graph is 404', async () => {
  assert.equal((await activate('g_nope')).status, 404)
  assert.equal((await activate('../x')).status, 400)
})

test('deleting the active graph is 409', async () => {
  await put('g_a', { name: 'a', maps: [A], pins: [] })
  await activate('g_a')
  const res = await del('g_a')
  assert.equal(res.status, 409)
  assert.match(res.body.error, /active/)
})

test('deleting another graph works', async () => {
  await put('g_a', { name: 'a', maps: [A], pins: [] })
  await put('g_b', { name: 'b', maps: [A], pins: [] })
  await activate('g_a')
  assert.equal((await del('g_b')).status, 204)
  assert.deepEqual((await request(srv.url, 'GET', '/api/c2/graphs')).body.map((g) => g.id), ['g_a'])
  assert.equal((await del('g_b')).status, 404)
})

test('a deleted graph id can be saved again', async () => {
  await put('g_b', { name: 'b', maps: [A], pins: [] })
  await del('g_b')
  assert.equal((await put('g_b', { name: 'b2', maps: [A], pins: [] })).status, 200)
  assert.equal((await request(srv.url, 'GET', '/api/c2/graphs')).body[0].name, 'b2')
})

test('graph PUT refused for an unknown map', async () => {
  const C = '33333333-3333-4333-8333-333333333333'
  const res = await put('g_a', { name: 'a', maps: [A, C], pins: [] })
  assert.equal(res.status, 400)
  assert.equal(res.body.error, `unknown map ${C}`)
})

test('the active graph stays while missions are going on it', async () => {
  const missions = mongo.db(TEST_DB).collection('missions')
  await put('g_a', { name: 'a', maps: [A], pins: [] })
  await put('g_b', { name: 'b', maps: [A], pins: [] })
  await activate('g_a')
  await missions.deleteMany({})
  await missions.insertMany([{ _id: 'm_1', state: 'paused' }, { _id: 'm_2', state: 'completed' }])
  const res = await activate('g_b')
  assert.equal(res.status, 409)
  assert.match(res.body.error, /^1 mission is still/)
  assert.equal((await activate('g_a')).status, 200)
  await missions.deleteMany({})
  assert.equal((await activate('g_b')).status, 200)
})
