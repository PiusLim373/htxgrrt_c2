import assert from 'node:assert/strict'
import test from 'node:test'
import { partnerOf } from '../src/lib/c2Graph.js'
import { stopsToWaypoints } from '../src/lib/c2Pins.js'
import {
  applyMatch, autoPartner, isFollower, linkPair, matchedMaps, mergeAlignments, movePin, movedCount, pairGap, pairProblem,
  placeFollowers, setMatch, turnMap, turnPin, undecidedPairs, unlinkPair,
} from '../src/lib/c2PairMatch.js'

const A = 'map-a'
const B = 'map-b'
const FRAME = { [`${A}|${B}`]: { turn: Math.PI / 2, tx: 3, ty: 4, score: 0.6 } }
const sw = (id, map, x, y, yaw, pair, over = {}) => ({
  id, type: 'map_switch', map, x, y, yaw, pair, headingSet: true, order: id === 'a' ? 0 : 1, label: '', ...over,
})
const pair = (over = {}) => [sw('a', A, 1, 0, 0.2, 'b', over), sw('b', B, 9, 9, 0, 'a', over)]
const get = (pins, id) => pins.find((p) => p.id === id)
const near = (got, want) => assert.ok(Math.abs(got - want) < 1e-9, `${got} != ${want}`)
const atMatch = (p) => { near(p.x, 3); near(p.y, 5); near(p.yaw, 0.2 + Math.PI / 2) }

test('ticking auto match makes the second switch follow the first', () => {
  for (const id of ['a', 'b']) {
    const next = setMatch(pair(), id, true, FRAME)
    assert.equal(get(next, 'a').match, 'lead')
    assert.equal(get(next, 'b').match, 'follow')
    atMatch(get(next, 'b'))
    assert.equal(isFollower(next, get(next, 'b')), true)
    assert.equal(isFollower(next, get(next, 'a')), false)
  }
})

test('moving or turning the first moves the second', () => {
  const on = setMatch(pair(), 'a', true, FRAME)
  const moved = placeFollowers(on.map((p) => (p.id === 'a' ? { ...p, x: 2, yaw: 1 } : p)), FRAME)
  near(get(moved, 'b').x, 3)
  near(get(moved, 'b').y, 6)
  near(get(moved, 'b').yaw, 1 + Math.PI / 2)
  assert.equal(placeFollowers(moved, FRAME), moved)
})

test('it works when the first switch is on the map the frame leads to', () => {
  const pins = [sw('a', B, 3, 5, 0.2 + Math.PI / 2, 'b'), sw('b', A, 0, 0, 0, 'a')]
  const b = get(setMatch(pins, 'a', true, FRAME), 'b')
  near(b.x, 1)
  near(b.y, 0)
  near(b.yaw, 0.2)
})

test('unticking leaves both where they are and free', () => {
  const off = setMatch(setMatch(pair(), 'a', true, FRAME), 'b', false, FRAME)
  assert.deepEqual(off.map((p) => p.match), ['off', 'off'])
  atMatch(get(off, 'b'))
  const moved = off.map((p) => (p.id === 'b' ? { ...p, x: 8 } : p))
  assert.equal(placeFollowers(moved, FRAME), moved)
})

test('auto match needs matched maps', () => {
  const pins = pair()
  assert.equal(setMatch(pins, 'a', true, {}), pins)
  assert.equal(pairGap(...pins, {}), null)
})

test('applying a wall match moves undecided pairs, not unticked ones', () => {
  const next = applyMatch(pair(), FRAME, [[A, B]])
  atMatch(get(next, 'b'))
  assert.equal(get(next, 'b').match, 'follow')
  const free = pair({ match: 'off' })
  assert.equal(applyMatch(free, FRAME, [[A, B]]), free)
  const other = pair()
  assert.equal(applyMatch(other, FRAME, [[A, 'map-c']]), other)
})

test('a pair off the wall match blocks a route until the user chooses', () => {
  const [a, b] = pair().map((p) => ({ ...p, name: p.id === 'a' ? 'Map switch 1' : 'Map switch 2' }))
  assert.match(pairProblem(a, b, FRAME), /^Map switch 1 and Map switch 2 are 7\.21 m off/)
  assert.match(pairProblem(b, a, FRAME), /7\.21 m off/)
  assert.equal(pairProblem(a, b, {}), null)
  assert.equal(pairProblem({ ...a, match: 'off' }, { ...b, match: 'off' }, FRAME), null)
  const on = setMatch(pair(), 'a', true, FRAME)
  assert.equal(pairProblem(get(on, 'a'), get(on, 'b'), FRAME), null)
  const turned = { ...get(on, 'b'), yaw: 0 }
  assert.match(pairProblem(get(on, 'a'), turned, FRAME), /turned 101° off/)
  assert.deepEqual(undecidedPairs(pair(), FRAME).map((u) => [u.a.id, u.b.id]), [['a', 'b']])
  assert.deepEqual(undecidedPairs(on, FRAME), [])
})

test('a new switch gets its partner on a matched map', () => {
  const a = sw('a', A, 1, 0, 0.2, null)
  assert.deepEqual(matchedMaps(A, [A, B, 'map-c'], FRAME), [B])
  const next = autoPartner([a], 'a', B, FRAME)
  const b = partnerOf(next, get(next, 'a'))
  atMatch(b)
  assert.equal(b.map, B)
  assert.equal(b.match, 'follow')
  assert.equal(get(next, 'a').match, 'lead')
})

test('the route carries the pins exactly as saved, both ways', () => {
  for (const [name, pins] of [['free', pair({ match: 'off' })], ['matched', setMatch(pair(), 'a', true, FRAME)]]) {
    for (const [s, n] of [[pins[0], pins[1]], [pins[1], pins[0]]]) {
      const [w] = stopsToWaypoints([s, n])
      assert.equal(w.new_map_id, n.map, name)
      assert.deepEqual([w.pose.position.x, w.pose.position.y], [s.x, s.y], name)
      assert.deepEqual([w.new_map_pose.position.x, w.new_map_pose.position.y], [n.x, n.y], name)
      near(2 * Math.atan2(w.new_map_pose.orientation.z, w.new_map_pose.orientation.w), n.yaw)
    }
  }
})

const loose = () => pair().map((p) => ({ ...p, pair: null }))

test('linking on matched maps turns auto match on, on others it does not', () => {
  const on = linkPair(loose(), 'b', 'a', {}, FRAME)
  assert.deepEqual([get(on, 'a').match, get(on, 'b').match], ['lead', 'follow'])
  atMatch(get(on, 'b'))
  const free = linkPair(loose(), 'a', 'b', { [B]: 90 }, {})
  assert.deepEqual([get(free, 'a').match, get(free, 'b').match], [undefined, undefined])
  assert.deepEqual([get(free, 'b').x, get(free, 'b').y], [9, 9])
  near(get(free, 'b').yaw, 0.2 + Math.PI / 2)
})

test('linking keeps the heading of the only switch that was turned', () => {
  const pins = loose().map((p) => (p.id === 'a' ? { ...p, yaw: 0, headingDefault: true } : { ...p, yaw: 1 }))
  const on = linkPair(pins, 'a', 'b', {}, FRAME)
  near(get(on, 'a').yaw, 1 - Math.PI / 2)
  near(get(on, 'b').yaw, 1)
})

test('linking to another partner lets the old one go, unticked', () => {
  const pins = [...pair({ match: 'off' }), sw('c', B, 5, 5, 0, null)]
  const next = linkPair(pins, 'a', 'c', {}, {})
  assert.equal(get(next, 'b').pair, null)
  for (const id of ['a', 'b', 'c']) assert.equal('match' in get(next, id), false)
})

test('unlinking drops auto match', () => {
  const next = unlinkPair(setMatch(pair(), 'a', true, FRAME), 'b')
  for (const p of next) { assert.equal(p.pair, null); assert.equal('match' in p, false) }
})

test('a following switch can not be moved or turned by hand', () => {
  const on = setMatch(pair(), 'a', true, FRAME)
  assert.equal(movePin(on, 'b', { x: 0, y: 0 }), on)
  assert.equal(turnPin(on, 'b', 0, {}, FRAME), on)
  assert.equal(get(movePin(on, 'a', { x: 7, y: 0 }), 'a').x, 7)
})

test('turning a switch turns its partner only while nobody chose', () => {
  near(get(turnPin(pair(), 'a', 1, { [B]: 90 }, {}), 'b').yaw, 1 + Math.PI / 2)
  near(get(turnPin(pair({ match: 'off' }), 'a', 1, { [B]: 90 }, {}), 'b').yaw, 0)
})

test('turning a map on screen changes no heading once its walls are matched or the pair is unticked', () => {
  near(get(turnMap(pair(), B, { [B]: 90 }, {}), 'b').yaw, 0.2 + Math.PI / 2)
  const undecided = pair()
  assert.equal(turnMap(undecided, B, { [B]: 90 }, FRAME), undecided)
  const free = pair({ match: 'off' })
  assert.equal(turnMap(free, B, { [B]: 90 }, {}), free)
})

test('a new match replaces the saved one whichever way round it was saved', () => {
  const f = { turn: 1, tx: 0, ty: 0, score: 0.5 }
  const saved = { ...FRAME, 'x|y': f }
  assert.deepEqual(mergeAlignments(saved, { [`${B}|${A}`]: f }), { 'x|y': f, [`${B}|${A}`]: f })
  assert.equal(mergeAlignments(saved, null), saved)
})

test('counts the pins a match would move', () => {
  const pins = pair()
  const next = applyMatch(pins, FRAME, [[A, B]])
  assert.equal(movedCount(pins, next), 1)
  assert.equal(movedCount(next, applyMatch(next, FRAME, [[A, B]])), 0)
})
