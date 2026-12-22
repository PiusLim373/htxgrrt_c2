// Traffic as c2_fleet pushes it on /api/fleet/ws: which robot holds which waypoint or link.
// A key's pins: one pin, a switch pair's two pins, or a link's two ends.

export const ACTIVE_RUN_STATES = new Set(['sending', 'executing', 'waiting', 'recovering', 'photos'])

export const isRunActive = (run) => Boolean(run && ACTIVE_RUN_STATES.has(run.state))

// Held pins and links on one map; `mine` marks the selected robot's.
export function heldOnMap(traffic, pinsById, mapId, robotId) {
  const out = { pins: [], links: [] }
  for (const h of traffic?.held ?? []) {
    const mine = h.robot_id === robotId
    if (h.key.startsWith('l:')) {
      const [a, b] = h.pins.map((id) => pinsById.get(id))
      if (a?.map === mapId && b?.map === mapId) out.links.push({ a: a.id, b: b.id, mine })
      continue
    }
    for (const id of h.pins) {
      if (pinsById.get(id)?.map === mapId) out.pins.push({ id, mine })
    }
  }
  return out
}

// Held items, one side at a time (mine: the selected robot's, else everyone else's): a wide
// solid band on links, a ring on pins. `place(pin)` gives where a pin is drawn (null: not on this view).
export function drawHeld(ctx, toScreen, held, pinsById, place, color, mine) {
  ctx.save()
  ctx.lineCap = 'round'
  ctx.strokeStyle = color
  for (const l of held.links) {
    if (l.mine !== mine) continue
    const a = place(pinsById.get(l.a))
    const b = place(pinsById.get(l.b))
    if (!a || !b) continue
    const sa = toScreen(a.x, a.y)
    const sb = toScreen(b.x, b.y)
    ctx.lineWidth = 26
    ctx.beginPath()
    ctx.moveTo(sa.x, sa.y)
    ctx.lineTo(sb.x, sb.y)
    ctx.stroke()
  }
  ctx.lineWidth = 3
  for (const p of held.pins) {
    if (p.mine !== mine) continue
    const q = place(pinsById.get(p.id))
    if (!q) continue
    const s = toScreen(q.x, q.y)
    ctx.beginPath()
    ctx.arc(s.x, s.y, 20, 0, Math.PI * 2)
    ctx.stroke()
  }
  ctx.restore()
}
