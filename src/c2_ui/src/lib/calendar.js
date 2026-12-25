// The Schedules calendar: which days a view shows, and where its entries go.
// Entry: { key, at (epoch s), ... }. Weeks start on Monday, as in c2_fleet's schedules.py.

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
export const HOUR_PX = 52
const ENTRY_MIN = 26   // how many minutes tall an entry is drawn
const pad = (n) => String(n).padStart(2, '0')

export const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export const clock = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`
export const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
export const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
const monday = (d) => addDays(d, -((d.getDay() + 6) % 7))

// The days a view shows around a date
export function daysOf(view, date) {
  const from = view === 'day' ? startOfDay(date)
    : view === 'week' ? monday(date) : monday(new Date(date.getFullYear(), date.getMonth(), 1))
  const month = view === 'month' && new Date(date.getFullYear(), date.getMonth() + 1, 0)
  const count = view === 'day' ? 1 : view === 'week' ? 7 : Math.ceil(((month - from) / 86400000 + 1) / 7) * 7
  return Array.from({ length: Math.round(count) }, (_, i) => addDays(from, i))
}

export function shift(view, date, by) {
  if (view === 'month') return new Date(date.getFullYear(), date.getMonth() + by, 1)
  return addDays(date, by * (view === 'week' ? 7 : 1))
}

export function titleOf(view, date) {
  if (view === 'month') return date.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })
  if (view === 'day') return date.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  const days = daysOf('week', date)
  const short = (d) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
  return `${short(days[0])} to ${short(days[6])} ${days[6].getFullYear()}`
}

// Entries by day: Map isoDay -> entries
export function byDay(entries) {
  const out = new Map()
  for (const e of entries) {
    const k = isoDay(new Date(e.at * 1000))
    out.set(k, [...(out.get(k) ?? []), e])
  }
  return out
}

// A schedule that starts often: one entry an hour (or a day) with a count. Skipped starts and
// missions stay on their own, so they can be clicked.
export function bundle(entries, per = 'hour') {
  const seen = new Map()
  for (const e of entries) {
    const d = new Date(e.at * 1000)
    const key = e.mission || e.skipped ? e.key : `${e.schedule_id}|${isoDay(d)}|${per === 'hour' ? d.getHours() : ''}`
    seen.set(key, [...(seen.get(key) ?? []), e])
  }
  return [...seen.values()].flatMap((list) => (list.length > (per === 'hour' ? 2 : 1) ? [{ ...list[0], count: list.length, items: list }] : list))
    .sort((a, b) => a.at - b.at)
}

// A day's entries side by side where they overlap: [{ entry, top, col, cols }]
export function layout(entries) {
  const out = []
  let group = []
  let end = -1
  const close = () => {
    const cols = Math.max(0, ...group.map((g) => g.col)) + 1
    for (const g of group) g.cols = cols
    group = []
  }
  for (const entry of [...entries].sort((a, b) => a.at - b.at)) {
    const d = new Date(entry.at * 1000)
    const min = Math.min(d.getHours() * 60 + d.getMinutes(), 1440 - ENTRY_MIN)
    if (min >= end) close()
    const taken = new Set(group.filter((g) => g.min + ENTRY_MIN > min).map((g) => g.col))
    let col = 0
    while (taken.has(col)) col += 1
    const item = { entry, min, top: (min / 60) * HOUR_PX, col, cols: 1 }
    group.push(item)
    out.push(item)
    end = min + ENTRY_MIN
  }
  close()
  return out
}

const joined = (list) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0])
const niceDate = (iso) => new Date(`${iso}T00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

// "Every Mon and Wed, every 30 min from 09:00 to 17:00, until 31 Dec 2026"
export function whenText(w) {
  const day = {
    once: () => niceDate(w.from),
    daily: () => 'Every day',
    weekly: () => (w.days.length === 7 ? 'Every day' : `Every ${joined(w.days.map((d) => WEEKDAYS[d]))}`),
    monthly: () => `Day ${joined(w.days.map(String))} of the month`,
  }[w.repeat]()
  const time = w.every_min ? `, every ${w.every_min} min from ${w.time} to ${w.to_time}` : ` at ${w.time}`
  return `${day}${time}${w.until && w.repeat !== 'once' ? `, until ${niceDate(w.until)}` : ''}`
}
