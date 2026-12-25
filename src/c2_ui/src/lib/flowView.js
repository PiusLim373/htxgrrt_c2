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
