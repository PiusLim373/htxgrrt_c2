import assert from 'node:assert/strict'
import { test } from 'node:test'
import { newestFirst } from '../src/lib/dates.js'

test('maps list newest first, undated last, same time by name', () => {
  const maps = [
    { name: 'old', created_at: '2026-12-08T10:39:38Z' },
    { name: 'none' },
    { name: 'b', created_at: '2026-12-11T06:39:15Z' },
    { name: 'a', created_at: '2026-12-11T06:39:15Z' },
    { name: 'offset', created_at: '2026-12-11T15:00:00+08:00' },
  ]
  assert.deepEqual(newestFirst(maps).map((m) => m.name), ['offset', 'a', 'b', 'old', 'none'])
  assert.equal(maps[0].name, 'old')
})
