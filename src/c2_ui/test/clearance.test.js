import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clearanceFromFree } from '../src/lib/c2Graph.js'

const freeOf = (rows) => Uint8Array.from(rows.join('').split(''), (c) => (c === '.' ? 1 : 0))

test('clearanceFromFree counts cells to the nearest wall or edge', () => {
  const g = clearanceFromFree(freeOf(['.....', '.....', '.....']), 5, 3)
  assert.deepEqual([g.width, g.height], [5, 3])
  assert.deepEqual(Array.from(g.dist.slice(5, 10)), [1, 2, 2, 2, 1])
  assert.deepEqual(Array.from(g.dist.slice(0, 5)), [1, 1, 1, 1, 1])
})

test('clearanceFromFree keeps walls at zero', () => {
  const g = clearanceFromFree(freeOf(['...', '.#.', '...']), 3, 3)
  assert.equal(g.dist[4], 0)
  assert.equal(g.dist[1], 1)
})
