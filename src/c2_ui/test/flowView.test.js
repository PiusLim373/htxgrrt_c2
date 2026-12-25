import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAX_ZOOM, fitFlow, reveal, startView, zoomAt } from '../src/lib/flowView.js'

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`)
const size = { width: 800, height: 600 }

test('the point under the cursor stays put when zooming', () => {
  const v = { scale: 0.8, x: 30, y: -50 }
  const p = { x: 200, y: 120 }
  const z = zoomAt(v, p, 1.4)
  near((p.x - z.x) / z.scale, (p.x - v.x) / v.scale)
  near((p.y - z.y) / z.scale, (p.y - v.y) / v.scale)
  assert.equal(zoomAt(v, p, 1000).scale, MAX_ZOOM)
})

test('fit shows the whole flow and never enlarges it', () => {
  const tall = { width: 560, height: 3000 }
  const v = fitFlow(tall, size)
  assert.ok(v.y >= 0 && v.y + tall.height * v.scale <= size.height)
  near(v.x * 2 + tall.width * v.scale, size.width)
  assert.equal(fitFlow({ width: 100, height: 100 }, size).scale, 1)
})

test('the start view is full size, centred, from the top; narrower when it must be', () => {
  const v = startView({ width: 560, height: 3000 }, size)
  assert.equal(v.scale, 1)
  near(v.x, 120)
  assert.ok(v.y > 0)
  assert.ok(startView({ width: 560, height: 3000 }, { width: 400, height: 600 }).scale < 1)
})

test('reveal moves only when needed', () => {
  const v = { scale: 1, x: 0, y: 0 }
  assert.equal(reveal(v, { left: 100, top: 100, right: 300, bottom: 200 }, size), v)
  const below = reveal(v, { left: 100, top: 900, right: 300, bottom: 1000 }, size)
  assert.ok(1000 + below.y <= size.height && below.x === 0)
  const above = reveal(v, { left: 100, top: -300, right: 300, bottom: -200 }, size)
  assert.ok(-300 + above.y >= 0)
})
