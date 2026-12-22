import { test } from 'node:test'
import assert from 'node:assert/strict'
import { displayName } from '../src/lib/c2Pins.js'

const home = (id, order, label = '') => ({ id, type: 'home', order, label, x: 0, y: 0 })

test('a lone Home is just "Home"', () => {
  const pins = [home('h1', 0)]
  assert.equal(displayName(pins[0], pins), 'Home')
})

test('several Homes are numbered in route order', () => {
  const pins = [home('h2', 3), home('h1', 1)]
  assert.deepEqual(pins.map((p) => displayName(p, pins)), ['Home 2', 'Home 1'])
})

test('a Home keeps the name it was given', () => {
  const pins = [home('h1', 0, 'Charger A'), home('h2', 1)]
  assert.deepEqual(pins.map((p) => displayName(p, pins)), ['Charger A', 'Home 2'])
})

test('Chargers are numbered like POIs', () => {
  const ch = (id, order) => ({ id, type: 'charger', order, label: '', x: 0, y: 0 })
  const pins = [ch('c1', 0), ch('c2', 1)]
  assert.deepEqual(pins.map((p) => displayName(p, pins)), ['Charger 1', 'Charger 2'])
})
