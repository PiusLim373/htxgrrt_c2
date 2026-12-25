import { applyFrame } from './c2Graph'

// Which view the Dashboard opens in: Stacked, unless a map is not lined up yet (Stacked would
// leave it out), then Overview.
export function initialView({ mapCount, notJoined }) {
  return mapCount > 1 && notJoined.length > 0 ? 'overview' : 'stacked'
}

const VIEW_KEY = 'htxgrrt.c2.dashboardView'
const MODES = new Set(['stacked', 'overview', 'map'])

// { mode: 'stacked' | 'overview' | 'map', map, base (Stacked's base map), follow } to open in:
// the one last picked for this graph, else the usual one (also when its map left the graph).
export function openingView({ graphMaps, notJoined, saved }) {
  if (!MODES.has(saved?.mode) || (saved.mode === 'map' && !graphMaps.includes(saved.map))) {
    return { mode: initialView({ mapCount: graphMaps.length, notJoined }), map: null, base: null, follow: true }
  }
  return { mode: saved.mode, map: saved.map ?? null, base: saved.base ?? null, follow: saved.follow !== false }
}

function allSaved() {
  try { return JSON.parse(localStorage.getItem(VIEW_KEY)) ?? {} } catch { return {} }
}

// Kept in this browser, per graph
export const savedView = (graphId) => allSaved()[graphId] ?? null
export function saveView(graphId, view) {
  try { localStorage.setItem(VIEW_KEY, JSON.stringify({ ...allSaved(), [graphId]: view })) } catch {}
}

// Other robots' poses ({ robot_id, map, position, yaw, color }) carried onto the Stacked View's
// base map with each map's frame; robots on a map not lined up are left out, as its pins are.
export function othersOnto(poses, frames) {
  const out = []
  for (const p of poses) {
    const f = frames?.get(p.map)
    if (!f) continue
    out.push({ ...p, position: applyFrame(f, p.position), yaw: (p.yaw ?? 0) + f.turn })
  }
  return out
}
