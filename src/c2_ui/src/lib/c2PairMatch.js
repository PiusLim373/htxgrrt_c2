// Map Switch pairs on maps whose walls were matched (`alignments`). pin.match says who decides
// where the second switch goes:
//   'lead' / 'follow': auto match on; the second is placed from the first and can't be moved
//   'off':             both are the user's, sent as plotted
//   unset:             not chosen yet (maps not matched, or a graph from before this existed)
// What is saved is what is sent: c2_fleet never works a position out again, it only refuses a
// pair that pairProblem names (ported to c2_fleet pins.pair_problem).
import { applyFrame, mapTurner, partnerOf, savedFrame } from './c2Graph'
import { makePin, pairedYaw, routeOrder } from './c2Pins'

export const MATCH_TOL_M = 0.05
export const MATCH_TOL_RAD = 0.05

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a))

// Where `pin` is on map `to` by the wall match, or null when the two maps are not matched.
export function matchedSpot(pin, to, alignments) {
  const f = savedFrame(alignments, pin.map, to)
  return f && { ...applyFrame(f, pin), yaw: (pin.yaw ?? 0) + f.turn }
}

// How far apart the wall match puts a pair: { m, rad }, or null when not matched.
export function pairGap(a, b, alignments) {
  const s = matchedSpot(a, b.map, alignments)
  return s && { m: Math.hypot(s.x - b.x, s.y - b.y), rad: Math.abs(wrap(s.yaw - (b.yaw ?? 0))) }
}

const within = (g) => g.m <= MATCH_TOL_M && g.rad <= MATCH_TOL_RAD

const gapText = (g) => (g.m > MATCH_TOL_M
  ? `${g.m.toFixed(2)} m off` : `turned ${Math.round((g.rad * 180) / Math.PI)}° off`)

// The same as text, or null when the pair agrees with the match or the maps are not matched.
export function offText(a, b, alignments) {
  const g = pairGap(a, b, alignments)
  return g && !within(g) ? gapText(g) : null
}

// Why no route may cross this pair, or null. `a` and `b` carry their shown names.
export function pairProblem(a, b, alignments) {
  if (a.match === 'off' || b.match === 'off') return null
  const off = offText(a, b, alignments)
  if (!off) return null
  return `${a.name} and ${b.name} are ${off} the wall match of their maps. `
    + 'Choose Auto match on or off for them in the graph editor.'
}

// The pair of `id` as [first plotted, second], or null.
function ordered(pins, id) {
  const p = pins.find((q) => q.id === id)
  const o = partnerOf(pins, p)
  return o ? routeOrder([p, o]) : null
}

export const isFollower = (pins, pin) => pin?.match === 'follow' && Boolean(partnerOf(pins, pin))

// Every following switch put where its first one is on its map. Same array when none moves.
export function placeFollowers(pins, alignments) {
  let moved = false
  const next = pins.map((p) => {
    const lead = p.match === 'follow' ? partnerOf(pins, p) : null
    const s = lead && matchedSpot(lead, p.map, alignments)
    if (!s || (p.x === s.x && p.y === s.y && p.yaw === s.yaw)) return p
    moved = true
    return { ...p, ...s, headingSet: true, headingDefault: false }
  })
  return moved ? next : pins
}

// Auto match on or off for the pair of `id`. Off leaves both pins where they are.
export function setMatch(pins, id, on, alignments) {
  const pair = ordered(pins, id)
  if (!pair) return pins
  const [lead, follow] = pair
  if (on && !savedFrame(alignments, lead.map, follow.map)) return pins
  const next = pins.map((p) => {
    if (p.id === lead.id) return { ...p, match: on ? 'lead' : 'off' }
    if (p.id === follow.id) return { ...p, match: on ? 'follow' : 'off' }
    return p
  })
  return on ? placeFollowers(next, alignments) : next
}

// Every linked pair once, as [first plotted, second].
export const pairsOf = (pins) => pins.map((p) => ordered(pins, p.id)).filter((x, i) => x && x[0].id === pins[i].id)

// Pairs nobody has chosen for yet that disagree with the wall match: { a, b, off }.
export function undecidedPairs(pins, alignments) {
  return pairsOf(pins).flatMap(([a, b]) => {
    const off = a.match || b.match ? null : offText(a, b, alignments)
    return off ? [{ a, b, off }] : []
  })
}

// A new wall match taken into use for `mapPairs` ([[from, to], ...]): undecided pairs between
// those maps turn on, pairs already on move with it, unticked ones stay.
export function applyMatch(pins, alignments, mapPairs) {
  const hit = ([a, b]) => mapPairs.some(([m, n]) => (a.map === m && b.map === n) || (a.map === n && b.map === m))
  let next = pins
  for (const pair of pairsOf(pins)) {
    if (hit(pair) && !pair[0].match && !pair[1].match) next = setMatch(next, pair[0].id, true, alignments)
  }
  return placeFollowers(next, alignments)
}

// The other maps of the graph `map` is matched to.
export const matchedMaps = (map, maps, alignments) => maps.filter((m) => m !== map && savedFrame(alignments, map, m))

// The second switch of `id` made on map `to`, following it.
export function autoPartner(pins, id, to, alignments) {
  const lead = pins.find((p) => p.id === id)
  const spot = lead && matchedSpot(lead, to, alignments)
  if (!spot) return pins
  const follow = { ...makePin('map_switch', spot, pins), map: to, pair: id, match: 'follow' }
  return placeFollowers([...pins.map((p) => (p.id === id ? { ...p, pair: follow.id, match: 'lead' } : p)), follow], alignments)
}

// `changes` ("from|to" -> frame) put over the saved wall matches, in either direction.
export function mergeAlignments(alignments, changes) {
  if (!changes) return alignments
  const next = { ...alignments }
  for (const [key, f] of Object.entries(changes)) {
    delete next[key.split('|').reverse().join('|')]
    next[key] = f
  }
  return next
}

// How many pins sit visibly elsewhere in `next`.
export function movedCount(pins, next) {
  const was = new Map(pins.map((p) => [p.id, p]))
  return next.filter((p) => {
    const q = was.get(p.id)
    return q && (Math.hypot(p.x - q.x, p.y - q.y) >= 0.01 || Math.abs(wrap((p.yaw ?? 0) - (q.yaw ?? 0))) >= 0.01)
  }).length
}

export const movePin = (pins, id, at) => (isFollower(pins, pins.find((p) => p.id === id)) ? pins
  : pins.map((p) => (p.id === id ? { ...p, x: at.x, y: at.y } : p)))

const without = (p) => {
  const q = { ...p }
  delete q.match
  return q
}
const facing = (p, yaw) => ({ ...p, yaw, headingSet: true, headingDefault: false })

// A heading set by hand. Until someone chooses, a pair shares one heading (pairedYaw).
export function turnPin(pins, id, yaw, rotations, alignments) {
  const pin = pins.find((p) => p.id === id)
  if (!pin || isFollower(pins, pin)) return pins
  const other = pin.match ? null : partnerOf(pins, pin)
  return pins.map((p) => {
    if (p.id === id) return { ...p, yaw: yaw ?? 0, headingSet: yaw != null, headingDefault: false }
    if (p.id === other?.id && yaw != null) {
      return facing(p, pairedYaw(yaw, pin.map, p.map, mapTurner(pins, rotations, alignments)))
    }
    return p
  })
}

// Map `map` turned on screen: with nothing better known, its linked switches turn with it so each
// still points the same way as its partner. Same array when none does.
export function turnMap(pins, map, rotations, alignments) {
  let turned = false
  const next = pins.map((p) => {
    const o = p.map === map && !p.match ? partnerOf(pins, p) : null
    if (!o || savedFrame(alignments, o.map, map)) return p
    turned = true
    return facing(p, pairedYaw(o.yaw ?? 0, o.map, map, mapTurner(pins, rotations, alignments)))
  })
  return turned ? next : pins
}

// Two switches linked, whatever either was linked to let go. They get one heading: the first's,
// unless only the second was turned. On matched maps auto match turns on, from the first plotted.
export function linkPair(pins, id, otherId, rotations, alignments) {
  const ends = [id, otherId].map((k) => pins.find((p) => p.id === k))
  if (!ends[0] || !ends[1]) return pins
  const [a, b] = savedFrame(alignments, ends[0].map, ends[1].map) ? routeOrder(ends) : ends
  const chosen = (p) => p.headingSet && !p.headingDefault
  const [lead, follow] = !chosen(a) && chosen(b) ? [b, a] : [a, b]
  const linked = pins.map((p) => {
    if (p.id === id) return { ...without(p), pair: otherId }
    if (p.id === otherId) return { ...without(p), pair: id }
    if (p.pair === id || p.pair === otherId) return { ...without(p), pair: null }
    return p
  })
  // A second pair between two maps can change how they are turned (pinTurn), so every pair
  // between them nobody chose for follows its side on the lead's map again.
  const turnOf = mapTurner(linked, rotations, alignments)
  const next = linked.map((p) => {
    const o = p.map === follow.map && !p.match ? partnerOf(linked, p) : null
    return o?.map === lead.map ? facing(p, pairedYaw(o.yaw ?? 0, o.map, p.map, turnOf)) : p
  })
  return setMatch(next, id, true, alignments)
}

export function unlinkPair(pins, id) {
  const other = partnerOf(pins, pins.find((p) => p.id === id))
  return pins.map((p) => (p.id === id || p.id === other?.id ? { ...without(p), pair: null } : p))
}
