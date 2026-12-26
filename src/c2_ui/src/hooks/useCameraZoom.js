import { useCallback, useEffect, useRef, useState } from 'react'

const MAX_ZOOM = 8        // times the fitted size
const WHEEL_STEP = 1.15

// Scroll to zoom about the cursor, drag to move, as in the tmms camera view. The canvas keeps the
// picture's own size and is placed by a CSS transform (its transform-origin must be 0 0).
export function useCameraZoom(canvasRef, { width: frameW, height: frameH }) {
  const viewportRef = useRef(null)
  const view = useRef({ scale: 1, x: 0, y: 0 })
  const fit = useRef(1)
  const drag = useRef(null)
  const [atFit, setAtFit] = useState(true)

  const apply = useCallback(() => {
    const { scale, x, y } = view.current
    if (canvasRef.current) canvasRef.current.style.transform = `translate(${x}px, ${y}px) scale(${scale})`
  }, [canvasRef])

  const reset = useCallback(() => {
    const { width, height } = viewportRef.current.getBoundingClientRect()
    if (!width || !height || !frameW) return
    const scale = Math.min(width / frameW, height / frameH)
    fit.current = scale
    view.current = { scale, x: (width - frameW * scale) / 2, y: (height - frameH * scale) / 2 }
    setAtFit(true)
    apply()
  }, [frameW, frameH, apply])

  const onWheel = useCallback((e) => {
    const r = viewportRef.current.getBoundingClientRect()
    const mx = e.clientX - r.left
    const my = e.clientY - r.top
    const { scale, x, y } = view.current
    const next = Math.min(fit.current * MAX_ZOOM, Math.max(fit.current, scale * (e.deltaY < 0 ? WHEEL_STEP : 1 / WHEEL_STEP)))
    if (next === scale) return
    view.current = { scale: next, x: mx - (mx - x) * (next / scale), y: my - (my - y) * (next / scale) }
    setAtFit(false)
    apply()
  }, [apply])

  const onPointerDown = useCallback((e) => {
    if (e.button !== 0) return
    drag.current = { id: e.pointerId, dx: view.current.x - e.clientX, dy: view.current.y - e.clientY }
    try { viewportRef.current.setPointerCapture(e.pointerId) } catch { /* the drag still follows */ }
  }, [])
  const onPointerMove = useCallback((e) => {
    const d = drag.current
    if (d?.id !== e.pointerId) return
    view.current = { ...view.current, x: d.dx + e.clientX, y: d.dy + e.clientY }
    setAtFit(false)
    apply()
  }, [apply])
  const onPointerUp = useCallback((e) => { if (drag.current?.id === e.pointerId) drag.current = null }, [])

  // Fits the first picture; a panel resized later fits again only while the user has not zoomed
  useEffect(() => { reset() }, [reset])
  useEffect(() => {
    const observer = new ResizeObserver(() => { if (atFit) reset() })
    observer.observe(viewportRef.current)
    return () => observer.disconnect()
  }, [atFit, reset])

  return { viewportRef, atFit, reset, handlers: { onWheel, onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp } }
}
