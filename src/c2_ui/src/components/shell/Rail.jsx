// The left rail: Home (the Dashboard), Maps & Graphs, Workflows (with Missions and Schedules), Fleet; the assistant's chat
// (over any page, so not one itself), Logs and Settings at the bottom.
const ICON = {
  dashboard: (
    <>
      <path d="M3.5 11 12 4l8.5 7" />
      <path d="M5.5 9.5V20h4.5v-5.5h4V20h4.5V9.5" />
    </>
  ),
  missions: (
    <>
      <rect x="3" y="3.5" width="8" height="6" rx="1.5" />
      <rect x="13" y="14.5" width="8" height="6" rx="1.5" />
      <path d="M7 9.5v5a3 3 0 0 0 3 3h3" />
    </>
  ),
  fleet: (
    <>
      <rect x="2.5" y="10" width="11" height="9" rx="2" />
      <path d="M6 14.5h.01M10 14.5h.01M8 10V7.5" />
      <circle cx="8" cy="6.3" r="1.1" />
      <path d="M15.5 12h4a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2h-4M18.5 12V9.5" />
      <circle cx="18.5" cy="8.3" r="1.1" />
    </>
  ),
  logs: (
    <>
      <path d="M6 3h9l4 4v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" />
      <path d="M14.5 3v4.5H19M8.5 12h7M8.5 15.5h7M8.5 19h4" />
    </>
  ),
  maps: (
    <>
      <path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2Z" />
      <path d="M9 4v14M15 6v14" />
    </>
  ),
  chat: (
    <>
      <path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v9a1.5 1.5 0 0 1-1.5 1.5H11l-4.5 4v-4h-1A1.5 1.5 0 0 1 4 14.5z" />
      <path d="M8 8.5h8M8 11.8h5" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" />
    </>
  ),
}

// The same flowchart for the page's own Workflows choice
export const FlowIcon = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {ICON.missions}
  </svg>
)

export const PAGES = [
  { id: 'dashboard', label: 'Home' },
  { id: 'maps', label: 'Maps and Graphs' },
  { id: 'missions', label: 'Workflows, Missions and Schedules' },
  { id: 'fleet', label: 'Fleet' },
  { id: 'logs', label: 'Logs', bottom: true },
  { id: 'settings', label: 'Settings', bottom: true },
]

const CHAT = { id: 'chat', label: 'Assistant', toggle: true }

function RailButton({ page, active, badge, onClick }) {
  return (
    <button
      onClick={onClick}
      data-guide={`rail.${page.id}`}
      title={page.label}
      aria-label={badge ? `${page.label}, ${badge} requesting intervention` : page.label}
      aria-current={active && !page.toggle ? 'page' : undefined}
      aria-pressed={page.toggle ? active : undefined}
      style={{
        position: 'relative', width: 40, height: 40, borderRadius: 8, display: 'flex', alignItems: 'center', justifyContent: 'center',
        cursor: 'pointer', border: `1px solid ${active ? 'var(--accent-bright)' : 'transparent'}`,
        background: active ? 'color-mix(in srgb, var(--accent-bright) 18%, transparent)' : 'transparent',
        color: active ? 'var(--text-h)' : 'var(--text-dim)',
      }}
    >
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        {ICON[page.id]}
      </svg>
      {badge > 0 && <span className="ms-badge">{badge}</span>}
    </button>
  )
}

// badges: { page id: count } to draw attention to
export function Rail({ page, onPage, chatOpen, onChat, badges = {} }) {
  const top = PAGES.filter((p) => !p.bottom)
  const bottom = PAGES.filter((p) => p.bottom)
  return (
    <nav
      style={{
        width: 56, flexShrink: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8,
        padding: '10px 0', borderRight: '1px solid var(--border)', background: 'var(--panel-bg)',
      }}
    >
      {top.map((p) => <RailButton key={p.id} page={p} badge={badges[p.id]} active={page === p.id} onClick={() => onPage(p.id)} />)}
      <span style={{ flex: 1 }} />
      <RailButton page={CHAT} active={chatOpen} onClick={onChat} />
      {bottom.map((p) => <RailButton key={p.id} page={p} active={page === p.id} onClick={() => onPage(p.id)} />)}
    </nav>
  )
}
