import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { DOCK, dropSpots, nearestSpot } from '../../lib/cameras'
import { PanelHideIcon, VideoIcon } from '../ui/Icons'
import { CameraTile } from './CameraTile'

const DRAG_PX = 5
const EDGE_PX = 40
const SCROLL_PX = 12
const ROOM_PX = 38      // the room between tiles while one is dragged (.cam-list.cam-moving)
const OUT_PX = 20       // this far left of the panel it is dropped nowhere
const LANDED_MS = 900

const tilesOf = (list) => [...list.querySelectorAll('[data-camera-tile]')]
const idOf = (tile) => tile.dataset.cameraTile

// Drag a tile by its header. Nothing moves until it is dropped: drag tells where it would go.
// { id, x, y, columns, spots, at (in spots, null: nowhere), stays }
function useTileDrag(listRef, place) {
  const [drag, setDrag] = useState(null)
  const [landed, setLanded] = useState(null)
  const stop = useRef(null)
  useEffect(() => () => stop.current?.(), [])
  useEffect(() => {
    if (!landed) return undefined
    const t = setTimeout(() => setLanded(null), LANDED_MS)
    return () => clearTimeout(t)
  }, [landed])

  // The room that opens shifts the tiles: the held one stays under the cursor
  const heldTop = useRef(null)
  const id = drag?.id ?? null
  useLayoutEffect(() => {
    const held = id && tilesOf(listRef.current).find((t) => idOf(t) === id)
    if (held && heldTop.current !== null) listRef.current.scrollTop += held.getBoundingClientRect().top - heldTop.current
  }, [id, listRef])

  const start = (e, tileId) => {
    e.preventDefault()
    stop.current?.()
    const from = { x: e.clientX, y: e.clientY }
    const point = { ...from }
    let columns = 0      // 0: not dragged far enough yet
    let frame = 0
    let last = null
    const tick = () => {
      frame = requestAnimationFrame(tick)
      const list = listRef.current
      const tiles = tilesOf(list)
      const own = tiles.findIndex((t) => idOf(t) === tileId)
      if (own < 0) { end(); return }      // closed meanwhile
      const box = list.getBoundingClientRect()
      if (point.x > box.left - OUT_PX) {
        if (point.y < box.top + EDGE_PX) list.scrollTop -= SCROLL_PX
        else if (point.y > box.bottom - EDGE_PX) list.scrollTop += SCROLL_PX
      }
      const spots = dropSpots(tiles.map((t) => ({ left: t.offsetLeft, top: t.offsetTop, width: t.offsetWidth, height: t.offsetHeight })), ROOM_PX)
      const spot = point.x > box.left - OUT_PX
        ? nearestSpot(spots, { x: point.x - box.left + list.scrollLeft, y: point.y - box.top + list.scrollTop }) : null
      const next = {
        id: tileId, ...point, columns, spots, at: spot ? spots.indexOf(spot) : null,
        stays: spot !== null && (spot.index === own || spot.index === own + 1),
        before: spot && tiles[spot.index] ? idOf(tiles[spot.index]) : null,
      }
      const key = JSON.stringify(next)
      if (key !== last?.key) setDrag(next)
      last = { ...next, key }
    }
    const onMove = (m) => {
      point.x = m.clientX
      point.y = m.clientY
      if (columns || Math.hypot(point.x - from.x, point.y - from.y) < DRAG_PX) return
      const list = listRef.current
      columns = getComputedStyle(list).gridTemplateColumns.split(' ').length
      heldTop.current = tilesOf(list).find((t) => idOf(t) === tileId)?.getBoundingClientRect().top ?? null
      document.body.classList.add('wf-dragging')
      setDrag({ id: tileId, ...point, columns, spots: [], at: null, stays: true, before: null })
      frame = requestAnimationFrame(tick)
    }
    const onUp = () => {
      const to = last
      end()
      if (!to || to.at === null || to.stays) return
      place(tileId, to.before)
      setLanded(tileId)
    }
    const onKey = (k) => {
      if (k.key !== 'Escape' || !columns) return
      k.preventDefault()
      k.stopPropagation()
      end()
    }
    const listeners = [['pointermove', onMove], ['pointerup', onUp], ['pointercancel', end], ['blur', end], ['keydown', onKey]]
    function end() {
      cancelAnimationFrame(frame)
      for (const [name, f] of listeners) window.removeEventListener(name, f, true)
      document.body.classList.remove('wf-dragging')
      stop.current = null
      setDrag(null)
    }
    stop.current = end
    for (const [name, f] of listeners) window.addEventListener(name, f, true)
  }
  return { drag, landed, start }
}

// A place the held tile can go to: a dashed line, or a bar where it would land now
function Spot({ spot: s, here, stays }) {
  return (
    <div className={`cam-spot ${s.across ? 'cam-across' : 'cam-beside'}`} style={{ left: s.left, top: s.top, width: s.width, height: s.height }}>
      {here && <span className={stays ? 'wf-drop wf-stays' : 'wf-drop'}>{stays ? 'Order Unchanged' : 'Move here'}</span>}
    </div>
  )
}

// The Dashboard's right panel: the robots whose camera is open. Only these are streamed.
export function CameraDock({ robots, cams, onOpenMission }) {
  const listRef = useRef(null)
  const dockRef = useRef(null)
  const { drag, landed, start } = useTileDrag(listRef, cams.place)
  // The alert cards at the bottom right keep clear of the panel (.ms-alerts)
  useEffect(() => {
    const root = document.documentElement.style
    const observer = new ResizeObserver(() => root.setProperty('--cam-dock', `${dockRef.current.offsetWidth}px`))
    observer.observe(dockRef.current)
    return () => { observer.disconnect(); root.removeProperty('--cam-dock') }
  }, [])
  return (
    <div ref={dockRef} className="panel flex flex-col" style={{ width: cams.state.width, minWidth: DOCK.min, maxWidth: `calc(100% - ${DOCK.mapMin}px)`, flexShrink: 0, overflow: 'hidden' }}>
      <div className="panel-header">
        <span>CAMERAS</span>
        <button className="cam-btn" title="Hide the panel: the cameras stop streaming" aria-label="Hide the camera panel" onClick={() => cams.show(false)}><PanelHideIcon size={14} /></button>
      </div>
      <div
        ref={listRef} className={drag ? `cam-list cam-moving${drag.columns > 1 ? ' cam-columns' : ''}` : 'cam-list'}
        style={drag ? { gridTemplateColumns: `repeat(${drag.columns}, minmax(0, 1fr))` } : undefined}
      >
        {robots.map((r) => (
          <CameraTile key={r.robot_id} robot={r} cams={cams} alarm={cams.alarms[r.robot_id]} dragging={drag?.id === r.robot_id} landed={landed === r.robot_id} onDragStart={start} onOpenMission={onOpenMission} />
        ))}
        {drag?.spots.map((s, i) => <Spot key={i} spot={s} here={i === drag.at} stays={drag.stays} />)}
      </div>
      {drag && createPortal(
        <div className={`wf-ghost${drag.spots.length && drag.at === null ? ' wf-ghost-no' : ''}`} style={{ left: drag.x + 12, top: drag.y + 10 }}>
          <VideoIcon size={20} style={{ color: 'var(--accent-bright)' }} /><b>{drag.id}</b>
        </div>, document.body,
      )}
    </div>
  )
}
