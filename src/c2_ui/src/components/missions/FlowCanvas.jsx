import { Fragment, useLayoutEffect, useRef, useState } from 'react'
import { ZoomControls } from '../ui/C2MapControls'
import { CheckIcon, WarnIcon, XIcon } from '../ui/Icons'
import { Spinner } from '../dashboard/ui'
import { CLIPS, DETECT, MIN_REPEAT, ON_FAIL_SHORT, PLAY, SKILLS, dropProblem, outcomeOf, walk } from '../../lib/wfBlocks'
import { fitFlow, zoomAt } from '../../lib/flowView'
import { SkillIcon, skillColor } from './SkillIcon'

export const FLOW_W = 700
const RAIL = { fail: 75, intervene: 625 }
const TONE = { fail: 'var(--danger)', intervene: 'var(--warning)' }
const ZOOM_STEP = 1.25
const WIRE_AT = 26

// What a block is set to: { value, tags, missing }. names: waypoint id -> its name now
function settingsOf({ type, p }, names) {
  if (type === 'goto') {
    const name = names.get(p.pin)
    return {
      value: !p.pin ? 'Choose a waypoint' : name ?? `${p.pin_name || 'Waypoint'} (missing)`, missing: !name,
      tags: [p.mode === 'through' ? 'Go through links' : 'Go to'],
    }
  }
  if (type === 'repeat') return { value: `${p.times} time${p.times === 1 ? '' : 's'}`, missing: p.times < MIN_REPEAT }
  if (type === 'wait') return { value: `${p.sec} s`, missing: !p.sec }
  if (type === 'photos') return { value: 'All cameras' }
  if (type === 'ask' || type === 'notify') return { value: p.text || 'Write a message', missing: !p.text, long: true }
  if (!p.on) return null
  if (type === 'va') return { value: p.detect.map((d) => DETECT[d]).join(', ') || 'Choose what to look for', missing: !p.detect.length }
  return { value: CLIPS[p.clip], tags: [PLAY[p.play]] }
}

// How a skill is doing in a mission. stepOf (ctx): block -> { state, text } or null
const STEP = {
  running: { tone: 'var(--accent-bright)', text: 'Now' },
  waiting: { tone: 'var(--warning)', text: 'Paused here' },
  done: { tone: 'var(--success)', text: 'Done' },
  skipped: { tone: 'var(--text-dim)', text: 'Skipped' },
  failed: { tone: 'var(--danger)', text: 'Failed' },
}
const STEP_ICON = { done: CheckIcon, failed: WarnIcon, waiting: WarnIcon }

function StepMark({ step }) {
  const { tone, text } = STEP[step.state]
  const Icon = STEP_ICON[step.state]
  return (
    <span className="wf-step" style={{ '--c': tone }}>
      {step.state === 'running' ? <Spinner size={8} /> : Icon && <Icon size={11} />}{step.text ?? text}
    </span>
  )
}

const failTone = { fail: 'var(--danger)', skip: 'var(--text)' }

function BlockCard({ block, ctx }) {
  const { names, problems, selectedId, flashId, drag, begin, onRemove, onSelect, stepOf } = ctx
  const { id, type, p } = block
  const set = settingsOf(block, names)
  const step = stepOf?.(block)
  const cls = ['wf-card', selectedId === id && 'wf-selected', problems.has(id) && 'wf-bad', flashId === id && 'wf-landed', drag?.item.id === id && 'wf-lifted', stepOf && 'wf-still', step && `wf-is-${step.state}`]
  return (
    <div
      className={cls.filter(Boolean).join(' ')}
      data-block={id}
      {...(!stepOf && { role: 'button', tabIndex: 0, 'aria-pressed': selectedId === id })}
      title={problems.get(id)?.join(' ')}
      onPointerDown={stepOf ? undefined : (e) => { e.stopPropagation(); begin(e, { id }) }}
      onKeyDown={stepOf ? undefined : (e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onSelect(id) } }}
    >
      <div className="wf-card-head">
        <SkillIcon type={type} off={p.on === false} size={24} />
        <span className="wf-name">{SKILLS[type].name}</span>
        {p.on !== undefined && <span className="wf-onoff" style={{ '--c': p.on ? 'var(--success)' : 'var(--text-dim)' }}>{p.on ? 'ON' : 'OFF'}</span>}
        {step && <StepMark step={step} />}
      </div>
      {set && (
        <div className={set.missing ? 'wf-set wf-unset' : 'wf-set'} style={{ '--c': skillColor(type) }}>
          <span className={set.long ? 'wf-value wf-long' : 'wf-value'}>{set.value}</span>
          {set.tags?.map((t) => <span key={t} className="wf-tag">{t}</span>)}
        </div>
      )}
      {p.on_fail && !stepOf && (
        <div className="wf-outcome">Failure outcome<span style={{ color: failTone[p.on_fail] ?? 'var(--warning)' }}>{ON_FAIL_SHORT[p.on_fail]}</span></div>
      )}
      {!stepOf && <button className="wf-remove" aria-label={`Remove ${SKILLS[type].name}`} title="Remove (Delete)" onPointerDown={(e) => e.stopPropagation()} onClick={() => onRemove(id)}>
        <XIcon size={13} />
      </button>}
    </div>
  )
}

function Slot({ parent, index, depth, ctx }) {
  const { drag, blocks } = ctx
  const here = drag?.slot && drag.slot.parent === parent && drag.slot.index === index
  const open = drag && !dropProblem(blocks, drag.item, { parent, index })
  return (
    <div className={`wf-slot${open ? ' wf-open' : ''}`} data-slot="" data-parent={parent ?? ''} data-index={index} data-depth={depth}>
      {here && <span className={drag.stays ? 'wf-drop wf-stays' : 'wf-drop'}>{drag.stays ? 'Order Unchanged' : 'Move here'}</span>}
    </div>
  )
}

const LANE_EMPTY = { repeat: 'Drop the skills to repeat here', va: 'Drop Toggle Sound, Take photos or Notify operator here' }

function Lane({ blocks, parent = null, depth = 0, ctx }) {
  return (
    <>
      <Slot parent={parent} index={0} depth={depth} ctx={ctx} />
      {blocks.map((b, i) => (
        <Fragment key={b.id}>
          {b.blocks && b.p.on !== false ? (
            <div className={`wf-lane${ctx.drag?.item.id === b.id ? ' wf-lifted' : ''}`} style={{ '--c': skillColor(b.type) }}>
              <BlockCard block={b} ctx={ctx} />
              {b.type === 'va' && <div className="wf-lane-note" style={{ paddingTop: 9 }}>When an anomaly is detected</div>}
              <Lane blocks={b.blocks} parent={b.id} depth={depth + 1} ctx={ctx} />
              {!b.blocks.length && <div className="wf-lane-empty">{LANE_EMPTY[b.type]}</div>}
              {b.type === 'va' && (
                <div className="wf-lane-note" style={{ color: b.p.next === 'intervene' ? 'var(--warning)' : 'var(--info)' }}>
                  {b.p.next === 'intervene' ? 'Then request intervention' : 'Then report it and keep going'}
                </div>
              )}
            </div>
          ) : <BlockCard block={b} ctx={ctx} />}
          <Slot parent={parent} index={i + 1} depth={depth} ctx={ctx} />
        </Fragment>
      ))}
    </>
  )
}

// Dashed lines from each block that can stop the mission to the end it leads to
function useWires(flowRef, endsRef, blocks) {
  const [wires, setWires] = useState({ list: [], bottom: 0 })
  useLayoutEffect(() => {
    const flow = flowRef.current
    const measure = () => {
      const box = flow.getBoundingClientRect()
      const scale = box.width / flow.offsetWidth || 1
      const at = new Map([...flow.querySelectorAll('[data-block]')].map((el) => [el.dataset.block, el.getBoundingClientRect()]))
      const list = []
      walk(blocks, (b) => {
        const end = outcomeOf(b)
        const r = end && at.get(b.id)
        if (r) list.push({ id: b.id, end, y: (r.top - box.top) / scale + WIRE_AT, x: ((end === 'fail' ? r.left : r.right) - box.left) / scale })
      })
      const next = { list, bottom: (endsRef.current.getBoundingClientRect().top - box.top) / scale }
      setWires((w) => (JSON.stringify(w) === JSON.stringify(next) ? w : next))
    }
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(flow)
    return () => watch.disconnect()
  }, [flowRef, endsRef, blocks])
  return wires
}

function Wires({ list, bottom }) {
  return (
    <svg className="wf-wires" width={FLOW_W} height={bottom} aria-hidden="true">
      {['fail', 'intervene'].map((end) => {
        const own = list.filter((w) => w.end === end)
        if (!own.length) return null
        return (
          <g key={end} style={{ stroke: TONE[end], fill: TONE[end] }}>
            <path d={`M${RAIL[end]} ${Math.min(...own.map((w) => w.y))}V${bottom}`} fill="none" strokeWidth="1.5" opacity="0.6" />
            {own.map((w) => (
              <Fragment key={w.id}>
                <path d={`M${w.x} ${w.y}H${RAIL[end]}`} fill="none" strokeWidth="1.5" strokeDasharray="4 3" opacity="0.7" />
                <circle cx={RAIL[end]} cy={w.y} r="3" stroke="none" />
              </Fragment>
            ))}
          </g>
        )
      })}
    </svg>
  )
}

// The flow on a canvas: drag empty space to move it, scroll to zoom at the pointer.
// stepOf: shows a mission instead of an editor (nothing can be dragged or removed); end: the
// end it came to ('complete' | 'fail').
export function FlowCanvas({ canvasRef, flowRef, view, onView, blocks, names, problems, selectedId, flashId, drag, begin, onSelect, onRemove, stepOf, end }) {
  const endsRef = useRef(null)
  const wires = useWires(flowRef, endsRef, blocks)
  const [panning, setPanning] = useState(false)
  const pan = useRef(null)

  useLayoutEffect(() => {
    const el = canvasRef.current
    const onWheel = (e) => {
      e.preventDefault()
      const box = el.getBoundingClientRect()
      onView((v) => zoomAt(v, { x: e.clientX - box.left, y: e.clientY - box.top }, Math.exp(-e.deltaY * 0.0015)))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [canvasRef, onView])

  const down = (e) => {
    if (e.button > 1) return
    e.currentTarget.setPointerCapture(e.pointerId)
    pan.current = { x: e.clientX, y: e.clientY, from: view, moved: false }
  }
  const move = (e) => {
    const p = pan.current
    if (!p) return
    const dx = e.clientX - p.x
    const dy = e.clientY - p.y
    if (!p.moved && Math.hypot(dx, dy) < 4) return
    p.moved = true
    setPanning(true)
    onView((v) => ({ ...v, x: p.from.x + dx, y: p.from.y + dy }))
  }
  const up = () => {
    if (pan.current && !pan.current.moved) onSelect?.(null)
    pan.current = null
    setPanning(false)
  }
  const size = () => ({ width: canvasRef.current.clientWidth, height: canvasRef.current.clientHeight })
  const zoomBy = (f) => onView((v) => zoomAt(v, { x: size().width / 2, y: size().height / 2 }, f))
  const ctx = { blocks, names, problems, selectedId, flashId, drag, begin, onSelect, onRemove, stepOf }

  return (
    <div style={{ flex: 1, minWidth: 0, position: 'relative', overflow: 'hidden' }}>
      <div
        ref={canvasRef}
        className="wf-canvas"
        style={{
          cursor: panning ? 'grabbing' : 'grab',
          backgroundPosition: `${view.x}px ${view.y}px`, backgroundSize: `${20 * view.scale}px ${20 * view.scale}px`,
        }}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
      >
        <div ref={flowRef} className="wf-flow" style={{ width: FLOW_W, transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}>
          <Wires {...wires} />
          <span className="wf-pill" style={{ '--c': 'var(--success)' }}>Start</span>
          <Lane blocks={blocks} ctx={ctx} />
          <div ref={endsRef} className="wf-ends">
            <span className={end === 'fail' ? 'wf-pill wf-reached' : 'wf-pill'} style={{ '--c': TONE.fail, left: RAIL.fail }}>Failed</span>
            <span className={end === 'complete' ? 'wf-pill wf-reached' : 'wf-pill'} style={{ '--c': 'var(--success)', left: FLOW_W / 2 }}>Complete</span>
            <span className="wf-pill" style={{ '--c': TONE.intervene, left: RAIL.intervene }}>Request Intervention</span>
          </div>
        </div>
      </div>
      <div style={{ position: 'absolute', right: 10, bottom: 10, zIndex: 4 }}>
        <ZoomControls
          zoom={view.scale}
          onZoomIn={() => zoomBy(ZOOM_STEP)}
          onZoomOut={() => zoomBy(1 / ZOOM_STEP)}
          onFit={() => onView(fitFlow({ width: FLOW_W, height: flowRef.current.offsetHeight }, size()))}
          fitTitle="Fit the whole workflow in the view"
        />
      </div>
    </div>
  )
}
