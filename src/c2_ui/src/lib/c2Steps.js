import { isRunActive } from './c2Traffic.js'
// Dashboard step checks, kept out of the JSX so they can be tested.

const LOC_TEXT = {
  localization_lost: (m) => `Lost its position on ${m}`,
  failed: (m) => `Could not localize on ${m}`,
  pending: (m) => `Still localizing on ${m}`,
  not_started: (m) => `Not localized on ${m} yet`,
}

// Step 1's localization line. ok: true, false, or 'busy' (a run's own map switch:
// C2 handles it, so no Relocalize hint; a hand relocalize would end the run).
export function localizationCheck({ robotMap, robotInGraph, locStatus, running, label }) {
  if (!robotMap) return { ok: false, text: 'Not localized on any map', hint: !running }
  if (!robotInGraph) return { ok: false, text: `Localized on ${label(robotMap)}, which is not in the active graph`, hint: true }
  if (locStatus === 'localized') return { ok: true, text: `Localized on ${label(robotMap)}`, hint: false }
  if (running) return { ok: 'busy', text: `Switching map: localizing on ${label(robotMap)}`, hint: false }
  return { ok: false, text: LOC_TEXT[locStatus]?.(label(robotMap)) ?? 'Localization unknown', hint: true }
}

// Stops a run reached. The count comes from the robot's position as the page watched it,
// so a page opened after a run completed would show none.
export function stopsReached(run, seen) {
  if (!run) return 0
  return run.state === 'completed' ? run.stops?.length ?? 0 : seen
}

// Only for robots that publish no walking_enabled (c2_fleet's runs.NOT_STANDING).
const NOT_STANDING = { damping: 'lying limp (damping)', lie_down: 'lying down', sit: 'sitting' }

// Walking mode from the robot's walking_enabled (undefined: an older robot, the lying modes).
function walkingCheck(walking, mode) {
  if (walking === undefined || walking === null) {
    const lying = NOT_STANDING[mode]
    return lying ? { ok: false, text: `The robot is ${lying}: stand it up first` } : { ok: true, text: 'Standing' }
  }
  return walking
    ? { ok: true, text: 'Walking mode' }
    : { ok: false, text: `Not in walking mode (${mode || 'no robot state'}): open the robot UI and WALK` }
}

// The selected robot's ready checks, in the order the panel shows them. ok as above.
export function readyChecks({ statusLive, walking, mode, loc, paused, navState }) {
  const w = walkingCheck(walking, mode)
  const station = navState === 'station'
  return [
    { key: 'connected', ok: statusLive, text: statusLive ? 'Connected' : 'No status from the robot' },
    { key: 'walking', ok: statusLive && w.ok, text: statusLive ? w.text : 'Walking mode unknown' },
    { key: 'localized', ok: statusLive ? loc.ok : false, text: statusLive ? loc.text : 'Localization unknown' },
    { key: 'unpaused', ok: statusLive && !paused, text: paused ? 'Paused: unpause it to send a route' : 'Not paused' },
    { key: 'released', ok: statusLive && !station, text: station ? 'At a station: release it first' : 'Not at a station' },
  ]
}

// The same checks for any robot, from its fleet view
export function robotChecks(r, { graphMaps, label }) {
  const st = r.online ? r.status ?? {} : {}
  const robotMap = st.current_map_id || null
  const navState = st.navigation_state ?? ''
  const running = isRunActive(r.run) || navState === 'navigating' || navState === 'map_switching'
  const loc = localizationCheck({
    robotMap, robotInGraph: graphMaps.includes(robotMap), locStatus: st.localization_status ?? '', running, label,
  })
  return readyChecks({ statusLive: Boolean(r.online), walking: st.walking_enabled, mode: st.robot_mode, loc, paused: Boolean(st.is_paused), navState })
}

export const WORKING_OUT = 'Working out the route…'

// Why a Go to / Go through links button is off, or null. preview: usePlanPreview's state.
// A running route does not block: c2_fleet cancels it and sends the new one.
export function sendBlocker({ navBlock, checks, switching, preview, mode }) {
  if (navBlock) return navBlock
  if (switching) return 'Switching maps: send once the robot is on the next map'
  const failed = checks.find((c) => c.ok !== true)
  if (failed) return failed.text
  if (preview.destReason) return preview.destReason
  if (preview.error) return preview.error
  const plan = preview[mode]
  if (!plan) return WORKING_OUT
  return plan.ok ? null : plan.reason
}
