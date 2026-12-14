import { useEffect, useRef, useState } from 'react'
import { useThemeTick } from '../../hooks/useThemeTick'
import { drawGraphThumb, loadMapImage } from '../../lib/c2Thumbs'

// True once the element has been on screen: thumbnails load only then.
function useSeen() {
  const ref = useRef(null)
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    if (seen || !ref.current) return undefined
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) setSeen(true) }, { rootMargin: '200px' })
    io.observe(ref.current)
    return () => io.disconnect()
  }, [seen])
  return [ref, seen]
}

const Empty = ({ text }) => (
  <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, color: 'var(--text-dim)' }}>{text}</div>
)

export function MapThumb({ mapId }) {
  const [ref, seen] = useSeen()
  const [failed, setFailed] = useState(false)
  return (
    <div ref={ref} style={{ position: 'absolute', inset: 0 }}>
      {seen && !failed && (
        <img
          src={`/api/maps2d/${encodeURIComponent(mapId)}/image`}
          alt=""
          onError={() => setFailed(true)}
          style={{ width: '100%', height: '100%', objectFit: 'contain', padding: 6, boxSizing: 'border-box' }}
        />
      )}
      {failed && <Empty text="No image" />}
    </div>
  )
}

// graph: normalised graph; byId: map_id -> normalised map entry
export function GraphThumb({ graph, byId }) {
  const [ref, seen] = useSeen()
  const canvasRef = useRef(null)
  const [images, setImages] = useState(null)
  const [size, setSize] = useState(null)
  const themeTick = useThemeTick()
  const ids = graph.maps.filter((m) => byId.has(m))
  const idsKey = ids.join('|')

  useEffect(() => {
    if (!seen || !idsKey) return undefined
    let live = true
    Promise.allSettled(idsKey.split('|').map((id) => loadMapImage(id).then((img) => [id, img])))
      .then((rs) => { if (live) setImages(new Map(rs.filter((r) => r.status === 'fulfilled').map((r) => r.value))) })
    return () => { live = false }
  }, [seen, idsKey])

  useEffect(() => {
    const el = ref.current
    if (!el) return undefined
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])

  useEffect(() => {
    const cv = canvasRef.current
    if (!cv || !images || !size) return
    const dpr = window.devicePixelRatio || 1
    cv.width = Math.round(size.w * dpr)
    cv.height = Math.round(size.h * dpr)
    drawGraphThumb(cv.getContext('2d'), cv.width, cv.height, graph, byId, images, dpr)
  }, [images, size, graph, byId, themeTick])

  return (
    <div ref={ref} style={{ position: 'absolute', inset: 0 }}>
      <canvas ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block' }} />
      {!ids.length && <Empty text="No maps" />}
    </div>
  )
}
