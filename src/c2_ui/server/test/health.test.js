import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createApp } from '../c2_backend.js'
import { MONGO_URL, TEST_DB, fakeServer, listen, request, tempDir } from './helpers.js'

async function start(fleetUrl) {
  const c2 = await createApp({ mongoUrl: MONGO_URL, db: TEST_DB, mapsDir: tempDir(), fleetUrl })
  const srv = await listen(c2.app)
  return { ...srv, stop: async () => { await srv.close(); await c2.close() } }
}

test('health is ok when mongo and the fleet answer', async () => {
  const fleet = await fakeServer((app) => app.get('/health', (_q, r) => r.json({ ok: true })))
  const c2 = await start(fleet.url)
  try {
    const res = await request(c2.url, 'GET', '/api/health')
    assert.equal(res.status, 200)
    assert.deepEqual(res.body, { ok: true, mongo: true, fleet: true })
  } finally {
    await c2.stop(); await fleet.close()
  }
})

test('health is 503 when the fleet is down', async () => {
  const c2 = await start('http://127.0.0.1:1')
  try {
    const res = await request(c2.url, 'GET', '/api/health')
    assert.equal(res.status, 503)
    assert.deepEqual(res.body, { ok: false, mongo: true, fleet: false })
  } finally {
    await c2.stop()
  }
})
