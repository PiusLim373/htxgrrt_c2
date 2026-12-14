// Shared table styles for the managers.
export const cell = { padding: '7px 10px', borderBottom: '1px solid var(--border)', textAlign: 'left', verticalAlign: 'middle' }
export const head = { ...cell, color: 'var(--text-dim)', fontWeight: 500, fontSize: 11, letterSpacing: '0.06em', whiteSpace: 'nowrap' }
export const small = { fontSize: 11, padding: '2px 9px' }
export const when = (iso) => (iso ? new Date(iso).toLocaleString() : '—')

// Short "how long ago": just now, 5 min ago, 3 h ago, 2 d ago, else the date.
export function ago(iso) {
  if (!iso) return '—'
  const t = new Date(iso).getTime()
  const s = (Date.now() - t) / 1000
  if (!Number.isFinite(s)) return '—'
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} d ago`
  return new Date(iso).toLocaleDateString()
}
