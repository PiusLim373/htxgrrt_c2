// Route previews from c2_fleet (POST /robots/:id/plan), shaped for the map drawing.

// The planner rounds the robot's position to 5 cm, so a preview only changes with this key.
export function previewKey(pose) {
  if (!pose?.map || !Number.isFinite(pose.x) || !Number.isFinite(pose.y)) return ''
  return `${pose.map}|${Math.round(pose.x * 20)}|${Math.round(pose.y * 20)}`
}

// c2_fleet's plan -> { ok, stops, legs: [[stop, stop]], robotLeg, lengthM, waypoints } or { ok: false, reason }.
export function toPlan(p) {
  if (!p) return null
  if (!p.ok) return { ok: false, reason: p.reason }
  return {
    ok: true,
    stops: p.stops,
    legs: legsOf(p.stops, p.legs),
    robotLeg: p.robot_leg ?? null,
    lengthM: p.length_m,
    waypoints: p.waypoints ?? [],
  }
}

// Leg id pairs (as plans and runs carry them) -> pairs of stops, for drawing.
export function legsOf(stops, legs) {
  const byId = new Map((stops ?? []).map((s) => [s.id, s]))
  return (legs ?? []).map(([a, b]) => [byId.get(a), byId.get(b)]).filter(([a, b]) => a && b)
}

// The robot's /curr_route_segment as "k/n · <map> · ends <action>" (k/n when it is in /curr_route).
export function segmentText(routeMsg, segmentMsg, label) {
  const first = segmentMsg?.waypoints?.[0]
  if (!first) return ''
  const all = routeMsg?.route_segments ?? []
  const k = all.findIndex((sg) => sg.waypoints?.[0]?.id === first.id
    && sg.waypoints[0].map_id === first.map_id && sg.waypoints.length === segmentMsg.waypoints.length)
  return `${k >= 0 ? `${k + 1}/${all.length} · ` : ''}${label(first.map_id)} · ends ${segmentMsg.end_action}`
}
