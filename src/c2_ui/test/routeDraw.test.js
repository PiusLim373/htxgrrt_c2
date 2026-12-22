import assert from 'node:assert/strict'
import { test } from 'node:test'
import { drawRoute } from '../src/lib/c2GraphDraw.js'
import { drawHeld } from '../src/lib/c2Traffic.js'

// A 2D context that records each stroke with the style it was drawn in
function recorder() {
  const strokes = []
  let dash = []
  const ctx = {
    strokeStyle: '', lineWidth: 1, globalAlpha: 1, lineCap: '', lineJoin: '',
    save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, arc() {},
    setLineDash(d) { dash = d },
    stroke() { strokes.push({ color: ctx.strokeStyle, width: ctx.lineWidth, alpha: ctx.globalAlpha, dash: [...dash] }) },
  }
  return { ctx, strokes }
}
const id = (x, y) => ({ x, y })
const pins = new Map([['a', { id: 'a', x: 0, y: 0 }], ['b', { id: 'b', x: 1, y: 0 }], ['c', { id: 'c', x: 2, y: 0 }]])
const held = { links: [{ a: 'a', b: 'b', mine: true }, { a: 'b', b: 'c', mine: false }], pins: [{ id: 'a', mine: true }, { id: 'c', mine: false }] }

test('booked bands are solid and wide, drawn one side at a time', () => {
  const { ctx, strokes } = recorder()
  drawHeld(ctx, id, held, pins, (p) => p, '#FBBF24', false)
  assert.equal(strokes.length, 2)
  assert.ok(strokes.every((s) => s.color === '#FBBF24' && s.alpha === 1))
  assert.equal(strokes[0].width, 26)
})

test('the route: graph legs as dark-green dashes, driven legs solid grey', () => {
  const { ctx, strokes } = recorder()
  drawRoute(ctx, id, { robotLeg: [id(0, 0), id(1, 0)], legs: [[id(1, 0), id(2, 0)], [id(2, 0), id(3, 0)]], doneFlags: [true, false] })
  const [done, ahead, first] = strokes
  assert.deepEqual(done.dash, [])
  assert.equal(done.width, 15)
  assert.equal(ahead.color, '#166534')
  assert.deepEqual(ahead.dash, [12, 26])
  assert.deepEqual(first, ahead)
})

test('a Go to path is drawn as thin purple dots', () => {
  const { ctx, strokes } = recorder()
  drawRoute(ctx, id, { robotLeg: null, legs: [[id(0, 0), id(1, 0)]], freeNav: true })
  assert.equal(strokes[0].color, '#7C3AED')
  assert.equal(strokes[0].width, 5)
  assert.deepEqual(strokes[0].dash, [2, 9])
})
