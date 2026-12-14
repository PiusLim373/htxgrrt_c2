// Why C2 may not send a command to a robot now: the browser's copy of c2_fleet's
// commands.blocker, to grey out buttons. c2_fleet checks again and has the last word.

export const MAPS_OUT_OF_DATE = 'Maps out of date: restart the robot stack'
const USES_MAPS = new Set(['relocalize', 'navplan', 'photos'])

export function commandBlocker(robot, kind) {
  if (!robot) return 'unknown robot'
  if (!robot.online) return 'robot is offline'
  if (robot.status?.c2_status !== 'connected') return 'robot is not connected to C2'
  if (USES_MAPS.has(kind) && robot.maps_ok !== true) return MAPS_OUT_OF_DATE
  if (kind === 'photos' && !robot.cameras?.length) return 'this robot has no cameras'
  return null
}
