import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bundle, byDay, daysOf, isoDay, layout, shift, titleOf, whenText } from '../src/lib/calendar.js'

const day = new Date(2026, 11, 24)   // a Thursday
const at = (h, m = 0) => new Date(2026, 11, 24, h, m).getTime() / 1000

test('days of each view, weeks from Monday', () => {
  assert.deepEqual(daysOf('day', day).map(isoDay), ['2026-12-24'])
  const week = daysOf('week', day).map(isoDay)
  assert.deepEqual([week[0], week[6]], ['2026-12-21', '2026-12-27'])
  const month = daysOf('month', day).map(isoDay)
  assert.deepEqual([month[0], month.at(-1), month.length], ['2026-11-30', '2027-01-03', 35])
  assert.equal(daysOf('month', new Date(2027, 1, 10)).length, 28)
  assert.equal(isoDay(shift('month', new Date(2026, 0, 31), 1)), '2026-02-01')
  assert.equal(titleOf('week', day), '21 Dec to 27 Dec 2026')
})

test('overlapping entries share the width', () => {
  const out = layout([{ at: at(9) }, { at: at(9, 10) }, { at: at(11) }, { at: at(23, 59) }])
  assert.deepEqual(out.map((o) => [o.col, o.cols]), [[0, 2], [1, 2], [0, 1], [0, 1]])
})

test('a schedule that starts often becomes one entry an hour', () => {
  const starts = Array.from({ length: 12 }, (_, i) => ({ key: `s${i}`, schedule_id: 's', at: at(9, i * 5) }))
  starts[3].skipped = true
  const out = bundle(starts)
  assert.deepEqual(out.map((e) => e.count ?? 1), [11, 1])
  assert.equal(bundle(starts.slice(0, 2)).length, 2)
  assert.equal(bundle(starts.slice(0, 2), 'day')[0].count, 2)
  assert.equal(byDay(starts).get('2026-12-24').length, 12)
})

test('says when it repeats', () => {
  const w = { repeat: 'weekly', days: [0, 2, 4], from: '2026-12-24', until: null, time: '09:00', every_min: null }
  assert.equal(whenText(w), 'Every Mon, Wed and Fri at 09:00')
  assert.equal(whenText({ ...w, repeat: 'daily', every_min: 30, to_time: '17:00' }), 'Every day, every 30 min from 09:00 to 17:00')
  assert.equal(whenText({ ...w, repeat: 'monthly', days: [1], until: '2026-12-31' }), 'Day 1 of the month at 09:00, until 31 Dec 2026')
  assert.equal(whenText({ ...w, repeat: 'once' }), '24 Dec 2026 at 09:00')
})
