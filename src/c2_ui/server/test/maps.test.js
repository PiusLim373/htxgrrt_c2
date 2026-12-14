import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { createApp } from '../c2_backend.js'
import { MONGO_URL, TEST_DB, fakeServer, listen, request, tempDir } from './helpers.js'

const ROBOT_MAP = '6ac975d6-1ba0-4fb3-8c9d-16bb1eddf97b'
// A 3x2 PNG header is enough: only IHDR is read
const ROBOT_PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]),
  Buffer.from([0, 0, 0, 3, 0, 0, 0, 2, 8, 0, 0, 0, 0]),
])
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

let robot, fleet, c2, srv, mapsDir, robotUp

before(async () => {
  robot = await fakeServer((app) => {
    app.use((_q, r, next) => (robotUp ? next() : r.socket.destroy()))
    app.get('/api/maps2d', (_q, r) => r.json([{ map_id: ROBOT_MAP, name: 'alice_lv1' }]))
    app.get('/api/maps2d/:id/meta', (q, r) => (q.params.id === ROBOT_MAP
      ? r.json({ map_id: ROBOT_MAP, name: 'alice_lv1', resolution: 0.05, origin: [-1.5, -2.25, 0] })
      : r.status(404).json({ error: 'map not found' })))
    app.get('/api/maps2d/:id/image', (q, r) => (q.params.id === ROBOT_MAP
      ? r.type('png').send(ROBOT_PNG) : r.status(404).end()))
  })
  fleet = await fakeServer((app) => {
    app.get('/robots', (_q, r) => r.json([]))
    app.get('/robots/go2_01', (_q, r) => r.json({ robot_id: 'go2_01', ui_url: robot.url }))
    app.get('/robots/fresh_01', (_q, r) => r.json({ robot_id: 'fresh_01', ui_url: null }))
    app.get('/robots/:id', (_q, r) => r.status(404).json({ detail: 'unknown robot' }))
  })
})
after(async () => { await robot.close(); await fleet.close() })

beforeEach(async () => {
  robotUp = true
  mapsDir = tempDir()
  c2 = await createApp({ mongoUrl: MONGO_URL, db: `${TEST_DB}_maps`, mapsDir, fleetUrl: fleet.url })
  srv = await listen(c2.app)
})
afterEach(async () => { await srv.close(); await c2.close() })

const importMap = (body) => request(srv.url, 'POST', '/api/maps2d/import', body)

test('the store starts empty', async () => {
  assert.deepEqual((await request(srv.url, 'GET', '/api/maps2d')).body, [])
})

test('import copies the robot map with a new id', async () => {
  const r = await importMap({ robot_id: 'go2_01', map_id: ROBOT_MAP })
  assert.equal(r.status, 201)
  assert.match(r.body.map_id, UUID_RE)
  assert.notEqual(r.body.map_id, ROBOT_MAP)
  assert.equal(r.body.name, 'alice_lv1')
  assert.equal(r.body.source_map_id, ROBOT_MAP)
  assert.deepEqual(readFileSync(join(mapsDir, `${r.body.map_id}.png`)), ROBOT_PNG)
  const yaml = readFileSync(join(mapsDir, `${r.body.map_id}.yaml`), 'utf8')
  assert.match(yaml, new RegExp(`^image: ${r.body.map_id}\\.png$`, 'm'))
  assert.match(yaml, new RegExp(`^map_id: ${r.body.map_id}$`, 'm'))
  assert.match(yaml, /^resolution: 0\.05$/m)
  assert.match(yaml, /^origin: \[-1\.5, -2\.25, 0\]$/m)
  assert.match(yaml, /^name: 'alice_lv1'$/m)
  const list = (await request(srv.url, 'GET', '/api/maps2d')).body
  assert.equal(list.length, 1)
  assert.equal(list[0].width, 3)
  assert.equal(list[0].height, 2)
  assert.equal(list[0].source, 'c2')
  const meta = (await request(srv.url, 'GET', `/api/maps2d/${r.body.map_id}/meta`)).body
  assert.deepEqual(meta.origin, [-1.5, -2.25, 0])
})

test('importing twice gives two maps', async () => {
  const a = await importMap({ robot_id: 'go2_01', map_id: ROBOT_MAP })
  const b = await importMap({ robot_id: 'go2_01', map_id: ROBOT_MAP })
  assert.notEqual(a.body.map_id, b.body.map_id)
  assert.equal((await request(srv.url, 'GET', '/api/maps2d')).body.length, 2)
})

test('import fails cleanly when the robot is down', async () => {
  robotUp = false
  const r = await importMap({ robot_id: 'go2_01', map_id: ROBOT_MAP })
  assert.equal(r.status, 502)
  assert.ok(r.body.error)
  assert.deepEqual(readdirSync(mapsDir), [])
})

test('import of a map the robot does not have is 404', async () => {
  const r = await importMap({ robot_id: 'go2_01', map_id: '00000000-0000-4000-8000-000000000000' })
  assert.equal(r.status, 404)
  assert.deepEqual(readdirSync(mapsDir), [])
})

test('import of an unknown robot is 404', async () => {
  assert.equal((await importMap({ robot_id: 'nope', map_id: ROBOT_MAP })).status, 404)
})

test('import from a robot without a handshake is 409', async () => {
  assert.equal((await importMap({ robot_id: 'fresh_01', map_id: ROBOT_MAP })).status, 409)
})

test('import with a bad map_id is 400', async () => {
  assert.equal((await importMap({ robot_id: 'go2_01', map_id: '../x' })).status, 400)
})

test("a robot's maps are listed", async () => {
  const r = await request(srv.url, 'GET', '/api/robots/go2_01/maps')
  assert.equal(r.status, 200)
  assert.equal(r.body[0].map_id, ROBOT_MAP)
})

test('robot files are served by name', async () => {
  const { body } = await importMap({ robot_id: 'go2_01', map_id: ROBOT_MAP })
  const png = await fetch(`${srv.url}/api/c2maps/${body.map_id}.png`)
  assert.equal(png.status, 200)
  assert.deepEqual(Buffer.from(await png.arrayBuffer()), ROBOT_PNG)
  const yaml = await fetch(`${srv.url}/api/c2maps/${body.map_id}.yaml`)
  assert.match(await yaml.text(), new RegExp(`map_id: ${body.map_id}`))
  assert.equal((await fetch(`${srv.url}/api/c2maps/..%2Fx.png`)).status, 400)
  assert.equal((await fetch(`${srv.url}/api/c2maps/00000000-0000-4000-8000-000000000000.png`)).status, 404)
})

test('a new map (stitch) is stored with a new id', async () => {
  const form = new FormData()
  form.append('png', new Blob([ROBOT_PNG], { type: 'image/png' }), 'x.png')
  form.append('name', 'stitched_1')
  form.append('meta', JSON.stringify({ resolution: 0.05, origin: [0, 0, 0] }))
  const res = await fetch(`${srv.url}/api/maps2d`, { method: 'POST', body: form })
  assert.equal(res.status, 201)
  const body = await res.json()
  assert.match(body.map_id, UUID_RE)
  assert.equal(body.name, 'stitched_1')
  assert.ok(statSync(join(mapsDir, `${body.map_id}.yaml`)).size > 0)
})

test('a new map with a bad name is refused', async () => {
  const form = new FormData()
  form.append('png', new Blob([ROBOT_PNG], { type: 'image/png' }), 'x.png')
  form.append('name', 'bad name')
  form.append('meta', JSON.stringify({ resolution: 0.05, origin: [0, 0, 0] }))
  assert.equal((await fetch(`${srv.url}/api/maps2d`, { method: 'POST', body: form })).status, 400)
})

test('fleet proxy strips the prefix', async () => {
  const r = await request(srv.url, 'GET', '/api/fleet/robots')
  assert.equal(r.status, 200)
  assert.deepEqual(r.body, [])
})

// -- delete, upload, overwrite, rename ------------------------------------------

const YAML = (name = 'up_map') => [
  'image: whatever.png', 'mode: trinary', 'resolution: 0.05', 'origin: [-1.5, -2.25, 0]', 'negate: 0',
  'occupied_thresh: 0.65', 'free_thresh: 0.15', `name: '${name}'`,
].join('\n') + '\n'

const graphsCol = () => c2.db.collection('graphs')

async function stitched(name = 'm1') {
  const form = new FormData()
  form.append('png', new Blob([ROBOT_PNG], { type: 'image/png' }), 'x.png')
  form.append('name', name)
  form.append('meta', JSON.stringify({ resolution: 0.05, origin: [0, 0, 0] }))
  return (await (await fetch(`${srv.url}/api/maps2d`, { method: 'POST', body: form })).json()).map_id
}

function uploadForm(png, yaml, name) {
  const form = new FormData()
  if (png) form.append('png', new Blob([png], { type: 'image/png' }), 'm.png')
  if (yaml) form.append('yaml', new Blob([yaml], { type: 'text/yaml' }), 'm.yaml')
  if (name) form.append('name', name)
  return fetch(`${srv.url}/api/maps2d/upload`, { method: 'POST', body: form })
}

test('delete refused while a graph uses the map', async () => {
  const id = await stitched()
  await graphsCol().deleteMany({})
  await graphsCol().insertOne({ _id: 'g_x', name: 'site_x', maps: [id], pins: [], deletedAt: null })
  try {
    const res = await request(srv.url, 'DELETE', `/api/maps2d/${id}`)
    assert.equal(res.status, 409)
    assert.deepEqual(res.body.used_by, ['site_x'])
    assert.ok(statSync(join(mapsDir, `${id}.png`)))
    const listed = (await request(srv.url, 'GET', '/api/maps2d')).body
    assert.deepEqual(listed[0].used_by, ['site_x'])
  } finally {
    await graphsCol().deleteMany({})
  }
})

test('delete removes png and yaml', async () => {
  const id = await stitched()
  assert.equal((await request(srv.url, 'DELETE', `/api/maps2d/${id}`)).status, 204)
  assert.deepEqual(readdirSync(mapsDir), [])
  assert.equal((await request(srv.url, 'DELETE', `/api/maps2d/${id}`)).status, 404)
})

test('upload makes a new map from png + yaml', async () => {
  const res = await uploadForm(ROBOT_PNG, YAML('lab_2'))
  assert.equal(res.status, 201)
  const body = await res.json()
  assert.match(body.map_id, UUID_RE)
  assert.equal(body.name, 'lab_2')
  const meta = (await request(srv.url, 'GET', `/api/maps2d/${body.map_id}/meta`)).body
  assert.equal(meta.resolution, 0.05)
  assert.deepEqual(meta.origin, [-1.5, -2.25, 0])
  const named = await (await uploadForm(ROBOT_PNG, YAML('lab_2'), 'renamed_1')).json()
  assert.equal(named.name, 'renamed_1')
})

test('upload rejects a non-png or a yaml without resolution', async () => {
  assert.equal((await uploadForm(Buffer.from('not a png at all, really'), YAML())).status, 400)
  assert.equal((await uploadForm(ROBOT_PNG, 'origin: [0, 0, 0]\n')).status, 400)
  assert.equal((await uploadForm(ROBOT_PNG, null)).status, 400)
  assert.deepEqual(readdirSync(mapsDir), [])
})

test('overwrite keeps the map_id and changes the png', async () => {
  const id = await stitched('keep_me')
  const png = Buffer.concat([ROBOT_PNG, Buffer.from([1, 2, 3])])
  const form = new FormData()
  form.append('png', new Blob([png], { type: 'image/png' }), 'x.png')
  form.append('meta', JSON.stringify({ resolution: 0.1, origin: [1, 2, 0] }))
  const res = await fetch(`${srv.url}/api/maps2d/${id}/image`, { method: 'PUT', body: form })
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { map_id: id, name: 'keep_me' })
  assert.deepEqual(readFileSync(join(mapsDir, `${id}.png`)), png)
  const meta = (await request(srv.url, 'GET', `/api/maps2d/${id}/meta`)).body
  assert.equal(meta.resolution, 0.1)
  const missing = await fetch(`${srv.url}/api/maps2d/00000000-0000-4000-8000-000000000000/image`, { method: 'PUT', body: form })
  assert.equal(missing.status, 404)
})

test('rename rewrites the yaml name', async () => {
  const id = await stitched('old_name')
  const before = readFileSync(join(mapsDir, `${id}.yaml`), 'utf8')
  const res = await request(srv.url, 'PATCH', `/api/maps2d/${id}`, { name: 'new_name' })
  assert.equal(res.status, 200)
  assert.equal((await request(srv.url, 'GET', `/api/maps2d/${id}/meta`)).body.name, 'new_name')
  const after = readFileSync(join(mapsDir, `${id}.yaml`), 'utf8')
  assert.equal(after.replace("name: 'new_name'", "name: 'old_name'"), before)
  assert.equal((await request(srv.url, 'PATCH', `/api/maps2d/${id}`, { name: 'bad name' })).status, 400)
})
