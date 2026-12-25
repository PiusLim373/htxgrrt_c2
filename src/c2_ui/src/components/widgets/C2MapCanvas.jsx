import { useCallback, useEffect, useRef, useState } from 'react'
import { useThemeTick } from '../../hooks/useThemeTick'
import { screenToWorld, worldToScreen } from '../../lib/c2Coords'
import { drawNameChip, drawRobotMarker, drawWarnSign, robotMarkerReach } from '../../lib/c2GraphDraw'
import { pickAt } from '../../lib/c2Pick'
import { displayName, displayNumber, effectiveYaw, HEADING_TYPES } from '../../lib/c2Pins'
import { StandingIcon } from '../ui/Icons'
import { C2PinGlyph } from '../ui/C2PinGlyph'

const MIN_ZOOM = 0.05
const GLIDE_MS = 200
const GLIDE_MAX_JUMP_M = 2
// The robot marker's halo half-length: this many px at least, about the robot's size when zoomed in
const ROBOT_MIN_PX = 36
const ROBOT_RADIUS_M = 0.62
const MAX_ZOOM = 40

const PIN_HIT_PX = 18
const NO_ROBOTS = []
const ANY_PIN = () => true
const HANDLE_HIT_PX = 11
const HANDLE_ORBIT_PX = 48

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

function readColors() {
  const css = getComputedStyle(document.documentElement)
  const v = (name, fallback) => css.getPropertyValue(name).trim() || fallback
  return {
    unknown: v('--map-unknown', '#0D0812'),
    border: v('--border', '#2D1F42'),
    accent: v('--accent-bright', '#7C3AED'),
    robot: v('--robot-marker', '#22D3EE'),
    action: v('--pin-poi', '#DC2626'),
    simple: v('--pin-simple', '#1F1F1F'),
    map_switch: v('--pin-map-switch', '#1D4ED8'),
    home: v('--pin-home', '#34D399'),
    staging: v('--pin-staging', '#FB923C'),
    charger: v('--pin-charger', '#2DD4BF'),
    pose: v('--pose-marker', '#E879F9'),
  }
}

export function C2MapCanvas({
  info, image, pins, selectedId, placingType, editable = true, view, robot, robotName = null, robotColor = null, robotWarn = false,
  onViewChange, onPlace, onSelect, onMovePin, onSetYaw, onRename, onHover, onSizeChange,
  drawUnder, onEmptyClick, showNames = true, blink = false,
  // robots: [{ id, position }] in this view's world frame, clickable when onSelectRobot is set;
  // a click on a robot over a pin that canPick allows opens a chooser between the two
  robots = NO_ROBOTS, onSelectRobot = null, canPick = ANY_PIN,
}) {
  const wrapRef = useRef(null)
  const canvasRef = useRef(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [cursor, setCursor] = useState('grab')
  // The pin under the pointer: a simple waypoint shows its name only then
  const [hoverId, setHoverId] = useState(null)
  const themeTick = useThemeTick()
  const dragRef = useRef(null)
  const lastPlaceRef = useRef(null)
  const chipRectsRef = useRef(new Map())
  const [chooser, setChooser] = useState(null)   // { pin, robot } open
  const chooserRef = useRef(null)
  const closeChooser = useCallback(() => setChooser(null), [])
  // Open: a click outside it or Escape closes it
  useEffect(() => {
    if (!chooser) return
    const onDown = (e) => { if (!chooserRef.current?.contains(e.target)) setChooser(null) }
    const onKey = (e) => { if (e.key === 'Escape') setChooser(null) }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [chooser])

  const [shownRobot, setShownRobot] = useState(robot)
  const shownRef = useRef(robot)
  useEffect(() => {
    const show = (r) => { shownRef.current = r; setShownRobot(r) }
    const from = shownRef.current
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (!robot?.position || !from?.position || reduce
        || Math.hypot(robot.position.x - from.position.x, robot.position.y - from.position.y) > GLIDE_MAX_JUMP_M) {
      show(robot)
      return undefined
    }
    const t0 = performance.now()
    const dYaw = robot.yaw != null && from.yaw != null
      ? Math.atan2(Math.sin(robot.yaw - from.yaw), Math.cos(robot.yaw - from.yaw))
      : 0
    let frame = 0
    const step = (now) => {
      const t = Math.min(1, (now - t0) / GLIDE_MS)
      show({
        ...robot,
        position: {
          x: from.position.x + (robot.position.x - from.position.x) * t,
          y: from.position.y + (robot.position.y - from.position.y) * t,
        },
        yaw: robot.yaw != null && from.yaw != null ? from.yaw + dYaw * t : robot.yaw,
      })
      if (t < 1) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [robot])

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const fit = () => {
      const rect = el.getBoundingClientRect()
      const next = { width: Math.max(1, Math.floor(rect.width)), height: Math.max(1, Math.floor(rect.height)) }
      setSize(next)
      onSizeChange?.(next)
    }
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(el)
    return () => ro.disconnect()
  }, [onSizeChange])

  const toScreen = useCallback((wx, wy) => worldToScreen(wx, wy, info, view), [info, view])
  const toWorld = useCallback((sx, sy) => screenToWorld(sx, sy, info, view), [info, view])
  // The map can be turned on screen (view.rot); a world heading is drawn turned with it.
  const rot = view.rot ?? 0
  const localPoint = (e) => {
    const rect = canvasRef.current.getBoundingClientRect()
    return { x: e.clientX - rect.left, y: e.clientY - rect.top }
  }

  const robotPx = info ? Math.max(18, 0.6 * robotRadius(view.scale / info.resolution)) : 18
  const robotPoints = useCallback(() => robots
    .filter((r) => r.position)
    .map((r) => ({ id: r.id, ...toScreen(r.position.x, r.position.y) })), [robots, toScreen])
  const robotAt = useCallback((pt) => pickAt(pt, [], robotPoints(), { pinPx: 0, robotPx }).robot,
    [robotPoints, robotPx])
  // A robot on a pin under the pointer: { pin, robot }, else null
  const bothAt = (pt) => {
    if (!onSelectRobot || placingType) return null
    const pick = pickAt(pt, pins.filter(canPick).map((p) => ({ id: p.id, ...toScreen(p.x, p.y) })),
      robotPoints(), { pinPx: PIN_HIT_PX, robotPx })
    return pick.pin && pick.robot ? pick : null
  }

  const hitTest = useCallback((pt) => {
    if (!info) return null

    const selected = pins.find((p) => p.id === selectedId)
    if (editable && selected && !selected.locked && HEADING_TYPES.has(selected.type)) {
      const c = toScreen(selected.x, selected.y)
      const yaw = (effectiveYaw(selected) ?? 0) - rot
      const hx = c.x + Math.cos(-yaw) * HANDLE_ORBIT_PX
      const hy = c.y + Math.sin(-yaw) * HANDLE_ORBIT_PX
      if (Math.hypot(pt.x - hx, pt.y - hy) <= HANDLE_HIT_PX) return { kind: 'handle', id: selected.id }
    }
    for (let i = pins.length - 1; i >= 0; i--) {
      const pin = pins[i]
      const c = toScreen(pin.x, pin.y)
      if (Math.hypot(pt.x - c.x, pt.y - c.y) <= PIN_HIT_PX) return { kind: 'pin', id: pin.id }
    }

    for (let i = pins.length - 1; i >= 0; i--) {
      const r = chipRectsRef.current.get(pins[i].id)
      if (r && pt.x >= r.x && pt.x <= r.x + r.w && pt.y >= r.y && pt.y <= r.y + r.h) {
        return { kind: 'pin', id: pins[i].id }
      }
    }

    if (onSelectRobot && !placingType) {
      const id = robotAt(pt)
      if (id) return { kind: 'robot', id }
    }
    return null
  }, [info, pins, selectedId, editable, toScreen, rot, onSelectRobot, placingType, robotAt])
  function onPointerDown(e) {
    if (!info) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const pt = localPoint(e)
    closeChooser()
    const hit = hitTest(pt)

    if (hit?.kind !== 'handle') {
      // A robot on a pin: the chooser opens on release, so a drag from there still pans
      const both = bothAt(pt)
      if (both) {
        dragRef.current = { kind: 'pan', startX: pt.x, startY: pt.y, moved: false, ox: view.x, oy: view.y, choose: both }
        return
      }
    }
    if (hit?.kind === 'handle') {
      dragRef.current = { kind: 'handle', id: hit.id, startX: pt.x, startY: pt.y, moved: false }
      setCursor('grabbing')
      return
    }
    if (hit?.kind === 'robot') {
      // Selected on release, so a drag that starts on a robot still pans
      dragRef.current = { kind: 'pan', startX: pt.x, startY: pt.y, moved: false, ox: view.x, oy: view.y, robotId: hit.id }
      return
    }
    if (hit?.kind === 'pin') {
      onSelect(hit.id)
      const free = editable && !pins.find((p) => p.id === hit.id)?.locked
      dragRef.current = free
        ? { kind: 'pin', id: hit.id, startX: pt.x, startY: pt.y, moved: false }
        : null
      if (free) setCursor('grabbing')
      return
    }
    dragRef.current = {
      kind: 'pan', startX: pt.x, startY: pt.y, moved: false, ox: view.x, oy: view.y,
    }
    if (!placingType) setCursor('grabbing')
  }
  function onPointerMove(e) {
    if (!info) return
    const pt = localPoint(e)
    const drag = dragRef.current
    if (!drag) {
      onHover?.(toWorld(pt.x, pt.y))
      const hit = hitTest(pt)
      setHoverId(hit?.kind === 'pin' ? hit.id : null)
      if (placingType) setCursor('crosshair')
      else setCursor(hit ? 'pointer' : 'grab')
      return
    }
    if (!drag.moved && Math.hypot(pt.x - drag.startX, pt.y - drag.startY) > 4) drag.moved = true
    onHover?.(toWorld(pt.x, pt.y))
    if (drag.kind === 'pan') {
      onViewChange((v) => ({ ...v, x: drag.ox + (pt.x - drag.startX), y: drag.oy + (pt.y - drag.startY) }))
      return
    }
    if (!drag.moved) return
    if (drag.kind === 'pin') {
      onMovePin(drag.id, toWorld(pt.x, pt.y))
    } else if (drag.kind === 'handle') {
      const pin = pins.find((p) => p.id === drag.id)
      if (pin) {
        const c = toScreen(pin.x, pin.y)
        let yaw = Math.atan2(-(pt.y - c.y), pt.x - c.x) + rot

        if (e.shiftKey) {
          const step = Math.PI / 12
          yaw = Math.round(yaw / step) * step
        }
        onSetYaw(drag.id, yaw)
      }
    }
  }

  function onDoubleClick(e) {
    if (!info || !editable) return
    const hit = hitTest(localPoint(e))
    if (hit?.kind === 'pin') onRename?.(hit.id)
  }
  function onPointerUp(e) {
    const drag = dragRef.current
    dragRef.current = null
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    setCursor(placingType ? 'crosshair' : 'grab')
    if (!drag || !info) return
    if (drag.kind === 'pan' && !drag.moved && drag.choose) {
      setChooser(drag.choose)
      return
    }
    if (drag.kind === 'pan' && !drag.moved && drag.robotId) {
      onSelectRobot?.(drag.robotId)
      return
    }
    if (drag.kind === 'pan' && !drag.moved) {
      const pt = localPoint(e)
      if (!placingType) {
        if (onEmptyClick?.(pt)) return
        return onSelect(null)
      }
      const now = performance.now()
      const prev = lastPlaceRef.current
      const isEcho = prev
        && now - prev.t < 400
        && Math.hypot(pt.x - prev.x, pt.y - prev.y) < 8
      if (isEcho) return
      lastPlaceRef.current = { x: pt.x, y: pt.y, t: now }
      onPlace(placingType, toWorld(pt.x, pt.y))
    }
  }
  useEffect(() => {
    const el = canvasRef.current
    if (!el) return
    const onWheel = (e) => {
      e.preventDefault()
      const rect = el.getBoundingClientRect()
      const mx = e.clientX - rect.left
      const my = e.clientY - rect.top
      const factor = Math.exp(-e.deltaY * 0.0015)
      onViewChange((v) => {
        const next = clamp(v.scale * factor, MIN_ZOOM, MAX_ZOOM)
        if (next === v.scale) return v
        return { ...v, scale: next, x: mx - (mx - v.x) * (next / v.scale), y: my - (my - v.y) * (next / v.scale) }
      })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [onViewChange])
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !size.width) return
    const ctx = canvas.getContext('2d')
    const c = readColors()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.fillStyle = c.unknown
    ctx.fillRect(0, 0, size.width, size.height)
    if (!info) return
    const { scale, x: ox, y: oy } = view
    const w = info.width * scale
    const h = info.height * scale

    ctx.save()
    ctx.translate(ox, oy)
    ctx.rotate(rot)
    ctx.imageSmoothingEnabled = rot !== 0
    if (image) ctx.drawImage(image, 0, 0, w, h)
    ctx.strokeStyle = c.border
    ctx.lineWidth = 1
    ctx.strokeRect(0, 0, w, h)
    ctx.restore()

    drawUnder?.(ctx, toScreen)

    const ordered = [...pins].sort(
      (a, b) => (a.type === 'simple' ? 0 : 1) - (b.type === 'simple' ? 0 : 1))

    const ownPins = pins.filter((p) => p.source !== 'mapping')
    const chipRects = new Map()
    for (const pin of ordered) {
      const s = toScreen(pin.x, pin.y)
      if (pin.type === 'pose') drawRobotMarker(ctx, s, (pin.yaw ?? 0) - rot, robotRadius(scale / info.resolution), c.pose, { ghost: true })
      const color = c[pin.type] ?? c.simple
      const selected = pin.id === selectedId
      const hovered = pin.id === hoverId
      const yaw = effectiveYaw(pin)
      if (yaw != null) drawHeadingArrow(ctx, s, yaw - rot, color)
      const fromMap = pin.source === 'mapping'
      const chip = drawPin(ctx, s, pin, color, selected,
        // A page drawing one map of a graph passes each pin's graph-wide name and number, so
        // the map shows the same "POI3" as the lists; counted over this map's pins otherwise.
        fromMap ? 'P' : pin.number ?? displayNumber(pin, ownPins),
        showNames || selected || hovered ? pin.name ?? displayName(pin, ownPins) : null, hovered)
      if (fromMap) drawMappingRing(ctx, s)
      if (pin.unpaired) drawUnpairedRing(ctx, s)
      if (pin.locked) drawLockBadge(ctx, s)
      if (chip) chipRects.set(pin.id, chip)
    }
    chipRectsRef.current = chipRects

    if (shownRobot?.position) {
      const at = toScreen(shownRobot.position.x, shownRobot.position.y)
      const radius = robotRadius(scale / info.resolution)
      drawRobotMarker(ctx, at, (shownRobot.yaw ?? 0) - rot, radius, robotColor ?? c.robot)
      drawNameChip(ctx, at.x, at.y - robotMarkerReach(radius), robotName, true, robotColor ?? c.robot)
      if (robotWarn) drawWarnSign(ctx, at, radius)
    }

    const selected = pins.find((p) => p.id === selectedId)
    if (editable && selected && !selected.locked && HEADING_TYPES.has(selected.type)) {
      drawRotateHandle(ctx, toScreen(selected.x, selected.y), (effectiveYaw(selected) ?? 0) - rot, selected.type === 'pose' ? c.pose : c.accent)
    }
  }, [size, info, image, view, rot, pins, selectedId, hoverId, shownRobot, robotName, robotColor, robotWarn, editable, toScreen, themeTick, drawUnder, showNames])

  return (
    <div ref={wrapRef} style={{ position: 'absolute', inset: 0, overflow: 'hidden' }}>
      <canvas
        ref={canvasRef}
        width={size.width}
        height={size.height}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onDoubleClick={onDoubleClick}
        onPointerLeave={() => { setHoverId(null); onHover?.(null) }}
        style={{ display: 'block', width: '100%', height: '100%', cursor, touchAction: 'none' }}
      />
      {blink && shownRobot?.position && info && (() => {
        // A CSS-pulsed ring over the marker, so the canvas never redraws to blink
        const at = toScreen(shownRobot.position.x, shownRobot.position.y)
        const r = robotRadius(view.scale / info.resolution) + 8
        return (
          <div
            className="c2-robot-blink"
            style={{ left: at.x - r, top: at.y - r, width: 2 * r, height: 2 * r, borderColor: robotColor ?? 'var(--robot-marker)' }}
          />
        )
      })()}
      {chooser && info && (() => {
        const pin = pins.find((p) => p.id === chooser.pin)
        const bot = robots.find((r) => r.id === chooser.robot)
        if (!pin || !bot?.position) return null
        const at = toScreen(bot.position.x, bot.position.y)
        const pinName = pin.name ?? displayName(pin, pins.filter((p) => p.map === pin.map))
        const pick = (fn) => (e) => { e.stopPropagation(); closeChooser(); fn() }
        return (
          <div
            ref={chooserRef}
            className="c2-pick-chooser"
            style={{ left: at.x, top: at.y + robotPx + 10 }}
          >
            <div className="c2-pick-title val-mono">SELECT</div>
            <button type="button" title={`Select ${bot.id}`} onClick={pick(() => onSelectRobot(bot.id))}>
              <span className="c2-pick-icon"><StandingIcon size={18} /></span>
              <span className="c2-pick-text">
                <span className="c2-pick-name val-mono">{bot.id}</span>
                <span className="c2-pick-sub val-mono">Robot</span>
              </span>
              {bot.badge}
            </button>
            <button type="button" title={`Select ${pinName}`} onClick={pick(() => onSelect(pin.id))}>
              <span className="c2-pick-icon"><C2PinGlyph type={pin.type} size={18} /></span>
              <span className="c2-pick-text">
                <span className="c2-pick-name val-mono">{pinName}</span>
                <span className="c2-pick-sub val-mono">{PICK_SUB[pin.type] ?? 'Waypoint'} · send a robot</span>
              </span>
            </button>
          </div>
        )
      })()}
    </div>
  )
}

const PICK_SUB = { action: 'Point of Interest', home: 'Home', charger: 'Charger', staging: 'Staging' }
const ACTION_RADIUS = 14
const SIMPLE_RADIUS = 10
const HOME_RADIUS = 15
function drawPin(ctx, s, pin, color, selected, number, name, hovered = false) {
  if (pin.type === 'pose') {
    drawPose(ctx, s, color, selected)
    // Above the heading ring, so it never covers the handle
    return drawNameChip(ctx, s.x, s.y - HANDLE_ORBIT_PX - 10, name, true, color)
  }
  if (pin.type === 'simple') {
    drawSimple(ctx, s, color, selected)
    // Only on hover or when selected: simple waypoints are many and their names would crowd
    return selected || hovered ? drawNameChip(ctx, s.x, s.y - SIMPLE_RADIUS - 6, name, true, color) : null
  }
  if (pin.type === 'home' || pin.type === 'charger') {
    drawHome(ctx, s, color, selected, pin.type === 'charger')
    return drawNameChip(ctx, s.x, s.y - HOME_RADIUS - 6, name, selected, color)
  }
  if (pin.type === 'map_switch') return drawAction(ctx, s, color, selected, '⇄', name)
  if (pin.type === 'staging') return drawAction(ctx, s, color, selected, 'S', name)
  return drawAction(ctx, s, color, selected, number, name)
}

function frostCircle(ctx, s, r) {
  const m = ctx.getTransform()
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.beginPath()
  ctx.arc(m.a * s.x + m.e, m.d * s.y + m.f, r * m.a, 0, Math.PI * 2)
  ctx.clip()
  ctx.filter = `blur(${3 * m.a}px)`
  ctx.drawImage(ctx.canvas, 0, 0)
  ctx.restore()
}

function drawAction(ctx, s, color, selected, number, name) {
  frostCircle(ctx, s, ACTION_RADIUS)
  ctx.save()
  ctx.translate(s.x, s.y)

  if (selected) {
    ctx.beginPath()
    ctx.arc(0, 0, ACTION_RADIUS + 9, 0, Math.PI * 2)
    ctx.fillStyle = color
    ctx.globalAlpha = 0.2
    ctx.fill()
    ctx.globalAlpha = 1
  }
  ctx.beginPath()
  ctx.arc(0, 0, ACTION_RADIUS, 0, Math.PI * 2)
  ctx.fillStyle = color
  ctx.globalAlpha = selected ? 0.8 : 0.55
  ctx.fill()
  ctx.globalAlpha = 1
  const shine = ctx.createRadialGradient(-ACTION_RADIUS * 0.4, -ACTION_RADIUS * 0.5, 0, 0, 0, ACTION_RADIUS)
  shine.addColorStop(0, 'rgba(255,255,255,0.65)')
  shine.addColorStop(0.45, 'rgba(255,255,255,0.12)')
  shine.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.fillStyle = shine
  ctx.fill()
  ctx.strokeStyle = 'rgba(255,255,255,0.9)'
  ctx.lineWidth = selected ? 3 : 1.6
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(0, 0, ACTION_RADIUS + 1, 0, Math.PI * 2)
  ctx.strokeStyle = color
  ctx.lineWidth = 1
  ctx.stroke()
  ctx.fillStyle = '#FFFFFF'
  ctx.font = '700 14px Inter, system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.shadowColor = 'rgba(0,0,0,0.6)'
  ctx.shadowBlur = 3
  ctx.fillText(String(number), 0, 0.5)
  ctx.restore()
  return drawNameChip(ctx, s.x, s.y - ACTION_RADIUS - 6, name, selected, color)
}
function drawSimple(ctx, s, color, selected) {
  ctx.save()
  ctx.translate(s.x, s.y)
  if (selected) {
    ctx.beginPath()
    ctx.arc(0, 0, SIMPLE_RADIUS + 8, 0, Math.PI * 2)
    ctx.fillStyle = color
    ctx.globalAlpha = 0.22
    ctx.fill()
    ctx.globalAlpha = 1
  }
  ctx.beginPath()
  ctx.arc(0, 0, SIMPLE_RADIUS, 0, Math.PI * 2)
  ctx.strokeStyle = 'rgba(255,255,255,0.9)'
  ctx.lineWidth = 5.5
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(0, 0, SIMPLE_RADIUS, 0, Math.PI * 2)
  ctx.setLineDash([5, 3.5])
  ctx.lineCap = 'round'
  ctx.strokeStyle = color
  ctx.lineWidth = selected ? 3.4 : 2.8
  ctx.stroke()
  ctx.setLineDash([])
  ctx.lineCap = 'butt'
  ctx.beginPath()
  ctx.arc(0, 0, 3, 0, Math.PI * 2)
  ctx.fillStyle = color
  ctx.fill()
  ctx.restore()
}

// A Home ("H") or, with bolt, a Charger (lightning bolt)
function drawHome(ctx, s, color, selected, bolt = false) {
  ctx.save()
  ctx.translate(s.x, s.y)
  if (selected) {
    ctx.beginPath()
    ctx.arc(0, 0, HOME_RADIUS + 9, 0, Math.PI * 2)
    ctx.fillStyle = color
    ctx.globalAlpha = 0.2
    ctx.fill()
    ctx.globalAlpha = 1
  }
  ctx.beginPath()
  ctx.arc(0, 0, HOME_RADIUS, 0, Math.PI * 2)
  ctx.fillStyle = color
  ctx.shadowColor = 'rgba(0,0,0,0.45)'
  ctx.shadowBlur = 4
  ctx.shadowOffsetY = 1.5
  ctx.fill()
  ctx.shadowColor = 'transparent'
  ctx.shadowOffsetY = 0
  ctx.strokeStyle = '#FFFFFF'
  ctx.lineWidth = selected ? 3.2 : 2.6
  ctx.stroke()
  ctx.fillStyle = '#FFFFFF'
  if (bolt) {
    const k = HOME_RADIUS / 12
    ctx.beginPath()
    ctx.moveTo(1.5 * k, -8 * k)
    ctx.lineTo(-5 * k, 1.5 * k)
    ctx.lineTo(-0.5 * k, 1.5 * k)
    ctx.lineTo(-1.5 * k, 8 * k)
    ctx.lineTo(5 * k, -1.5 * k)
    ctx.lineTo(0.5 * k, -1.5 * k)
    ctx.closePath()
    ctx.fill()
  } else {
    ctx.font = '700 18px Inter, system-ui, sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText('H', 0, 0.5)
  }
  ctx.restore()
}
function drawMappingRing(ctx, s) {
  ctx.save()
  ctx.beginPath()
  ctx.arc(s.x, s.y, ACTION_RADIUS + 5, 0, Math.PI * 2)
  ctx.strokeStyle = '#FFFFFF'
  ctx.lineWidth = 1.6
  ctx.setLineDash([3, 3])
  ctx.stroke()
  ctx.restore()
}

// A map switch still waiting for its pair, as the navplan tester draws it.
function drawUnpairedRing(ctx, s) {
  ctx.save()
  ctx.beginPath()
  ctx.arc(s.x, s.y, 26, 0, Math.PI * 2)
  ctx.strokeStyle = '#FBBF24'
  ctx.lineWidth = 2.5
  ctx.setLineDash([6, 4])
  ctx.stroke()
  ctx.restore()
}

// Placed by auto match: a small padlock at the pin's lower right.
function drawLockBadge(ctx, s) {
  ctx.save()
  ctx.translate(s.x + ACTION_RADIUS - 2, s.y + ACTION_RADIUS - 2)
  ctx.beginPath()
  ctx.arc(0, 0, 8, 0, Math.PI * 2)
  ctx.fillStyle = 'rgba(11, 7, 16, 0.94)'
  ctx.fill()
  ctx.strokeStyle = '#FFFFFF'
  ctx.lineWidth = 1.3
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(0, -1, 2.2, Math.PI, 0)
  ctx.stroke()
  ctx.beginPath()
  ctx.roundRect(-3.4, -1, 6.8, 5, 1)
  ctx.fillStyle = '#FFFFFF'
  ctx.fill()
  ctx.restore()
}

function drawPose(ctx, s, color, selected) {
  ctx.save()
  ctx.translate(s.x, s.y)
  if (selected) {
    ctx.beginPath()
    ctx.arc(0, 0, 26, 0, Math.PI * 2)
    ctx.fillStyle = color
    ctx.globalAlpha = 0.18
    ctx.fill()
    ctx.globalAlpha = 1
  }
  ctx.beginPath()
  ctx.arc(0, 0, 4, 0, Math.PI * 2)
  ctx.fillStyle = color
  ctx.fill()
  ctx.restore()
}
function drawHeadingArrow(ctx, s, yaw, color) {
  const len = 30
  const tipX = s.x + Math.cos(-yaw) * len
  const tipY = s.y + Math.sin(-yaw) * len
  ctx.save()
  ctx.strokeStyle = color
  ctx.fillStyle = color
  ctx.lineWidth = 2.5
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.moveTo(s.x, s.y)
  ctx.lineTo(tipX, tipY)
  ctx.stroke()
  const wing = 7
  ctx.beginPath()
  ctx.moveTo(tipX, tipY)
  ctx.lineTo(tipX - Math.cos(-yaw - 0.45) * wing, tipY - Math.sin(-yaw - 0.45) * wing)
  ctx.lineTo(tipX - Math.cos(-yaw + 0.45) * wing, tipY - Math.sin(-yaw + 0.45) * wing)
  ctx.closePath()
  ctx.fill()
  ctx.restore()
}
function drawRotateHandle(ctx, s, yaw, accent) {
  ctx.save()
  ctx.strokeStyle = accent
  ctx.globalAlpha = 0.35
  ctx.lineWidth = 1.2
  ctx.beginPath()
  ctx.arc(s.x, s.y, HANDLE_ORBIT_PX, 0, Math.PI * 2)
  ctx.stroke()
  ctx.globalAlpha = 1
  ctx.beginPath()
  ctx.arc(s.x + Math.cos(-yaw) * HANDLE_ORBIT_PX, s.y + Math.sin(-yaw) * HANDLE_ORBIT_PX, 6, 0, Math.PI * 2)
  ctx.fillStyle = accent
  ctx.fill()
  ctx.strokeStyle = '#FFFFFF'
  ctx.lineWidth = 2
  ctx.stroke()
  ctx.restore()
}
const robotRadius = (pxPerM) => Math.max(ROBOT_MIN_PX, ROBOT_RADIUS_M * pxPerM)
