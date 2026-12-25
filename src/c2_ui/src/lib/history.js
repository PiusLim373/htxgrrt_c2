// Undo history: { value, past, future }. Changes with the same key in quick succession (typing
// in one field) are one step.
const LIMIT = 200
const JOIN_MS = 700

export const startHistory = (value) => ({ value, past: [], future: [], key: null, at: 0 })

export function change(h, value, { key = null, now = Date.now() } = {}) {
  if (value === h.value) return h
  const joins = key !== null && key === h.key && now - h.at < JOIN_MS
  return { value, past: joins ? h.past : [...h.past, h.value].slice(-LIMIT), future: [], key, at: now }
}

export function undo(h) {
  if (!h.past.length) return h
  return { value: h.past.at(-1), past: h.past.slice(0, -1), future: [h.value, ...h.future], key: null, at: 0 }
}

export function redo(h) {
  if (!h.future.length) return h
  return { value: h.future[0], past: [...h.past, h.value], future: h.future.slice(1), key: null, at: 0 }
}

// A new value that is not the user's change: no step
export const replace = (h, value) => ({ ...h, value, key: null })
