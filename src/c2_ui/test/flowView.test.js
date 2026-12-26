import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAX_ZOOM, fitFlow, placeBeside, popupAt, reveal, showPopup, startView, zoomAt } from '../src/lib/flowView.js'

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

const rect = { left: 130, right: 430, top: 900, bottom: 1000 }
const pop = { width: 350, height: 260 }

test('the popup sits beside its block, or below where the canvas is too narrow', () => {
  const v = { scale: 1, x: 0, y: -700 }
  const side = popupAt(v, rect, size, pop)
  assert.ok(side.side && side.left > rect.right && !side.out)
  const below = popupAt(v, rect, { width: 600, height: 600 }, pop)
  assert.ok(!below.side && below.top > rect.bottom + v.y)
  near(below.left + pop.width / 2, (rect.left + rect.right) / 2)
})

test('a popup scrolled away is out, and showing it brings it and its block in view', () => {
  for (const s of [size, { width: 600, height: 600 }]) {
    const v = { scale: 1, x: 0, y: 0 }
    assert.ok(popupAt(v, rect, s, pop).out)
    const next = showPopup(v, rect, s, pop)
    const at = popupAt(next, rect, s, pop)
    assert.ok(!at.out && at.left >= 0 && at.left + pop.width <= s.width && at.top + pop.height <= s.height)
    assert.ok(rect.top + next.y >= 0 && rect.left + next.x >= 0)
  }
})

test('pictures open beside a card without moving the view, else over or under it, never out of the canvas', () => {
  const card = { left: 0, right: 300, top: 0, bottom: 100 }
  const at = (x, y, width, height, avoid) => placeBeside({ scale: 1, x, y }, card, { width, height: 600 }, height, avoid)
  assert.equal(at(100, 200, 900, 300).side, 'right')
  assert.equal(at(500, 200, 1000, 300).side, 'left')
  assert.equal(at(400, 200, 1200, 300, true).side, 'left')
  assert.equal(at(50, 20, 400, 300).side, 'below')
  assert.equal(at(50, 450, 400, 300).side, 'above')
  for (const [x, y, w, tall] of [[100, 480, 900, 300], [100, 0, 900, 900], [50, 20, 400, 900], [50, 450, 400, 900]]) {
    const p = at(x, y, w, tall)
    assert.ok(p.left >= 0 && p.left + p.width <= w && p.top >= 0 && p.top + Math.min(tall, p.maxHeight) <= 600, JSON.stringify(p))
  }
  assert.ok(at(100, -500, 900, 300).out)
})
