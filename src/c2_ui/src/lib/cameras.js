// The Dashboard's camera panel, kept out of the JSX so it can be tested: which robots are open and
// in what order, which camera of each, and what an anomaly opens and closes by itself.

export const ALL = '*'
export const FPS = { large: 10, small: 1 }
export const DOCK = { width: 380, min: 260, mapMin: 360 }
const REPORT_MS = 60000   // how long an anomaly nobody has to resolve keeps its camera open

// pins: the open robots in order. auto: those an anomaly opened. cam: robot -> its large camera.
// all: robots showing every camera. before: the order before anomalies moved robots to the top.
// hid: an anomaly brought up a hidden panel. focus: the robot enlarged over the map.
const EMPTY = { pins: [], auto: [], cam: {}, all: {}, shown: true, width: DOCK.width, before: null, hid: false, focus: null }

const isObject = (x) => Boolean(x) && typeof x === 'object' && !Array.isArray(x)

export function load(text) {
  let d = null
  try { d = JSON.parse(text) } catch { /* start fresh */ }
  if (!isObject(d)) return EMPTY
  return {
    ...EMPTY,
    pins: Array.isArray(d.pins) ? [...new Set(d.pins.filter((p) => typeof p === 'string'))] : [],
    cam: isObject(d.cam) ? d.cam : {},
    all: isObject(d.all) ? d.all : {},
    shown: d.shown !== false,
    width: Number.isFinite(d.width) ? d.width : EMPTY.width,
  }
}

export const saved = ({ pins, auto, cam, all, shown, hid, width }) => JSON.stringify({
  pins: pins.filter((p) => !auto.includes(p)), cam, all, shown: shown && !hid, width,
})

export const isOpen = (s, id) => s.shown && s.pins.includes(id)

// The user did something with this robot's view: it is theirs now
const used = (s, id) => ({ ...s, auto: s.auto.filter((p) => p !== id), hid: false })

export function close(s, id) {
  return { ...used(s, id), pins: s.pins.filter((p) => p !== id), focus: s.focus === id ? null : s.focus }
}

export function toggle(s, id) {
  if (isOpen(s, id)) return close(s, id)
  return { ...used(s, id), pins: s.pins.includes(id) ? s.pins : [...s.pins, id], shown: true }
}

// Opens it (or leaves it open), with a camera of it chosen. camera: one, ALL, or null.
export function open(s, id, camera = null) {
  const next = { ...used(s, id), pins: s.pins.includes(id) ? s.pins : [...s.pins, id], shown: true }
  return camera ? choose(next, id, camera) : next
}

export const show = (s, shown) => ({ ...s, shown, hid: false, focus: shown ? s.focus : null })
export const resize = (s, width) => ({ ...s, width })
export const enlarge = (s, id) => (id ? { ...used(s, id), focus: id } : { ...s, focus: null })

// camera: one, or ALL. keepAll: a small one clicked, which becomes the large one.
export function choose(s, id, camera, keepAll = false) {
  const all = { ...s.all, [id]: camera === ALL || (keepAll && Boolean(s.all[id])) }
  return { ...used(s, id), all, cam: camera === ALL ? s.cam : { ...s.cam, [id]: camera } }
}

// Puts a robot right before another one (null: last)
export function place(s, id, before) {
  if (!s.pins.includes(id) || id === before || (before !== null && !s.pins.includes(before))) return s
  const pins = s.pins.filter((p) => p !== id)
  pins.splice(before === null ? pins.length : pins.indexOf(before), 0, id)
  if (pins.every((p, i) => p === s.pins[i])) return s
  return { ...used(s, id), pins, before: null }
}

// The gaps a dragged tile can go into: [{ index, across, left, top, width, height }]. index: before
// which tile; across: a bar between rows (one column), else one beside a tile. rects: the tiles in
// order, gap: the space between them.
export function dropSpots(rects, gap) {
  const columns = rects.some((r, i) => i > 0 && Math.abs(r.top - rects[i - 1].top) < 4)
  return rects.flatMap((r, i) => {
    const next = rects[i + 1]
    if (!columns) {
      const bar = (index, top) => ({ index, across: true, left: r.left, top, width: r.width, height: gap })
      return [bar(i, r.top - gap), ...(next ? [] : [bar(i + 1, r.top + r.height)])]
    }
    const bar = (index, left) => ({ index, across: false, left, top: r.top, width: gap, height: r.height })
    const lastOfRow = !next || Math.abs(next.top - r.top) >= 4
    return [bar(i, r.left - gap), ...(lastOfRow ? [bar(i + 1, r.left + r.width)] : [])]
  })
}

export function nearestSpot(spots, point) {
  const away = (s) => Math.hypot(
    Math.max(s.left - point.x, 0, point.x - s.left - s.width), Math.max(s.top - point.y, 0, point.y - s.top - s.height),
  )
  return spots.reduce((best, s) => (best && away(best) <= away(s) ? best : s), null)
}

export function feedsOf(s, id, cameras) {
  const large = cameras.includes(s.cam[id]) ? s.cam[id] : cameras[0] ?? null
  const all = Boolean(s.all[id]) && cameras.length > 1
  return { large, small: all ? cameras.filter((c) => c !== large) : [], all }
}

// An anomaly: its robot comes to the top, opened if it was not
export function raise(s, id) {
  return {
    ...s,
    pins: [id, ...s.pins.filter((p) => p !== id)],
    auto: s.pins.includes(id) ? s.auto : [...s.auto, id],
    before: s.before ?? s.pins,
    shown: true,
    hid: s.hid || !s.shown,
  }
}

// It is over. left: how many robots still have one; after the last, all is as before.
export function clear(s, id, left) {
  const next = {
    ...s,
    pins: s.auto.includes(id) ? s.pins.filter((p) => p !== id) : s.pins,
    auto: s.auto.filter((p) => p !== id),
  }
  if (left) return next
  const place = (p) => (s.before?.includes(p) ? s.before.indexOf(p) : Infinity)
  const pins = s.before ? [...next.pins].sort((a, b) => (place(a) === place(b) ? 0 : place(a) - place(b))) : next.pins
  return { ...next, pins, before: null, shown: !s.hid, hid: false }
}

// The robots with an anomaly now: { robot: { key, kind, missionId } }. One that waits for an
// operator lasts until resolved, a reported one for a while. seen: this function's last `seen`.
export function alarmsOf(seen, missions, now) {
  const next = new Map()
  const active = {}
  for (const m of missions) {
    const old = seen.get(m.mission_id)
    const n = m.anomaly?.n ?? 0
    const waits = m.need?.kind === 'anomaly'
    const until = waits ? 0 : old && n > old.n ? now + REPORT_MS : old?.until ?? 0
    next.set(m.mission_id, { n, until })
    if (n && m.robot_id && (waits || now < until)) active[m.robot_id] ??= { key: `${m.mission_id}|${n}`, kind: m.anomaly.kind, missionId: m.mission_id }
  }
  return { seen: next, active }
}
