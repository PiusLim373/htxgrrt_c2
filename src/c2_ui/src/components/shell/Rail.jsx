// The left rail: Dashboard, Maps & Graphs, and Settings at the bottom.
const ICON = {
  dashboard: (
    <>
      <rect x="3" y="3" width="7" height="9" rx="1" />
      <rect x="14" y="3" width="7" height="5" rx="1" />
      <rect x="14" y="12" width="7" height="9" rx="1" />
      <rect x="3" y="16" width="7" height="5" rx="1" />
    </>
  ),
  maps: (
    <>
      <path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2Z" />
      <path d="M9 4v14M15 6v14" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" />
    </>
  ),
}

export const PAGES = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'maps', label: 'Maps and Graphs' },
  { id: 'settings', label: 'Settings', bottom: true },
]

function RailButton({ page, active, onClick }) {
  return (
    <button
      onClick={onClick}
      title={page.label}
      aria-label={page.label}
      aria-current={active ? 'page' : undefined}
      style={{
        width: 40, height: 40, borderRadius: 8, display: 'flex', alignItems: 'center', justifyContent: 'center',
        cursor: 'pointer', border: `1px solid ${active ? 'var(--accent-bright)' : 'transparent'}`,
        background: active ? 'color-mix(in srgb, var(--accent-bright) 18%, transparent)' : 'transparent',
        color: active ? 'var(--text-h)' : 'var(--text-dim)',
      }}
    >
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        {ICON[page.id]}
      </svg>
    </button>
  )
}

export function Rail({ page, onPage }) {
  const top = PAGES.filter((p) => !p.bottom)
  const bottom = PAGES.filter((p) => p.bottom)
  return (
    <nav
      style={{
        width: 56, flexShrink: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8,
        padding: '10px 0', borderRight: '1px solid var(--border)', background: 'var(--panel-bg)',
      }}
    >
      {top.map((p) => <RailButton key={p.id} page={p} active={page === p.id} onClick={() => onPage(p.id)} />)}
      <span style={{ flex: 1 }} />
      {bottom.map((p) => <RailButton key={p.id} page={p} active={page === p.id} onClick={() => onPage(p.id)} />)}
    </nav>
  )
}
