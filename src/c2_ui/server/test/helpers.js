// Shared test helpers: a server on a free port, JSON requests, a throwaway maps dir.
import express from 'express'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const MONGO_URL = process.env.TEST_MONGO_URL || 'mongodb://127.0.0.1:27017'
export const TEST_DB = 'c2_test'

export function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({ server, url: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(r)) })
    })
  })
}

// A stand-in for c2_fleet or a robot's goaway_ui: routes = (app) => { app.get(...) }
export function fakeServer(routes) {
  const app = express()
  app.use(express.json())
  routes(app)
  return listen(app)
}

export function tempDir() {
  return mkdtempSync(join(tmpdir(), 'c2_ui_test_'))
}

export async function request(base, method, path, body) {
  const init = { method, headers: {} }
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json'
    init.body = JSON.stringify(body)
  }
  const res = await fetch(base + path, init)
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* not json */ }
  return { status: res.status, body: json, text }
}
