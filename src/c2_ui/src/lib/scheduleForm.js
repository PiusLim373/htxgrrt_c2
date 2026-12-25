// The schedule dialog's form as c2_fleet's `when` (schedules.py checks it again).
const MIN_EVERY = 5

// Only what the chosen repeat uses
export const cleanWhen = (w) => ({
  repeat: w.repeat,
  days: ['weekly', 'monthly'].includes(w.repeat) ? [...w.days].sort((a, b) => a - b) : [],
  from: w.from, until: w.repeat === 'once' ? null : w.until || null,
  time: w.time, every_min: w.every_min || null, to_time: w.every_min ? w.to_time : null,
})

// What is still wrong with it, or null
export function whenProblem(w, now = new Date()) {
  if (!w.from) return w.repeat === 'once' ? 'Choose a date.' : 'Choose a first day.'
  if (!w.time) return 'Choose a time.'
  if (['weekly', 'monthly'].includes(w.repeat) && !w.days.length) return 'Choose at least one day.'
  if (w.every_min) {
    if (w.every_min === true || w.every_min < MIN_EVERY || w.every_min > 1440) return `Repeat every ${MIN_EVERY} to 1440 minutes.`
    if (!w.to_time || w.to_time <= w.time) return 'The end time must be after the start time.'
  }
  if (w.repeat !== 'once' && w.until && w.until < w.from) return 'The last day is before the first.'
  const last = w.repeat === 'once' ? w.from : w.until
  if (last && new Date(`${last}T${w.every_min ? w.to_time : w.time}`) <= now) return 'That time has already passed.'
  return null
}
