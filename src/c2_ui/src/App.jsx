import { useCallback, useEffect, useRef, useState } from 'react'
import { Assistant } from './components/assistant/Assistant'
import { Dashboard } from './components/Dashboard'
import { Clock } from './components/shell/Clock'
import { MapsAndGraphsPage } from './components/maps/MapsAndGraphsPage'
import { PAGES, Rail } from './components/shell/Rail'
import { SettingsPage } from './components/settings/SettingsPage'
import { FleetPage } from './components/fleet/FleetPage'
import { LogsPage } from './components/logs/LogsPage'
import { MissionAlerts } from './components/shell/MissionAlerts'
import { HubPage } from './components/missions/HubPage'
import { useFleet } from './services/fleet'
import { useCameras } from './hooks/useCameras'
import { confirmLeave } from './lib/leaveGuard'
import { pickSelected } from './lib/c2Select'

const PAGE_KEY = 'htxgrrt.c2.page'
const THEME_KEY = 'theme'
const SELECTED_KEY = 'htxgrrt.c2.selectedRobot'   // the Dashboard keeps it

export default function App() {
  const { robots, traffic, missions } = useFleet()
  const cams = useCameras(missions)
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
  const [mapsTab, setMapsTab] = useState(null)
  // The Workflows page's section, and the mission it shows
  const [hub, setHub] = useState({ section: null, opened: null })
  const goPage = (p) => confirmLeave(() => {
    if (p !== page) { setPage(p); return }
    setHomeTick((t) => t + 1)
    setMapsTab(null)
    setHub({ section: null, opened: null })
  })
  const openMission = useCallback((id) => confirmLeave(() => { setHub({ section: 'missions', opened: { id } }); setPage('missions') }), [])
  const [chatOpen, setChatOpen] = useState(false)
  // What the assistant is told about the screen
  const screen = useRef(null)
  screen.current = () => {
    const part = page === 'missions' ? hub.section : page === 'maps' ? mapsTab : null
    let saved = null
    try { saved = localStorage.getItem(SELECTED_KEY) } catch { /* none */ }
    return { page: PAGES.find((p) => p.id === page).label + (part ? `, ${part}` : ''), robot: pickSelected(robots, saved)?.robot_id ?? null }
  }
  const screenNow = useCallback(() => screen.current(), [])
  // The assistant opens or closes a robot's camera, on the Dashboard
  const showCamera = useCallback(({ target, on, camera }) => {
    if (!on) { cams.close(target); return { ok: true, message: `${target}'s camera is closed` } }
    cams.open(target, camera)
    let there = false
    confirmLeave(() => { there = true; setPage('dashboard') })
    return { ok: true, message: `${target}'s camera is on${there ? ' the Dashboard' : '. The Dashboard shows once the user leaves the open page, which has unsaved changes'}` }
  }, [cams])
  const onMissions = page === 'missions' && hub.section === 'missions'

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
        <Rail page={page} onPage={goPage} chatOpen={chatOpen} onChat={() => setChatOpen((v) => !v)} badges={{ missions: missions.filter((m) => m.need).length }} />
        <main style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', padding: 8 }}>
          {page === 'dashboard' && <Dashboard robots={robots} traffic={traffic} cams={cams} onOpenMission={openMission} onOpenGraphs={() => { setMapsTab('graphs'); setPage('maps') }} />}
          {page === 'maps' && <MapsAndGraphsPage tab={mapsTab} onTab={setMapsTab} homeTick={homeTick} />}
          {page === 'missions' && <HubPage {...hub} onSection={(section) => confirmLeave(() => setHub({ section, opened: null }))} onOpenMission={openMission} missions={missions} robots={robots} />}
          {page === 'fleet' && <FleetPage robots={robots} />}
          {page === 'logs' && <LogsPage robots={robots} missions={missions} onOpenMission={openMission} />}
          {page === 'settings' && <SettingsPage theme={theme} onTheme={setTheme} />}
        </main>
      </div>
      <MissionAlerts missions={missions} onOpen={openMission} showNeeds={!onMissions} />
      <Assistant open={chatOpen} onOpen={setChatOpen} screenNow={screenNow} onCamera={showCamera} onOpenMission={openMission} />
    </div>
  )
}
