import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fitView, resizeView, screenToPixel } from '../src/lib/c2Coords.js'

const info = { width: 400, height: 300 }
const tile = { width: 320, height: 240 }
const full = { width: 1200, height: 800 }
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`)

test('a fitted tile map stays fitted in a bigger box', () => {
  const v = resizeView(fitView(info, tile), tile, full, info)
  near(v.scale, fitView(info, full).scale)
})

test('zoom relative to the fit and the middle spot survive a round trip', () => {
  for (const rot of [0, 0.7]) {
    const zoomed = { ...fitView(info, tile, 0.94, rot), scale: fitView(info, tile, 0.94, rot).scale * 2.5 }
    const mid = screenToPixel(tile.width / 2, tile.height / 2, zoomed)
    const big = resizeView(zoomed, tile, full, info)
    near(big.scale / fitView(info, full, 0.94, rot).scale, 2.5)
    const bigMid = screenToPixel(full.width / 2, full.height / 2, big)
    near(bigMid.x, mid.x)
    near(bigMid.y, mid.y)
    const back = resizeView(big, full, tile, info)
    near(back.scale, zoomed.scale)
    near(back.x, zoomed.x)
    near(back.y, zoomed.y)
  }
})
