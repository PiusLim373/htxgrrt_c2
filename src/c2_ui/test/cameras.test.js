import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ALL, alarmsOf, choose, clear, close, dropSpots, enlarge, feedsOf, isOpen, load, nearestSpot, open, place, raise, saved, show, toggle } from '../src/lib/cameras.js'

const start = (over = {}) => ({ ...load(null), ...over })
const pins = (s) => s.pins.join(' ')

test('the camera button opens and closes a robot, and the panel with it', () => {
  let s = toggle(start(), 'a')
  assert.ok(isOpen(s, 'a') && s.shown)
  s = toggle(s, 'b')
  assert.equal(pins(s), 'a b')
  s = toggle(s, 'a')
  assert.equal(pins(s), 'b')
})

test('with the panel hidden, the button shows it again instead of closing', () => {
  let s = show(toggle(start(), 'a'), false)
  assert.ok(!isOpen(s, 'a'))
  s = toggle(s, 'a')
  assert.ok(isOpen(s, 'a'))
})

test('a tile is put before another one, or last', () => {
  const s = start({ pins: ['a', 'b', 'c'] })
  assert.equal(pins(place(s, 'c', 'a')), 'c a b')
  assert.equal(pins(place(s, 'a', 'c')), 'b a c')
  assert.equal(pins(place(s, 'a', null)), 'b c a')
  assert.equal(place(s, 'a', 'b'), s)      // already there
  assert.equal(place(s, 'c', null), s)
  assert.equal(place(s, 'x', 'a'), s)
})

const rect = (left, top) => ({ left, top, width: 100, height: 60 })
test('where a dragged tile can go: between the rows of one column', () => {
  const spots = dropSpots([rect(20, 20), rect(20, 100)], 20)
  assert.deepEqual(spots, [
    { index: 0, across: true, left: 20, top: 0, width: 100, height: 20 },
    { index: 1, across: true, left: 20, top: 80, width: 100, height: 20 },
    { index: 2, across: true, left: 20, top: 160, width: 100, height: 20 },
  ])
  assert.equal(nearestSpot(spots, { x: 50, y: 85 }).index, 1)
  assert.equal(nearestSpot(spots, { x: 50, y: 300 }).index, 2)
})

test('and beside the tiles of several columns', () => {
  // two in the first row, one in the second
  const spots = dropSpots([rect(20, 20), rect(140, 20), rect(20, 100)], 20)
  assert.deepEqual(spots.map((s) => [s.index, s.across, s.left, s.top]), [
    [0, false, 0, 20], [1, false, 120, 20], [2, false, 240, 20], [2, false, 0, 100], [3, false, 120, 100],
  ])
})

test('one camera, or all with one large', () => {
  const cams = ['front', 'rear', 'thermal']
  let s = start({ pins: ['a'] })
  assert.deepEqual(feedsOf(s, 'a', cams), { large: 'front', small: [], all: false })
  s = choose(s, 'a', 'rear')
  assert.deepEqual(feedsOf(s, 'a', cams), { large: 'rear', small: [], all: false })
  s = choose(s, 'a', ALL)
  assert.deepEqual(feedsOf(s, 'a', cams), { large: 'rear', small: ['front', 'thermal'], all: true })
  s = enlargeSmall(s)
  assert.deepEqual(feedsOf(s, 'a', cams), { large: 'thermal', small: ['front', 'rear'], all: true })
  assert.deepEqual(feedsOf(s, 'a', ['front']), { large: 'front', small: [], all: false })   // it lost some
  assert.deepEqual(feedsOf(s, 'a', []), { large: null, small: [], all: false })
})
const enlargeSmall = (s) => choose(s, 'a', 'thermal', true)

test('an anomaly opens its robot on top, and closes it again', () => {
  let s = raise(start({ pins: ['a', 'b'] }), 'c')
  assert.equal(pins(s), 'c a b')
  s = clear(s, 'c', 0)
  assert.equal(pins(s), 'a b')
})

test('a robot the user had open goes back to its place', () => {
  let s = raise(start({ pins: ['a', 'b', 'c'] }), 'c')
  assert.equal(pins(s), 'c a b')
  s = raise(s, 'b')
  assert.equal(pins(s), 'b c a')
  s = clear(s, 'c', 1)
  assert.equal(pins(s), 'b c a')      // one is still on
  assert.equal(pins(clear(s, 'b', 0)), 'a b c')
})

test('an order the user made meanwhile stays', () => {
  let s = raise(start({ pins: ['a', 'b', 'c'] }), 'c')
  s = place(s, 'b', 'a')
  assert.equal(pins(clear(s, 'c', 0)), 'c b a')
})

test('one opened by an anomaly stays once the user used it', () => {
  for (const use of [(s) => choose(s, 'a', 'rear'), (s) => enlarge(s, 'a'), (s) => place(s, 'a', null)]) {
    assert.ok(clear(use(raise(start({ pins: ['b'] }), 'a')), 'a', 0).pins.includes('a'))
  }
})

test('a hidden panel comes up for an anomaly and hides again', () => {
  const hidden = start({ pins: ['a'], shown: false })
  let s = raise(hidden, 'b')
  assert.ok(s.shown)
  assert.ok(!clear(s, 'b', 0).shown)
  s = toggle(raise(hidden, 'b'), 'c')   // the user works with it now
  assert.ok(clear(s, 'b', 0).shown)
})

test('closed during an anomaly stays closed, until the next one', () => {
  let s = close(raise(start(), 'a'), 'a')
  assert.equal(pins(s), '')
  s = clear(s, 'a', 0)
  assert.equal(pins(raise(s, 'a')), 'a')
})

test('closing or hiding ends the enlarged view', () => {
  const s = enlarge(start({ pins: ['a'] }), 'a')
  assert.equal(s.focus, 'a')
  assert.equal(close(s, 'a').focus, null)
  assert.equal(show(s, false).focus, null)
  assert.equal(enlarge(s, null).focus, null)
})

test('kept for the next visit: what the user set, not what an anomaly opened', () => {
  let s = choose(start({ pins: ['a', 'b'], width: 500 }), 'a', ALL)
  s = enlarge(raise(s, 'c'), 'a')
  const back = load(saved(s))
  assert.equal(pins(back), 'a b')
  assert.equal(back.width, 500)
  assert.equal(back.focus, null)
  assert.ok(feedsOf(back, 'a', ['x', 'y']).all)
  for (const bad of ['{', 'null', '[]', '{"pins":3,"width":"x","cam":null,"all":7}']) {
    assert.deepEqual(load(bad), load(null))
  }
})

// -- anomalies ---------------------------------------------------------------

const mission = (over) => ({ mission_id: 'm1', robot_id: 'a', need: null, anomaly: null, ...over })
const hit = (n, kind = 'intrusion') => ({ n, kind })
const need = { kind: 'anomaly', at: 1 }

test('one that waits for an operator lasts until resolved', () => {
  let r = alarmsOf(new Map(), [mission()], 0)
  assert.deepEqual(r.active, {})
  r = alarmsOf(r.seen, [mission({ anomaly: hit(1), need })], 1000)
  assert.deepEqual(r.active, { a: { key: 'm1|1', kind: 'intrusion', missionId: 'm1' } })
  r = alarmsOf(r.seen, [mission({ anomaly: hit(1), need })], 900000)
  assert.ok(r.active.a)
  r = alarmsOf(r.seen, [mission({ anomaly: hit(1) })], 900001)
  assert.deepEqual(r.active, {})
})

test('a reported one lasts a minute, and again for the next', () => {
  let r = alarmsOf(new Map(), [mission()], 0)
  r = alarmsOf(r.seen, [mission({ anomaly: hit(1) })], 1000)
  assert.equal(r.active.a.key, 'm1|1')
  r = alarmsOf(r.seen, [mission({ anomaly: hit(2, 'fire') })], 40000)
  assert.equal(r.active.a.key, 'm1|2')
  assert.equal(r.active.a.kind, 'fire')
  assert.ok(alarmsOf(r.seen, [mission({ anomaly: hit(2) })], 99000).active.a)
  assert.deepEqual(alarmsOf(r.seen, [mission({ anomaly: hit(2) })], 100001).active, {})
})

test('when the page opens: one still waiting shows, an old reported one does not', () => {
  assert.deepEqual(alarmsOf(new Map(), [mission({ anomaly: hit(3) })], 0).active, {})
  assert.ok(alarmsOf(new Map(), [mission({ anomaly: hit(3), need })], 0).active.a)
})

test('a failed skill that waits is no anomaly', () => {
  assert.deepEqual(alarmsOf(new Map(), [mission({ anomaly: hit(1), need: { kind: 'failed', at: 2 } })], 0).active, {})
})

test('the assistant opens a robot, with one camera or all, and never closes it', () => {
  let s = open(start({ shown: false }), 'a')
  assert.ok(isOpen(s, 'a'))
  s = open(open(s, 'a', ALL), 'a')
  assert.equal(pins(s), 'a')
  assert.equal(feedsOf(s, 'a', ['front', 'rear']).all, true)
  s = open(s, 'a', 'rear')
  assert.deepEqual([feedsOf(s, 'a', ['front', 'rear']).large, feedsOf(s, 'a', ['front', 'rear']).all], ['rear', false])
})
