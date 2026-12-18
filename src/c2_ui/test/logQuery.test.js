import assert from 'node:assert/strict'
import { test } from 'node:test'
import { logQuery, presetRange, mergeNewer } from '../src/lib/logQuery.js'

test('filters become the /logs query, empty ones left out', () => {
  const q = logQuery({
    robots: ['go2_01', 'b2_01'], severities: ['error'], kinds: [], text: '  battery ',
    since: new Date('2026-12-18T00:00:00Z'), until: null,
  }, { limit: 100 })
  const p = new URLSearchParams(q)
  assert.deepEqual(p.getAll('robot'), ['go2_01', 'b2_01'])
  assert.deepEqual(p.getAll('severity'), ['error'])
  assert.equal(p.get('kind'), null)
  assert.equal(p.get('q'), 'battery')
  assert.equal(p.get('since'), String(Date.parse('2026-12-18T00:00:00Z') / 1000))
  assert.equal(p.get('until'), null)
  assert.equal(p.get('limit'), '100')
})

test('every severity picked means no severity filter', () => {
  const p = new URLSearchParams(logQuery({ severities: ['info', 'warning', 'error'] }))
  assert.equal(p.get('severity'), null)
})

test('paging cursors pass through', () => {
  const p = new URLSearchParams(logQuery({}, { before: '1.5|abc' }))
  assert.equal(p.get('before'), '1.5|abc')
})

test('presets end now and reach back', () => {
  const now = new Date('2026-12-18T10:30:00')
  assert.equal(presetRange('1h', now).since.getTime(), now.getTime() - 3600e3)
  assert.equal(presetRange('today', now).since.getHours(), 0)
  assert.equal(presetRange('7d', now).since.getTime(), now.getTime() - 7 * 86400e3)
  assert.equal(presetRange('1h', now).until, null)
})

test('newer entries go on top, none twice, list capped', () => {
  const old = [{ id: 'b' }, { id: 'a' }]
  assert.deepEqual(mergeNewer(old, [{ id: 'c' }, { id: 'b' }]).map((e) => e.id), ['c', 'b', 'a'])
  assert.equal(mergeNewer(old, [{ id: 'c' }], 2).length, 2)
})
