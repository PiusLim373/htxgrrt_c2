import { applyFrame } from './c2Graph'

// Which view the Dashboard opens in: Stacked, unless a map is not lined up yet (Stacked would
// leave it out), then Overview.
export function initialView({ mapCount, notJoined }) {
  return mapCount > 1 && notJoined.length > 0 ? 'overview' : 'stacked'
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
