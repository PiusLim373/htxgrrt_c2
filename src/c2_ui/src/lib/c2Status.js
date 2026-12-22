import { isRunActive } from './c2Traffic.js'
// What the robot's card says, kept out of the JSX so it can be tested.

const TONES = {
  idle: 'idle', navigating: 'ok', initializing: 'busy', map_switching: 'busy', paused: 'warn', canceled: 'idle',
  unlocalized: 'bad', navigation_failed: 'bad', error: 'bad',
  waiting: 'idle', station: 'station', charging: 'charging',
}

// The navigation state badge. tone: a key of dashboard/ui TONE, or null for a grey outline.
export function navBadge(live, navState) {
  if (!live) return { text: 'OFFLINE', tone: null, spin: false }
  const tone = TONES[navState] ?? null
  return { text: (navState || 'unknown').replace(/_/g, ' ').toUpperCase(), tone, spin: tone === 'busy' }
}

// The battery reading: { text, level (0-100), tone, charging } or null without one.
// tone: null, 'warn' or 'bad'; 'ok' while charging (navigation state charging).
export function battery(live, pct, navState) {
  if (!live || !Number.isFinite(pct)) return null
  const level = Math.min(100, Math.max(0, Math.round(pct)))
  const charging = navState === 'charging'
  const tone = charging ? 'ok' : level <= 20 ? 'bad' : level <= 40 ? 'warn' : null
  return { text: `${level}%`, level, tone, charging }
}

const FIX = { walking: 'ui', localized: 'relocalize' }

// Conditions that stop a route and that the badge does not say by itself: [{ key, text, fix }].
// fix: 'ui' (open the robot's UI), 'relocalize' or null.
export function robotAlerts({ live, navState, checks, mapsOk }) {
  if (!live || navState === 'initializing') return []
  const unmet = checks.filter((c) => c.ok === false && FIX[c.key]).map((c) => ({ key: c.key, text: c.text, fix: FIX[c.key] }))
  return mapsOk === false
    ? [{ key: 'maps', text: 'Maps out of date: restart the robot stack', fix: null }, ...unmet]
    : unmet
}

// An idle or canceled robot with no route running gets Charge in place of Cancel route
export function showsCharge(robot) {
  const nav = robot?.status?.navigation_state
  return Boolean(robot?.online && (nav === 'idle' || nav === 'canceled') && !isRunActive(robot.run))
}

// Under a robot in the send card's robot list: where its running route goes, or null.
export function routeLine(robot) {
  const run = robot?.run
  if (!robot?.online || !isRunActive(run)) return null
  return `To ${run.target?.name ?? '?'} · priority ${run.priority ?? 50}`
}
