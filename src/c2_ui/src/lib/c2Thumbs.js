import { pixelToWorld } from './c2Coords'
import { applyFrame, framesOnto } from './c2Graph'
import { combinedColor, drawMapsOnto } from './c2GraphDraw'

// Thumbnails for the Map and Graph managers' icon view.

// Map images, fetched once per page load and shared by every card.
const imageCache = new Map()
export function loadMapImage(id) {
  if (!imageCache.has(id)) {
    imageCache.set(id, new Promise((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => { imageCache.delete(id); reject(new Error(`map ${id} did not load`)) }
      img.src = `/api/maps2d/${encodeURIComponent(id)}/image`
    }))
  }
  return imageCache.get(id)
}

// World -> screen for one view: turned by rot (as the Path Editor shows it), then fitted into box.
function fitter(pts, rot, box, pad) {
  const c = Math.cos(rot)
  const s = Math.sin(rot)
  const turn = (p) => ({ u: c * p.x + s * p.y, v: s * p.x - c * p.y })
  const t = pts.map(turn)
  const minU = Math.min(...t.map((q) => q.u))
  const maxU = Math.max(...t.map((q) => q.u))
  const minV = Math.min(...t.map((q) => q.v))
  const maxV = Math.max(...t.map((q) => q.v))
  const k = Math.min((box.w - 2 * pad) / Math.max(maxU - minU, 1e-6), (box.h - 2 * pad) / Math.max(maxV - minV, 1e-6))
  const ox = box.x + box.w / 2 - k * (minU + maxU) / 2
  const oy = box.y + box.h / 2 - k * (minV + maxV) / 2
  return (x, y) => { const q = turn({ x, y }); return { x: ox + k * q.u, y: oy + k * q.v } }
}

function corners(info, frame) {
  return [[0, 0], [info.width, 0], [0, info.height], [info.width, info.height]]
    .map(([px, py]) => applyFrame(frame, pixelToWorld(px, py, info)))
}

// The map image itself, drawn through toScreen.
function drawImage(ctx, img, info, toScreen) {
  const at = (px, py) => { const w = pixelToWorld(px, py, info); return toScreen(w.x, w.y) }
  const o = at(0, 0)
  const ax = at(1, 0)
  const ay = at(0, 1)
  ctx.save()
  ctx.setTransform(ax.x - o.x, ax.y - o.y, ay.x - o.x, ay.y - o.y, o.x, o.y)
  ctx.drawImage(img, 0, 0)
  ctx.restore()
}

// The route on top: links as thin lines, own points as dots in their pin colour.
function drawRoute(ctx, graph, where, colors, dpr) {
  const own = graph.pins.filter((p) => p.source !== 'mapping')
  const at = new Map()
  for (const p of own) { const s = where(p); if (s) at.set(p.id, s) }
  ctx.save()
  ctx.strokeStyle = 'rgba(100, 116, 139, 0.9)'
  ctx.lineWidth = 1.5 * dpr
  for (const key of graph.links ?? []) {
    const [a, b] = key.split('|').map((id) => at.get(id))
    if (!a || !b) continue
    ctx.beginPath()
    ctx.moveTo(a.x, a.y)
    ctx.lineTo(b.x, b.y)
    ctx.stroke()
  }
  for (const p of own) {
    const s = at.get(p.id)
    if (!s) continue
    ctx.beginPath()
    ctx.arc(s.x, s.y, 3.2 * dpr, 0, Math.PI * 2)
    ctx.fillStyle = colors[p.type] ?? colors.simple
    ctx.fill()
    ctx.lineWidth = 1 * dpr
    ctx.strokeStyle = '#FFFFFF'
    ctx.stroke()
  }
  ctx.restore()
}

export function pinColors() {
  const css = getComputedStyle(document.documentElement)
  const v = (name, fallback) => css.getPropertyValue(name).trim() || fallback
  const simple = v('--pin-simple', '#1F1F1F')
  return { action: v('--pin-poi', '#DC2626'), simple, home: v('--pin-home', '#34D399'), charger: v('--pin-charger', '#2DD4BF'), staging: v('--pin-staging', '#FB923C'), map_switch: v('--pin-map-switch', '#1D4ED8') }
}

// A graph's picture: its maps laid on one (Stacked View) when every map is joined, else side by
// side. byId: map_id -> normalised map entry; images: map_id -> image. Canvas pixels (dpr scaled).
export function drawGraphThumb(ctx, w, h, graph, byId, images, dpr = 1) {
  ctx.clearRect(0, 0, w, h)
  const maps = graph.maps.filter((m) => byId.has(m) && images.has(m))
  if (!maps.length) return false
  const colors = pinColors()
  const rotations = graph.rotations ?? {}
  const pad = 6 * dpr

  const base = maps[0]
  const frames = maps.length > 1 ? framesOnto(graph.pins, base, graph.maps, graph.alignments ?? {}) : null
  if (frames && maps.every((m) => frames.has(m))) {
    const pts = maps.flatMap((m) => corners(byId.get(m), frames.get(m)))
    const toScreen = fitter(pts, (Number(rotations[base]) || 0) * Math.PI / 180, { x: 0, y: 0, w, h }, pad)
    drawImage(ctx, images.get(base), byId.get(base), toScreen)
    drawMapsOnto(ctx, toScreen, frames, base, images, byId, (m) => combinedColor(graph.maps, m))
    drawRoute(ctx, graph, (p) => (frames.has(p.map) ? (({ x, y }) => toScreen(x, y))(applyFrame(frames.get(p.map), p)) : null), colors, dpr)
    return true
  }

  // Side by side, one tile per map
  const cols = Math.ceil(Math.sqrt(maps.length))
  const rows = Math.ceil(maps.length / cols)
  const gap = 4 * dpr
  const tw = (w - gap * (cols - 1)) / cols
  const th = (h - gap * (rows - 1)) / rows
  maps.forEach((m, i) => {
    const info = byId.get(m)
    const box = { x: (i % cols) * (tw + gap), y: Math.floor(i / cols) * (th + gap), w: tw, h: th }
    const id = { turn: 0, tx: 0, ty: 0 }
    const toScreen = fitter(corners(info, id), (Number(rotations[m]) || 0) * Math.PI / 180, box, pad / 2)
    drawImage(ctx, images.get(m), info, toScreen)
    drawRoute(ctx, { ...graph, pins: graph.pins.filter((p) => p.map === m) }, (p) => toScreen(p.x, p.y), colors, dpr)
  })
  return true
}
