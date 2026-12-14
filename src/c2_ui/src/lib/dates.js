const pad = (n) => String(n).padStart(2, '0')

// YYMMDD_ seed for map name fields, so the operator only types the descriptive part.
// Computed per call: a browser left open overnight must not stamp yesterday.
export function todayPrefix(date = new Date()) {
  return `${pad(date.getFullYear() % 100)}${pad(date.getMonth() + 1)}${pad(date.getDate())}_`
}

// Only the date seed, nothing typed after it: not a name yet.
export const isBarePrefix = (name) => /^\d{6}_$/.test(name)

// Maps by created_at, newest first; undated ones last. Returns a new array.
export function newestFirst(maps) {
  const t = (m) => Date.parse(m.created_at ?? '') || -Infinity
  return maps.slice().sort((a, b) => t(b) - t(a) || (a.name ?? '').localeCompare(b.name ?? ''))
}
