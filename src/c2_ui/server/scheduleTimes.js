// A schedule's `when` for the assistant, in C2's time zone: checked, worded, and its next starts.
// Same rules as c2_fleet schedules.py; the wording is the UI's (src/lib/calendar.js).

const DAY_MS = 86_400_000
const MIN_EVERY = 5
const HORIZON_DAYS = 400   // as far as c2_fleet looks for the next start
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/
export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

const minutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3))
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s ?? '') && new Date(`${s}T00:00Z`).toJSON()?.slice(0, 10) === s

// A moment as wall-clock time there, written as if it were UTC
function wall(ms, timeZone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(ms).map((x) => [x.type, Number(x.value)]))
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
}
export const today = (timeZone, now = Date.now()) => new Date(wall(now, timeZone)).toJSON().slice(0, 10)

// The moment (epoch seconds) of a wall-clock time there
function epoch(local, timeZone) {
  const first = local - (wall(local, timeZone) - local)
  return (local - (wall(first, timeZone) - first)) / 1000
}

function onDay(w, day) {
  const d = new Date(day)
  if (w.repeat === 'weekly') return w.days.includes((d.getUTCDay() + 6) % 7)
  return w.repeat !== 'monthly' || w.days.includes(d.getUTCDate())
}

// The next `count` starts after `now` (epoch seconds) that keep(at) accepts
export function nextStarts(w, timeZone, count, keep = () => true, now = Date.now() / 1000) {
  const out = []
  const from = Date.parse(`${w.from}T00:00Z`)
  let day = Math.max(from, Date.parse(`${today(timeZone, now * 1000)}T00:00Z`))
  let last = day + HORIZON_DAYS * DAY_MS
  if (w.repeat === 'once') last = from
  else if (w.until) last = Math.min(last, Date.parse(`${w.until}T00:00Z`))
  const end = w.every_min ? minutes(w.to_time) : minutes(w.time)
  for (; day <= last; day += DAY_MS) {
    if (!onDay(w, day)) continue
    for (let m = minutes(w.time); m <= end; m += w.every_min || 1440) {
      const at = epoch(day + m * 60_000, timeZone)
      if (at > now && keep(at)) out.push(at)
      if (out.length === count) return out
    }
  }
  return out
}

// Only what the chosen repeat uses
export const cleanWhen = (w) => ({
  repeat: w.repeat, days: ['weekly', 'monthly'].includes(w.repeat) ? [...new Set(w.days)].sort((a, b) => a - b) : [],
  from: w.from, until: w.repeat === 'once' ? null : w.until || null,
  time: w.time, every_min: w.every_min || null, to_time: w.every_min ? w.to_time ?? null : null,
})

// What is wrong with it, for the LLM, or null
export function whenProblem(w) {
  if (!['once', 'daily', 'weekly', 'monthly'].includes(w.repeat)) return 'repeat must be once, daily, weekly or monthly.'
  if (!isDate(w.from)) return w.repeat === 'once' ? 'It needs a date (first_date, YYYY-MM-DD).' : 'first_date must be YYYY-MM-DD.'
  if (w.until && !isDate(w.until)) return 'last_date must be YYYY-MM-DD.'
  if (w.until && w.until < w.from) return 'The last day is before the first.'
  if (!TIME_RE.test(w.time ?? '')) return 'It needs a start time (time, HH:MM, 24 hours).'
  const [low, high] = w.repeat === 'weekly' ? [0, 6] : [1, 31]
  if (['weekly', 'monthly'].includes(w.repeat)) {
    if (!w.days.length) return `It needs at least one day (${w.repeat === 'weekly' ? 'weekdays' : 'month_days'}).`
    if (w.days.some((d) => !Number.isInteger(d) || d < low || d > high)) return 'One of the days is not valid.'
  }
  if (w.every_min) {
    if (!Number.isInteger(w.every_min) || w.every_min < MIN_EVERY || w.every_min > 1440) return `every_minutes must be ${MIN_EVERY} to 1440.`
    if (!TIME_RE.test(w.to_time ?? '') || w.to_time <= w.time) return 'until_time must be after time.'
  }
  return null
}

const joined = (list) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0])
const niceDate = (iso) => new Date(`${iso}T00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' })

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
