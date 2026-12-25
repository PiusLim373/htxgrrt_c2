// The Logs page's filters as c2_fleet's /logs query, and its live list.

export const SEVERITIES = ['info', 'warning', 'error']

// filters: { robots, severities, kinds, text, since: Date|null, until: Date|null }
// page: { before, after, limit }
export function logQuery(filters = {}, page = {}) {
  const p = new URLSearchParams()
  for (const r of filters.robots ?? []) p.append('robot', r)
  const sev = filters.severities ?? []
  if (sev.length && sev.length < SEVERITIES.length) for (const s of sev) p.append('severity', s)
  for (const k of filters.kinds ?? []) p.append('kind', k)
  if (filters.mission) p.set('mission_id', filters.mission)
  const text = (filters.text ?? '').trim()
  if (text) p.set('q', text)
  if (filters.since) p.set('since', String(filters.since.getTime() / 1000))
  if (filters.until) p.set('until', String(filters.until.getTime() / 1000))
  if (page.before) p.set('before', page.before)
  if (page.after) p.set('after', page.after)
  if (page.limit) p.set('limit', String(page.limit))
  return p.toString()
}

const HOUR = 3600e3
// A quick range ending now (until null: entries keep arriving).
export function presetRange(id, now = new Date()) {
  if (id === 'today') {
    const since = new Date(now)
    since.setHours(0, 0, 0, 0)
    return { since, until: null }
  }
  const back = { '1h': HOUR, '24h': 24 * HOUR, '7d': 7 * 24 * HOUR }[id] ?? HOUR
  return { since: new Date(now.getTime() - back), until: null }
}

// Live entries on top of the list, each once, the list kept to `cap`.
export function mergeNewer(list, newer, cap = 2000) {
  const seen = new Set(list.map((e) => e.id))
  return [...newer.filter((e) => !seen.has(e.id)), ...list].slice(0, cap)
}

export const PRESETS = [
  { id: '1h', label: 'Last hour' },
  { id: 'today', label: 'Today' },
  { id: '24h', label: 'Last 24 h' },
  { id: '7d', label: 'Last 7 days' },
]

// A datetime-local input's text, and back
const pad = (n) => String(n).padStart(2, '0')
export const toInput = (d) => (d ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}` : '')
export const fromInput = (v) => (v ? new Date(v) : null)
