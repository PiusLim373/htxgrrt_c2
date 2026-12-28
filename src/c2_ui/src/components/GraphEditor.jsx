import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ResizeHandle } from './ui/ResizeHandle'
import { ZoomControls, ScaleBar, CoordReadout } from './ui/C2MapControls'
import { C2MapCanvas } from './widgets/C2MapCanvas'
import { C2PointsWidget } from './widgets/C2PointsWidget'
import { C2PinPopover } from './widgets/C2PinPopover'
import { C2PoiHoverCard, C2PoiViewer } from './widgets/C2PoiPhotos'
import { WarningModal } from './ui/WarningModal'
import { ConfirmModal } from './ui/Modal'
import { api } from '../lib/api'
import { pinUsers, workflowList } from '../lib/wfCheck'
import { degToRad, fitView, screenToWorld, worldToScreen } from '../lib/c2Coords'
import { isBarePrefix, newestFirst, todayPrefix } from '../lib/dates'
import {
  CheckIcon, EyeIcon, EyeOffIcon, LayersIcon, LockIcon, MoveIcon, PanelHideIcon, PanelIcon, RefreshIcon, RotateIcon,
  RotateLeftIcon, SaveIcon, WarnIcon,
} from './ui/Icons'
import { Btn, Pill, fieldStyle } from './ui/Page'
import { Spinner } from './dashboard/ui'
import { UnsavedModal } from './ui/UnsavedModal'
import { confirmLeave, setLeaveGuard } from '../lib/leaveGuard'
import { MapTag, ViewMenu } from './ui/ViewMenu'
import {
  defaultName, displayName, displayNumber, makePin, reindexOrder, routeOrder, withMapPoints,
} from '../lib/c2Pins'
import {
  applyMatch, autoPartner, isFollower, linkPair, matchedMaps, matchedSpot, mergeAlignments, movedCount,
  movePin as movedPin, offText, pairsOf, placeFollowers, setMatch, turnMap, turnPin, undecidedPairs, unlinkPair,
} from '../lib/c2PairMatch'
import {
  applyFrame, clearanceAt, composeFrames, framesOnto, invertFrame, linkKey, linksFromKeys, mapToMap, mapTurner, partnerOf, pinTurn,
  savedFrame, switchPair,
} from '../lib/c2Graph'
import { MAX_STITCH_PIXELS, matchMaps, scoreFrame, stitchMaps, stitchSize } from '../lib/c2Align'
import { combinedColor, distToSegment, drawGraphLayer, drawMapsOnto } from '../lib/c2GraphDraw'
import { useC2GraphStore, useRoutePhotos } from '../hooks/useC2GraphStore'
import { withRoutePhotos } from '../lib/c2Store'
import { useC2Maps, useMapViews } from '../hooks/useC2Maps'
import { ImportMapModal } from './ImportMapModal'
import '../navplan_tester/tester.css'

// Where graphs are made. A graph spans any number of C2's maps (by map_id): they show side by side,
// a click expands one to edit it, and Map Switch pairs join them. C2 only runs saved graphs.
// Changes are kept in this page until Save; leaving with unsaved ones asks first.

const NONE = []
const NO_ROTATIONS = {}
const NO_ALIGNMENTS = {}
const GRAPH_NAME_RE = /^[A-Za-z0-9_]+$/
const HISTORY_LIMIT = 200
const COALESCE_MS = 700
const LINK_HIT_PX = 7
const POI_HOVER_PX = 16
const HOVER_CARD_LINGER_MS = 250
const ZOOM_STEP = 1.4
// Matches the transitions in tester.css.
const SLIDE_MS = 220
// Dragging the points panel's edge this close to the right side hides it on release
const HIDE_EDGE_PX = 60
const SWITCH_LINE = '#60A5FA'
const BLANK_VIEW = { scale: 1, x: 0, y: 0 }

const STORE_STATUS = {
  loading: { text: 'loading…', color: 'var(--text-dim)' },
  saved: { text: '● saved', color: 'var(--success)' },
  dirty: { text: '● unsaved changes', color: 'var(--warning)' },
  saving: { text: 'saving…', color: 'var(--busy)' },
  failed: { text: '⚠ save failed', color: 'var(--danger)' },
  offline: { text: '⚠ storage offline', color: 'var(--danger)' },
}

const isTyping = (t) => Boolean(t) && (t.isContentEditable
  || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')

// Turns one map on screen, like rotating a photo. Display only: saved with the graph so C2
// shows the map the same way, never sent to the robot.
function RotateControl({ deg, onChange }) {
  const [open, setOpen] = useState(false)
  const set = (d) => onChange(Math.round((((d + 180) % 360) + 360) % 360 - 180))
  const stop = (e) => e.stopPropagation()
  return (
    <span style={{ position: 'relative', display: 'inline-flex' }} onClick={stop} onPointerDown={stop}>
      <button
        className="btn-icon val-mono"
        style={{ fontSize: 10, padding: '2px 7px', gap: 4, ...(open && { borderColor: 'var(--accent-bright)', color: 'var(--text-h)' }) }}
        onClick={() => setOpen((o) => !o)}
        title="Turn this map on screen only: the map itself and the robot are not changed"
        aria-expanded={open}
      >
        <RotateIcon size={11} />{deg}°
      </button>
      {open && (
        <div
          className="panel"
          style={{
            position: 'absolute', top: 'calc(100% + 6px)', right: 0, zIndex: 30, width: 272, padding: 12, borderRadius: 8,
            display: 'flex', flexDirection: 'column', gap: 10, boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
            textTransform: 'none', letterSpacing: 0, fontSize: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <span style={{ fontWeight: 600, color: 'var(--text-h)' }}>Turn on screen</span>
            <span style={{ flex: 1 }} />
            <span className="val-mono" style={{ fontSize: 13 }}>{deg}°</span>
          </div>
          <input type="range" min={-180} max={180} step={1} value={deg} onChange={(e) => set(Number(e.target.value))} aria-label="Angle" />
          <div style={{ display: 'flex', gap: 6 }}>
            <Btn small icon={RotateLeftIcon} onClick={() => set(deg - 90)} style={{ flex: 1 }}>90°</Btn>
            <Btn small onClick={() => set(deg - 1)} style={{ flex: 1 }}>−1°</Btn>
            <Btn small onClick={() => set(deg + 1)} style={{ flex: 1 }}>+1°</Btn>
            <Btn small icon={RotateIcon} onClick={() => set(deg + 90)} style={{ flex: 1 }}>90°</Btn>
          </div>
          <span style={{ fontSize: 11, color: 'var(--text-dim)', lineHeight: 1.45 }}>Only how C2 shows this map. The map and the robot are not changed.</span>
          <div style={{ display: 'flex', gap: 6 }}>
            <Btn small onClick={() => set(0)}>Reset</Btn>
            <span style={{ flex: 1 }} />
            <Btn small primary onClick={() => setOpen(false)}>Done</Btn>
          </div>
        </div>
      )}
    </span>
  )
}

// One step of the Stacked View panel (apply, adjust, save as one map): an inset box.
function StackSection({ icon: Icon, title, children }) {
  return (
    <div
      style={{
        margin: '0 12px 12px', padding: 10, borderRadius: 6, display: 'flex', flexDirection: 'column', gap: 8,
        border: '1px solid color-mix(in srgb, var(--accent-bright) 45%, transparent)',
        background: 'color-mix(in srgb, var(--accent-bright) 7%, transparent)',
      }}
    >
      <span style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 600, color: 'var(--text-h)' }}>
        {Icon && <span style={{ color: 'var(--accent-bright)', display: 'inline-flex' }}><Icon size={14} /></span>}
        <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</span>
      </span>
      {children}
    </div>
  )
}

const StackFooter = ({ children }) => (
  <div style={{ display: 'flex', alignItems: 'center', gap: 6, paddingTop: 8, borderTop: '1px solid var(--border)' }}>{children}</div>
)

// How one map sits on the reference: matching, matched (by walls or by hand), or rough.
function MatchPill({ running, res, placing, frame, aligns, draft, map }) {
  if (running) return <Pill tone="busy"><Spinner size={9} />Matching</Pill>
  if (res?.error) return <Pill tone="warn" icon={WarnIcon}>No match</Pill>
  if (res?.weak) return <Pill tone="warn" icon={WarnIcon} title="Too weak to use">Weak {Math.round(res.score * 100)}%</Pill>
  if (placing) return <Pill tone="busy" icon={MoveIcon}>Placing</Pill>
  if (frame?.source === 'walls') {
    const parent = frame.parent
    const saved = aligns[`${map}|${parent}`] ?? aligns[`${parent}|${map}`]
    const pct = saved?.score != null ? ` ${Math.round(saved.score * 100)}%` : ''
    if (draft?.[`${map}|${parent}`] ?? draft?.[`${parent}|${map}`]) {
      return <Pill tone="idle" title="Matched, not applied yet">Not applied{pct}</Pill>
    }
    return saved?.hand
      ? <Pill tone="ok" icon={MoveIcon} title="Placed by hand">By hand{pct}</Pill>
      : <Pill tone="ok" icon={CheckIcon} title="Walls matched">Walls{pct}</Pill>
  }
  return <Pill title="Placed roughly from the Map Switch pins">Rough</Pill>
}

// C2's maps (by map_id), with the way in for new ones: Import from robot.
// A map's picture beside the row the pointer (or keyboard focus) is on. at: the row's screen rect.
function MapPreview({ map, at }) {
  const W = 300
  const H = 240
  const left = at.right + 10 + W < window.innerWidth ? at.right + 10 : Math.max(8, at.left - W - 10)
  const top = Math.min(Math.max(8, at.top + at.height / 2 - H / 2), window.innerHeight - H - 8)
  const res = map.resolution ?? 0.05
  return (
    <div
      className="panel"
      style={{
        position: 'fixed', left, top, width: W, zIndex: 60, padding: 8, pointerEvents: 'none',
        display: 'flex', flexDirection: 'column', gap: 6, boxShadow: '0 10px 24px rgba(0,0,0,0.55)',
      }}
    >
      <div style={{ height: H - 52, background: 'var(--map-unknown)', borderRadius: 4, overflow: 'hidden' }}>
        <img
          src={`/api/maps2d/${encodeURIComponent(map.map_id)}/image`}
          alt=""
          style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }}
        />
      </div>
      <div className="val-mono c2-ellipsis" style={{ fontSize: 12, color: 'var(--text-h)' }}>{map.name}</div>
      <div className="val-mono" style={{ fontSize: 10, color: 'var(--text-dim)' }}>
        {map.width && map.height ? `${(map.width * res).toFixed(1)} × ${(map.height * res).toFixed(1)} m · ` : ''}{res} m/px
      </div>
    </div>
  )
}

function MapChecklist({ maps, chosen, onToggle, onImport, exclude = NONE }) {
  const [preview, setPreview] = useState(null)   // null | { map, at }
  const shown = newestFirst(maps ?? []).filter((m) => !exclude.includes(m.map_id))
  const importBtn = onImport && (
    <button className="btn-icon" style={{ fontSize: 11, padding: '5px 10px', alignSelf: 'flex-start' }} onClick={onImport}>
      ⇩ Import from robot
    </button>
  )
  if (maps === null) return <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>Reading the map store…</div>
  if (shown.length === 0) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>
          {maps.length ? 'No more maps in C2.' : 'No maps in C2 yet: import one from a robot.'}
        </div>
        {importBtn}
      </div>
    )
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }} onMouseLeave={() => setPreview(null)}>
      {importBtn}
      {preview && <MapPreview map={preview.map} at={preview.at} />}
      {shown.map((m) => {
        const on = chosen.includes(m.map_id)
        const show = (e) => setPreview({ map: m, at: e.currentTarget.getBoundingClientRect() })
        return (
          <label
            key={m.map_id}
            onMouseEnter={show}
            onFocus={show}
            onBlur={() => setPreview(null)}
            className="flex items-center gap-2"
            style={{
              padding: '6px 8px', borderRadius: 4, cursor: 'pointer',
              border: `1px solid ${on ? 'var(--accent-bright)' : 'var(--border)'}`,
              background: on ? 'color-mix(in srgb, var(--accent-bright) 14%, transparent)' : 'transparent',
            }}
          >
            <input type="checkbox" checked={on} onChange={() => onToggle(m.map_id)} />
            <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
              <span className="val-mono" style={{ fontSize: 12, color: 'var(--text-h)', wordBreak: 'break-all' }}>{m.name}</span>
              <span className="val-mono" style={{ fontSize: 10, color: 'var(--text-dim)' }}>
                {m.map_id.slice(0, 8)} · {m.width}×{m.height} px{m.created_at ? ` · ${m.created_at.slice(0, 10)}` : ''}
              </span>
            </span>
          </label>
        )
      })}
    </div>
  )
}

// A new graph: its name and maps. Opening an existing one is Graph Manager's job.
function NewGraphForm({ graphs, maps, onCreate, onImport }) {
  const [name, setName] = useState(todayPrefix)
  const [chosen, setChosen] = useState([])
  const nameTaken = graphs.some((g) => g.name === name)
  const named = GRAPH_NAME_RE.test(name) && !isBarePrefix(name)
  const ready = named && !nameTaken && chosen.length > 0
  const card = { flex: 1, minWidth: 320, maxWidth: 560, display: 'flex', flexDirection: 'column', overflow: 'hidden' }

  return (
    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 24, display: 'flex', gap: 20, justifyContent: 'center', flexWrap: 'wrap', alignItems: 'flex-start' }}>
      <div className="panel" style={card}>
        <div className="panel-header"><span>NEW GRAPH</span></div>
        <div data-guide="graph.form" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontSize: 12, color: 'var(--text-dim)', lineHeight: 1.5 }}>
            Name the graph and pick the maps it covers. Pick several to join them with Map
            Switches. You can add more maps later.
          </div>
          <input
            value={name}
            autoFocus
            onChange={(e) => setName(e.target.value.replace(/[^A-Za-z0-9_]/g, ''))}
            onFocus={(e) => e.target.setSelectionRange(e.target.value.length, e.target.value.length)}
            onKeyDown={(e) => { if (e.key === 'Enter' && ready) onCreate(name, chosen) }}
            placeholder={`${todayPrefix()}graph_name`}
            className="val-mono"
            style={{
              width: '100%', padding: '7px 9px', borderRadius: 4, border: '1px solid var(--border)',
              background: 'var(--bg)', color: 'var(--text-h)', fontSize: 13, outline: 'none',
            }}
          />
          {nameTaken && <div style={{ fontSize: 11, color: '#F87171' }}>A graph with that name already exists.</div>}
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text-dim)' }}>
            MAPS · {chosen.length} picked
          </div>
          <MapChecklist
            maps={maps}
            chosen={chosen}
            onToggle={(n) => setChosen((c) => (c.includes(n) ? c.filter((x) => x !== n) : [...c, n]))}
            onImport={onImport}
          />
          <button
            className="btn-icon"
            style={{ fontSize: 12, padding: '8px 12px', borderColor: 'var(--accent-bright)', color: 'var(--text-h)' }}
            data-guide="graph.create"
            disabled={!ready}
            onClick={() => onCreate(name, chosen)}
            title={!named ? 'Finish the name first' : !chosen.length ? 'Pick at least one map' : undefined}
          >
            Create {named ? name : 'graph'}{chosen.length ? ` on ${chosen.length} map${chosen.length > 1 ? 's' : ''}` : ''} ▶
          </button>
        </div>
      </div>

    </div>
  )
}

// graphId: the graph to edit, or null for the new-graph form. onClose: back to Graph Manager.
export function GraphEditor({ graphId = null, onClose }) {
  const { graphs, updateGraphs, status: storeStatus, dirtyIds, save, discard, rebase } = useC2GraphStore({ manual: true })
  const [openId, setOpenId] = useState(graphId)
  const entry = openId ? graphs.find((g) => g.id === openId) ?? null : null
  const graphMaps = entry?.maps ?? NONE
  const { maps, byId, label, images, error: mapError, refresh, gridFor } = useC2Maps(graphMaps)
  const [importing, setImporting] = useState(false)
  const importModal = <ImportMapModal open={importing} onClose={() => setImporting(false)} onImported={refresh} />


  const pins = entry?.pins ?? NONE
  const links = entry?.links ?? NONE
  const rotations = entry?.rotations ?? NO_ROTATIONS
  // How maps sit on each other, found by matching walls in the combined view (c2Align).
  const alignments = entry?.alignments ?? NO_ALIGNMENTS
  const [focusMap, setFocusMap] = useState(null)
  const [selectedId, setSelectedId] = useState(null)
  const [placingType, setPlacingType] = useState(null)
  const [linkMode, setLinkMode] = useState(false)
  const [linkStart, setLinkStart] = useState(null)
  const [selectedLink, setSelectedLink] = useState(null)
  const [renaming, setRenaming] = useState(null)
  const [hover, setHover] = useState(null)
  const [showNames, setShowNames] = useState(true)
  const [addingMaps, setAddingMaps] = useState(null)
  const editable = Boolean(entry)
  const dirty = Boolean(entry && dirtyIds.has(entry.id))

  // -- graph edits ---------------------------------------------------------
  const editGraph = useCallback((fn) => {
    updateGraphs((prev) => prev.map((g) => (g.id === openId
      ? { ...g, ...fn(g), updatedAt: new Date().toISOString() }
      : g)))
  }, [openId, updateGraphs])

  const pinsRef = useRef(pins)
  useEffect(() => { pinsRef.current = pins }, [pins])
  const alignRef = useRef(alignments)
  useEffect(() => { alignRef.current = alignments }, [alignments])
  const historyRef = useRef({ past: [], future: [], key: null, at: 0 })
  const [history, setHistory] = useState({ past: 0, future: 0 })

  const resetHistory = useCallback((next) => {
    historyRef.current = { past: [], future: [], key: null, at: 0 }
    setHistory({ past: 0, future: 0 })
    pinsRef.current = next
  }, [])

  const writePins = useCallback((next, aligns = alignRef.current) => {
    const same = aligns === alignRef.current
    pinsRef.current = next
    alignRef.current = aligns
    editGraph(() => ({ pins: next, ...(!same && { alignments: aligns }) }))
  }, [editGraph])

  // One undoable step. Switches on auto match follow their first one after every edit, so the
  // pins shown are always the pins saved. `aligns`: a new wall match taken with it.
  const mutate = useCallback((key, updater, aligns = alignRef.current) => {
    const prev = pinsRef.current
    const next = placeFollowers(updater(prev), aligns)
    if (next === prev && aligns === alignRef.current) return
    const h = historyRef.current
    const now = performance.now()
    if (!(key !== null && h.key === key && now - h.at < COALESCE_MS)) {
      h.past.push({ pins: prev, alignments: alignRef.current })
      if (h.past.length > HISTORY_LIMIT) h.past.shift()
      h.future = []
      setHistory({ past: h.past.length, future: 0 })
    }
    h.key = key
    h.at = now
    writePins(next, aligns)
  }, [writePins])

  const stepHistory = useCallback((from, to) => {
    const h = historyRef.current
    if (h[from].length === 0) return
    h[to].push({ pins: pinsRef.current, alignments: alignRef.current })
    const restored = h[from].pop()
    h.key = null
    setHistory({ past: h.past.length, future: h.future.length })
    if (!restored.pins.some((p) => p.id === selectedId)) setSelectedId(null)
    writePins(restored.pins, restored.alignments)
  }, [writePins, selectedId])
  const undo = useCallback(() => stepHistory('past', 'future'), [stepHistory])
  const redo = useCallback(() => stepHistory('future', 'past'), [stepHistory])

  const setLinks = useCallback((fn) => editGraph((g) => ({ links: fn(g.links ?? []) })), [editGraph])

  const clearTools = useCallback(() => {
    setSelectedId(null)
    setPlacingType(null)
    setLinkMode(false)
    setLinkStart(null)
    setSelectedLink(null)
    setRenaming(null)
  }, [])

  const createGraph = useCallback((name, mapNames) => {
    const g = {
      id: `g_${Date.now().toString(36)}`,
      name,
      maps: mapNames,
      pins: [],
      links: [],
      updatedAt: new Date().toISOString(),
    }
    updateGraphs((prev) => [...prev, g])
    save(g)
    setOpenId(g.id)
    resetHistory([])
    clearTools()
    setFocusMap(mapNames.length === 1 ? mapNames[0] : null)
  }, [updateGraphs, save, resetHistory, clearTools])

  // The graph Graph Manager opened arrives once the store has loaded: start its undo history
  // from what it holds then. A graph that has gone (deleted elsewhere) closes the editor.
  const restored = useRef(false)
  useEffect(() => {
    if (restored.current || !openId || storeStatus === 'loading') return
    restored.current = true
    const g = graphs.find((x) => x.id === openId)
    if (g) resetHistory(g.pins)
    else onClose?.()
  }, [openId, graphs, storeStatus, resetHistory, onClose])

  const closeGraph = useCallback(() => {
    setOpenId(null)
    setFocusMap(null)
    resetHistory([])
    clearTools()
    setAddingMaps(null)
    onClose?.()
  }, [resetHistory, clearTools, onClose])

  // -- save / discard / leave ---------------------------------------------
  const [saveError, setSaveError] = useState('')
  const saveNow = useCallback(async () => {
    if (!entry) return false
    setSaveError('')
    const ok = await save(entry.id)
    if (!ok) setSaveError('Not saved: C2 storage did not accept it. Try again.')
    return ok
  }, [entry, save])
  const discardNow = useCallback(() => {
    if (!entry) return
    const saved = discard(entry.id)
    resetHistory(saved?.pins ?? [])
    clearTools()
    setSaveError('')
  }, [entry, discard, resetHistory, clearTools])

  // Leaving with unsaved changes asks first: inside C2 through the guard, closing the tab through
  // the browser's own prompt.
  const [askLeave, setAskLeave] = useState(null)
  const [leaveBusy, setLeaveBusy] = useState(false)
  useEffect(() => {
    if (!dirty) return undefined
    setLeaveGuard((proceed) => setAskLeave({ proceed }))
    const onUnload = (e) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', onUnload)
    return () => { setLeaveGuard(null); window.removeEventListener('beforeunload', onUnload) }
  }, [dirty])
  const leaveAfter = (proceed) => { setAskLeave(null); setLeaveBusy(false); proceed() }
  const saveAndLeave = async () => {
    setLeaveBusy(true)
    if (await saveNow()) leaveAfter(askLeave.proceed)
    else setLeaveBusy(false)
  }
  const discardAndLeave = () => { discardNow(); leaveAfter(askLeave.proceed) }

  // Mapping points of every map in the graph, added once they are known. Not an undoable step:
  // history is patched so an undo cannot take them away again.
  // Mapping POIs deleted from this graph are left out (the map files keep them).
  const mapsKey = graphMaps.join('|')
  const hidden = entry?.hiddenPois ?? NONE
  const hiddenKey = hidden.join('|')
  useEffect(() => {
    if (!entry || !maps) return
    const entries = graphMaps.map((n) => byId.get(n)).filter(Boolean)
    const next = withMapPoints(pinsRef.current, entries, hidden)
    if (next === pinsRef.current) return
    const h = historyRef.current
    const patch = (s) => ({ ...s, pins: withMapPoints(s.pins, entries, hidden) })
    h.past = h.past.map(patch)
    h.future = h.future.map(patch)
    writePins(next)
    // Not the user's change: the saved copy gets them too, so opening a graph leaves nothing unsaved
    rebase(entry.id, (sv) => ({ pins: withMapPoints(sv.pins, entries, sv.hiddenPois ?? []) }))
  }, [entry?.id, mapsKey, maps, byId, hiddenKey]) // eslint-disable-line react-hooks/exhaustive-deps

  // An undo can bring a deleted mapping POI back into the pins: then it is no longer deleted.
  useEffect(() => {
    if (!entry || !hidden.some((id) => pins.some((p) => p.id === id))) return
    editGraph((g) => ({ hiddenPois: (g.hiddenPois ?? []).filter((id) => !g.pins.some((p) => p.id === id)) }))
  }, [entry, hidden, pins, editGraph])

  const restoreMapPois = useCallback(() => editGraph(() => ({ hiddenPois: [] })), [editGraph])

  const addMaps = useCallback((names) => {
    if (!names.length) return
    editGraph((g) => ({ maps: [...g.maps, ...names.filter((n) => !g.maps.includes(n))] }))
    setAddingMaps(null)
    setFocusMap(null)
  }, [editGraph])

  // Workflows that send robots to a point: deleting it asks first. The graph still decides.
  const [workflows, setWorkflows] = useState(NONE)
  useEffect(() => {
    const read = () => api('/api/c2/workflows').then(setWorkflows).catch(() => {})
    read()
    window.addEventListener('focus', read)
    return () => window.removeEventListener('focus', read)
  }, [])

  // Asks first, in the dashboard's own warning dialog: it cannot be undone.
  const [askRemove, setAskRemove] = useState(null)
  const requestRemoveMap = useCallback((name) => {
    const count = pinsRef.current.filter((p) => p.map === name && p.source !== 'mapping').length
    const users = pinUsers(workflows, openId, pinsRef.current.filter((p) => p.map === name).map((p) => p.id))
    setAskRemove({ name, count, users })
  }, [workflows, openId])

  const removeMap = useCallback((name) => {
    setAskRemove(null)
    const gone = new Set(pinsRef.current.filter((p) => p.map === name).map((p) => p.id))
    const kept = pinsRef.current.filter((p) => !gone.has(p.id))
      .map((p) => (p.pair && gone.has(p.pair) ? { ...p, pair: null, match: undefined } : p))
    resetHistory(kept)
    editGraph((g) => ({
      maps: g.maps.filter((m) => m !== name),
      pins: kept,
      links: (g.links ?? []).filter((k) => !k.split('|').some((id) => gone.has(id))),
    }))
    clearTools()
    setFocusMap((f) => (f === name ? null : f))
  }, [editGraph, resetHistory, clearTools])

  // -- pins ----------------------------------------------------------------
  // Where a switch's pair would go on each map matched to its own, and whether that spot is free.
  const spotsFor = useCallback((pin) => matchedMaps(pin.map, graphMaps, alignRef.current).flatMap((m) => {
    const g = gridFor(m)
    return g ? [{ map: m, free: clearanceAt(matchedSpot(pin, m, alignRef.current), g.grid, g.info) > 0 }] : []
  }), [graphMaps, gridFor])

  const addPin = useCallback((map, type, world) => {
    let placedId = null
    mutate(null, (prev) => {
      const pin = { ...makePin(type, world, prev), map }
      placedId = pin.id
      const spots = type === 'map_switch' ? spotsFor(pin) : NONE
      return spots.length === 1 && spots[0].free
        ? autoPartner([...prev, pin], pin.id, spots[0].map, alignRef.current)
        : [...prev, pin]
    })
    if (placedId) setSelectedId(placedId)
  }, [mutate, spotsFor])

  const movePin = useCallback((id, world) => {
    mutate(`move:${id}`, (prev) => movedPin(prev, id, world))
  }, [mutate])

  const updatePin = useCallback((id, patch) => {
    mutate(`edit:${id}:${Object.keys(patch).join(',')}`, (prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)))
  }, [mutate])

  const setYaw = useCallback((id, yaw) => {
    mutate(`yaw:${id}`, (prev) => turnPin(prev, id, yaw, rotations, alignments))
  }, [mutate, rotations, alignments])

  // Same rules as the navplan tester's setType: a switch always has a heading, and leaving
  // the switch type drops its link.
  const setPinType = useCallback((id, type) => {
    mutate(null, (prev) => prev.map((p) => {
      if (p.id !== id || p.type === type || p.source === 'mapping') return p
      const next = { ...p, type }
      if (type === 'action' && !next.action) next.action = { description: '' }
      if (type === 'map_switch') {
        next.pair = null
        if (!next.headingSet) Object.assign(next, { yaw: 0, headingSet: true, headingDefault: true })
      } else {
        delete next.pair
        delete next.match
      }
      return next
    }))
  }, [mutate])

  const removePin = useCallback((id) => {
    mutate(null, (prev) => (prev.some((p) => p.id === id) ? reindexOrder(prev.filter((p) => p.id !== id)) : prev))
    // A mapping POI would come straight back from the map files: remember it is deleted here.
    if (id.startsWith('poi_')) {
      editGraph((g) => ({ hiddenPois: [...new Set([...(g.hiddenPois ?? []), id])] }))
    }
    setSelectedId((cur) => (cur === id ? null : cur))
    setRenaming((cur) => (cur?.id === id ? null : cur))
  }, [mutate, editGraph])

  const [askPin, setAskPin] = useState(null)
  const requestRemovePin = useCallback((id) => {
    const pin = pinsRef.current.find((p) => p.id === id)
    const users = pinUsers(workflows, openId, [id])
    if (pin && users.length) setAskPin({ id, name: displayName(pin, pinsRef.current), users })
    else removePin(id)
  }, [workflows, openId, removePin])

  const pairSwitch = useCallback((id, otherId) => {
    mutate(null, (prev) => linkPair(prev, id, otherId, rotations, alignments))
  }, [mutate, rotations, alignments])

  const unpairSwitch = useCallback((id) => mutate(null, (prev) => unlinkPair(prev, id)), [mutate])

  const matchSwitch = useCallback((id, on) => {
    mutate(null, (prev) => setMatch(prev, id, on, alignRef.current))
  }, [mutate])

  const beginRename = useCallback((id) => {
    const pin = pinsRef.current.find((p) => p.id === id)
    if (!pin || pin.source === 'mapping') return
    setPlacingType(null)
    setSelectedId(id)
    setRenaming({ id, draft: pin.label })
  }, [])

  const commitRename = useCallback(() => {
    setRenaming((cur) => {
      if (cur) updatePin(cur.id, { label: cur.draft.trim() })
      return null
    })
  }, [updatePin])

  // -- derived -------------------------------------------------------------
  const ownPins = useMemo(() => pins.filter((p) => p.source !== 'mapping'), [pins])
  const mapPoints = useMemo(() => pins.filter((p) => p.source === 'mapping'), [pins])
  // Names and numbers count over the whole graph, every map, so each map shows the same ones.
  // Photos C2 took of this route's own POIs ride along as `poi`, as mapping POIs carry theirs.
  const { photos } = useRoutePhotos(entry?.id ?? null)
  const named = useMemo(() => withRoutePhotos(
    pins.map((p) => ({ ...p, name: displayName(p, pins), number: displayNumber(p, pins), locked: isFollower(pins, p) })),
    photos, entry?.id,
  ), [pins, photos, entry?.id])
  const withPhotos = useMemo(() => named.filter((p) => p.poi), [named])

  const partners = useMemo(() => {
    const out = new Map()
    for (const p of pins) {
      const o = partnerOf(pins, p)
      if (o) out.set(p.id, { id: o.id, map: o.map, name: displayName(o, pins) })
    }
    return out
  }, [pins])

  const linksByMap = useMemo(() => {
    const out = new Map()
    for (const m of graphMaps) {
      const g = gridFor(m)
      out.set(m, linksFromKeys(named.filter((p) => p.map === m), links, g?.grid ?? null, g?.info ?? byId.get(m)))
    }
    return out
  }, [graphMaps, named, links, gridFor, byId])

  const selected = selectedId ? pins.find((p) => p.id === selectedId) ?? null : null
  const candidates = useMemo(() => (selected?.type === 'map_switch' && !partners.has(selected.id)
    ? named.filter((p) => p.type === 'map_switch' && p.map !== selected.map && !partners.has(p.id))
      .map((p) => ({ id: p.id, name: p.name, map: p.map, x: p.x, y: p.y }))
    : NONE), [selected, partners, named])

  // -- views, one per map --------------------------------------------------
  const setRotation = useCallback((m, deg) => {
    const next = { ...rotations, [m]: deg }
    const turned = turnMap(pinsRef.current, m, next, alignments)
    pinsRef.current = turned
    editGraph(() => ({ rotations: next, pins: turned }))
  }, [rotations, alignments, editGraph])
  // Combined view: every map joined by two or more switch pairs, laid onto one base map. View
  // only; nothing about the route, the maps or the robot changes.
  const [combinedOn, setCombinedOn] = useState(null)
  const combinedBase = combinedOn && graphMaps.includes(combinedOn) ? combinedOn : null
  const shownMaps = useMemo(() => (combinedBase ? [combinedBase] : focusMap ? [focusMap] : graphMaps),
    [combinedBase, focusMap, graphMaps])
  const rotOf = useCallback((m) => degToRad(rotations[m]), [rotations])
  // Fitted once, then kept where the user left it (useMapViews).
  const { views, sizes, viewSetter, sizeSetter } = useMapViews(entry?.id ?? null, shownMaps, byId, images, rotOf)

  const toScreenOn = useCallback((m, p) => worldToScreen(p.x, p.y, byId.get(m), views[m] ?? BLANK_VIEW), [byId, views])

  const expand = useCallback((m) => {
    setCombinedOn(null)
    setFocusMap(m)
    setPlacingType(null)
    setLinkMode(false)
    setLinkStart(null)
    setSelectedLink(null)
  }, [])

  // -- sidebar (the tester's) ----------------------------------------------
  const pageRef = useRef(null)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [sidebarW, setSidebarW] = useState(380)
  // -- selection and linking -----------------------------------------------
  const selectPoint = useCallback((id) => {
    // A clicked pin's details are in the side panel, so make sure it is showing.
    if (id && !linkMode) setSidebarOpen(true)
    setSelectedLink(null)
    if (!linkMode) { setSelectedId(id); return }
    if (!id) { setLinkStart(null); return }
    const start = linkStart ? pinsRef.current.find((p) => p.id === linkStart) : null
    const to = pinsRef.current.find((p) => p.id === id)
    // Links stay on one map. Across maps, two Map Switches clicked in a row become a pair
    // (or stop being one); any other click on another map starts a new chain there.
    if (start && to && start.map !== to.map && start.type === 'map_switch' && to.type === 'map_switch') {
      if (partnerOf(pinsRef.current, start)?.id === to.id) unpairSwitch(start.id)
      else pairSwitch(start.id, to.id)
      setLinkStart(id)
      setSelectedId(id)
      return
    }
    if (!start || linkStart === id || start.map !== to?.map) { setLinkStart(id); setSelectedId(id); return }
    const key = linkKey(linkStart, id)
    setLinks((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]))
    setLinkStart(id)
    setSelectedId(id)
  }, [linkMode, linkStart, setLinks, pairSwitch, unpairSwitch])

  const handleEmptyClick = useCallback((m, pt) => {
    if (linkMode) { setLinkStart(null); return true }
    const byId = new Map(named.map((p) => [p.id, p]))
    let best = null
    let bestD = LINK_HIT_PX
    for (const l of linksByMap.get(m) ?? NONE) {
      const a = byId.get(l.a)
      const b = byId.get(l.b)
      if (!a || !b) continue
      const d = distToSegment(pt, toScreenOn(m, a), toScreenOn(m, b))
      if (d < bestD) { best = l; bestD = d }
    }
    if (!best) { setSelectedLink(null); return false }
    setSelectedLink(best.key)
    setSelectedId(null)
    return true
  }, [linkMode, named, linksByMap, toScreenOn])

  const selectFromList = useCallback((pin) => {
    if (!pin) { setSelectedId(null); return }
    if (focusMap && pin.map !== focusMap) expand(pin.map)
    setSelectedId(pin.id)
  }, [focusMap, expand])

  // -- keyboard ------------------------------------------------------------
  useEffect(() => {
    if (!entry) return undefined
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (dirty) saveNow()
        return
      }
      if (isTyping(e.target)) return
      if (e.key === 'Escape') { clearTools(); return }
      const mod = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()
      if (mod && (key === 'y' || (key === 'z' && e.shiftKey))) { e.preventDefault(); redo() }
      else if (mod && key === 'z') { e.preventDefault(); undo() }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && editable && selected) {
        e.preventDefault()
        if (!askPin) requestRemovePin(selected.id)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [entry, clearTools, undo, redo, requestRemovePin, askPin, editable, selected, dirty, saveNow])

  // -- POI photos (expanded map) -------------------------------------------
  const [viewerId, setViewerId] = useState(null)
  const hoveredMapPoint = useMemo(() => {
    if (!hover || viewerId || !byId.get(hover.map)) return null
    const h = toScreenOn(hover.map, hover)
    return withPhotos.find((p) => p.map === hover.map
      && Math.hypot(toScreenOn(hover.map, p).x - h.x, toScreenOn(hover.map, p).y - h.y) <= POI_HOVER_PX) ?? null
  }, [hover, viewerId, withPhotos, toScreenOn, byId])
  const [cardId, setCardId] = useState(null)
  const onCardRef = useRef(false)
  useEffect(() => {
    if (hoveredMapPoint) { setCardId(hoveredMapPoint.id); return undefined }
    if (viewerId) { setCardId(null); return undefined }
    const t = setTimeout(() => { if (!onCardRef.current) setCardId(null) }, HOVER_CARD_LINGER_MS)
    return () => clearTimeout(t)
  }, [hoveredMapPoint, viewerId])
  const cardPoint = withPhotos.find((p) => p.id === cardId) ?? null
  const viewerPoint = withPhotos.find((p) => p.id === viewerId) ?? null

  // -- switch pairs drawn across the grid ----------------------------------
  const gridRef = useRef(null)
  const bodyRefs = useRef(new Map())
  const [bodyRects, setBodyRects] = useState({})
  useLayoutEffect(() => {
    const host = gridRef.current
    if (!host) return
    const base = host.getBoundingClientRect()
    const next = {}
    for (const m of shownMaps) {
      const el = bodyRefs.current.get(m)
      if (!el) continue
      const r = el.getBoundingClientRect()
      next[m] = { x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height }
    }
    setBodyRects((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
  }, [shownMaps, sizes])

  const pairLines = useMemo(() => {
    if (focusMap || combinedBase) return NONE
    const out = []
    for (const p of pins) {
      const o = partners.get(p.id)
      if (!o || p.id > o.id) continue
      const other = pins.find((q) => q.id === o.id)
      const ra = bodyRects[p.map]
      const rb = bodyRects[other.map]
      if (!ra || !rb || !byId.get(p.map) || !byId.get(other.map)) continue
      const a = toScreenOn(p.map, p)
      const b = toScreenOn(other.map, other)
      out.push({ key: p.id, x1: ra.x + a.x, y1: ra.y + a.y, x2: rb.x + b.x, y2: rb.y + b.y })
    }
    return out
  }, [focusMap, combinedBase, pins, partners, bodyRects, byId, toScreenOn])

  // -- combined view -------------------------------------------------------
  // Wall matches found here but not applied: shown, never saved until Apply.
  const [draft, setDraft] = useState(null)
  const shownAligns = useMemo(() => mergeAlignments(alignments, draft), [alignments, draft])
  const baseFrames = useMemo(() => (combinedBase ? framesOnto(pins, combinedBase, graphMaps, shownAligns) : null),
    [combinedBase, pins, graphMaps, shownAligns])

  // Placing a map by hand: `rel` is the draft of where it sits on the map it is joined to
  // (map -> parent). While it is open it stands in for the saved one.
  const [adjust, setAdjust] = useState(null)
  useEffect(() => { setAdjust(null) }, [combinedBase, entry?.id])
  const frames = useMemo(() => {
    if (!baseFrames || !adjust) return baseFrames
    return framesOnto(pins, combinedBase, graphMaps,
      mergeAlignments(shownAligns, { [`${adjust.map}|${adjust.parent}`]: adjust.rel }))
  }, [baseFrames, adjust, shownAligns, pins, combinedBase, graphMaps])

  // A move T (in base-map coordinates) applied to a map joined to `parent`, on top of `fromRel`.
  const movedRelOn = useCallback((parent, T, fromRel) => {
    const P = baseFrames.get(parent)
    return composeFrames(invertFrame(P), composeFrames(T, composeFrames(P, fromRel)))
  }, [baseFrames])
  const movedRel = useCallback((T, fromRel) => movedRelOn(adjust.parent, T, fromRel), [movedRelOn, adjust])

  // Sliders: turn, and left-right / down-up as seen on screen, all measured from `base` (where
  // the map was when the sliders were last at zero). Dragging, matching or Reset re-zero them.
  const SLIDERS_ZERO = { turnDeg: 0, right: 0, up: 0 }
  const withSliders = (a, patch) => {
    const n = { ...a, ...patch, score: null, matched: false }
    const shift = {
      turn: 0,
      tx: n.rightDir.x * n.right + n.upDir.x * n.up,
      ty: n.rightDir.y * n.right + n.upDir.y * n.up,
    }
    n.rel = movedRelOn(n.parent, composeFrames(shift, turnAbout(n.turnDeg, n.pivot)), n.base)
    return n
  }
  const startAdjust = useCallback((m) => {
    const parent = baseFrames?.get(m)?.parent
    const f = parent && mapToMap(pinsRef.current, m, parent, shownAligns)
    if (!f) return
    const info = byId.get(combinedBase)
    const view = views[combinedBase] ?? BLANK_VIEW
    const at = (x, y) => screenToWorld(x, y, info, view)
    const o = at(0, 0)
    const unit = (p, sign) => {
      const d = { x: (p.x - o.x) * sign, y: (p.y - o.y) * sign }
      const len = Math.hypot(d.x, d.y) || 1
      return { x: d.x / len, y: d.y / len }
    }
    const rel = { turn: f.turn, tx: f.tx, ty: f.ty }
    setAdjust({
      map: m, parent, rel, base: rel, start: rel, ...SLIDERS_ZERO, score: null, matched: false,
      pivot: viewCentre(), rightDir: unit(at(1, 0), 1), upDir: unit(at(0, 1), -1),
    })
  }, [baseFrames, shownAligns, byId, combinedBase, views]) // eslint-disable-line react-hooks/exhaustive-deps
  const turnAbout = (deg, pivot) => {
    const a = degToRad(deg)
    const c = Math.cos(a)
    const s = Math.sin(a)
    return { turn: a, tx: pivot.x - (c * pivot.x - s * pivot.y), ty: pivot.y - (s * pivot.x + c * pivot.y) }
  }
  const viewCentre = () => {
    const size = sizes[combinedBase] ?? { width: 0, height: 0 }
    return screenToWorld(size.width / 2, size.height / 2, byId.get(combinedBase), views[combinedBase] ?? BLANK_VIEW)
  }

  const adjustDrag = useRef(null)
  const adjustHandlers = adjust && combinedBase ? {
    onPointerDown: (e) => {
      e.currentTarget.setPointerCapture(e.pointerId)
      const r = e.currentTarget.getBoundingClientRect()
      const pt = { x: e.clientX - r.left, y: e.clientY - r.top }
      const info = byId.get(combinedBase)
      const view = views[combinedBase] ?? BLANK_VIEW
      adjustDrag.current = { startRel: adjust.rel, start: screenToWorld(pt.x, pt.y, info, view), sx: pt.x, pivot: viewCentre(), info, view }
    },
    onPointerMove: (e) => {
      const d = adjustDrag.current
      if (!d) return
      const r = e.currentTarget.getBoundingClientRect()
      const pt = { x: e.clientX - r.left, y: e.clientY - r.top }
      // Shift+drag turns (0.2° per pixel sideways); a plain drag moves.
      const T = e.shiftKey
        ? turnAbout((pt.x - d.sx) * 0.2, d.pivot)
        : (() => { const w = screenToWorld(pt.x, pt.y, d.info, d.view); return { turn: 0, tx: w.x - d.start.x, ty: w.y - d.start.y } })()
      setAdjust((a) => { if (!a) return a; const rel = movedRel(T, d.startRel); return { ...a, rel, base: rel, ...SLIDERS_ZERO, score: null, matched: false } })
    },
    onPointerUp: (e) => {
      adjustDrag.current = null
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    },
    onWheel: (e) => {
      const r = e.currentTarget.getBoundingClientRect()
      const mx = e.clientX - r.left
      const my = e.clientY - r.top
      const factor = Math.exp(-e.deltaY * 0.0015)
      viewSetter(combinedBase)((v) => {
        const next = Math.min(40, Math.max(0.05, v.scale * factor))
        return { ...v, scale: next, x: mx - (mx - v.x) * (next / v.scale), y: my - (my - v.y) * (next / v.scale) }
      })
    },
  } : null

  const adjustImgs = adjust && {
    to: { img: images.get(adjust.parent), info: byId.get(adjust.parent) },
    from: { img: images.get(adjust.map), info: byId.get(adjust.map) },
  }
  const matchFromHere = () => {
    const pair = switchPair(pinsRef.current, adjust.map, adjust.parent)
    if (!pair || !adjustImgs.to.img || !adjustImgs.from.img) return
    const r = matchMaps(adjustImgs.to, adjustImgs.from, pair.a, pair.b, adjust.rel, 8)
    if (r) {
      const rel = { turn: r.turn, tx: r.tx, ty: r.ty }
      setAdjust((a) => a && { ...a, rel, base: rel, ...SLIDERS_ZERO, score: r.score, matched: true })
    }
    else setAdjust((a) => a && { ...a, score: 0, matched: false })
  }
  // -- save as one map --------------------------------------------------------
  // The lined-up maps stitched into one and saved to C2's map store as a new map (new map_id;
  // names may repeat). Mapping POIs are not carried: C2's maps hold none.
  const [stitch, setStitch] = useState(null)
  const openStitch = () => {
    const base = byId.get(combinedBase)
    setStitch({ name: `${entry.name}_stitched`.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 120), res: base?.resolution ?? 0.05, phase: 'edit', message: '' })
  }
  const stitchPreview = stitch && frames ? stitchSize(frames, byId, stitch.res) : null
  const stitchTaken = stitch ? (maps ?? []).some((m) => m.name === stitch.name) : false
  const saveStitch = async () => {
    if (!frames || !stitch?.name) return
    setStitch((st) => ({ ...st, phase: 'saving', message: 'Stitching…' }))
    try {
      const out = await stitchMaps(frames, images, byId, stitch.res)
      const form = new FormData()
      form.append('png', out.blob, `${stitch.name}.png`)
      form.append('name', stitch.name)
      form.append('meta', JSON.stringify({ resolution: out.resolution, origin: out.origin }))
      const res = await fetch('/api/maps2d', { method: 'POST', body: form })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error || `save failed (${res.status})`)
      refresh()
      setStitch((st) => ({
        ...st, phase: 'done',
        message: `Saved ${stitch.name} (${body.map_id.slice(0, 8)}): ${out.width}×${out.height} px, about ${Math.round(out.width * out.resolution)} × ${Math.round(out.height * out.resolution)} m. It is in the map list now.`,
      }))
    } catch (err) {
      setStitch((st) => ({ ...st, phase: 'edit', message: `Not saved: ${err.message}` }))
    }
  }

  const adjustKey = adjust && `${adjust.map}|${adjust.parent}`
  const adjustMoves = useMemo(() => (adjust ? movedCount(pins, applyMatch(pins,
    mergeAlignments(alignments, { [adjustKey]: adjust.rel }), [[adjust.map, adjust.parent]])) : 0),
  [adjust, adjustKey, pins, alignments])
  const saveAdjust = () => {
    const sc = adjustImgs.to.img && adjustImgs.from.img ? scoreFrame(adjustImgs.to, adjustImgs.from, adjust.rel) : null
    const next = mergeAlignments(alignments, { [adjustKey]: { ...adjust.rel, score: sc ?? 0, hand: !adjust.matched } })
    mutate(null, (prev) => applyMatch(prev, next, [[adjust.map, adjust.parent]]), next)
    const rest = Object.entries(draft ?? {}).filter(([k]) => k !== adjustKey && k !== `${adjust.parent}|${adjust.map}`)
    setDraft(rest.length ? Object.fromEntries(rest) : null)
    setAdjust(null)
  }

  // Finds how every joined map sits on the map it is joined to, by matching walls about their
  // switch pair. Only shown (draft) until applied; a weak match is not offered.
  const [aligning, setAligning] = useState(null)
  const lineUpByWalls = useCallback(() => {
    if (!frames) return
    const jobs = [...frames].filter(([m, f]) => m !== combinedBase && f.parent)
    if (!jobs.length) return
    setAligning({ running: true, results: {} })
    // Lets "Matching walls…" paint before the search holds the page for a moment.
    setTimeout(() => {
      const found = {}
      const results = {}
      for (const [m, f] of jobs) {
        const to = f.parent
        const pair = switchPair(pinsRef.current, m, to)
        if (!pair || !images.get(m) || !images.get(to)) { results[m] = { error: 'not ready (map still loading?)' }; continue }
        const byPins = mapToMap(pinsRef.current, m, to, {})
        const r = matchMaps(
          { img: images.get(to), info: byId.get(to) }, { img: images.get(m), info: byId.get(m) },
          pair.a, pair.b, byPins?.source === 'pins' ? byPins : null,
        )
        if (!r) { results[m] = { error: 'too little shared area with walls to match' }; continue }
        results[m] = { score: r.score }
        if (r.score < 0.25) { results[m].weak = true; continue }
        const saved = savedFrame(alignments, m, to)
        if (saved && ['turn', 'tx', 'ty'].every((k) => Math.abs(saved[k] - r[k]) < 1e-6)) continue
        found[`${m}|${to}`] = { turn: r.turn, tx: r.tx, ty: r.ty, score: r.score }
      }
      if (Object.keys(found).length) setDraft((d) => mergeAlignments(d ?? {}, found))
      setAligning({ running: false, results })
    }, 50)
  }, [frames, combinedBase, alignments, images, byId])

  // What Apply would do: every linked pair between maps matched here.
  const matchedPairs = useMemo(() => (frames
    ? pairsOf(named).filter(([a, b]) => frames.has(a.map) && frames.has(b.map) && savedFrame(shownAligns, a.map, b.map))
    : NONE), [frames, named, shownAligns])
  const applyPins = useCallback((prev) => applyMatch(prev, shownAligns, matchedPairs.map(([a, b]) => [a.map, b.map])),
    [shownAligns, matchedPairs])
  const applyMoves = useMemo(() => movedCount(pins, applyPins(pins)), [pins, applyPins])
  const toApply = Boolean(draft) || matchedPairs.some(([a, b]) => !a.match && offText(a, b, shownAligns))
  const applyDraft = () => {
    mutate(null, applyPins, shownAligns)
    setDraft(null)
  }

  const autoMatched = useRef(new Set())
  // Opening or closing Combined starts afresh: what was not applied is gone.
  const combinedOpen = Boolean(combinedBase)
  useEffect(() => {
    setDraft(null)
    setAligning(null)
    autoMatched.current = new Set()
  }, [combinedOpen, entry?.id])

  // Matched once by itself when the combined view opens on maps not yet matched.
  useEffect(() => {
    if (!frames || aligning?.running || adjust) return
    const pending = [...frames].filter(([m, f]) => m !== combinedBase && f.source !== 'walls')
    if (!pending.length || pending.some(([m, f]) => !images.get(m) || !images.get(f.parent))) return
    const key = `${entry?.id}|${combinedBase}|${pending.map(([m]) => m).join(',')}`
    if (autoMatched.current.has(key)) return
    autoMatched.current.add(key)
    lineUpByWalls()
  }, [frames, combinedBase, images, aligning, adjust, entry?.id, lineUpByWalls])
  const combinedPins = useMemo(() => {
    if (!frames) return NONE
    const out = []
    for (const [m, f] of frames) {
      for (const p of named) {
        if (p.map !== m) continue
        out.push({
          ...p,
          ...applyFrame(f, p),
          yaw: (p.yaw ?? 0) + f.turn,
          ...(p.type === 'map_switch' && !partners.has(p.id) && { unpaired: true }),
        })
      }
    }
    return out
  }, [frames, named, partners])
  const combinedLinks = useMemo(() => (frames ? linksFromKeys(combinedPins, links, null, null) : NONE),
    [frames, combinedPins, links])
  const notJoined = frames ? graphMaps.filter((m) => !frames.has(m)) : NONE
  const combinedMismatch = frames ? Math.max(0, ...[...frames.values()].map((f) => f.mismatchM)) : 0
  const colorOf = (m) => combinedColor(graphMaps, m)

  const drawCombined = (ctx, toScreen) => {
    drawMapsOnto(ctx, toScreen, frames, combinedBase, images, byId, colorOf)
    drawGraphLayer(ctx, toScreen, { points: combinedPins, links: combinedLinks, selectedKey: null, pending: null, accent })
  }

  const [sliding, setSliding] = useState(false)
  const slideTimer = useRef(null)
  useEffect(() => () => clearTimeout(slideTimer.current), [])
  const toggleSidebar = useCallback(() => {
    clearTimeout(slideTimer.current)
    setSliding(true)
    setSidebarOpen((o) => !o)
    slideTimer.current = setTimeout(() => setSliding(false), SLIDE_MS + 50)
  }, [])
  const resizeSidebar = useCallback((pct) => {
    const width = pageRef.current?.getBoundingClientRect().width
    if (width) setSidebarW(Math.round(width * (1 - pct)))
  }, [])
  // Dragged to the right edge (within HIDE_EDGE_PX): let go there hides the panel, which reopens
  // at the width it had before that drag.
  const dragStartW = useRef(null)
  const [edgeArmed, setEdgeArmed] = useState(false)
  const nearEdge = useCallback((raw) => {
    const width = pageRef.current?.getBoundingClientRect().width
    return Boolean(width) && raw * width > width - HIDE_EDGE_PX
  }, [])
  const startSidebarDrag = useCallback(() => { dragStartW.current = sidebarW }, [sidebarW])
  const dragSidebar = useCallback((raw) => setEdgeArmed(nearEdge(raw)), [nearEdge])
  const endSidebarDrag = useCallback((raw) => {
    setEdgeArmed(false)
    if (!nearEdge(raw)) return
    if (dragStartW.current) setSidebarW(dragStartW.current)
    toggleSidebar()
  }, [nearEdge, toggleSidebar])

  // -- render --------------------------------------------------------------
  if (!entry && openId && storeStatus === 'loading') {
    return (
      <div className="panel flex flex-col" style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
        <div className="panel-header"><span>PATH EDITOR</span></div>
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-dim)', fontSize: 13 }}>
          Opening the graph…
        </div>
      </div>
    )
  }

  if (!entry) {
    return (
      <div className="panel flex flex-col" style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
        <div className="panel-header" style={{ justifyContent: 'flex-start', gap: 10 }}>
          <button className="btn-icon" style={{ fontSize: 11, padding: '2px 10px', textTransform: 'none', letterSpacing: 0 }} onClick={() => onClose?.()}>
            ← All graphs
          </button>
          <span>GRAPH EDITOR</span>
        </div>
        {importModal}
        <NewGraphForm
          graphs={graphs}
          maps={maps}
          onImport={() => setImporting(true)}
          onCreate={createGraph}
        />
      </div>
    )
  }

  const store = STORE_STATUS[dirty && storeStatus !== 'saving' ? 'dirty' : storeStatus]
  const cols = Math.ceil(Math.sqrt(shownMaps.length || 1))
  const rows = Math.ceil((shownMaps.length || 1) / cols)
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent-bright').trim() || '#7C3AED'
  const popPin = selected && selected.source !== 'mapping' && !linkMode ? selected : null
  const renamingPin = renaming ? pins.find((p) => p.id === renaming.id) : null

  // How the selected switch's two maps are turned, for its card: from the pins when two linked
  // pairs allow it, else from the ↻ angles.
  const toDeg = (r) => Math.round(((((r * 180) / Math.PI) + 540) % 360) - 180)
  const turnInfoFor = (pin) => {
    const o = partners.get(pin.id)
    if (!o) return null
    const walls = savedFrame(alignments, pin.map, o.map)
    const score = alignments[`${pin.map}|${o.map}`]?.score ?? alignments[`${o.map}|${pin.map}`]?.score
    if (walls) {
      return { from: pin.map, to: o.map, fromWalls: true, score, fromPins: true, pairs: 1,
        turnDeg: toDeg(walls.turn), mismatchM: 0,
        linedUp: Math.abs(toDeg(walls.turn - mapTurner([], rotations)(pin.map, o.map))) <= 1 }
    }
    const t = pinTurn(pins, pin.map, o.map)
    return {
      from: pin.map,
      to: o.map,
      fromPins: Boolean(t),
      pairs: t?.pairs ?? 1,
      turnDeg: toDeg(t ? t.turn : mapTurner(pins, rotations, alignments)(pin.map, o.map)),
      mismatchM: t?.mismatchM ?? 0,
      // Already lined up when the ↻ angles agree with the pins to within a degree.
      linedUp: t ? Math.abs(toDeg(t.turn - mapTurner([], rotations)(pin.map, o.map))) <= 1 : true,
    }
  }
  // Who places the selected pair's second switch, for its card.
  const matchInfoFor = (pin) => {
    const o = named.find((p) => p.id === partners.get(pin.id)?.id)
    if (!o) return null
    if (!savedFrame(alignments, pin.map, o.map)) return { state: 'unmatched' }
    const second = pin.match === 'follow' ? pin : pin.match === 'lead' ? o : null
    const g = second && gridFor(second.map)
    return {
      state: pin.match ?? 'undecided',
      off: offText(pin, o, alignments),
      blockedMap: g && clearanceAt(second, g.grid, g.info) === 0 ? second.map : null,
    }
  }
  const undecided = undecidedPairs(named, alignments)
  const openCombined = (m) => { clearTools(); setCombinedOn(m) }

  // Turns map `to` so it looks the same way round as map `from`, by the turn from the pins.
  const lineUpWith = (info) => {
    setRotation(info.to, Math.round(((((rotations[info.from] ?? 0) + info.turnDeg) + 540) % 360) - 180))
  }

  // Cards and labels belong to one map, so each tile draws its own over its canvas.
  const tileOverlays = (m) => {
    const bounds = sizes[m] ?? { width: 0, height: 0 }
    const link = selectedLink ? (linksByMap.get(m) ?? NONE).find((x) => x.key === selectedLink) : null
    const la = link && named.find((p) => p.id === link.a)
    const lb = link && named.find((p) => p.id === link.b)
    return (
      <>
        {cardPoint?.map === m && (
          <C2PoiHoverCard
            point={cardPoint}
            at={toScreenOn(m, cardPoint)}
            mapName={m}
            bounds={bounds}
          />
        )}

        {la && lb && (() => {
          const sa = toScreenOn(m, la)
          const sb = toScreenOn(m, lb)
          return (
            <div
              className="val-mono"
              style={{
                position: 'absolute', left: (sa.x + sb.x) / 2, top: (sa.y + sb.y) / 2 - 14,
                transform: 'translate(-50%, -100%)', zIndex: 5, display: 'flex', alignItems: 'center',
                gap: 8, padding: '4px 8px', borderRadius: 4, fontSize: 11, whiteSpace: 'nowrap',
                border: '1px solid var(--accent-bright)', background: 'var(--panel-bg)', color: 'var(--text-h)',
              }}
            >
              <span>
                {la.name} ↔ {lb.name} · {link.len.toFixed(1)} m
                {link.crossesWall && <span style={{ color: '#D97706' }}> · crosses a wall</span>}
              </span>
              <button
                className="btn-icon"
                style={{ fontSize: 11, padding: '2px 8px', borderColor: '#DC2626', color: '#DC2626' }}
                onClick={() => { setLinks((prev) => prev.filter((k) => k !== link.key)); setSelectedLink(null) }}
              >
                ✕ Remove link
              </button>
            </div>
          )
        })()}

        {renamingPin?.map === m && (() => {
          const at = toScreenOn(m, renamingPin)
          return (
            <input
              autoFocus
              value={renaming.draft}
              placeholder={defaultName(renamingPin, pins)}
              onChange={(e) => setRenaming((cur) => (cur ? { ...cur, draft: e.target.value } : cur))}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { e.preventDefault(); commitRename() }
                if (e.key === 'Escape') { e.preventDefault(); setRenaming(null) }
              }}
              className="val-mono"
              style={{
                position: 'absolute', left: at.x, top: at.y - 22, transform: 'translate(-50%, -100%)',
                width: 150, padding: '4px 6px', borderRadius: 4, border: '1px solid var(--accent-bright)',
                background: 'var(--panel-bg)', color: 'var(--text-h)', fontSize: 12, textAlign: 'center',
                outline: 'none', zIndex: 7,
              }}
            />
          )
        })()}
      </>
    )
  }

  return (
    <div ref={pageRef} style={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
      {importModal}
      <C2PoiViewer point={viewerPoint} mapName={viewerPoint?.map} onClose={() => setViewerId(null)} />
      <UnsavedModal
        open={Boolean(askLeave)}
        name={entry.name}
        busy={leaveBusy}
        error={askLeave ? saveError : ''}
        onSave={saveAndLeave}
        onDiscard={discardAndLeave}
        onStay={() => { setAskLeave(null); setLeaveBusy(false) }}
      />
      <WarningModal
        open={Boolean(askRemove)}
        heading="REMOVE MAP"
        title={askRemove ? `Remove ${label(askRemove.name)} from ${entry.name}` : ''}
        body={askRemove ? `Its ${askRemove.count} point${askRemove.count === 1 ? '' : 's'} and their links go too, once you save.${askRemove.users.length ? ` Used by ${workflowList(askRemove.users)}: those skills will ask for a new waypoint.` : ''}` : ''}
        onConfirm={() => removeMap(askRemove.name)}
        onCancel={() => setAskRemove(null)}
      />
      <ConfirmModal
        open={Boolean(askPin)}
        title="WAYPOINT IN USE"
        danger
        confirmLabel="Delete anyway"
        body={askPin ? `${askPin.name} is used by ${workflowList(askPin.users)}. If you delete it and save, ${askPin.users.length === 1 ? 'that workflow' : 'those workflows'} will ask for a new waypoint.` : ''}
        onCancel={() => setAskPin(null)}
        onConfirm={() => { removePin(askPin.id); setAskPin(null) }}
      />

      <div className="panel flex flex-col" style={{ flex: 1, minWidth: 0, overflow: 'hidden' }}>
        <div className="panel-header" style={{ gap: 10 }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <button
              className="btn-icon"
              style={{ fontSize: 11, padding: '2px 10px', textTransform: 'none', letterSpacing: 0 }}
              onClick={() => confirmLeave(closeGraph)}
              data-guide="graph.back"
              title="Back to Graph Manager"
            >
              ← All graphs
            </button>
            <span>GRAPH EDITOR</span>
            <span className="val-mono" style={{ color: 'var(--text-h)', fontSize: 12 }}>{entry.name}</span>
            {store && <span className="val-mono" style={{ fontSize: 10, color: store.color }}>{store.text}</span>}
          </span>
        </div>

        {/* Map bar: every map of the graph, the grid, and adding maps. */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 8px', borderBottom: '1px solid var(--border)', flexWrap: 'wrap', position: 'relative' }}>
          <ViewMenu
            mode={combinedBase ? 'stacked' : focusMap ? 'map' : 'overview'}
            current={focusMap}
            maps={graphMaps.map((m) => ({
              id: m, label: label(m),
              tags: <MapTag tone="dim">{ownPins.filter((p) => p.map === m).length} pts</MapTag>,
              onRemove: () => requestRemoveMap(m),
            }))}
            onOverview={() => { setCombinedOn(null); setFocusMap(null); clearTools() }}
            onStacked={() => openCombined(combinedBase ?? focusMap ?? graphMaps[0])}
            onMap={expand}
            stackedHint="Lay the maps on top of each other, joined by their Map Switch pairs, to check they line up"
          />
          <button
            className="btn-icon"
            style={{ fontSize: 11, padding: '4px 10px', ...(addingMaps && { borderColor: 'var(--accent-bright)' }) }}
            onClick={() => setAddingMaps((a) => (a ? null : []))}
          >
            ＋ Add map
          </button>
          <span style={{ flex: 1 }} />
          <button
            className={showNames ? 'btn-icon' : 'btn-icon c2-hint-flash'}
            style={{ fontSize: 11, padding: '4px 10px', display: 'inline-flex', alignItems: 'center', gap: 6 }}
            onClick={() => setShowNames((v) => !v)}
            aria-pressed={!showNames}
            title={showNames ? 'Hide the point names on the maps' : 'Point names are hidden: show them again'}
          >
            {showNames ? <EyeOffIcon size={13} /> : <EyeIcon size={13} />}
            {showNames ? 'Hide Names' : 'Show Names'}
          </button>
          <button
            className={sidebarOpen ? 'btn-icon' : 'btn-icon c2-hint-flash'}
            style={{ fontSize: 11, padding: '4px 10px', display: 'inline-flex', alignItems: 'center', gap: 6 }}
            onClick={toggleSidebar}
            aria-expanded={sidebarOpen}
            aria-controls="path-editor-sidebar"
            title={sidebarOpen ? 'Hide the points panel' : 'Bring the points panel back'}
          >
            {sidebarOpen ? <PanelHideIcon size={13} /> : <PanelIcon size={13} />}
            {sidebarOpen ? 'Hide Points Panel' : 'Show Points Panel'}
          </button>

          {addingMaps && (
            <div
              className="panel"
              style={{
                position: 'absolute', top: 'calc(100% + 4px)', left: 8, zIndex: 20, width: 360, maxHeight: 420,
                display: 'flex', flexDirection: 'column', boxShadow: '0 6px 18px rgba(0,0,0,0.45)',
              }}
            >
              <div className="panel-header">
                <span>ADD MAPS TO {entry.name}</span>
                <button className="btn-icon" style={{ fontSize: 11, padding: '3px 8px' }} onClick={refresh} title="Re-read C2's map store" aria-label="Re-read C2's map store"><RefreshIcon size={12} /></button>
              </div>
              <div style={{ padding: 10, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <MapChecklist
                  maps={maps}
                  chosen={addingMaps}
                  exclude={graphMaps}
                  onToggle={(n) => setAddingMaps((c) => (c.includes(n) ? c.filter((x) => x !== n) : [...c, n]))}
                  onImport={() => setImporting(true)}
                />
                <div style={{ display: 'flex', gap: 6 }}>
                  <button className="btn-icon" style={{ flex: 1, fontSize: 11, padding: '6px 10px' }} onClick={() => setAddingMaps(null)}>Cancel</button>
                  <button
                    className="btn-icon"
                    style={{ flex: 2, fontSize: 11, padding: '6px 10px', borderColor: 'var(--accent-bright)', color: 'var(--text-h)' }}
                    disabled={!addingMaps.length}
                    onClick={() => addMaps(addingMaps)}
                  >
                    Add {addingMaps.length || ''} map{addingMaps.length === 1 ? '' : 's'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {mapError && <div style={{ padding: '4px 10px', fontSize: 11, color: '#F87171' }}>{mapError}</div>}
        {!combinedBase && undecided.map(({ a, b, off }) => (
          <div
            key={a.id}
            style={{
              display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '6px 10px', fontSize: 12,
              color: '#FBBF24', borderBottom: '1px solid var(--border)', background: 'color-mix(in srgb, #FBBF24 10%, transparent)',
            }}
          >
            <span style={{ display: 'inline-flex', flexShrink: 0 }}><WarnIcon size={15} /></span>
            <span style={{ flex: 1, minWidth: 240 }}>
              {a.name} and {b.name} are {off} the wall match of their maps. C2 sends no route through
              them until you choose.
            </span>
            <button
              className="btn-icon"
              style={{ fontSize: 11, padding: '4px 10px', borderColor: 'var(--accent-bright)', color: 'var(--text-h)' }}
              onClick={() => matchSwitch(a.id, true)}
              title={`Auto match on: ${b.name} moves to the matched spot and follows ${a.name}`}
            >
              Use the wall match
            </button>
            <button
              className="btn-icon"
              style={{ fontSize: 11, padding: '4px 10px' }}
              onClick={() => matchSwitch(a.id, false)}
              title="Auto match off: both pins stay where you put them and are sent like that"
            >
              Keep my pins
            </button>
          </div>
        ))}

        <div style={{ flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden' }}>
          {graphMaps.length === 0 ? (
            <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-dim)', fontSize: 13 }}>
              This graph has no maps. Press ＋ Add map above.
            </div>
          ) : (
            <div
              ref={gridRef}
              style={{
                position: 'absolute', inset: 0, display: 'grid', gap: 6, padding: focusMap || combinedBase ? 0 : 6,
                gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
                gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`,
              }}
            >
              {shownMaps.map((m) => {
                const info = byId.get(m)
                const mapPins = named.filter((p) => p.map === m)
                  .map((p) => (p.type === 'map_switch' && !partners.has(p.id) ? { ...p, unpaired: true } : p))
                const mapLinks = linksByMap.get(m) ?? NONE
                const from = linkMode && linkStart ? named.find((p) => p.id === linkStart && p.map === m) : null
                const drawUnder = (ctx, toScreen) => drawGraphLayer(ctx, toScreen, {
                  points: mapPins,
                  links: mapLinks,
                  selectedKey: selectedLink,
                  pending: from && hover?.map === m ? { from, to: hover } : null,
                  accent,
                })
                return (
                  <div
                    key={m}
                    className={focusMap || combinedBase ? undefined : 'panel'}
                    style={{ display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0, overflow: 'hidden' }}
                  >
                    {!focusMap && !combinedBase && (
                      <div
                        className="panel-header"
                        onClick={() => expand(m)}
                        style={{ cursor: 'pointer' }}
                        title={`Expand ${label(m)} to edit it`}
                      >
                        <span className="val-mono" style={{ textTransform: 'none' }}>{label(m)}</span>
                        <span className="val-mono" style={{ fontSize: 10, color: 'var(--text-dim)', display: 'flex', alignItems: 'center', gap: 8 }}>
                          <RotateControl deg={rotations[m] ?? 0} onChange={(d) => setRotation(m, d)} />
                          {ownPins.filter((p) => p.map === m).length} pts · ⤢ expand
                        </span>
                      </div>
                    )}
                    <div
                      ref={(el) => { if (el) bodyRefs.current.set(m, el); else bodyRefs.current.delete(m) }}
                      style={{ flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden' }}
                    >
                      {info ? (
                        <C2MapCanvas
                          info={info}
                          image={images.get(m) ?? null}
                          pins={combinedBase ? combinedPins : mapPins}
                          selectedId={selectedId}
                          placingType={editable && !combinedBase ? placingType : null}
                          editable={editable && !combinedBase}
                          view={views[m] ?? BLANK_VIEW}
                          robot={null}
                          onViewChange={viewSetter(m)}
                          onPlace={(type, world) => addPin(m, type, world)}
                          onSelect={combinedBase ? setSelectedId : selectPoint}
                          onMovePin={movePin}
                          onSetYaw={setYaw}
                          onRename={editable ? beginRename : undefined}
                          onHover={(w) => setHover(w ? { ...w, map: m } : null)}
                          onSizeChange={sizeSetter(m)}
                          drawUnder={combinedBase ? drawCombined : drawUnder}
                          onEmptyClick={(pt) => handleEmptyClick(m, pt)}
                          showNames={showNames}
                        />
                      ) : (
                        <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-dim)', fontSize: 12, textAlign: 'center', padding: 16 }}>
                          {maps === null ? 'Reading the map store…' : `${label(m)} is not in C2's map store.`}
                        </div>
                      )}
                      {info && !combinedBase && tileOverlays(m)}
                      {info && !images.get(m) && (
                        <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-dim)', fontSize: 12, pointerEvents: 'none' }}>
                          Loading {label(m)}…
                        </div>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          {pairLines.length > 0 && (
            <svg style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none', zIndex: 3 }}>
              {pairLines.map((l) => (
                <g key={l.key}>
                  <line x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} stroke={SWITCH_LINE} strokeWidth="2" strokeDasharray="6 5" opacity="0.85" />
                  <circle cx={l.x1} cy={l.y1} r="4" fill={SWITCH_LINE} />
                  <circle cx={l.x2} cy={l.y2} r="4" fill={SWITCH_LINE} />
                </g>
              ))}
            </svg>
          )}

          {adjustHandlers && (
            <div
              {...adjustHandlers}
              style={{ position: 'absolute', inset: 0, zIndex: 3, cursor: 'move', touchAction: 'none' }}
              title="Drag to move · Shift+drag to turn · wheel to zoom"
            />
          )}
          {combinedBase && byId.get(combinedBase) && (
            <>
              <div
                className="panel"
                style={{
                  position: 'absolute', top: 10, left: 10, zIndex: 6, width: 'min(380px, calc(100% - 20px))', borderRadius: 8,
                  display: 'flex', flexDirection: 'column', fontSize: 12, boxShadow: '0 8px 24px rgba(0,0,0,0.35)', overflow: 'hidden',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '9px 12px', borderBottom: '1px solid var(--border)' }}>
                  <span style={{ color: 'var(--accent-bright)', display: 'inline-flex' }}><LayersIcon size={15} /></span>
                  <span style={{ fontWeight: 600, color: 'var(--text-h)' }}>Stacked View</span>
                  <span style={{ flex: 1 }} />
                  <RotateControl deg={rotations[combinedBase] ?? 0} onChange={(d) => setRotation(combinedBase, d)} />
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '10px 12px' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span style={{ color: 'var(--text-dim)', width: 64 }}>Reference</span>
                    <select
                      value={combinedBase}
                      onChange={(e) => setCombinedOn(e.target.value)}
                      className="val-mono"
                      style={{ ...fieldStyle, flex: 1, padding: '4px 8px' }}
                    >
                      {graphMaps.map((m) => <option key={m} value={m}>{label(m)}</option>)}
                    </select>
                  </label>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    {graphMaps.filter((m) => frames?.has(m)).map((m) => {
                      const base = m === combinedBase
                      const res = aligning?.results?.[m]
                      return (
                        <div key={m} style={{ display: 'flex', flexDirection: 'column', gap: 3, padding: '5px 0' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 24 }}>
                            <span style={{ width: 14, height: 4, borderRadius: 2, flexShrink: 0, background: base ? 'var(--text-h)' : colorOf(m) }} />
                            <span className="val-mono" style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={label(m)}>
                              {label(m)}
                            </span>
                            {base ? <Pill title="The other maps are laid onto this one">Reference</Pill> : <MatchPill
                              running={aligning?.running}
                              res={res}
                              placing={adjust?.map === m}
                              frame={frames.get(m)}
                              aligns={shownAligns}
                              draft={draft}
                              map={m}
                            />}
                            {!base && !adjust && !aligning?.running && (
                              <Btn small icon={MoveIcon} onClick={() => startAdjust(m)} title="Move and turn this map by hand until the walls sit on top of each other">
                                Adjust
                              </Btn>
                            )}
                          </div>
                          {!base && !aligning?.running && res?.error && (
                            <span style={{ paddingLeft: 22, fontSize: 11, color: 'var(--warning)' }}>Couldn't match: {res.error}</span>
                          )}
                          {!base && !aligning?.running && res?.weak && (
                            <span style={{ paddingLeft: 22, fontSize: 11, color: 'var(--text-dim)' }}>Too weak to use: place it by hand with Adjust.</span>
                          )}
                        </div>
                      )
                    })}
                  </div>
                  <span style={{ fontSize: 11.5, color: 'var(--text-dim)', lineHeight: 1.45 }}>
                    C2 lines the maps up by matching their walls. Walls should sit on top of each other.
                  </span>
                  {combinedMismatch > 0.2 && [...(frames?.values() ?? [])].some((f) => f.source === 'pins') && (
                    <span style={{ display: 'flex', gap: 6, fontSize: 11.5, color: 'var(--warning)' }}>
                      <WarnIcon size={13} />Switches disagree by up to {combinedMismatch.toFixed(2)} m.
                    </span>
                  )}
                  {notJoined.length > 0 && (
                    <span style={{ display: 'flex', gap: 6, fontSize: 11.5, color: 'var(--warning)', wordBreak: 'break-all' }}>
                      <WarnIcon size={13} style={{ flexShrink: 0 }} />
                      <span>Not joined yet: {notJoined.join(', ')}. Link a Map Switch pair to it, at a spot both maps share, to show it here.</span>
                    </span>
                  )}
                </div>

                {toApply && !adjust && !stitch && !aligning?.running && (
                  <StackSection icon={CheckIcon} title={draft ? 'Apply the new match' : 'Apply the match to every switch'}>
                    <span style={{ color: 'var(--text)', lineHeight: 1.45 }}>
                      {draft ? 'This match is not saved yet. ' : 'Not every Map Switch uses this match yet. '}
                      Check that the walls sit on top of each other, then apply it.
                    </span>
                    {matchedPairs.map(([a, b]) => {
                      const off = offText(a, b, shownAligns)
                      return (
                        <span key={a.id} style={{ display: 'flex', gap: 6, fontSize: 11.5, color: off ? 'var(--warning)' : 'var(--text-dim)' }}>
                          {a.match === 'lead' && <LockIcon size={12} />}
                          <span>
                            {a.name} and {b.name}: {off ?? 'agree with the match'}
                            {a.match === 'off' && ' (Auto match off: stays)'}
                          </span>
                        </span>
                      )
                    })}
                    <StackFooter>
                      {draft && <Btn small onClick={() => setDraft(null)}>Discard</Btn>}
                      <span style={{ flex: 1 }} />
                      <Btn small primary onClick={applyDraft} title="Save the match. The second switch of each pair moves to its matched spot and follows the first">
                        {applyMoves ? `Apply and move ${applyMoves} pin${applyMoves === 1 ? '' : 's'}` : 'Apply'}
                      </Btn>
                    </StackFooter>
                  </StackSection>
                )}

                {adjust && (
                  <StackSection icon={MoveIcon} title={<>Placing <span className="val-mono">{label(adjust.map)}</span></>}>
                    <span style={{ color: 'var(--text-dim)', lineHeight: 1.45 }}>Drag the map, Shift+drag to turn it, or use the sliders.</span>
                    {[
                      { key: 'turnDeg', name: 'Turn', min: -20, max: 20, step: 0.1, text: (v) => `${(v > 0 ? '+' : '') + v.toFixed(1)}°` },
                      { key: 'right', name: 'Left / right', min: -3, max: 3, step: 0.01, text: (v) => `${(v > 0 ? '+' : '') + v.toFixed(2)} m` },
                      { key: 'up', name: 'Down / up', min: -3, max: 3, step: 0.01, text: (v) => `${(v > 0 ? '+' : '') + v.toFixed(2)} m` },
                    ].map((s) => (
                      <label key={s.key} style={{ display: 'grid', gridTemplateColumns: '82px 1fr 58px', alignItems: 'center', gap: 8 }}>
                        <span style={{ color: 'var(--text-dim)' }}>{s.name}</span>
                        <input
                          type="range" min={s.min} max={s.max} step={s.step} value={adjust[s.key]}
                          onChange={(e) => { const v = Number(e.target.value); setAdjust((a) => a && withSliders(a, { [s.key]: v })) }}
                        />
                        <span className="val-mono" style={{ textAlign: 'right' }}>{s.text(adjust[s.key])}</span>
                      </label>
                    ))}
                    {adjust.score != null && (
                      adjust.score > 0
                        ? <span><Pill tone={adjust.score >= 0.25 ? 'ok' : 'warn'}>Walls matching {Math.round(adjust.score * 100)}%</Pill></span>
                        : <span style={{ color: 'var(--warning)' }}>Couldn't match from here: move it closer and try again.</span>
                    )}
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <Btn small icon={RefreshIcon} onClick={matchFromHere} title="Let C2 fine-tune from where you have put it">Match walls from here</Btn>
                      <Btn
                        small
                        icon={RotateLeftIcon}
                        onClick={() => setAdjust((a) => a && { ...a, rel: a.start, base: a.start, ...SLIDERS_ZERO, score: null, matched: false })}
                        title="Back to where it was when you pressed Adjust"
                      >
                        Reset
                      </Btn>
                    </div>
                    <StackFooter>
                      <Btn small onClick={() => setAdjust(null)}>Cancel</Btn>
                      <span style={{ flex: 1 }} />
                      <Btn small primary onClick={saveAdjust}>
                        {adjustMoves ? `Save and move ${adjustMoves} pin${adjustMoves === 1 ? '' : 's'}` : 'Save'}
                      </Btn>
                    </StackFooter>
                  </StackSection>
                )}

                {stitch && (
                  <StackSection icon={SaveIcon} title={`Save the ${frames?.size ?? 0} lined-up maps as one map`}>
                    <label style={{ display: 'grid', gridTemplateColumns: '64px 1fr', alignItems: 'center', gap: 8 }}>
                      <span style={{ color: 'var(--text-dim)' }}>Name</span>
                      <input
                        value={stitch.name}
                        onChange={(e) => setStitch((st) => ({ ...st, name: e.target.value.replace(/[^A-Za-z0-9_]/g, ''), phase: 'edit', message: '' }))}
                        className="val-mono"
                        placeholder="map_name"
                        style={fieldStyle}
                      />
                    </label>
                    <label style={{ display: 'grid', gridTemplateColumns: '64px 1fr', alignItems: 'center', gap: 8 }}>
                      <span style={{ color: 'var(--text-dim)' }}>Detail</span>
                      <select
                        value={stitch.res}
                        onChange={(e) => setStitch((st) => ({ ...st, res: Number(e.target.value), phase: 'edit', message: '' }))}
                        style={{ ...fieldStyle, padding: '4px 8px' }}
                      >
                        {[...new Set([byId.get(combinedBase)?.resolution, 0.05, 0.1].filter(Boolean))].map((r) => (
                          <option key={r} value={r}>{(r * 100).toFixed(0)} cm per pixel{r === byId.get(combinedBase)?.resolution ? ' (same as the maps)' : r === 0.05 ? ' (Nav2 usual, lighter)' : ' (lightest)'}</option>
                        ))}
                      </select>
                    </label>
                    {stitchPreview && (
                      <span style={{ color: stitchPreview.width * stitchPreview.height > MAX_STITCH_PIXELS ? 'var(--danger)' : 'var(--text-dim)' }}>
                        {stitchPreview.width}×{stitchPreview.height} px, about {Math.round(stitchPreview.width * stitch.res)} × {Math.round(stitchPreview.height * stitch.res)} m
                        {stitchPreview.width * stitchPreview.height > MAX_STITCH_PIXELS && ': too big at this detail, pick a lighter one'}
                      </span>
                    )}
                    <span style={{ color: 'var(--text-dim)', lineHeight: 1.45 }}>
                      A new map in the reference map's frame. The maps you have are kept as they are.
                    </span>
                    {notJoined.length > 0 && <span style={{ color: 'var(--warning)' }}>Left out (not lined up): {notJoined.join(', ')}</span>}
                    {stitchTaken && stitch.phase !== 'done' && <span style={{ color: 'var(--warning)' }}>A map named {stitch.name} exists: saving adds another with a new id.</span>}
                    {stitch.message && (
                      <span style={{ color: stitch.phase === 'done' ? 'var(--success)' : stitch.phase === 'saving' ? 'var(--busy)' : 'var(--danger)' }}>{stitch.message}</span>
                    )}
                    <StackFooter>
                      <Btn small onClick={() => setStitch(null)}>{stitch.phase === 'done' ? 'Close' : 'Cancel'}</Btn>
                      <span style={{ flex: 1 }} />
                      {stitch.phase !== 'done' && (
                        <Btn
                          small
                          primary
                          icon={SaveIcon}
                          disabled={!stitch.name || stitch.phase === 'saving' || !stitchPreview || stitchPreview.width * stitchPreview.height > MAX_STITCH_PIXELS}
                          onClick={saveStitch}
                        >
                          {stitch.phase === 'saving' ? 'Saving…' : 'Save map'}
                        </Btn>
                      )}
                    </StackFooter>
                  </StackSection>
                )}

                {frames && frames.size > 1 && !adjust && !stitch && (
                  <div style={{ display: 'flex', gap: 8, padding: '10px 12px', borderTop: '1px solid var(--border)' }}>
                    <Btn small icon={RefreshIcon} disabled={aligning?.running} onClick={lineUpByWalls} title="Match the walls again, e.g. after moving a Map Switch" style={{ flex: 1 }}>
                      {aligning?.running ? 'Matching walls…' : 'Match walls again'}
                    </Btn>
                    <Btn small icon={SaveIcon} disabled={aligning?.running} onClick={openStitch} title="Stitch the lined-up maps into one map and save it to C2's map store" style={{ flex: 1 }}>
                      Save as one map
                    </Btn>
                  </div>
                )}
              </div>
              <div style={{ position: 'absolute', right: 10, bottom: 10, zIndex: 4 }}>
                <ZoomControls
                  zoom={(views[combinedBase] ?? BLANK_VIEW).scale}
                  onZoomIn={() => viewSetter(combinedBase)((v) => zoomAbout(v, sizes[combinedBase], ZOOM_STEP))}
                  onZoomOut={() => viewSetter(combinedBase)((v) => zoomAbout(v, sizes[combinedBase], 1 / ZOOM_STEP))}
                  onFit={() => viewSetter(combinedBase)(fitView(byId.get(combinedBase), sizes[combinedBase] ?? { width: 0, height: 0 }, 0.94, degToRad(rotations[combinedBase])))}
                />
              </div>
            </>
          )}

          {focusMap && byId.get(focusMap) && (
            <>
              <div style={{ position: 'absolute', top: 10, left: 10, zIndex: 6, display: 'flex', gap: 6, alignItems: 'center' }}>
                <span className="val-mono" style={{ padding: '4px 8px', borderRadius: 4, fontSize: 11, background: 'var(--panel-bg)', border: '1px solid var(--border)', color: 'var(--text-h)' }}>
                  {focusMap}
                </span>
                <RotateControl deg={rotations[focusMap] ?? 0} onChange={(d) => setRotation(focusMap, d)} />
              </div>
              <div style={{ position: 'absolute', right: 10, bottom: 10, zIndex: 4 }}>
                <ZoomControls
                  zoom={(views[focusMap] ?? BLANK_VIEW).scale}
                  onZoomIn={() => viewSetter(focusMap)((v) => zoomAbout(v, sizes[focusMap], ZOOM_STEP))}
                  onZoomOut={() => viewSetter(focusMap)((v) => zoomAbout(v, sizes[focusMap], 1 / ZOOM_STEP))}
                  onFit={() => viewSetter(focusMap)(fitView(byId.get(focusMap), sizes[focusMap] ?? { width: 0, height: 0 }, 0.94, degToRad(rotations[focusMap])))}
                />
              </div>
              <div style={{ position: 'absolute', bottom: 10, left: '50%', transform: 'translateX(-50%)', display: 'flex', alignItems: 'flex-end', gap: 16, pointerEvents: 'none', zIndex: 4 }}>
                <CoordReadout world={hover?.map === focusMap ? hover : null} />
                <ScaleBar scale={(views[focusMap] ?? BLANK_VIEW).scale} resolution={byId.get(focusMap).resolution} />
              </div>
            </>
          )}
        </div>

        {/* Save bar: nothing is saved until Save (or Ctrl+S) */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 10, padding: '6px 10px', borderTop: '1px solid var(--border)' }}>
          {saveError && <span style={{ fontSize: 11, color: 'var(--danger)', marginRight: 'auto' }}>{saveError}</span>}
          <span className="val-mono" style={{ fontSize: 11, color: dirty ? 'var(--warning)' : 'var(--text-dim)' }}>
            {storeStatus === 'saving' ? 'Saving…' : dirty ? '● Unsaved changes' : 'All changes saved'}
          </span>
          <button
            className="btn-icon"
            style={{ fontSize: 11, padding: '5px 12px' }}
            disabled={!dirty || storeStatus === 'saving'}
            onClick={discardNow}
            title="Back to the last saved version"
          >
            Discard
          </button>
          <button
            className="btn-icon"
            style={{
              fontSize: 11, padding: '5px 14px', display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600,
              ...(dirty && { borderColor: 'var(--accent-bright)', background: 'var(--accent-bright)', color: '#fff' }),
            }}
            disabled={!dirty || storeStatus === 'saving'}
            onClick={saveNow}
            data-guide="graph.save"
            title="Save (Ctrl+S)"
          >
            <SaveIcon size={13} />Save
          </button>
        </div>
      </div>

      {sidebarOpen && (
        <ResizeHandle
          direction="h" containerRef={pageRef} onResize={resizeSidebar} min={0.4} max={0.85}
          onStart={startSidebarDrag} onDrag={dragSidebar} onEnd={endSidebarDrag} highlight={edgeArmed}
        />
      )}
      <div
        id="path-editor-sidebar"
        inert={!sidebarOpen}
        className={sliding ? 'npt-slide-width' : undefined}
        style={{
          width: sidebarOpen ? sidebarW : 0, flexShrink: 0, display: 'flex', overflow: 'hidden', position: 'relative',
        }}
      >
        {edgeArmed && (
          <div style={{ position: 'absolute', inset: 0, zIndex: 5, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>
            <span className="val-mono" style={{ padding: '6px 10px', borderRadius: 6, fontSize: 11, background: 'var(--accent-bright)', color: '#fff', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <PanelHideIcon size={13} />Release to hide
            </span>
          </div>
        )}
        <div style={{ width: sidebarW, flexShrink: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden', opacity: edgeArmed ? 0.35 : 1, transition: 'opacity 0.15s' }}>
          <C2PointsWidget
            mapLabel={label}
            pins={ownPins}
            mapPoints={mapPoints}
            maps={graphMaps}
            focusMap={focusMap}
            selectedId={selectedId}
            placingType={placingType}
            editable={editable}
            canUndo={history.past > 0}
            canRedo={history.future > 0}
            onUndo={undo}
            onRedo={redo}
            onArm={(t) => { setPlacingType(t); if (t) { setLinkMode(false); setLinkStart(null) } }}
            linkMode={linkMode}
            linkStartName={linkStart ? named.find((p) => p.id === linkStart)?.name : null}
            linkCount={links.length}
            onToggleLinkMode={() => { setLinkMode((on) => !on); setLinkStart(null); setPlacingType(null) }}
            onSelect={selectFromList}
            onRemove={requestRemovePin}
            onChange={updatePin}
            onHide={toggleSidebar}
            switchPartners={partners}
            hiddenCount={hidden.length}
            onRestoreHidden={restoreMapPois}
            selectedPhotos={selected ? named.find((p) => p.id === selected.id)?.poi ?? null : null}
            selectedExtra={popPin && (
              <C2PinPopover
                mapLabel={label}
                inline
                anchor={{ x: 0, y: 0 }}
                bounds={{ width: 0, height: 0 }}
                mapName={popPin.map}
                pin={popPin}
                name={displayName(popPin, pins)}
                step={routeOrder(ownPins).findIndex((p) => p.id === popPin.id) + 1}
                editable={editable}
                partner={partners.get(popPin.id) ?? null}
                turnInfo={turnInfoFor(popPin)}
                onLineUp={lineUpWith}
                candidates={candidates}
                match={matchInfoFor(popPin)}
                onMatch={(on) => matchSwitch(popPin.id, on)}
                onOpenCombined={() => openCombined(popPin.map)}
                spots={popPin.type === 'map_switch' && !partners.has(popPin.id) ? spotsFor(popPin) : NONE}
                onPlacePair={(m) => mutate(null, (prev) => autoPartner(prev, popPin.id, m, alignRef.current))}
                onType={(t) => setPinType(popPin.id, t)}
                onLink={(c) => pairSwitch(popPin.id, c.id)}
                onUnlink={() => unpairSwitch(popPin.id)}
                onDelete={() => requestRemovePin(popPin.id)}
                onClose={() => setSelectedId(null)}
              />
            )}
          />
        </div>
      </div>
    </div>
  )
}

function zoomAbout(v, size, factor) {
  const width = size?.width ?? 0
  const height = size?.height ?? 0
  const next = Math.min(40, Math.max(0.05, v.scale * factor))
  if (next === v.scale) return v
  return {
    ...v,
    scale: next,
    x: width / 2 - ((width / 2 - v.x) / v.scale) * next,
    y: height / 2 - ((height / 2 - v.y) / v.scale) * next,
  }
}
