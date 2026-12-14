// Writes c2_fleet's planner parity goldens from the JS planner (the code c2_fleet ports).
// usage: node --import ./test/register-ext.mjs test/make_planner_golden.mjs
// Reads ../c2_fleet/tests/fixtures/planner/*.in.json, writes *.golden.json next to them.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { clearanceAt, clearanceFromFree, planRoute } from '../src/lib/c2Graph.js'
import { pairProblem } from '../src/lib/c2PairMatch.js'
import { PIN_META, displayName, displayNumber, stopsToWaypoints } from '../src/lib/c2Pins.js'

const DIR = join(dirname(fileURLToPath(import.meta.url)), '../../c2_fleet/tests/fixtures/planner')
const DESTINATION_TYPES = new Set(['action', 'home'])
const fixText = (s) => (typeof s === 'string' ? s.replaceAll('Path Editor', 'graph editor') : s)

// Copied from Dashboard.jsx (destReason, crossesAt, directPlan) as it stood when ported.
const crossesAt = (stops, k) => stops[k]?.type === 'map_switch'
  && ((stops[k + 1]?.type === 'map_switch' && stops[k + 1].map !== stops[k].map)
    || (stops[k - 1]?.type === 'map_switch' && stops[k - 1].map !== stops[k].map))

function destReasonOf(target, robotAt, gridFor, label) {
  if (!target) return 'Pick a destination: a Point of Interest or Home.'
  if (!DESTINATION_TYPES.has(target.type)) {
    return `${target.name} is a ${PIN_META[target.type].label}: the robot only passes through those. Pick a Point of Interest or Home.`
  }
  const g = gridFor(target.map)
  if (!g) return `Still loading ${label(target.map)}.`
  if (clearanceAt(target, g.grid, g.info) === 0) {
    return `${target.name} is on a wall or in unmapped space. Move it in the Path Editor.`
  }
  if (!robotAt) return 'The robot is not localized on any map. Relocalize it first.'
  if (target.map === robotAt.map && Math.hypot(robotAt.x - target.x, robotAt.y - target.y) < 0.5) {
    return `The robot is already at ${target.name}.`
  }
  return null
}

function directPlanOf(destReason, target, robotAt, plan) {
  if (destReason) return null
  if (target.map === robotAt.map) {
    return { ok: true, stops: [target], robotLeg: null, legs: [], lengthM: Math.hypot(target.x - robotAt.x, target.y - robotAt.y) }
  }
  if (!plan?.ok) return null
  return {
    ok: true,
    stops: plan.stops.filter((s, k, all) => k === all.length - 1 || crossesAt(all, k)),
    robotLeg: null,
    legs: [],
    lengthM: plan.lengthM,
  }
}

// What c2_fleet's crossings_of must give: per switch pair, the rigid frame from its map to the
// next as the two pins put it, and the rest of the route after it (the recovery data).
function crossingsOf(stops) {
  const out = []
  for (let k = 0; k + 1 < stops.length; k++) {
    const a = stops[k]
    const b = stops[k + 1]
    if (a.type !== 'map_switch' || b.type !== 'map_switch' || a.map === b.map) continue
    const turn = b.yaw - a.yaw
    const c = Math.cos(turn)
    const s = Math.sin(turn)
    const rest = stops.slice(k + 2)
    out.push({
      from_map: a.map, to_map: b.map, at: { x: a.x, y: a.y }, turn,
      tx: b.x - (c * a.x - s * a.y), ty: b.y - (s * a.x + c * a.y),
      rest_stops: rest.map((r) => r.id), rest_waypoints: stopsToWaypoints(rest),
    })
  }
  return out
}

// A route that crosses a pair nobody has settled is refused.
function settled(plan, alignments) {
  if (!plan?.ok) return plan
  for (let k = 0; k + 1 < plan.stops.length; k++) {
    const [a, b] = [plan.stops[k], plan.stops[k + 1]]
    if (a.type !== 'map_switch' || b.type !== 'map_switch' || a.map === b.map) continue
    const reason = pairProblem(a, b, alignments)
    if (reason) return { ok: false, reason }
  }
  return plan
}

const planOut = (p) => ({
  ok: true,
  reason: null,
  stops: p.stops.map((s) => s.id),
  legs: p.legs.map(([a, b]) => [a.id, b.id]),
  robot_leg: p.robotLeg ? { first: p.robotLeg[0], last: p.robotLeg[p.robotLeg.length - 1] } : null,
  length_m: p.lengthM,
  waypoints: stopsToWaypoints(p.stops),
})
const blocked = (reason) => ({ ok: false, reason: fixText(reason) })

for (const file of readdirSync(DIR).filter((f) => f.endsWith('.in.json')).sort()) {
  const fx = JSON.parse(readFileSync(join(DIR, file), 'utf-8'))
  const infos = new Map()
  const grids = new Map()
  for (const [id, m] of Object.entries(fx.maps)) {
    const height = m.rows.length
    const width = m.rows[0].length
    const info = { map_id: id, name: m.name, resolution: m.resolution, origin: { x: m.origin[0], y: m.origin[1] }, width, height }
    const free = Uint8Array.from(m.rows.join('').split(''), (c) => (c === '.' ? 1 : 0))
    infos.set(id, info)
    grids.set(id, { grid: clearanceFromFree(free, width, height), info })
  }
  const count = new Map()
  for (const m of infos.values()) count.set(m.name, (count.get(m.name) ?? 0) + 1)
  const label = (id) => {
    const m = infos.get(id)
    if (!m) return id ? `${id.slice(0, 8)} (missing)` : ''
    return count.get(m.name) > 1 ? `${m.name} (${id.slice(0, 8)})` : m.name
  }
  const gridFor = (id) => grids.get(id) ?? null

  const { pins, links, alignments } = fx.graph
  const named = pins.map((p) => ({ ...p, name: displayName(p, pins), number: displayNumber(p, pins) }))
  const target = named.find((p) => p.id === fx.target_id) ?? null
  const r = fx.robot
  const robotAt = r ? { map: r.map, x: Math.round(r.x * 20) / 20, y: Math.round(r.y * 20) / 20 } : null

  const destReason = destReasonOf(target, robotAt, gridFor, label)
  const plan = destReason ? null
    : settled(planRoute({ pins, links, robot: robotAt, targetId: target.id, gridFor, mapLabel: label }), alignments)
  const direct = directPlanOf(destReason, target, robotAt, plan)

  const golden = {
    names: Object.fromEntries(named.map((p) => [p.id, [p.name, p.number]])),
    robot_at: robotAt,
    dest_reason: fixText(destReason),
    through: destReason ? blocked(destReason) : plan.ok ? planOut(plan) : blocked(plan.reason),
    to: destReason ? blocked(destReason) : direct ? planOut(direct) : blocked(plan?.reason ?? null),
    crossings: plan?.ok ? crossingsOf(plan.stops) : [],
    clearance: Object.fromEntries([...grids].map(([id, { grid, info }]) => [id, {
      sum: grid.dist.reduce((t, v) => t + v, 0),
      at_pins: Object.fromEntries(pins.filter((p) => p.map === id).map((p) => [p.id, clearanceAt(p, grid, info)])),
    }])),
  }
  writeFileSync(join(DIR, file.replace('.in.json', '.golden.json')), JSON.stringify(golden, null, 1))
  console.log(file, golden.through.ok ? `through ${golden.through.stops.length} stops` : `blocked: ${golden.through.reason}`)
}
