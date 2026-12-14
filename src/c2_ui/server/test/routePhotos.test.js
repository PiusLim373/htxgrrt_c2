import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createApp } from '../c2_backend.js'
import { MONGO_URL, TEST_DB, fakeServer, listen, request, tempDir } from './helpers.js'

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
let fleet, c2, srv, photosDir

before(async () => {
  fleet = await fakeServer(() => {})
  photosDir = tempDir()
  mkdirSync(join(photosDir, 'g1'))
  writeFileSync(join(photosDir, 'g1', 'p2_front.jpg'), JPEG)
  writeFileSync(join(photosDir, 'g1', 'index.json'),
    JSON.stringify({ p2: { takenAt: '2026-12-09T00:00:00.000Z', snapshots: ['p2_front.jpg'] } }))
  writeFileSync(join(photosDir, 'secret.txt'), 'no')
  c2 = await createApp({ mongoUrl: MONGO_URL, db: `${TEST_DB}_photos`, mapsDir: tempDir(), photosDir, fleetUrl: fleet.url })
  srv = await listen(c2.app)
})
after(async () => { await srv.close(); await c2.close(); await fleet.close() })

test('lists index', async () => {
  const r = await request(srv.url, 'GET', '/api/route-photos/g1')
  assert.equal(r.status, 200)
  assert.deepEqual(r.body, { p2: { takenAt: '2026-12-09T00:00:00.000Z', snapshots: ['p2_front.jpg'] } })
})

test('serves a file', async () => {
  const res = await fetch(`${srv.url}/api/route-photos/g1/file/p2_front.jpg`)
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type'), /image\/jpeg/)
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), JPEG)
  assert.equal((await fetch(`${srv.url}/api/route-photos/g1/file/p9_front.jpg`)).status, 404)
})

test('refuses ../ names', async () => {
  for (const path of [
    '/api/route-photos/g1/file/..%2Fsecret.txt',
    '/api/route-photos/..%2Fg1/file/p2_front.jpg',
    '/api/route-photos/g1/file/index.json',
    '/api/route-photos/..',
  ]) {
    const r = await request(srv.url, 'GET', path)
    assert.ok(r.status === 400 || r.status === 404, `${path} -> ${r.status}`)
    assert.notEqual(r.text, 'no')
  }
})

test('empty graph gives {}', async () => {
  const r = await request(srv.url, 'GET', '/api/route-photos/g_none')
  assert.equal(r.status, 200)
  assert.deepEqual(r.body, {})
})
