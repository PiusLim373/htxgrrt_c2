import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { MongoClient } from 'mongodb'
import { createApp } from '../c2_backend.js'
import { MONGO_URL, TEST_DB, listen, request, tempDir } from './helpers.js'

const DB = `${TEST_DB}_pkg`
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]),
  Buffer.from([0, 0, 0, 3, 0, 0, 0, 2, 8, 0, 0, 0, 0]),
])
let c2, srv, mongo, mapsDir

before(async () => {
  mapsDir = tempDir()
  c2 = await createApp({ mongoUrl: MONGO_URL, db: DB, mapsDir, fleetUrl: 'http://127.0.0.1:1' })
  srv = await listen(c2.app)
  mongo = new MongoClient(MONGO_URL)
})
after(async () => { await srv.close(); await c2.close(); await mongo.close() })
beforeEach(async () => {
  await mongo.db(DB).collection('graphs').deleteMany({})
  await mongo.db(DB).collection('settings').deleteMany({})
  for (const f of readdirSync(mapsDir)) rmSync(join(mapsDir, f))
})

async function newMap(name, extra = Buffer.alloc(0)) {
  const form = new FormData()
  form.append('png', new Blob([Buffer.concat([PNG, extra])], { type: 'image/png' }), 'x.png')
  form.append('name', name)
  form.append('meta', JSON.stringify({ resolution: 0.05, origin: [0, 0, 0] }))
  return (await (await fetch(`${srv.url}/api/maps2d`, { method: 'POST', body: form })).json()).map_id
}

const pin = (id, map) => ({ id, type: 'simple', map, x: 1, y: 2 })

async function twoMapGraph(id = 'g_site', name = 'site_a') {
  const a = await newMap('map_a')
  const b = await newMap('map_b')
  const body = { name, maps: [a, b], pins: [pin('pin_1', a), pin('pin_2', b)], links: ['pin_1|pin_2'], rotations: { [a]: 90 } }
  assert.equal((await request(srv.url, 'PUT', `/api/c2/graphs/${id}`, body)).status, 200)
  return { a, b, body }
}

async function download(id) {
  const res = await fetch(`${srv.url}/api/c2/graphs/${id}/package`)
  return { res, zip: Buffer.from(await res.arrayBuffer()) }
}

async function upload(zip, dryRun = false) {
  const form = new FormData()
  form.append('file', new Blob([zip], { type: 'application/zip' }), 'g.zip')
  const res = await fetch(`${srv.url}/api/c2/graphs/package${dryRun ? '?dry_run=1' : ''}`, { method: 'POST', body: form })
  return { status: res.status, body: await res.json() }
}

const graphJson = (graph) => strToU8(JSON.stringify({ format: 'htxgrrt_graph', version: 1, graph }))

test('download holds graph.json and both files of every map', async () => {
  const { a, b } = await twoMapGraph()
  const { res, zip } = await download('g_site')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'application/zip')
  assert.match(res.headers.get('content-disposition'), /filename="site_a\.zip"/)
  const files = unzipSync(new Uint8Array(zip))
  assert.deepEqual(Object.keys(files).sort(),
    ['graph.json', `maps/${a}.png`, `maps/${a}.yaml`, `maps/${b}.png`, `maps/${b}.yaml`].sort())
  const doc = JSON.parse(Buffer.from(files['graph.json']).toString())
  assert.equal(doc.format, 'htxgrrt_graph')
  assert.equal(doc.version, 1)
  assert.equal(doc.graph.id, 'g_site')
  assert.deepEqual(doc.graph.links, ['pin_1|pin_2'])
  assert.deepEqual(Buffer.from(files[`maps/${a}.yaml`]), readFileSync(join(mapsDir, `${a}.yaml`)))
  assert.equal((await download('g_nope')).res.status, 404)
})

test('download then upload round-trips a graph and its maps', async () => {
  const { a, b, body } = await twoMapGraph()
  const { zip } = await download('g_site')
  const pngA = readFileSync(join(mapsDir, `${a}.png`))
  await request(srv.url, 'DELETE', '/api/c2/graphs/g_site')
  await request(srv.url, 'DELETE', `/api/maps2d/${a}`)
  await request(srv.url, 'DELETE', `/api/maps2d/${b}`)
  assert.deepEqual(readdirSync(mapsDir), [])

  const res = await upload(zip)
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { id: 'g_site', name: 'site_a' })
  assert.deepEqual(readFileSync(join(mapsDir, `${a}.png`)), pngA)
  const g = (await request(srv.url, 'GET', '/api/c2/graphs')).body[0]
  assert.deepEqual([g.id, g.maps, g.links, g.rotations], ['g_site', body.maps, body.links, body.rotations])
})

test('dry run marks same, differs and new maps and writes nothing', async () => {
  const { a, b } = await twoMapGraph()
  const { zip } = await download('g_site')
  writeFileSync(join(mapsDir, `${b}.png`), Buffer.concat([PNG, Buffer.from([9])]))
  rmSync(join(mapsDir, `${a}.png`))
  rmSync(join(mapsDir, `${a}.yaml`))
  const res = await upload(zip, true)
  assert.equal(res.status, 200)
  assert.deepEqual(res.body.graph, { id: 'g_site', name: 'site_a', exists: true })
  const states = Object.fromEntries(res.body.maps.map((m) => [m.map_id, m.state]))
  assert.deepEqual(states, { [a]: 'new', [b]: 'differs' })
  assert.deepEqual(readdirSync(mapsDir).sort(), [`${b}.png`, `${b}.yaml`].sort())
})

test('dry run says same for unchanged maps', async () => {
  await twoMapGraph()
  const res = await upload((await download('g_site')).zip, true)
  assert.deepEqual(res.body.maps.map((m) => m.state), ['same', 'same'])
})

test('download of a graph with a missing map file is 409', async () => {
  const { a } = await twoMapGraph()
  rmSync(join(mapsDir, `${a}.png`))
  const { res } = await download('g_site')
  assert.equal(res.status, 409)
})

test('dry run lists graphs using an overwritten map', async () => {
  const { a } = await twoMapGraph()
  await request(srv.url, 'PUT', '/api/c2/graphs/g_other', { name: 'other_site', maps: [a], pins: [] })
  const { zip } = await download('g_site')
  writeFileSync(join(mapsDir, `${a}.png`), Buffer.concat([PNG, Buffer.from([7])]))
  const res = await upload(zip, true)
  const entry = res.body.maps.find((m) => m.map_id === a)
  assert.equal(entry.state, 'differs')
  assert.deepEqual(entry.used_by, ['other_site'])
  assert.equal(entry.name, 'map_a')
})

test('upload overwrites a differing map with the zip bytes', async () => {
  const { a } = await twoMapGraph()
  const { zip } = await download('g_site')
  const original = readFileSync(join(mapsDir, `${a}.png`))
  writeFileSync(join(mapsDir, `${a}.png`), Buffer.concat([PNG, Buffer.from([7])]))
  assert.equal((await upload(zip)).status, 200)
  assert.deepEqual(readFileSync(join(mapsDir, `${a}.png`)), original)
})

test('rejects a zip with stray entries', async () => {
  const { zip } = await (async () => { await twoMapGraph(); return download('g_site') })()
  const files = unzipSync(new Uint8Array(zip))
  for (const extra of ['../evil.png', 'maps/../../x.yaml', 'notes.txt', 'maps/abc.png']) {
    const res = await upload(Buffer.from(zipSync({ ...files, [extra]: strToU8('x') })))
    assert.equal(res.status, 400, extra)
    assert.match(res.body.error, /unexpected/, extra)
  }
})

test('rejects a graph whose map is missing from the zip', async () => {
  const { a } = await twoMapGraph()
  const files = unzipSync(new Uint8Array((await download('g_site')).zip))
  delete files[`maps/${a}.yaml`]
  await request(srv.url, 'DELETE', '/api/c2/graphs/g_site')
  const res = await upload(Buffer.from(zipSync(files)))
  assert.equal(res.status, 400)
  assert.match(res.body.error, new RegExp(a))
  assert.equal((await request(srv.url, 'GET', '/api/c2/graphs')).body.length, 0)
})

test('writes nothing on a bad map', async () => {
  const id = '44444444-4444-4444-8444-444444444444'
  const graph = { id: 'g_new', name: 'n', maps: [id], pins: [], links: [], rotations: {}, hiddenPois: [], alignments: {} }
  const zip = zipSync({
    'graph.json': graphJson(graph),
    [`maps/${id}.png`]: strToU8('not a png at all, really, honestly'),
    [`maps/${id}.yaml`]: strToU8('resolution: 0.05\norigin: [0, 0, 0]\nname: n\n'),
  })
  const res = await upload(Buffer.from(zip))
  assert.equal(res.status, 400)
  assert.deepEqual(readdirSync(mapsDir), [])
  assert.equal((await request(srv.url, 'GET', '/api/c2/graphs')).body.length, 0)
})

test('rejects a wrong format, a bad graph and a non-zip', async () => {
  const bad = (doc) => upload(Buffer.from(zipSync({ 'graph.json': strToU8(JSON.stringify(doc)) })))
  assert.equal((await bad({ format: 'other', version: 1, graph: {} })).status, 400)
  assert.equal((await bad({ format: 'htxgrrt_graph', version: 2, graph: {} })).status, 400)
  assert.equal((await bad({ format: 'htxgrrt_graph', version: 1, graph: { id: '../x', name: 'n', maps: [], pins: [] } })).status, 400)
  assert.equal((await bad({ format: 'htxgrrt_graph', version: 1, graph: { id: 'g_x', name: 'bad name', maps: [], pins: [] } })).status, 400)
  assert.equal((await upload(Buffer.from('not a zip'))).status, 400)
})
