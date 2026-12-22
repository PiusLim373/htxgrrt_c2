// What is under the pointer on the map, in screen px: the nearest pin and the nearest robot.
// Both set means a robot on or near a waypoint, and the user picks which one they meant.
const nearest = (pt, items, px) => {
  let best = null
  let bestD = px
  for (const it of items) {
    const d = Math.hypot(pt.x - it.x, pt.y - it.y)
    if (d <= bestD) { best = it.id; bestD = d }
  }
  return best
}

export function pickAt(pt, pins, robots, { pinPx, robotPx }) {
  return { pin: nearest(pt, pins, pinPx), robot: nearest(pt, robots, robotPx) }
}
