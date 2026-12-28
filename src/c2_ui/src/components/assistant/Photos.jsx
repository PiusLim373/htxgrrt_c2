import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Btn } from '../ui/Page'
import { ChevronIcon, WarnIcon, XIcon } from '../ui/Icons'

const src = (data) => `data:image/jpeg;base64,${data}`
const isAlert = (p) => p.title.endsWith('alert')

function Caption({ photo: p }) {
  return <span className="as-cap"><b>{isAlert(p) && <WarnIcon size={12} />}{p.title}</b>{p.sub}</span>
}

// One picture large over the whole page; the arrows (keys too) go through the others of the message
function Large({ photos, images, at, onAt, onClose, onOpenMission }) {
  const box = useRef(null)
  const p = photos[at]
  useEffect(() => { box.current?.focus() }, [])
  const onKeyDown = (e) => {
    e.stopPropagation()   // the chat and the page have their own keys
    if (e.key === 'Escape') onClose()
    const next = at + ({ ArrowLeft: -1, ArrowRight: 1 }[e.key] ?? 0)
    if (next !== at && photos[next]) onAt(next)
  }
  const arrow = (d, label) => (
    <button className="pp-arrow" style={d < 0 ? { left: 10 } : { right: 10 }} disabled={!photos[at + d]} aria-label={label} title={label} onClick={() => onAt(at + d)}>
      <ChevronIcon size={22} style={{ transform: `rotate(${-90 * d}deg)` }} />
    </button>
  )
  return createPortal(
    <div ref={box} className="as-large" role="dialog" aria-label={p.title} tabIndex={-1} onKeyDown={onKeyDown} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="panel">
        <div className="as-large-head">
          <Caption photo={p} />
          {photos.length > 1 && <span className="val-mono">{at + 1} of {photos.length}</span>}
          {p.mission && <Btn small onClick={() => { onClose(); onOpenMission(p.mission.id) }}>Open {p.mission.label}</Btn>}
          <button className="cam-btn" aria-label="Close" title="Close" onClick={onClose}><XIcon size={15} /></button>
        </div>
        <div style={{ position: 'relative' }}>
          <img src={src(images[at])} alt={`${p.title}, ${p.sub}`} />
          {photos.length > 1 && arrow(-1, 'Previous')}
          {photos.length > 1 && arrow(1, 'Next')}
        </div>
      </div>
    </div>, document.body)
}

// The pictures of a tool's answer. photos: [{ title, sub, mission? }], images: base64, same order.
export function Photos({ photos, images, onOpenMission }) {
  const [large, setLarge] = useState(null)
  const missions = new Map(photos.filter((p) => p.mission).map((p) => [p.mission.id, p.mission]))
  const [only] = missions.size === 1 ? missions.values() : []
  return (
    <div className="as-photos">
      <div className={photos.length === 1 ? 'as-shots as-one' : 'as-shots'}>
        {photos.map((p, i) => (
          <button key={i} className={isAlert(p) ? 'as-shot as-bad' : 'as-shot'} title="Click to enlarge" aria-label={`Enlarge ${p.title}, ${p.sub}`} onClick={() => setLarge(i)}>
            <img src={src(images[i])} alt="" />
            <Caption photo={p} />
          </button>
        ))}
      </div>
      {only && <div className="as-row"><Btn small onClick={() => onOpenMission(only.id)}>Open {only.label}</Btn></div>}
      {large !== null && <Large photos={photos} images={images} at={large} onAt={setLarge} onClose={() => setLarge(null)} onOpenMission={onOpenMission} />}
    </div>
  )
}
