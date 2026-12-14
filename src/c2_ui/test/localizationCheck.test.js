import { test } from 'node:test'
import assert from 'node:assert/strict'
import { localizationCheck } from '../src/lib/c2Steps.js'

const label = (m) => ({ a: 'Room A', b: 'Room B' })[m] ?? m
const base = { robotMap: 'a', robotInGraph: true, locStatus: 'localized', running: false, label }

test('localized robot passes with no hint', () => {
  assert.deepEqual(localizationCheck(base), { ok: true, text: 'Localized on Room A', hint: false })
})

test('lost localization while idle asks for a relocalize', () => {
  const c = localizationCheck({ ...base, locStatus: 'pending' })
  assert.equal(c.ok, false)
  assert.equal(c.hint, true)
})

test('a map switch during a run is not the operator\'s job', () => {
  const c = localizationCheck({ ...base, robotMap: 'b', locStatus: 'pending', running: true })
  assert.deepEqual(c, { ok: 'busy', text: 'Switching map: localizing on Room B', hint: false })
})

test('no map and a map outside the graph', () => {
  assert.equal(localizationCheck({ ...base, robotMap: '' }).text, 'Not localized on any map')
  assert.equal(localizationCheck({ ...base, robotInGraph: false }).text, 'Localized on Room A, which is not in the active graph')
})

test('each localization state is said in plain words', () => {
  const text = (locStatus) => localizationCheck({ ...base, locStatus }).text
  assert.equal(text('localization_lost'), 'Lost its position on Room A')
  assert.equal(text('failed'), 'Could not localize on Room A')
  assert.equal(text('pending'), 'Still localizing on Room A')
  assert.equal(text('not_started'), 'Not localized on Room A yet')
  assert.equal(text(''), 'Localization unknown')
})
