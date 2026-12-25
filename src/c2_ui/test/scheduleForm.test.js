import test from 'node:test'
import assert from 'node:assert/strict'
import { cleanWhen, whenProblem } from '../src/lib/scheduleForm.js'

const now = new Date('2026-12-24T12:00')
const once = { repeat: 'once', days: [], from: '2026-12-25', until: null, time: '09:00', every_min: null, to_time: null }

test('a schedule needs a date, a time and days', () => {
  assert.equal(whenProblem(once, now), null)
  assert.match(whenProblem({ ...once, from: null }, now), /date/)
  assert.match(whenProblem({ ...once, time: '' }, now), /time/)
  assert.match(whenProblem({ ...once, repeat: 'weekly' }, now), /at least one day/)
})

test('a time that has passed is refused, a repeating one from the past is fine', () => {
  assert.match(whenProblem({ ...once, from: '2026-12-24' }, now), /passed/)
  assert.equal(whenProblem({ ...once, from: '2026-12-01', repeat: 'daily' }, now), null)
  assert.match(whenProblem({ ...once, from: '2026-12-01', until: '2026-12-20', repeat: 'daily' }, now), /passed/)
})

test('several times a day', () => {
  const many = { ...once, every_min: 30, to_time: '17:00' }
  assert.equal(whenProblem(many, now), null)
  assert.match(whenProblem({ ...many, every_min: 2 }, now), /5 to 1440/)
  assert.match(whenProblem({ ...many, every_min: true }, now), /5 to 1440/)
  assert.match(whenProblem({ ...many, to_time: '08:00' }, now), /after the start/)
})

test('only what the repeat uses is sent', () => {
  assert.deepEqual(cleanWhen({ ...once, days: [3], until: '2027-01-01', to_time: '10:00' }), once)
  assert.deepEqual(cleanWhen({ ...once, repeat: 'weekly', days: [4, 0] }).days, [0, 4])
})
