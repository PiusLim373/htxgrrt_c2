import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronIcon, WarnIcon } from '../ui/Icons'
import { problems } from '../../lib/wfCheck'
import { Pill } from '../ui/Page'
import { ago } from '../maps/table'
import { SkillStrip } from './SkillStrip'

// The workflows as cards in one row, to choose one. graph: what they are checked on; lastId: marked as
// the one used last.
export function WorkflowCarousel({ workflows, graph, value, lastId, onChange }) {
  const row = useRef(null)
  const [ends, setEnds] = useState({ left: true, right: true })   // nothing more that way
  const look = () => {
    const el = row.current
    setEnds({ left: el.scrollLeft < 2, right: el.scrollLeft + el.clientWidth > el.scrollWidth - 2 })
  }
  useEffect(() => {
    const watch = new ResizeObserver(look)
    watch.observe(row.current)
    return () => watch.disconnect()
  }, [workflows.length])
  // The chosen card is in view from the start
  useLayoutEffect(() => {
    const el = row.current
    const card = el.querySelector('[aria-checked="true"]')
    if (!card) return
    if (card.offsetLeft < el.scrollLeft) el.scrollLeft = card.offsetLeft - 4
    else if (card.offsetLeft + card.offsetWidth > el.scrollLeft + el.clientWidth) el.scrollLeft = card.offsetLeft + card.offsetWidth - el.clientWidth + 4
  }, [value])
  const turn = (dir) => row.current.scrollBy({ left: dir * Math.max(262, row.current.clientWidth - 262), behavior: 'smooth' })
  const onKeyDown = (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
    const next = step && workflows[workflows.findIndex((w) => w.id === value) + step]
    if (!next) return
    e.preventDefault()
    onChange(next.id)
    row.current.children[workflows.indexOf(next)].focus({ preventScroll: true })
  }
  const arrow = (dir, off, label) => (
    <button className="wfc-arrow" disabled={off} aria-label={label} title={label} onClick={() => turn(dir)}>
      <ChevronIcon size={18} style={{ transform: `rotate(${-90 * dir}deg)` }} />
    </button>
  )
  const more = !ends.left || !ends.right
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <span style={{ fontSize: 11.5, color: 'var(--text-dim)' }}>Workflow, last edited first</span>
      <div style={{ display: 'flex', gap: 8 }}>
        {more && arrow(-1, ends.left, 'Earlier in the list')}
        <div ref={row} className="wfc-row" role="radiogroup" aria-label="Workflow" onScroll={look} onKeyDown={onKeyDown}>
          {workflows.map((w, i) => {
            const on = w.id === value
            const bad = problems(w, graph).size
            return (
              <button key={w.id} className={on ? 'wfc-card wfc-on' : 'wfc-card'} role="radio" aria-checked={on} tabIndex={on || (!value && i === 0) ? 0 : -1} onClick={() => onChange(w.id)}>
                <span className="wfc-thumb"><SkillStrip blocks={w.blocks} /></span>
                <span style={{ display: 'flex', flexDirection: 'column', gap: 3, padding: '9px 11px' }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                    <span className="c2-ellipsis" title={w.name} style={{ flex: 1, fontSize: 13, fontWeight: 600, color: 'var(--text-h)' }}>{w.name}</span>
                    {bad > 0 && <Pill tone="bad" icon={WarnIcon} title={`${bad} skill${bad === 1 ? ' needs' : 's need'} attention`}>{bad}</Pill>}
                    {w.id === lastId && <Pill tone="busy">Last used</Pill>}
                  </span>
                  <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>priority {w.priority} · edited {ago(w.updatedAt)}</span>
                </span>
              </button>
            )
          })}
        </div>
        {more && arrow(1, ends.right, 'Further in the list')}
      </div>
    </div>
  )
}
