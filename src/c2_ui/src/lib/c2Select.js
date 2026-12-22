// The Dashboard's selected robot. NO_ROBOT: the operator deselected all; null: never chosen.
export const NO_ROBOT = ''

export function pickSelected(robots, id) {
  if (id === NO_ROBOT) return null
  return robots.find((r) => r.robot_id === id) ?? robots.find((r) => r.online) ?? robots[0] ?? null
}
