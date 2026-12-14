import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stopsReached } from '../src/lib/c2Steps.js'

const run = (state) => ({ state, stops: [{}, {}, {}] })

test('a completed run reached every stop, even on a page opened after it', () => {
  assert.equal(stopsReached(run('completed'), 0), 3)
})

test('other runs show what the page saw', () => {
  assert.equal(stopsReached(run('executing'), 1), 1)
  assert.equal(stopsReached(run('cancelled'), 2), 2)
  assert.equal(stopsReached(null, 2), 0)
})
