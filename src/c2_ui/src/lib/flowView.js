// Where the workflow canvas looks: view { scale, x, y } puts flow point p at screen p * scale + (x, y).
export const MIN_ZOOM = 0.1
export const MAX_ZOOM = 2
const MARGIN = 24

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

// Zooms by factor, keeping what is under point (screen) in place
export function zoomAt(view, point, factor) {
  const scale = clamp(view.scale * factor, MIN_ZOOM, MAX_ZOOM)
  const k = scale / view.scale
  return { scale, x: point.x - (point.x - view.x) * k, y: point.y - (point.y - view.y) * k }
}

// The whole flow in view, at full size at most
export function fitFlow(flow, size) {
  const scale = clamp(Math.min((size.width - 2 * MARGIN) / flow.width, (size.height - 2 * MARGIN) / flow.height), MIN_ZOOM, 1)
  return { scale, x: (size.width - flow.width * scale) / 2, y: Math.max(MARGIN, (size.height - flow.height * scale) / 2) }
}

// How a workflow opens: from the top, as wide as fits
export function startView(flow, size) {
  const scale = clamp((size.width - 2 * MARGIN) / flow.width, MIN_ZOOM, 1)
  return { scale, x: (size.width - flow.width * scale) / 2, y: MARGIN }
}

// Moves the view so rect (flow units) is on screen; the same view back when it already is
export function reveal(view, rect, size) {
  const shift = (lo, hi, length) => {
    if (lo < MARGIN) return MARGIN - lo
    return hi > length - MARGIN ? Math.max(length - MARGIN - hi, MARGIN - lo) : 0
  }
  const dx = shift(rect.left * view.scale + view.x, rect.right * view.scale + view.x, size.width)
  const dy = shift(rect.top * view.scale + view.y, rect.bottom * view.scale + view.y, size.height)
  return dx || dy ? { ...view, x: view.x + dx, y: view.y + dy } : view
}

// -- a popup of fixed size (pop: { width, height }) at a block (rect, flow units) --------------
const BESIDE = 30
const BELOW = 14
const PEEK = 60

const fitsBeside = (view, rect, size, pop) => (rect.right - rect.left) * view.scale + BESIDE + pop.width + 2 * MARGIN <= size.width

// Where it goes on the screen: beside the block, or below where there is no room.
// out: too little of it is in view
export function popupAt(view, rect, size, pop) {
  const x = (v) => v * view.scale + view.x
  const y = (v) => v * view.scale + view.y
  const side = fitsBeside(view, rect, size, pop)
  const left = side ? x(rect.right) + BESIDE : (x(rect.left) + x(rect.right) - pop.width) / 2
  const top = side ? y(rect.top) - 6 : y(rect.bottom) + BELOW
  const out = top > size.height - PEEK || top + pop.height < PEEK || left > size.width - PEEK || left + pop.width < PEEK
  return { side, left, top, out }
}

// Moves the view so the block and its popup are in the middle, the block's top in sight
export function showPopup(view, rect, size, pop) {
  const at = popupAt({ ...view, x: 0, y: 0 }, rect, size, pop)
  const box = {
    left: Math.min(rect.left * view.scale, at.left), right: Math.max(rect.right * view.scale, at.left + pop.width),
    top: Math.min(rect.top * view.scale, at.top), bottom: Math.max(rect.bottom * view.scale, at.top + pop.height),
  }
  return {
    ...view, x: (size.width - box.right - box.left) / 2, y: Math.max((size.height - box.bottom - box.top) / 2, MARGIN - box.top),
  }
}

export const centred = (view, flow, size) => ({ ...view, x: (size.width - flow.width * view.scale) / 2 })

const POP = { min: 240, max: 360, gap: 14, edge: 10 }

// Where a popup goes without moving the view: right of the block, left of it (avoid: the right is
// taken), or under or over it where neither has room. arrow: where it points at the block.
export function placeBeside(view, rect, size, height, avoid = false) {
  const x = (v) => v * view.scale + view.x
  const y = (v) => v * view.scale + view.y
  const box = { left: x(rect.left), right: x(rect.right), top: y(rect.top), bottom: y(rect.bottom) }
  const out = box.bottom < 0 || box.top > size.height || box.right < 0 || box.left > size.width
  const clampTo = (v, length, all) => Math.max(POP.edge, Math.min(v, all - length - POP.edge))
  const room = { right: avoid ? 0 : size.width - box.right - POP.gap - POP.edge, left: box.left - POP.gap - POP.edge }
  const side = room.right >= Math.min(POP.max, Math.max(POP.min, room.left)) ? 'right' : room.left >= POP.min ? 'left' : null
  if (side) {
    const width = Math.min(POP.max, room[side])
    const top = clampTo(box.top - 6, height, size.height)
    return { side, out, width, top, maxHeight: size.height - 2 * POP.edge, left: side === 'right' ? box.right + POP.gap : box.left - POP.gap - width, arrow: Math.max(16, Math.min(height - 16, (box.top + box.bottom) / 2 - top)) }
  }
  const width = Math.min(POP.max, size.width - 2 * POP.edge)
  const middle = (box.left + box.right) / 2
  const left = clampTo(middle - width / 2, width, size.width)
  const space = { above: box.top - POP.gap - POP.edge, below: size.height - box.bottom - POP.gap - POP.edge }
  const at = space.below >= Math.min(height, space.above) ? 'below' : 'above'
  const top = at === 'below' ? box.bottom + POP.gap : box.top - POP.gap - Math.min(height, space[at])
  return { side: at, out, width, left, top, arrow: middle - left, maxHeight: space[at] }
}
