import { useCallback, useEffect, useRef, useState } from 'react'
import { nearestSlot } from '../lib/dropSlots'
import { dropProblem, findBlock } from '../lib/wfBlocks'

const START_PX = 5
const REACH = 84   // from the middle of the tallest card
const MIN_REACH_PX = 22
const EDGE_PX = 44
const EDGE_SPEED = 12

// Dragging a skill, new ({ type }) or in the flow ({ id }), with pointer events: the browser's
// own drag can't show our cursor and messages.
// drag: null, or { item, x, y, slot, stays, problem }. slot: where it would land (null: nowhere).
// stays: that is where it already is. problem: why the slot under it is refused.
export function useBlockDrag({ canvasRef, flowRef, blocks, setView, onTap, onDrop }) {
  const [drag, setDrag] = useState(null)
  const live = useRef(null)
  useEffect(() => { live.current = { blocks, setView, onTap, onDrop } })
  const cancelRef = useRef(null)
  useEffect(() => () => cancelRef.current?.(), [])

  const begin = useCallback((e, item) => {
    if (e.button !== 0) return
    cancelRef.current?.()
    const start = { x: e.clientX, y: e.clientY }
    let point = start
    let state = null
    let frame = 0

    const look = () => {
      const box = canvasRef.current.getBoundingClientRect()
      const inside = point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom
      const flow = flowRef.current
      const scale = flow.getBoundingClientRect().width / flow.offsetWidth
      const slots = inside ? [...flow.querySelectorAll('[data-slot]')].map((el) => ({
        parent: el.dataset.parent || null, index: Number(el.dataset.index), depth: Number(el.dataset.depth), rect: el.getBoundingClientRect(),
      })) : []
      const hit = nearestSlot(slots, point, Math.max(REACH * scale, MIN_REACH_PX))
      const problem = hit && dropProblem(live.current.blocks, item, hit)
      const slot = hit && !problem ? { parent: hit.parent, index: hit.index } : null
      let stays = false
      if (slot && item.id) {
        const lane = slot.parent ? findBlock(live.current.blocks, slot.parent).blocks : live.current.blocks
        const from = lane.findIndex((b) => b.id === item.id)
        stays = from >= 0 && (slot.index === from || slot.index === from + 1)
      }
      if (state && state.x === point.x && state.y === point.y && state.problem === problem && state.stays === stays
        && state.slot?.parent === slot?.parent && state.slot?.index === slot?.index) return
      state = { item, x: point.x, y: point.y, slot, stays, problem }
      document.body.classList.toggle('wf-refused', !slot)
      setDrag(state)
    }
    // Near an edge of the canvas the flow scrolls under the skill
    const tick = () => {
      const box = canvasRef.current?.getBoundingClientRect()
      if (!box) return
      const push = (v, lo, hi) => (v < lo || v > hi ? 0 : v < lo + EDGE_PX ? 1 : v > hi - EDGE_PX ? -1 : 0)
      const across = point.x >= box.left && point.x <= box.right
      const dy = across ? push(point.y, box.top, box.bottom) * EDGE_SPEED : 0
      if (dy) live.current.setView((v) => ({ ...v, y: v.y + dy }))
      look()
      frame = requestAnimationFrame(tick)
    }
    const move = (ev) => {
      point = { x: ev.clientX, y: ev.clientY }
      if (frame || Math.hypot(point.x - start.x, point.y - start.y) < START_PX) return
      document.body.classList.add('wf-dragging')
      look()
      frame = requestAnimationFrame(tick)
    }
    const stop = () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', stop)
      window.removeEventListener('blur', stop)
      window.removeEventListener('keydown', key, true)
      document.body.classList.remove('wf-dragging', 'wf-refused')
      cancelRef.current = null
      setDrag(null)
    }
    const up = (ev) => {
      const dragged = frame !== 0
      if (dragged) { point = { x: ev.clientX, y: ev.clientY }; look() }
      const { slot, stays } = state ?? {}
      stop()
      if (!dragged) live.current.onTap(item)
      else if (slot) live.current.onDrop(item, slot, stays)
    }
    const key = (ev) => {
      if (!frame) return
      ev.stopPropagation()
      ev.preventDefault()
      if (ev.key === 'Escape') stop()
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', stop)
    window.addEventListener('blur', stop)
    window.addEventListener('keydown', key, true)
    cancelRef.current = stop
  }, [canvasRef, flowRef])

  return { drag, begin }
}
