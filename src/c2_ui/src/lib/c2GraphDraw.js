import { pixelToWorld } from './c2Coords'
import { applyFrame } from './c2Graph'

const LINK_COLOR = 'rgba(100, 116, 139, 0.9)'
const WALL_COLOR = 'rgba(217, 119, 6, 0.95)'
// The selected robot's route: graph legs as dark-green dashes (its green booking covers them),
// driven legs solid grey, a Go to (free nav) path as thin purple dots
const ROUTE_COLOR = '#166534'
const ROUTE_WIDTH = 15
const ROUTE_DASH = [12, 26]
const DONE_COLOR = 'rgba(148, 163, 184, 0.9)'
const FREE_NAV_COLOR = '#7C3AED'
const FREE_NAV_WIDTH = 5
const FREE_NAV_DOTS = [2, 9]

function strokePath(ctx, toScreen, pts) {
  if (!pts || pts.length < 2) return
  ctx.beginPath()
  pts.forEach((p, k) => {
    const s = toScreen(p.x, p.y)
    if (k === 0) ctx.moveTo(s.x, s.y)
    else ctx.lineTo(s.x, s.y)
  })
  ctx.stroke()
}

// plan: { robotLeg, legs, doneFlags, freeNav }
export function drawRoute(ctx, toScreen, { robotLeg, legs, doneFlags, freeNav = false }) {
  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  if (freeNav) {
    ctx.strokeStyle = FREE_NAV_COLOR
    ctx.lineWidth = FREE_NAV_WIDTH
    ctx.setLineDash(FREE_NAV_DOTS)
    for (const leg of legs) strokePath(ctx, toScreen, leg)
    strokePath(ctx, toScreen, robotLeg)
    ctx.restore()
    return
  }
  ctx.lineWidth = ROUTE_WIDTH
  legs.forEach((leg, k) => {
    const done = Boolean(doneFlags?.[k])
    ctx.strokeStyle = done ? DONE_COLOR : ROUTE_COLOR
    ctx.setLineDash(done ? [] : ROUTE_DASH)
    strokePath(ctx, toScreen, leg)
  })
  ctx.strokeStyle = ROUTE_COLOR
  ctx.setLineDash(ROUTE_DASH)
  strokePath(ctx, toScreen, robotLeg)
  ctx.restore()
}

export function drawGraphLayer(ctx, toScreen, { points, links, selectedKey, pending, accent }) {
  const byId = new Map(points.map((p) => [p.id, p]))
  const polyline = (pts) => strokePath(ctx, toScreen, pts)

  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  for (const l of links) {
    const a = byId.get(l.a)
    const b = byId.get(l.b)
    if (!a || !b) continue
    const selected = l.key === selectedKey
    ctx.strokeStyle = selected ? accent : l.crossesWall ? WALL_COLOR : LINK_COLOR
    ctx.lineWidth = selected ? 4 : 2.5
    ctx.setLineDash(l.crossesWall && !selected ? [6, 5] : [])
    polyline([a, b])
  }
  ctx.setLineDash([])

  if (pending?.from && pending?.to) {
    ctx.strokeStyle = accent
    ctx.lineWidth = 2
    ctx.setLineDash([4, 4])
    polyline([pending.from, pending.to])
    ctx.setLineDash([])
  }

  ctx.restore()
}

// A name on a dark chip, its bottom edge at bottomY. Returns its rectangle.
// A robot on the map: a top-view quadruped (dark body, status-coloured rim, feet and head) on a
// tinted halo, with a heading arrow ahead. s: screen centre, yaw: screen heading (radians,
// counter-clockwise), radius: the halo's half-length (px). ghost: a pose being placed;
// dim: a robot other than the selected one.
export function drawRobotMarker(ctx, s, yaw, radius, color, { ghost = false, dim = false } = {}) {
  const k = radius / 0.78
  const a = ghost ? 0.55 : dim ? 0.8 : 1
  ctx.save()
  ctx.translate(s.x, s.y)
  ctx.rotate(-yaw)
  ctx.globalAlpha = a * 0.2
  ctx.beginPath()
  ctx.ellipse(0, 0, 0.78 * k, 0.5 * k, 0, 0, Math.PI * 2)
  ctx.fillStyle = color
  ctx.fill()
  if (ghost) {
    ctx.globalAlpha = a * 0.7
    ctx.setLineDash([4, 3])
    ctx.strokeStyle = color
    ctx.lineWidth = 1.5
    ctx.stroke()
    ctx.setLineDash([])
  }
  ctx.globalAlpha = a
  // Legs: hip to foot, then a coloured foot
  const legs = [[0.3, 0.13, 0.42, 0.3], [0.3, -0.13, 0.42, -0.3], [-0.3, 0.13, -0.36, 0.3], [-0.3, -0.13, -0.36, -0.3]]
  ctx.lineCap = 'round'
  ctx.strokeStyle = '#2A2136'
  ctx.lineWidth = 0.13 * k
  for (const [hx, hy, fx, fy] of legs) {
    ctx.beginPath()
    ctx.moveTo(hx * k, hy * k)
    ctx.lineTo(fx * k, fy * k)
    ctx.stroke()
  }
  ctx.fillStyle = color
  for (const [, , fx, fy] of legs) {
    ctx.beginPath()
    ctx.arc(fx * k, fy * k, 0.07 * k, 0, Math.PI * 2)
    ctx.fill()
  }
  // Body
  ctx.beginPath()
  ctx.roundRect(-0.44 * k, -0.17 * k, 0.88 * k, 0.34 * k, 0.17 * k)
  ctx.shadowColor = 'rgba(0, 0, 0, 0.5)'
  ctx.shadowBlur = 6
  ctx.fillStyle = '#1B1328'
  ctx.fill()
  ctx.shadowColor = 'transparent'
  ctx.lineWidth = dim ? 2 : 2.5
  ctx.strokeStyle = color
  ctx.stroke()
  // Head, a chevron on the back and the heading arrow
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.roundRect(0.36 * k, -0.12 * k, 0.2 * k, 0.24 * k, 0.09 * k)
  ctx.fill()
  ctx.beginPath()
  ctx.moveTo(0.2 * k, 0)
  ctx.lineTo(-0.06 * k, -0.09 * k)
  ctx.lineTo(-0.06 * k, 0.09 * k)
  ctx.closePath()
  ctx.fill()
  ctx.beginPath()
  ctx.moveTo(0.86 * k, 0)
  ctx.lineTo(0.68 * k, -0.12 * k)
  ctx.lineTo(0.68 * k, 0.12 * k)
  ctx.closePath()
  ctx.fill()
  ctx.restore()
}
// How far above its centre a robot marker's name sits, clear of it whichever way it faces
// The warning sign at a robot marker's top right, filled so it reads on any map
export function drawWarnSign(ctx, s, radius) {
  const x = s.x + radius * 0.72
  const y = s.y - radius * 0.62
  ctx.save()
  ctx.lineJoin = 'round'
  ctx.beginPath()
  ctx.moveTo(x, y - 10)
  ctx.lineTo(x + 11, y + 9)
  ctx.lineTo(x - 11, y + 9)
  ctx.closePath()
  ctx.strokeStyle = '#1B1328'
  ctx.lineWidth = 5
  ctx.stroke()
  ctx.strokeStyle = '#FBBF24'
  ctx.lineWidth = 2
  ctx.stroke()
  ctx.fillStyle = '#FBBF24'
  ctx.fill()
  ctx.fillStyle = '#1B1328'
  ctx.fillRect(x - 1.2, y - 4, 2.4, 7)
  ctx.beginPath()
  ctx.arc(x, y + 5.8, 1.5, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
}

export const robotMarkerReach = (radius) => radius * 1.1 + 6

export function drawNameChip(ctx, cx, bottomY, name, selected, color) {
  if (!name) return null
  ctx.save()
  ctx.font = '700 13px Inter, system-ui, sans-serif'
  const padX = 8
  const w = ctx.measureText(name).width + padX * 2
  const h = 22
  const x = cx - w / 2
  const y = bottomY - h

  ctx.beginPath()
  ctx.roundRect(x, y, w, h, 4)
  ctx.fillStyle = 'rgba(11, 7, 16, 0.94)'
  ctx.shadowColor = 'rgba(0,0,0,0.45)'
  ctx.shadowBlur = 4
  ctx.shadowOffsetY = 1
  ctx.fill()
  ctx.shadowColor = 'transparent'
  ctx.shadowOffsetY = 0
  ctx.strokeStyle = color
  ctx.lineWidth = selected ? 2 : 1.4
  ctx.stroke()
  ctx.fillStyle = '#FFFFFF'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(name, cx, y + h / 2 + 0.5)
  ctx.restore()
  return { x, y, w, h }
}

export function distToSegment(p, a, b) {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len2 = dx * dx + dy * dy
  const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

// -- Combined view (Path Editor and C2) ------------------------------------------
// Each other map's walls drawn in its own colour over the base map, so double walls show where
// the maps disagree. The tinted copy of each image is built once.
// Other maps' walls in the Stacked View: greys, lighter than the base map's near-black walls
const COMBINED_COLORS = ['#71717A', '#A1A1AA', '#52525B']
export const combinedColor = (maps, m) => COMBINED_COLORS[Math.max(0, maps.indexOf(m) - 1) % COMBINED_COLORS.length]

const tintCache = new WeakMap()
function tintedWalls(img, color) {
  const hit = tintCache.get(img)
  if (hit?.color === color) return hit.canvas
  const canvas = document.createElement('canvas')
  canvas.width = img.width
  canvas.height = img.height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  ctx.drawImage(img, 0, 0)
  const data = ctx.getImageData(0, 0, img.width, img.height)
  const px = data.data
  const r = parseInt(color.slice(1, 3), 16)
  const g = parseInt(color.slice(3, 5), 16)
  const b = parseInt(color.slice(5, 7), 16)
  for (let i = 0; i < px.length; i += 4) {
    const v = px[i]
    const wall = px[i + 3] > 0 && v < 100
    const free = px[i + 3] > 0 && v > 225
    px[i] = r
    px[i + 1] = g
    px[i + 2] = b
    // Walls solid, floor faintly tinted (so the shared area shows), unknown left out.
    px[i + 3] = wall ? 235 : free ? 26 : 0
  }
  ctx.putImageData(data, 0, 0)
  tintCache.set(img, { color, canvas })
  return canvas
}

// Draws every map in `frames` but the base onto the base map's canvas: its pixels -> its world
// -> the base map's world -> screen, as one affine per map.
export function drawMapsOnto(ctx, toScreen, frames, base, images, byId, colorOf) {
  for (const [m, f] of frames ?? []) {
    if (m === base) continue
    const img = images.get(m)
    const info = byId.get(m)
    if (!img || !info) continue
    const at = (px, py) => {
      const w = applyFrame(f, pixelToWorld(px, py, info))
      return toScreen(w.x, w.y)
    }
    const o = at(0, 0)
    const ax = at(1, 0)
    const ay = at(0, 1)
    ctx.save()
    ctx.setTransform(ax.x - o.x, ax.y - o.y, ay.x - o.x, ay.y - o.y, o.x, o.y)
    ctx.drawImage(tintedWalls(img, colorOf(m)), 0, 0)
    ctx.restore()
  }
}
