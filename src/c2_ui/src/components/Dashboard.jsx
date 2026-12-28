import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useC2GraphStore, useRoutePhotos } from '../hooks/useC2GraphStore'
import { withRoutePhotos } from '../lib/c2Store'
import { useC2Maps, useMapViews } from '../hooks/useC2Maps'
import { usePlanPreview } from '../hooks/usePlanPreview'
import { ZoomControls, ScaleBar, CoordReadout } from './ui/C2MapControls'
import { C2MapCanvas } from './widgets/C2MapCanvas'
import { C2PoiHoverCard, C2PoiViewer } from './widgets/C2PoiPhotos'
import { centreOn, degToRad, fitView, quaternionToYaw, worldToPixel, worldToScreen } from '../lib/c2Coords'
import { POSE_ID, POSE_TYPE, displayName, displayNumber, withMapPoints } from '../lib/c2Pins'
import { applyFrame, framesOnto, linksFromKeys, partnerOf } from '../lib/c2Graph'
import { combinedColor, drawGraphLayer, drawMapsOnto, drawRoute } from '../lib/c2GraphDraw'
import { subscribeNavPlan } from '../lib/c2NavPath'
import { legsOf, segmentText as segmentTextOf } from '../lib/c2Preview'
import { commandBlocker } from '../lib/c2Blocker'
import { cancel, charge, release, relocalize, setPaused as sendPaused, startRun, takePhotos } from '../lib/c2Commands'
import { connectRosbridge, subscribe } from '../services/rosbridge'
import { useActiveGraph } from '../hooks/useActiveGraph'
import { subscribeLaserScan } from '../navplan_tester/lib/navplanRos'
import { MapOverlay } from '../navplan_tester/MapOverlay'
import { FleetPanel } from './dashboard/FleetPanel'
import { RobotDetails } from './dashboard/RobotDetails'
import { SendPopover } from './dashboard/SendPopover'
import { MapTools, Tool } from './dashboard/MapTools'
import { CameraButton } from './cameras/CameraButton'
import { CameraDock } from './cameras/CameraDock'
import { CameraFocus } from './cameras/CameraFocus'
import { DOCK } from '../lib/cameras'
import { ResizeHandle } from './ui/ResizeHandle'
import { MapTag, ViewMenu } from './ui/ViewMenu'
import { StandingIcon, VideoIcon } from './ui/Icons'
import { NavBadge, RobotWarn, TEXT_TONE, TONE } from './dashboard/ui'
import { navBadge, robotWarnings } from '../lib/c2Status'
import { openingView, othersOnto, savedView, saveView } from '../lib/c2View'
import { robotChecks, sendBlocker } from '../lib/c2Steps'
import { pickSelected } from '../lib/c2Select'
import { drawHeld, heldOnMap, isRunActive } from '../lib/c2Traffic'
import '../navplan_tester/tester.css'

// Runs the active graph; nothing is edited here (that is the Path Editor). Down the left, the
// fleet: one row per robot, the selected one opened into its details. Clicking a Point of
// Interest or Home opens a card to send a robot there. c2_fleet plans and runs every route.

const NONE = []
const ZOOM_STEP = 1.4
const BLANK_VIEW = { scale: 1, x: 0, y: 0 }
const SWITCH_LINE = '#60A5FA'
const SCAN_TIMEOUT_MS = 2000
const POI_HOVER_PX = 16
const HOVER_CARD_LINGER_MS = 250
const STOP_REACHED_M = 0.7
const SELECTED_KEY = 'htxgrrt.c2.selectedRobot'
const SCAN_KEY = 'htxgrrt.c2.showScan'
const DESTINATION_TYPES = new Set(['action', 'home', 'charger', 'staging'])
// Pins the map chooser offers next to a robot: the ones a click opens
const canPickPin = (p) => DESTINATION_TYPES.has(p.type)
const DEFAULT_PRIORITY = 50
const DOUBLE_CLICK_MS = 1000
const FAILED_RUN = new Set(['rejected', 'errored', 'cancelled'])

// The robot centred, at twice the zoom that fits the whole map, turned as the map is.
function robotView(info, size, position, rot) {
  const scale = Math.min(40, fitView(info, size, 0.94, rot).scale * 2)
  const g = worldToPixel(position.x, position.y, info)
  return centreOn({ scale, x: 0, y: 0, rot }, g.x, g.y, size)
}

// The tester's step badge: simple and home pins show no number, so a route stop shows its
// number here instead. A Home's sits below, clear of its name chip.
function drawStepBadge(ctx, s, text, below = false) {
  ctx.save()
  ctx.font = '700 11px Inter, system-ui, sans-serif'
  const w = ctx.measureText(text).width + 8
  const x = s.x + 11
  const y = below ? s.y + 10 : s.y - 26
  ctx.beginPath()
  ctx.roundRect(x, y, w, 16, 3)
  ctx.fillStyle = 'rgba(11, 7, 16, 0.9)'
  ctx.fill()
  ctx.fillStyle = '#FFFFFF'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, x + 4, y + 8.5)
  ctx.restore()
}

// No active graph: nothing to run yet, so point at Graph Manager.
function NoActiveGraph({ onOpenGraphs }) {
  return (
    <div className="panel" style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ maxWidth: 440, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14, textAlign: 'center' }}>
        <div className="val-mono" style={{ fontSize: 14, color: 'var(--text-h)', letterSpacing: 1 }}>NO ACTIVE GRAPH</div>
        <div style={{ fontSize: 12, lineHeight: 1.6, color: 'var(--text-dim)' }}>
          The Dashboard runs the active graph, and robots get its maps when they connect.
          Make a graph (or upload one) in Graph Manager, then activate it.
        </div>
        <button
          className="btn-icon"
          style={{ padding: '8px 18px', fontSize: 12, borderColor: 'var(--accent-bright)', color: 'var(--text-h)' }}
          onClick={onOpenGraphs}
        >
          Activate Graph ▶
        </button>
      </div>
    </div>
  )
}

// robots: c2_fleet's registered robots (App holds the one socket). onOpenGraphs: to Graph Manager.
// cams: the camera panel's state (useCameras).
export function Dashboard({ robots, traffic, cams, onOpenGraphs, onOpenMission }) {
  const active = useActiveGraph()
  if (active.loaded && !active.graphId) return <NoActiveGraph onOpenGraphs={onOpenGraphs} />
  return <ActiveDashboard robots={robots} traffic={traffic} cams={cams} graphId={active.graphId} onOpenMission={onOpenMission} />
}

// One robot is selected (or none, after a click on the fleet panel's empty space): its card is
// open, its lidar scan is drawn (rosbridge), and the steps apply to it. Every robot is drawn on
// its map from its status.

// A robot's map marker colour: its status badge's, or null (the theme's) when the badge has none
const toneColor = (live, navState) => TONE[navBadge(live, navState).tone] ?? null
const poseOf = (r) => {
  const p = r.status?.pose?.position
  return p ? {
    robot_id: r.robot_id, map: r.status.current_map_id, position: { x: p.x, y: p.y },
    yaw: quaternionToYaw(r.status.pose?.orientation), color: toneColor(r.online, r.status.navigation_state),
  } : null
}

function ActiveDashboard({ robots, traffic, cams, graphId, onOpenMission }) {
  // -- cameras -------------------------------------------------------------
  const mainRef = useRef(null)
  const cameraRobots = cams.state.pins.map((id) => robots.find((r) => r.robot_id === id)).filter(Boolean)
  const cameraDock = cams.state.shown && cameraRobots.length > 0
  const focused = cameraDock ? cameraRobots.find((r) => r.robot_id === cams.state.focus) ?? null : null
  // pct: where the map ends, as a part of the map and panel together
  const resizeDock = (pct) => {
    const { width } = mainRef.current.getBoundingClientRect()
    cams.resize(Math.round(Math.min(Math.max(width * (1 - pct), DOCK.min), width - DOCK.mapMin)))
  }
  // -- graph ---------------------------------------------------------------
  const { graphs, status: storeStatus } = useC2GraphStore()
  const graph = graphs.find((g) => g.id === graphId) ?? null
  const graphMaps = graph?.maps ?? NONE
  const { byId, label, images, error: mapError, gridFor } = useC2Maps(graphMaps)

  const pins = useMemo(() => (graph
    ? withMapPoints(graph.pins, graphMaps.map((n) => byId.get(n)).filter(Boolean), graph.hiddenPois ?? [])
    : NONE), [graph, graphMaps, byId])
  // Names and numbers count over the whole graph, every map, so each map shows the same ones.
  // Photos C2 took of this route's own POIs ride along as `poi`, as mapping POIs carry theirs.
  const { photos, reload: reloadPhotos } = useRoutePhotos(graph?.id ?? null)
  const named = useMemo(() => withRoutePhotos(
    pins.map((p) => ({ ...p, name: displayName(p, pins), number: displayNumber(p, pins) })),
    photos, graph?.id,
  ), [pins, photos, graph?.id])
  const links = graph?.links ?? NONE

  // -- robot ---------------------------------------------------------------
  // Status comes from c2_fleet (MQTT); the map overlays come straight from the robot's rosbridge.
  const [selectedId, setSelectedId] = useState(() => {
    try { return localStorage.getItem(SELECTED_KEY) } catch { return null }
  })
  const fleetRobot = pickSelected(robots, selectedId)
  const robotId = fleetRobot?.robot_id ?? null
  const selectRobot = useCallback((id) => {
    setSelectedId(id)
    try { localStorage.setItem(SELECTED_KEY, id) } catch {}
  }, [])
  const otherRobots = robots.filter((r) => r !== fleetRobot)
  const warningsOf = useCallback((r) => robotWarnings(r, { graphMaps, label }), [graphMaps, label])
  const markerOf = useCallback((r) => {
    const pose = poseOf(r)
    return pose && { ...pose, warn: warningsOf(r).length > 0 }
  }, [warningsOf])
  const othersOn = useMemo(() => {
    const byMap = new Map()
    for (const r of otherRobots) {
      const pose = r.online ? markerOf(r) : null
      if (pose?.map) byMap.set(pose.map, [...(byMap.get(pose.map) ?? []), pose])
    }
    return byMap
  }, [otherRobots, markerOf])
  const status = fleetRobot?.status ?? null
  const statusLive = Boolean(fleetRobot?.online)
  const rosbridgeUrl = fleetRobot?.rosbridge_url ?? null
  useEffect(() => { connectRosbridge(rosbridgeUrl) }, [rosbridgeUrl])
  const robot = useMemo(() => {
    if (!status) return null
    const p = status.pose?.position
    return {
      position: p ? { x: p.x, y: p.y } : null,
      yaw: quaternionToYaw(status.pose?.orientation),
      mode: status.robot_mode,
      navState: status.navigation_state,
      localization: status.localization_status,
      paused: status.is_paused,
      currentMap: status.current_map_id,
      navplanId: status.current_navplan_id,
      navplanStatus: status.current_navplan_status,
    }
  }, [status])
  const robotMap = statusLive ? robot?.currentMap || null : null
  const robotInGraph = Boolean(robotMap && graphMaps.includes(robotMap))
  const navState = status?.navigation_state ?? ''
  const locStatus = status?.localization_status ?? ''

  // -- which maps are shown ------------------------------------------------
  // One map at a time (following the robot by default), or every map of the graph side by
  // side, as in the Path Editor.
  const [viewMap, setViewMap] = useState(null)
  // Opens in the view last picked (openingView); a map tab or a tile's header shows one alone.
  const [allMaps, setAllMaps] = useState(false)
  const [follow, setFollow] = useState(true)
  const shownMap = graphMaps.includes(viewMap) ? viewMap : (robotInGraph ? robotMap : graphMaps[0] ?? null)
  // The graph whose opening view is in place, and the graph whose view is kept for next time
  // (from the user's first pick on)
  const [openedFor, setOpenedFor] = useState(null)
  const [keepFor, setKeepFor] = useState(null)
  const opened = Boolean(graph && openedFor === graph.id)
  // Following: the shown map changes with the robot's, e.g. across a map switch.
  useEffect(() => {
    if (opened && follow && robotInGraph) setViewMap(robotMap)
  }, [opened, follow, robotInGraph, robotMap])
  // Combined: every map lined up on one base map (the robot's, by default), as in the
  // Path Editor. View only.
  const [combined, setCombined] = useState(true)
  const [combinedOn, setCombinedOn] = useState(null)
  const combinedBase = combined
    ? (graphMaps.includes(combinedOn) ? combinedOn : robotInGraph ? robotMap : graphMaps[0] ?? null)
    : null
  const showMap = useCallback((m) => {
    setKeepFor(graphId)
    setCombined(false)
    setAllMaps(false)
    setViewMap(m)
    if (m !== robotMap) setFollow(false)
  }, [graphId, robotMap])
  const tiles = useMemo(() => (combinedBase ? [combinedBase] : allMaps ? graphMaps : shownMap ? [shownMap] : NONE),
    [combinedBase, allMaps, graphMaps, shownMap])
  const info = shownMap ? byId.get(shownMap) ?? null : null
  const robotOnThisMap = Boolean(robotMap && shownMap === robotMap)
  // How the Path Editor turned each map on screen; display only.
  const rotOf = useCallback((m) => degToRad(graph?.rotations?.[m]), [graph])

  // Fitted once, then kept where the user left it (useMapViews), shared with the Path Editor.
  const { views, setViews, sizes, viewSetter, sizeSetter } = useMapViews(graph?.id ?? null, tiles, byId, images, rotOf)
  const [hover, setHover] = useState(null)
  const centerOnRobot = useRef(false)

  useEffect(() => {
    if (!centerOnRobot.current || !robot?.position || !robotMap || !tiles.includes(robotMap)) return
    const mi = byId.get(robotMap)
    const size = sizes[robotMap]
    if (mi && size?.width && images.get(robotMap) && views[robotMap]) {
      centerOnRobot.current = false
      setViews((v) => ({ ...v, [robotMap]: robotView(mi, size, robot.position, rotOf(robotMap)) }))
    }
  }, [tiles, byId, images, sizes, rotOf, robot, robotMap, views, setViews])

  const zoomBy = useCallback((m, factor) => {
    const { width = 0, height = 0 } = sizes[m] ?? {}
    viewSetter(m)((v) => {
      const next = Math.min(40, Math.max(0.05, v.scale * factor))
      if (next === v.scale) return v
      return { ...v, scale: next, x: width / 2 - ((width / 2 - v.x) / v.scale) * next, y: height / 2 - ((height / 2 - v.y) / v.scale) * next }
    })
  }, [sizes, viewSetter])
  const toScreenOn = useCallback((m, p) => worldToScreen(p.x, p.y, byId.get(m), views[m] ?? BLANK_VIEW), [byId, views])

  // -- relocalize ----------------------------------------------------------
  const [reloc, setReloc] = useState('idle')
  const [posePin, setPosePin] = useState(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState(null)
  const finish = useCallback((ok, message) => { setBusy(false); setResult({ ok, message }) }, [])

  const cancelReloc = useCallback(() => { setReloc('idle'); setPosePin(null) }, [])
  const startReloc = useCallback(() => { setPosePin(null); setReloc('placing') }, [])

  function handleSendReloc() {
    if (!posePin || !robotId) return
    setReloc('sending'); setBusy(true); setResult(null)
    relocalize(robotId, { map: posePin.map, x: posePin.x, y: posePin.y, yaw: posePin.yaw ?? 0 })
      .then((r) => {
        finish(r.success, r.message || (r.success ? 'Localized.' : 'Relocalize failed.'))
        if (r.success) { cancelReloc(); setFollow(true) } else setReloc('placed')
      })
      .catch((e) => { finish(false, e.message); setReloc('placed') })
  }
  // Another robot selected: its own steps start clean.
  useEffect(() => { cancelReloc(); setResult(null) }, [robotId, cancelReloc])

  // -- destination and plan ------------------------------------------------
  // A clicked Point of Interest or Home opens the send card beside it, on the tile it was
  // clicked on (tile: the map shown, or the combined base).
  const [popover, setPopover] = useState(null)
  useEffect(() => { setPopover(null) }, [graphId])
  const targetId = popover?.id ?? null
  const target = targetId ? named.find((p) => p.id === targetId) ?? null : null

  const rx = robotMap && robot?.position ? Math.round(robot.position.x * 20) / 20 : null
  const ry = robotMap && robot?.position ? Math.round(robot.position.y * 20) / 20 : null
  const robotAt = useMemo(() => (rx == null ? null : { map: robotMap, x: rx, y: ry }), [robotMap, rx, ry])

  // -- running: c2_fleet runs the route; the run rides on the robot's fleet view ------
  const run = fleetRobot?.run ?? null
  const runActive = isRunActive(run)
  const switching = navState === 'map_switching'
  const running = runActive || navState === 'navigating' || switching
  // What a new route replaces: c2_fleet cancels it first (true = a goal C2 did not send)
  const replacing = running ? (runActive ? run?.target?.name ?? true : true) : null

  const checks = fleetRobot ? robotChecks(fleetRobot, { graphMaps, label }) : NONE

  // Previews and destination checks come from c2_fleet, the planner of record.
  const preview = usePlanPreview(robotId, targetId, robotAt, graph ? `${graph.id}:${graph.updatedAt ?? ''}` : '')
  const navBlock = robotId ? commandBlocker(fleetRobot, 'navplan') : 'Pick a robot first'
  const blockers = {
    to: sendBlocker({ navBlock, checks, switching, preview, mode: 'to' }),
    through: sendBlocker({ navBlock, checks, switching, preview, mode: 'through' }),
  }

  // Hovering Go to / Go through links in the card draws that route.
  const [hoverMode, setHoverMode] = useState(null)
  useEffect(() => { setHoverMode(null) }, [targetId, graphId, robotId])
  const hoverPlan = hoverMode ? preview[hoverMode] : null
  const activePlan = hoverPlan?.ok ? hoverPlan : null
  const runStops = run?.stops ?? NONE
  const runLegs = legsOf(run?.stops, run?.legs)
  const [navPath, setNavPath] = useState(null)
  const walkingTo = runActive && run?.mode === 'to'
  useEffect(() => {
    setNavPath(null)
    if (!walkingTo) return undefined
    return subscribeNavPlan((p) => { if (!p.frame || p.frame === 'map') setNavPath(p.points) })
  }, [walkingTo, run?.run_id])

  // Stops passed, drawn here from the robot's pose (c2_fleet only tracks waypoints).
  const [reachedOf, setReachedOf] = useState({ runId: null, n: 0 })
  const reached = reachedOf.runId === run?.run_id ? reachedOf.n : 0
  useEffect(() => {
    const pos = robot?.position
    if (!runActive || !pos) return
    let n = reached
    for (let k = runStops.length - 1; k >= n; k--) {
      if (runStops[k].map !== robotMap) continue
      if (Math.hypot(runStops[k].x - pos.x, runStops[k].y - pos.y) < STOP_REACHED_M) { n = k + 1; break }
    }
    if (n !== reached) setReachedOf({ runId: run.run_id, n })
  }, [robot?.position?.x, robot?.position?.y, robotMap, runActive, run?.run_id]) // eslint-disable-line react-hooks/exhaustive-deps

  // Latched by goaway_yasmin, so a page opened mid-route still shows where it is.
  const [routeMsg, setRouteMsg] = useState(null)
  const [segmentMsg, setSegmentMsg] = useState(null)
  useEffect(() => subscribe('/curr_route', 'htxgrrt_msgs/Route', setRouteMsg), [])
  useEffect(() => subscribe('/curr_route_segment', 'htxgrrt_msgs/RouteSegment', setSegmentMsg), [])
  const segmentText = useMemo(() => segmentTextOf(routeMsg, segmentMsg, label), [routeMsg, segmentMsg, label])

  // -- photos of the route's own POIs ----------------------------------------
  // Optional, for robots with cameras: on arrival if ticked, or by hand while the robot
  // stands at the POI. A new set replaces the old one.
  const cameras = fleetRobot?.cameras ?? NONE
  const photoable = Boolean(target && target.type === 'action' && target.source !== 'mapping')
  const atTarget = Boolean(target && robotAt && target.map === robotAt.map
    && Math.hypot(target.x - robotAt.x, target.y - robotAt.y) < 1.0)
  const photoBlock = commandBlocker(fleetRobot, 'photos')
  const [photoOnArrival, setPhotoOnArrival] = useState(false)
  const [priority, setPriority] = useState(DEFAULT_PRIORITY)
  useEffect(() => { setPhotoOnArrival(false) }, [targetId])
  const [photoJob, setPhotoJob] = useState(null)
  useEffect(() => { setPhotoJob(null) }, [robotId])
  const photosSaved = run?.photo?.state === 'done' ? run.run_id : null
  useEffect(() => { if (photosSaved) reloadPhotos() }, [photosSaved, reloadPhotos])
  function snapPhotos() {
    if (!graph || !target || !robotId) return
    const name = target.name
    setPhotoJob({ phase: 'taking', message: `Taking photos of ${name}…` })
    takePhotos(robotId, graph.id, target.id)
      .then((r) => {
        const ok = r.state === 'done'
        setPhotoJob({
          phase: ok ? 'done' : 'failed',
          message: ok ? `${r.count} photo${r.count === 1 ? '' : 's'} of ${name} saved` : `Photos of ${name} failed: ${r.message}`,
        })
        if (ok) reloadPhotos()
      })
      .catch((e) => setPhotoJob({ phase: 'failed', message: `Photos of ${name} failed: ${e.message}` }))
  }

  // -- send ----------------------------------------------------------------
  // Straight from the card, no review: c2_fleet plans again and refuses a route whose stops
  // changed since this preview. A refusal stays in the card; a sent route closes it and
  // shows as the robot's run in the panel.
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState(null)
  useEffect(() => { setSendError(null) }, [targetId, robotId])
  function sendRoute(mode) {
    const plan = preview[mode]
    if (!robotId || !target || blockers[mode] || !plan?.ok || sending) return
    const body = {
      target_pin_id: target.id, mode, expect_stops: plan.stops.map((s) => s.id),
      photos: Boolean(photoable && cameras.length && photoOnArrival),
      priority,
      replace: Boolean(replacing),
    }
    setSending(true); setSendError(null); setResult(null)
    startRun(robotId, body)
      .then((r) => {
        setSending(false)
        if (FAILED_RUN.has(r.state)) { setSendError(r.message || 'The route was refused.'); return }
        setPopover(null)
        setFollow(true)
      })
      .catch((e) => { setSending(false); setSendError(e.message) })
  }

  // -- pause and cancel, on every robot's row ------------------------------------
  // robot_id -> when it was paused from here: the same button unpauses, so a double click on
  // Pause must not set the robot moving again
  const pausedAt = useRef({})
  const [rowBusy, setRowBusy] = useState(null)
  const [rowResults, setRowResults] = useState({})
  const rowDone = useCallback((id, ok, message) => {
    const res = { ok, message }
    setRowBusy(null)
    setRowResults((m) => ({ ...m, [id]: res }))
    setTimeout(() => setRowResults((m) => (m[id] === res ? { ...m, [id]: null } : m)), 8000)
  }, [])
  function pauseRobot(id, paused) {
    setRowBusy(id)
    sendPaused(id, paused)
      .then((r) => rowDone(id, r.success, r.message || (paused ? 'Paused.' : 'Unpaused.')))
      .catch((e) => rowDone(id, false, e.message))
  }
  function handlePause(r) {
    const id = r.robot_id
    if (r.status?.is_paused) {
      if (Date.now() - (pausedAt.current[id] ?? 0) > DOUBLE_CLICK_MS) pauseRobot(id, false)
      return
    }
    pausedAt.current[id] = Date.now()
    pauseRobot(id, true)
  }
  function handleRelease(r) {
    const id = r.robot_id
    setRowBusy(id)
    release(id)
      .then((res) => rowDone(id, res.success, res.message || 'Released.'))
      .catch((e) => rowDone(id, false, e.message))
  }
  // Ends the robot's run too, even while C2 itself is driving it (recovering, photos).
  function handleCancel(r) {
    const id = r.robot_id
    setRowBusy(id)
    cancel(id)
      .then((res) => rowDone(id, res.success, res.message || 'Cancel requested.'))
      .catch((e) => rowDone(id, false, e.message))
  }

  function handleCharge(r) {
    const id = r.robot_id
    setRowBusy(id)
    charge(id)
      .then((run) => (FAILED_RUN.has(run.state)
        ? rowDone(id, false, run.message || 'The route was refused.')
        : rowDone(id, true, `Going to ${run.target?.name ?? 'a charger'}.`)))
      .catch((e) => rowDone(id, false, e.message))
  }
  const chargeBlock = pins.some((p) => p.type === 'charger') ? null : 'This graph has no Charger pins'

  // -- lidar ---------------------------------------------------------------
  const [scan, setScan] = useState(null)
  const [scanLive, setScanLive] = useState(false)
  const lastScanAt = useRef(0)
  useEffect(() => {
    const unsub = subscribeLaserScan((m) => { lastScanAt.current = Date.now(); setScan(m) })
    const interval = setInterval(() => {
      const live = Date.now() - lastScanAt.current < SCAN_TIMEOUT_MS
      setScanLive((prev) => (prev !== live ? live : prev))
    }, 200)
    return () => { unsub(); clearInterval(interval) }
  }, [])
  // Shown or hidden from the map header; remembered per browser.
  const [showScan, setShowScan] = useState(() => {
    try { return localStorage.getItem(SCAN_KEY) !== '0' } catch { return true }
  })
  const toggleScan = useCallback(() => setShowScan((v) => {
    try { localStorage.setItem(SCAN_KEY, v ? '0' : '1') } catch {}
    return !v
  }), [])
  const lidarHint = !robotInGraph ? null
    : !scanLive ? 'no /rslidar_scan'
      : !robot?.position ? 'no robot position' : null

  // -- canvas, one per map -------------------------------------------------
  const pinsByMap = useMemo(() => {
    const out = new Map(graphMaps.map((m) => [m, []]))
    for (const p of named) {
      out.get(p.map)?.push(p.type === 'map_switch' && !partnerOf(pins, p) ? { ...p, unpaired: true } : p)
    }
    return out
  }, [named, pins, graphMaps])
  const linksByMap = useMemo(() => new Map(graphMaps.map((m) => {
    const g = gridFor(m)
    return [m, linksFromKeys(pinsByMap.get(m) ?? NONE, links, g?.grid ?? null, g?.info ?? byId.get(m))]
  })), [graphMaps, pinsByMap, links, gridFor, byId])

  // Bottom to top: graph links, others' bookings (amber), the selected robot's route, its own
  // bookings (green), which cover the part of its route it has booked
  const routeColor = TONE.ok
  const namedById = useMemo(() => new Map(named.map((p) => [p.id, p])), [named])
  const previewFreeNav = Boolean(activePlan) && hoverMode === 'to'
  const drawBooked = (ctx, toScreen, m, place) => {
    const held = heldOnMap(traffic, namedById, m, robotId)
    return (mine) => drawHeld(ctx, toScreen, held, namedById, place, mine ? TONE.ok : TONE.warn, mine)
  }
  const drawUnderFor = (m) => (ctx, toScreen) => {
    const onMap = (leg) => leg[0]?.map === m
    const robotHere = robotMap === m
    drawGraphLayer(ctx, toScreen, {
      points: pinsByMap.get(m) ?? NONE,
      links: linksByMap.get(m) ?? NONE,
      selectedKey: null,
      pending: null,
      accent: routeColor,
    })
    const booked = drawBooked(ctx, toScreen, m, (p) => p)
    booked(false)
    const plan = activePlan
      ? { robotLeg: robotHere ? activePlan.robotLeg : null, legs: activePlan.legs.filter(onMap), freeNav: previewFreeNav }
      : runActive
        ? run.mode === 'to'
          ? { robotLeg: null, legs: robotHere && navPath?.length > 1 ? [navPath] : [], freeNav: true }
          : (() => {
            const legs = runLegs.filter(onMap)
            return { robotLeg: null, legs, doneFlags: legs.map((l) => runStops.indexOf(l[1]) < reached) }
          })()
        : null
    if (plan) drawRoute(ctx, toScreen, plan)
    booked(true)
    const route = activePlan?.stops ?? (runActive ? runStops : NONE)
    route.forEach((p, i) => {
      const round = p.type === 'home' || p.type === 'charger'
      if (p.map === m && (p.type === 'simple' || round)) drawStepBadge(ctx, toScreen(p.x, p.y), `#${i + 1}`, round)
    })
  }

  // -- combined view: everything carried onto the base map ------------------
  const frames = useMemo(() => (combinedBase ? framesOnto(pins, combinedBase, graphMaps, graph?.alignments ?? {}) : null),
    [combinedBase, pins, graphMaps, graph?.alignments])
  const toBase = useCallback((p, map = p.map) => {
    const f = frames?.get(map)
    if (!f) return null
    return { ...p, ...applyFrame(f, p), yaw: (p.yaw ?? 0) + f.turn }
  }, [frames])
  const combinedPins = useMemo(() => (frames
    ? [...frames.keys()].flatMap((m) => (pinsByMap.get(m) ?? NONE).map((p) => toBase(p)))
    : NONE), [frames, pinsByMap, toBase])
  const combinedLinks = useMemo(() => (frames ? linksFromKeys(combinedPins, links, null, null) : NONE),
    [frames, combinedPins, links])
  const robotCombined = useMemo(() => {
    if (!frames || !robot?.position || !robotMap || !frames.has(robotMap)) return null
    const f = frames.get(robotMap)
    return { ...robot, position: applyFrame(f, robot.position), yaw: (robot.yaw ?? 0) + f.turn }
  }, [frames, robot, robotMap])
  const notJoined = frames ? graphMaps.filter((m) => !frames.has(m)) : NONE
  const othersCombined = useMemo(() => (frames
    ? othersOnto(otherRobots.map((r) => (r.online ? markerOf(r) : null)).filter((p) => p?.map), frames)
    : NONE), [frames, otherRobots, markerOf])
  // Once per graph, when it is in: the view last picked for it, else the usual one.
  useLayoutEffect(() => {
    if (!graph || opened || !graphMaps.length) return
    const joined = framesOnto(pins, graphMaps[0], graphMaps, graph.alignments ?? {})
    const saved = savedView(graph.id)
    const v = openingView({ graphMaps, notJoined: graphMaps.filter((m) => !joined.has(m)), saved })
    setCombined(v.mode === 'stacked')
    setAllMaps(v.mode === 'overview')
    setViewMap(v.map)
    setCombinedOn(v.base)
    setFollow(v.follow)
    setOpenedFor(graph.id)
    if (saved) setKeepFor(graph.id)
  }, [graph, opened, graphMaps, pins])
  const viewMode = combined ? 'stacked' : allMaps ? 'overview' : 'map'
  useEffect(() => {
    if (opened && keepFor === graphId) saveView(graphId, { mode: viewMode, map: shownMap, base: combinedOn, follow })
  }, [opened, keepFor, graphId, viewMode, shownMap, combinedOn, follow])

  const drawCombined = (ctx, toScreen) => {
    drawMapsOnto(ctx, toScreen, frames, combinedBase, images, byId, (m) => combinedColor(graphMaps, m))
    const leg = (pts, map) => pts?.map((q) => toBase(q, q.map ?? map)).filter(Boolean)
    const legs = (list) => list.map((l) => leg(l)).filter((l) => l.length > 1)
    drawGraphLayer(ctx, toScreen, {
      points: combinedPins,
      links: combinedLinks,
      selectedKey: null,
      pending: null,
      accent: routeColor,
    })
    const booked = [...frames.keys()].map((m) => drawBooked(ctx, toScreen, m, (p) => (p ? toBase(p) : null)))
    booked.forEach((b) => b(false))
    const plan = activePlan
      ? { robotLeg: leg(activePlan.robotLeg, robotMap), legs: legs(activePlan.legs), freeNav: previewFreeNav }
      : runActive
        ? run.mode === 'to'
          ? { robotLeg: null, legs: navPath?.length > 1 ? [leg(navPath, robotMap)] : [], freeNav: true }
          : {
            robotLeg: null,
            legs: legs(runLegs),
            doneFlags: runLegs.map((l) => runStops.indexOf(l[1]) < reached),
          }
        : null
    if (plan) drawRoute(ctx, toScreen, plan)
    booked.forEach((b) => b(true))
    const route = activePlan?.stops ?? (runActive ? runStops : NONE)
    route.forEach((p, i) => {
      const q = (p.type === 'simple' || p.type === 'home' || p.type === 'charger') && toBase(p)
      if (q) drawStepBadge(ctx, toScreen(q.x, q.y), `#${i + 1}`)
    })
  }

  // The robot is placed on whichever map was clicked.
  const handlePlace = (m) => (type, world) => {
    if (type !== POSE_TYPE) return
    setPosePin({ id: POSE_ID, type: POSE_TYPE, map: m, x: world.x, y: world.y, yaw: 0, headingSet: false, label: 'new pose' })
    setReloc('placed')
  }

  // Clicking a destination opens its send card; the empty map or another pin closes it.
  const selectOn = (tile) => (id) => {
    if (id === POSE_ID) return
    const p = id ? named.find((q) => q.id === id) : null
    setPopover(p && DESTINATION_TYPES.has(p.type) ? { id, tile } : null)
  }

  // -- switch pairs drawn across the grid ----------------------------------
  const gridRef = useRef(null)
  const bodyRefs = useRef(new Map())
  const [bodyRects, setBodyRects] = useState({})
  useLayoutEffect(() => {
    const host = gridRef.current
    if (!host) return
    const base = host.getBoundingClientRect()
    const next = {}
    for (const m of tiles) {
      const el = bodyRefs.current.get(m)
      if (!el) continue
      const r = el.getBoundingClientRect()
      next[m] = { x: r.left - base.left, y: r.top - base.top }
    }
    setBodyRects((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
  }, [tiles, sizes])
  const pairLines = useMemo(() => {
    if (!allMaps) return NONE
    const out = []
    for (const p of pins) {
      const o = partnerOf(pins, p)
      if (!o || p.id > o.id) continue
      const ra = bodyRects[p.map]
      const rb = bodyRects[o.map]
      if (!ra || !rb || !byId.get(p.map) || !byId.get(o.map)) continue
      const a = toScreenOn(p.map, p)
      const b = toScreenOn(o.map, o)
      out.push({ key: p.id, x1: ra.x + a.x, y1: ra.y + a.y, x2: rb.x + b.x, y2: rb.y + b.y })
    }
    return out
  }, [allMaps, pins, bodyRects, byId, toScreenOn])

  // -- POI photos ------------------------------------------------------------
  const [viewerId, setViewerId] = useState(null)
  const hoveredMapPoint = useMemo(() => {
    if (!hover || viewerId || !byId.get(hover.map)) return null
    const h = toScreenOn(hover.map, hover)
    return (pinsByMap.get(hover.map) ?? NONE).find((p) => p.poi
      && Math.hypot(toScreenOn(hover.map, p).x - h.x, toScreenOn(hover.map, p).y - h.y) <= POI_HOVER_PX) ?? null
  }, [hover, viewerId, byId, pinsByMap, toScreenOn])
  const [cardId, setCardId] = useState(null)
  const onCardRef = useRef(false)
  useEffect(() => {
    if (hoveredMapPoint) { setCardId(hoveredMapPoint.id); return undefined }
    if (viewerId) { setCardId(null); return undefined }
    const t = setTimeout(() => { if (!onCardRef.current) setCardId(null) }, HOVER_CARD_LINGER_MS)
    return () => clearTimeout(t)
  }, [hoveredMapPoint, viewerId])
  const cardPoint = named.find((p) => p.id === cardId && p.poi) ?? null
  const viewerPoint = named.find((p) => p.id === viewerId && p.poi) ?? null

  // -- keyboard --------------------------------------------------------------
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      if (reloc === 'placing' || reloc === 'placed') { cancelReloc(); return }
      setPopover(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [reloc, cancelReloc])

  // -- robot card ------------------------------------------------------------
  const relocBlock = commandBlocker(fleetRobot, 'relocalize')
  const relocBlocked = Boolean(relocBlock) || tiles.length === 0 || busy || locStatus === 'pending'
  const robotMapKnown = Boolean(robotMap && byId.has(robotMap) && robotInGraph)
  function locateRobot() {
    if (!robotMapKnown) return
    setFollow(true)
    centerOnRobot.current = Boolean(robot?.position)
    if (!allMaps) setViewMap(robotMap)
  }

  // -- the selected robot's details, in the left panel ------------------------
  const stops = activePlan?.stops ?? (run ? runStops : NONE)
  const followUsable = graphMaps.length > 1 && !allMaps && !combined
  const details = fleetRobot && (
    <RobotDetails
      d={{
        fleetRobot, onOpenMission, cameraButton: <CameraButton robot={fleetRobot} cams={cams} />, live: statusLive, status, robot, robotMap, mapLabel: label, checks, warnings: warningsOf(fleetRobot),
        uiUrl: fleetRobot.ui_url ?? null, onOpenUi: () => window.open(fleetRobot.ui_url, '_blank', 'noopener'),
        onPause: handlePause, onCancel: handleCancel, onRelease: handleRelease, onCharge: handleCharge, chargeBlock,
        rowBusy: rowBusy === robotId, rowResult: rowResults[robotId] ?? null,
        reloc, posePin, relocBlocked, relocBlock, busy,
        onStartReloc: startReloc, onCancelReloc: cancelReloc, onSendReloc: handleSendReloc,
        placeHint: `Click where the robot is${allMaps ? ', on its map' : ` on ${label(shownMap)}`}.`,
        run, running, reached, navState, navPath, segmentText,
        photoJob, result,
      }}
    />
  )

  // The send card, on the tile its pin was clicked on.
  const popoverAt = (tile) => {
    if (!target || popover?.tile !== tile || !byId.get(tile)) return null
    const q = combinedBase ? toBase(target) : target.map === tile ? target : null
    return q ? toScreenOn(tile, q) : null
  }
  const sendCard = (tile) => {
    const at = popoverAt(tile)
    return at && (
      <SendPopover
        anchor={at}
        bounds={sizes[tile] ?? { width: 0, height: 0 }}
        pin={target}
        robots={robots}
        robotId={robotId}
        onPickRobot={selectRobot}
        blockers={blockers}
        replacing={replacing}
        sending={sending}
        error={sendError}
        onHoverMode={setHoverMode}
        onSend={sendRoute}
        onViewPhotos={() => setViewerId(target.id)}
        photoOption={{ show: photoable && cameras.length > 0, checked: photoOnArrival, onChange: setPhotoOnArrival }}
        priority={{ value: priority, onChange: setPriority }}
        photoNow={{
          show: photoable && atTarget && !running && cameras.length > 0,
          blocked: photoBlock, taking: photoJob?.phase === 'taking', onTake: snapPhotos,
        }}
        onClose={() => setPopover(null)}
      />
    )
  }

  // The robot's navigation badge, for the map's robot / waypoint chooser
  const badgeOf = (id) => {
    const r = robots.find((x) => x.robot_id === id)
    return r ? <><RobotWarn warnings={warningsOf(r)} /><NavBadge live={Boolean(r.online)} navState={r.status?.navigation_state} /></> : null
  }

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
      <C2PoiViewer point={viewerPoint} mapName={viewerPoint?.map} onClose={() => setViewerId(null)} />
      <FleetPanel
        mapLabel={label}
        robots={robots}
        selectedId={robotId}
        onSelect={selectRobot}
        onPause={handlePause}
        onCancel={handleCancel}
        onRelease={handleRelease}
        onCharge={handleCharge}
        chargeBlock={chargeBlock}
        busyId={rowBusy}
        results={rowResults}
        details={details}
        warningsOf={warningsOf}
        cameraButton={(r) => <CameraButton robot={r} cams={cams} />}
      />

      <div ref={mainRef} style={{ flex: 1, minWidth: 0, display: 'flex' }}>

      {/* ---- the map(s) ---- */}
      <div className="panel flex flex-col" style={{ flex: 1, minWidth: 0, overflow: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 8px', borderBottom: '1px solid var(--border)', flexWrap: 'wrap' }}>
          {graph ? (
            <span className="c2-ellipsis" title={graph.name} style={{ maxWidth: 260, fontSize: 13, fontWeight: 600, color: 'var(--text-h)', padding: '0 10px 0 4px', marginRight: 4, borderRight: '1px solid var(--border)' }}>
              {graph.name}
            </span>
          ) : (
            <span style={{ fontSize: 11, color: storeStatus === 'offline' ? TEXT_TONE.bad : 'var(--text-dim)' }}>
              {storeStatus === 'offline' ? 'Graph storage is not reachable.' : 'Loading the active graph…'}
            </span>
          )}
          <ViewMenu
            mode={viewMode}
            current={shownMap}
            maps={graphMaps.map((m) => ({
              id: m, label: label(m),
              tags: (
                <>
                  {m === robotMap && <MapTag tone="robot"><StandingIcon size={10} />ROBOT</MapTag>}
                  {stops.some((p) => p.map === m) && <MapTag>ROUTE</MapTag>}
                </>
              ),
            }))}
            onOverview={() => { setKeepFor(graphId); setCombined(false); setAllMaps(true) }}
            onStacked={() => { setKeepFor(graphId); setAllMaps(false); setCombined(true) }}
            onMap={showMap}
            stackedHint="All the maps laid on one, as in the Path Editor"
          />
          {combined && (
            <select
              value={combinedBase ?? ''}
              onChange={(e) => { setKeepFor(graphId); setCombinedOn(e.target.value) }}
              className="val-mono"
              title="The map the others are laid onto"
              style={{ fontSize: 11, background: 'var(--bg)', color: 'var(--text-h)', border: '1px solid var(--border)', borderRadius: 4, padding: '3px 4px' }}
            >
              {graphMaps.map((m) => <option key={m} value={m}>on {label(m)}{m === robotMap ? ' (robot)' : ''}</option>)}
            </select>
          )}
          <span style={{ flex: 1 }} />
          {fleetRobot && (
            <MapTools
              robotId={robotId}
              find={{ usable: robotMapKnown, run: locateRobot, hint: robotMapKnown ? `Show it on ${label(robotMap)}` : 'It has no map of this graph loaded' }}
              lidar={{ on: showScan, problem: lidarHint, run: toggleScan }}
              follow={{ on: follow, usable: followUsable, run: () => { setKeepFor(graphId); setFollow((v) => !v) } }}
            />
          )}
          <Tool
            hint={!cameraRobots.length ? 'Open one with the camera button beside a robot' : cameraDock ? 'Hide the cameras: they stop streaming' : 'Show the cameras again'}
            on={cameraDock}
            disabled={!cameraRobots.length}
            onClick={() => cams.show(!cameraDock)}
          >
            <VideoIcon size={14} />Cameras{cameraRobots.length > 0 && ` (${cameraRobots.length})`}
          </Tool>
        </div>

        <div data-guide="dashboard.map" style={{ flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden' }}>
          {focused && <CameraFocus robot={focused} cams={cams} onOpenMission={onOpenMission} />}
          <div
            ref={gridRef}
            style={{
              position: 'absolute', inset: 0, display: 'grid', gap: allMaps ? 6 : 0, padding: allMaps ? 6 : 0,
              gridTemplateColumns: `repeat(${Math.ceil(Math.sqrt(tiles.length || 1))}, minmax(0, 1fr))`,
              gridTemplateRows: `repeat(${Math.ceil((tiles.length || 1) / Math.ceil(Math.sqrt(tiles.length || 1)))}, minmax(0, 1fr))`,
            }}
          >
            {tiles.map((m) => {
              const mi = byId.get(m)
              const robotHere = combinedBase ? robotCombined : robotMap === m ? robot : null
              const tilePins = combinedBase ? combinedPins : pinsByMap.get(m) ?? NONE
              // Every robot on this tile, clickable to select it
              const tileRobots = [
                ...(robotHere?.position ? [{ id: robotId, position: robotHere.position, badge: badgeOf(robotId) }] : []),
                ...((combinedBase ? othersCombined : othersOn.get(m)) ?? NONE).map((o) => ({ id: o.robot_id, position: o.position, badge: badgeOf(o.robot_id) })),
              ]
              return (
                <div key={m} className={allMaps ? 'panel' : undefined} style={{ display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0, overflow: 'hidden' }}>
                  {allMaps && (
                    <div className="panel-header" onClick={() => showMap(m)} style={{ cursor: 'pointer' }} title={`Show ${label(m)} on its own`}>
                      <span className="val-mono" style={{ textTransform: 'none', display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span style={{ width: 7, height: 7, borderRadius: '50%', background: m === robotMap ? TEXT_TONE.ok : 'var(--border)' }} />
                        {label(m)}
                      </span>
                      <span className="val-mono" style={{ fontSize: 10, color: 'var(--text-dim)' }}>
                        {m === robotMap ? 'robot here · ' : ''}⤢ expand
                      </span>
                    </div>
                  )}
                  <div
                    ref={(el) => { if (el) bodyRefs.current.set(m, el); else bodyRefs.current.delete(m) }}
                    style={{ flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden' }}
                  >
                    {mi ? (
                      <>
                        <C2MapCanvas
                          info={mi}
                          image={images.get(m) ?? null}
                          pins={posePin?.map === m ? [...tilePins, posePin] : tilePins}
                          selectedId={reloc !== 'idle' ? POSE_ID : targetId}
                          placingType={reloc === 'placing' ? POSE_TYPE : null}
                          editable={reloc === 'placed' && posePin?.map === m}
                          view={views[m] ?? BLANK_VIEW}
                          robot={robotHere}
                          robotName={robotId}
                          robotColor={toneColor(statusLive, navState)}
                          robotWarn={fleetRobot ? warningsOf(fleetRobot).length > 0 : false}
                          blink
                          robots={tileRobots}
                          onSelectRobot={selectRobot}
                          canPick={canPickPin}
                          onViewChange={viewSetter(m)}
                          onPlace={handlePlace(m)}
                          onSelect={selectOn(m)}
                          onMovePin={(id, world) => { if (id === POSE_ID) setPosePin((p) => (p ? { ...p, x: world.x, y: world.y } : p)) }}
                          onSetYaw={(id, yaw) => { if (id === POSE_ID) setPosePin((p) => (p ? { ...p, yaw: yaw ?? 0, headingSet: yaw != null } : p)) }}
                          onHover={(w) => setHover(w ? { ...w, map: m } : null)}
                          onSizeChange={sizeSetter(m)}
                          drawUnder={combinedBase ? drawCombined : drawUnderFor(m)}
                        />
                        <MapOverlay
                          info={mi}
                          view={views[m] ?? BLANK_VIEW}
                          size={sizes[m] ?? { width: 0, height: 0 }}
                          robot={robotHere}
                          waypoints={[]}
                          scan={showScan && scanLive && robotHere ? scan : null}
                          ghost={null}
                          others={combinedBase ? othersCombined : othersOn.get(m)}
                        />
                        {cardPoint?.map === m && cardPoint.id !== targetId && (
                          <C2PoiHoverCard
                            point={cardPoint}
                            at={toScreenOn(m, cardPoint)}
                            mapName={m}
                            bounds={sizes[m] ?? { width: 0, height: 0 }}
                          />
                        )}
                        {sendCard(m)}
                        {!images.get(m) && (
                          <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-dim)', fontSize: 12, pointerEvents: 'none' }}>
                            Loading {label(m)}…
                          </div>
                        )}
                      </>
                    ) : (
                      <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-dim)', fontSize: 12, textAlign: 'center', padding: 16 }}>
                        {label(m)} is not in C2's map store.
                      </div>
                    )}
                  </div>
                </div>
              )
            })}
          </div>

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

          {tiles.length > 0 && (
            <div style={{ position: 'absolute', top: allMaps ? 40 : 10, left: allMaps ? 16 : 10, zIndex: 4, display: 'flex', flexDirection: 'column', gap: 6, maxWidth: 'calc(100% - 20px)', pointerEvents: 'none' }}>
              <div
                className="val-mono"
                style={{
                  alignSelf: 'flex-start', padding: '4px 8px', borderRadius: 4, fontSize: 11,
                  background: 'var(--panel-bg)', border: '1px solid var(--border)',
                  color: reloc === 'idle' ? 'var(--text-dim)' : 'var(--pose-marker)',
                }}
              >
                {reloc === 'placing' ? 'Click the robot’s position, on the map it is on'
                  : reloc === 'placed' ? `Drag the ring to set its heading · on ${label(posePin?.map)}`
                    : reloc === 'sending' ? 'Relocalizing…'
                      : run?.state === 'recovering' ? 'Map switch did not localize: recovering automatically…'
                        : runActive ? `Walking to ${run.target?.name}`
                        : 'Click a Point of Interest, Home, Charger or Staging pin to send a robot'}
              </div>
              {combinedBase && (
                <div className="val-mono" style={{ alignSelf: 'flex-start', padding: '4px 8px', borderRadius: 4, fontSize: 10, background: 'var(--panel-bg)', border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 2 }}>
                  {graphMaps.filter((m) => frames?.has(m)).map((m) => (
                    <span key={m} style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--text)' }}>
                      <span style={{ width: 12, height: 3, background: m === combinedBase ? 'var(--text-h)' : combinedColor(graphMaps, m) }} />
                      {label(m)}{m === robotMap ? ' · robot' : ''}
                    </span>
                  ))}
                  {notJoined.length > 0 && (
                    <span style={{ color: TEXT_TONE.warn }}>Not lined up yet: {notJoined.map(label).join(', ')} (Path Editor, Stacked View)</span>
                  )}
                </div>
              )}
              {!allMaps && !combined && robotMap && !robotOnThisMap && (
                <div className="val-mono" style={{ alignSelf: 'flex-start', padding: '4px 10px', borderRadius: 4, border: `1px solid ${TEXT_TONE.warn}`, background: 'var(--panel-bg)', color: TEXT_TONE.warn, fontSize: 11 }}>
                  Robot is on {label(robotMap)}{robotInGraph ? '' : ' (not in this route)'}
                </div>
              )}
            </div>
          )}
          {mapError && (
            <div style={{ position: 'absolute', top: 10, right: 10, zIndex: 4, fontSize: 11, color: TEXT_TONE.bad, background: 'var(--panel-bg)', padding: '4px 8px', borderRadius: 4 }}>{mapError}</div>
          )}

          {tiles.length === 0 && (
            <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-dim)', fontSize: 13, pointerEvents: 'none' }}>
              Loading the active graph…
            </div>
          )}

          {!allMaps && info && (
            <>
              <div style={{ position: 'absolute', right: 10, bottom: 10, zIndex: 4 }}>
                <ZoomControls
                  zoom={(views[shownMap] ?? BLANK_VIEW).scale}
                  onZoomIn={() => zoomBy(shownMap, ZOOM_STEP)}
                  onZoomOut={() => zoomBy(shownMap, 1 / ZOOM_STEP)}
                  onFit={() => viewSetter(shownMap)(fitView(info, sizes[shownMap] ?? { width: 0, height: 0 }, 0.94, rotOf(shownMap)))}
                />
              </div>
              <div style={{ position: 'absolute', bottom: 10, left: '50%', transform: 'translateX(-50%)', display: 'flex', alignItems: 'flex-end', gap: 16, pointerEvents: 'none', zIndex: 4 }}>
                <CoordReadout world={hover?.map === shownMap ? hover : null} />
                <ScaleBar scale={(views[shownMap] ?? BLANK_VIEW).scale} resolution={info.resolution} />
              </div>
            </>
          )}
        </div>
      </div>
      {cameraDock && (
        <>
          <ResizeHandle direction="h" containerRef={mainRef} onResize={resizeDock} min={0} max={1} />
          <CameraDock robots={cameraRobots} cams={cams} onOpenMission={onOpenMission} />
        </>
      )}
      </div>
    </div>
  )
}
