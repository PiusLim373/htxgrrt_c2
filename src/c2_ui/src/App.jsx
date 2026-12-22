import { useEffect, useState } from 'react'
import { Dashboard } from './components/Dashboard'
import { Clock } from './components/shell/Clock'
import { MapsAndGraphsPage } from './components/maps/MapsAndGraphsPage'
import { PAGES, Rail } from './components/shell/Rail'
import { SettingsPage } from './components/settings/SettingsPage'
import { FleetPage } from './components/fleet/FleetPage'
import { LogsPage } from './components/logs/LogsPage'
import { MissionsPage } from './components/missions/MissionsPage'
import { useFleet } from './services/fleet'
import { confirmLeave } from './lib/leaveGuard'

const PAGE_KEY = 'htxgrrt.c2.page'
const THEME_KEY = 'theme'
const MAPS_TAB_KEY = 'htxgrrt.c2.mapsTab'

export default function App() {
  const { robots, traffic } = useFleet()
  const [theme, setTheme] = useState(() => localStorage.getItem(THEME_KEY) || 'dark')
  const [page, setPage] = useState(() => {
    const saved = localStorage.getItem(PAGE_KEY)
    return PAGES.some((p) => p.id === saved) ? saved : 'dashboard'
  })

  useEffect(() => {
    document.documentElement.className = theme === 'light' ? 'light' : ''
    localStorage.setItem(THEME_KEY, theme)
  }, [theme])
  useEffect(() => { localStorage.setItem(PAGE_KEY, page) }, [page])
  // Clicking the page you are on takes it back to its start (e.g. out of an editor to the managers)
  const [homeTick, setHomeTick] = useState(0)
  const goPage = (p) => confirmLeave(() => { if (p === page) setHomeTick((t) => t + 1); else setPage(p) })
  const [mapsTab, setMapsTab] = useState(() => (localStorage.getItem(MAPS_TAB_KEY) === 'maps' ? 'maps' : 'graphs'))
  useEffect(() => { localStorage.setItem(MAPS_TAB_KEY, mapsTab) }, [mapsTab])

  return (
    <div style={{ height: '100vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <header
        style={{
          display: 'flex', alignItems: 'center', gap: 16, padding: '8px 14px',
          borderBottom: '1px solid var(--border)', background: 'var(--panel-bg)',
        }}
      >
        <img src="/htx_logo.png" alt="" style={{ height: 22 }} />
        <span className="val-mono" style={{ fontSize: 13, color: 'var(--text-h)', letterSpacing: 1 }}>HTXGRRT C2</span>
        <span style={{ flex: 1 }} />
        <Clock />
      </header>
      <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
        <Rail page={page} onPage={goPage} />
        <main style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', padding: 8 }}>
          {page === 'dashboard' && <Dashboard robots={robots} traffic={traffic} onOpenGraphs={() => { setMapsTab('graphs'); setPage('maps') }} />}
          {page === 'maps' && <MapsAndGraphsPage tab={mapsTab} onTab={setMapsTab} homeTick={homeTick} />}
          {page === 'missions' && <MissionsPage />}
          {page === 'fleet' && <FleetPage robots={robots} />}
          {page === 'logs' && <LogsPage robots={robots} />}
          {page === 'settings' && <SettingsPage theme={theme} onTheme={setTheme} />}
        </main>
      </div>
    </div>
  )
}
