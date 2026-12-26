import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { DETECT, SKILLS, findBlock } from '../../lib/wfBlocks'
import { placeBeside } from '../../lib/flowView'
import { ChevronIcon, WarnIcon, XIcon } from '../ui/Icons'
import { Modal } from '../ui/Modal'
import { Resolution } from './Resolution'
import { SkillIcon, skillColor } from './SkillIcon'
import { photoUrl } from './MissionPhotos'

const clock = (sec) => new Date(sec * 1000).toLocaleTimeString('en-GB')
const titleOf = (g) => (g.kind === 'anomaly' ? `${DETECT[g.what] ?? g.what} detected` : g.place || 'On the way')

// One picture large; the arrows (keys too) go through the others of the skill
export function Viewer({ missionId, name, items, at, onAt, onClose }) {
  const it = items[at]
  const step = (d) => onAt(Math.min(items.length - 1, Math.max(0, at + d)))
  useEffect(() => {
    const onKey = (e) => { const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (d) { e.preventDefault(); step(d) } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  const arrow = (d, label) => (
    <button className="pp-arrow" style={d < 0 ? { left: 10 } : { right: 10 }} disabled={!items[at + d]} aria-label={label} title={label} onClick={() => step(d)}>
      <ChevronIcon size={22} style={{ transform: `rotate(${-90 * d}deg)` }} />
    </button>
  )
  return (
    <Modal open title={name} width={1000} onClose={onClose}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13 }}>
        {it.g.lap && <span className="pp-lap">{it.g.lap}</span>}
        <b style={{ color: 'var(--text-h)' }}>{titleOf(it.g)}</b>
        {it.g.kind === 'photos' && <span>{it.camera}</span>}
        <span className="val-mono">{clock(it.g.at)}</span>
        <span style={{ marginLeft: 'auto', color: 'var(--text-dim)' }}>{at + 1} of {items.length}</span>
      </div>
      <div style={{ position: 'relative' }}>
        <img src={photoUrl(missionId, it.file)} alt={titleOf(it.g)} style={{ width: '100%', borderRadius: 6, display: 'block' }} />
        {items.length > 1 && arrow(-1, 'Previous')}
        {items.length > 1 && arrow(1, 'Next')}
      </div>
    </Modal>
  )
}

function Group({ mission: m, id, group: g, onOpen }) {
  const bad = g.kind === 'anomaly'
  const other = findBlock(m.blocks, id === g.va ? g.held : g.va)
  return (
    <section className={bad ? 'pp-group pp-bad' : 'pp-group'}>
      <div className="pp-head">
        {g.lap && <span className="pp-lap">{g.lap}</span>}
        <b className="c2-ellipsis" title={titleOf(g)}>{bad && <WarnIcon size={13} />}{titleOf(g)}</b>
        <span className="val-mono">{clock(g.at)}</span>
      </div>
      {g.files.length ? (
        <div className={bad ? 'pp-one' : 'pp-grid'}>
          {g.files.map((f) => (
            <button key={f.file} className="ms-photo" title="Click to enlarge" aria-label={`Enlarge ${titleOf(g)}, ${f.camera}`} onClick={() => onOpen(f.file)}>
              <img src={photoUrl(m.mission_id, f.file)} alt="" />
              {!bad && <span className="cam-name">{f.camera}</span>}
            </button>
          ))}
        </div>
      ) : <span className="ms-nophoto" style={{ aspectRatio: 'auto', padding: 10 }}>{bad && !g.image ? 'No picture' : `Still on ${m.robot_id}`}</span>}
      {bad && (
        <div style={{ fontSize: 11.5, lineHeight: 1.5 }}>
          {g.place && <div>{g.place}</div>}
          {other && <div>{id === g.va ? 'Held up ' : 'Flagged by '}<b style={{ color: skillColor(other.type) }}>{SKILLS[other.type].name}{other.type === 'goto' ? ` ${other.p.pin_name}` : ''}</b></div>}
          {g.resolution && <Resolution {...g.resolution} />}
        </div>
      )}
    </section>
  )
}

// The pictures of a skill beside its card, a part for every lap. rect: the card in the flow; avoid:
// the right side is taken. kept: it stays until closed.
export function PicturePopup({ mission: m, id, groups, rect, view, size, avoid, kept, onClose, onOpen, onPointerEnter, onPointerLeave }) {
  const ref = useRef(null)
  const [height, setHeight] = useState(0)
  const block = findBlock(m.blocks, id)
  const at = placeBeside(view, rect, size, height, avoid)
  useLayoutEffect(() => {
    const watch = new ResizeObserver(() => setHeight(ref.current.offsetHeight))
    watch.observe(ref.current)
    setHeight(ref.current.offsetHeight)
    return () => watch.disconnect()
  }, [])
  return (
    <div
      ref={ref} role="dialog" aria-label={`Pictures of ${SKILLS[block.type].name}`} className={`pp pp-${at.side}`}
      style={{ '--c': skillColor(block.type), '--arrow': `${at.arrow}px`, left: at.left, top: at.top, width: at.width, maxHeight: at.maxHeight, visibility: height && !at.out ? undefined : 'hidden' }}
      onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave}
    >
      <header>
        <SkillIcon type={block.type} size={22} />
        <b className="c2-ellipsis" style={{ flex: 1 }}>{SKILLS[block.type].name}{block.p.pin_name ? `: ${block.p.pin_name}` : ''}</b>
        {kept ? <button className="cam-btn" aria-label="Close" title="Close" onClick={onClose}><XIcon size={14} /></button>
          : <span style={{ fontSize: 10.5, color: 'var(--text-dim)' }}>Click the skill to keep this open</span>}
      </header>
      <div className="pp-body">
        {groups.map((g) => <Group key={g.key} mission={m} id={id} group={g} onOpen={(file) => onOpen(id, file)} />)}
      </div>
    </div>
  )
}
