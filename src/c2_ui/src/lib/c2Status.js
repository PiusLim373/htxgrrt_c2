// What the robot's card says, kept out of the JSX so it can be tested.

const TONES = {
  idle: 'idle', navigating: 'ok', initializing: 'busy', map_switching: 'busy', paused: 'warn', canceled: 'idle',
  unlocalized: 'bad', navigation_failed: 'bad', error: 'bad',
}

// The navigation state badge. tone: a key of dashboard/ui TONE, or null for a grey outline.
export function navBadge(live, navState) {
  if (!live) return { text: 'OFFLINE', tone: null, spin: false }
  const tone = TONES[navState] ?? null
  return { text: (navState || 'unknown').replace(/_/g, ' ').toUpperCase(), tone, spin: tone === 'busy' }
}

// The battery reading: { text, level (0-100), tone } or null without one. tone: null, 'warn' or 'bad'.
export function battery(live, pct) {
  if (!live || !Number.isFinite(pct)) return null
  const level = Math.min(100, Math.max(0, Math.round(pct)))
  return { text: `${level}%`, level, tone: level <= 20 ? 'bad' : level <= 40 ? 'warn' : null }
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
