import { useLayoutEffect, useRef, useState } from 'react'
import { WORKING_OUT } from '../../lib/c2Steps'
import { C2PinGlyph } from '../ui/C2PinGlyph'
import { CameraIcon, LinksIcon, PlayIcon, XIcon } from '../ui/Icons'
import { Hint, IconBtn, Note, Spinner, TEXT_TONE } from './ui'

// The card beside a clicked Point of Interest or Home: pick a robot, then Go to or Go through
// links. Not modal; sends at once (c2_fleet replans and refuses a route that changed).

const WIDTH = 320
const OFFSET_PX = 22
const MARGIN = 8

function SendButton({ mode, blocker, sending, onSend, onHoverMode, children }) {
  const off = Boolean(blocker) || sending
  return (
    <Hint
      text={blocker ?? (mode === 'to'
        ? 'Send the destination (and any map switches); the robot finds its own way'
        : "Follow the route's links, shortest way")}
      style={{ flex: 1 }}
    >
      <button
        className="btn-icon"
        disabled={off}
        onClick={() => onSend(mode)}
        onPointerEnter={() => onHoverMode(mode)}
        onPointerLeave={() => onHoverMode(null)}
        style={{
          flex: 1, fontSize: 11, padding: '7px 8px', whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
          ...(!off && { borderColor: 'var(--accent-bright)', color: 'var(--text-h)' }),
        }}
      >
        {children}
      </button>
    </Hint>
  )
}

export function SendPopover({
  anchor, bounds, pin, robots, robotId, onPickRobot, blockers, sending, error,
  onHoverMode, onSend, onViewPhotos, photoOption, photoNow, onClose,
}) {
  const boxRef = useRef(null)
  const [height, setHeight] = useState(0)
  useLayoutEffect(() => {
    const el = boxRef.current
    if (!el) return undefined
    const ro = new ResizeObserver(() => setHeight(el.offsetHeight))
    setHeight(el.offsetHeight)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const left = anchor.x + OFFSET_PX + WIDTH > bounds.width ? Math.max(MARGIN, anchor.x - OFFSET_PX - WIDTH) : anchor.x + OFFSET_PX
  const top = Math.max(MARGIN, Math.min(anchor.y - 24, bounds.height - height - MARGIN))

  const shots = pin.poi?.snapshots?.length ?? 0
  const working = blockers.to === WORKING_OUT || blockers.through === WORKING_OUT
  // One line under the buttons: the robot-wide reason once, or each plan's own failure.
  const shared = blockers.to && blockers.to === blockers.through && blockers.to !== WORKING_OUT ? blockers.to : null
  const own = shared ? [] : [['Go to', blockers.to], ['Through links', blockers.through]]
    .filter(([, b]) => b && b !== WORKING_OUT)

  return (
    <div
      ref={boxRef}
      className="npt-card"
      onPointerDown={(e) => e.stopPropagation()}
      style={{ position: 'absolute', left, top, width: WIDTH, zIndex: 8, padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <C2PinGlyph type={pin.type} size={14} />
        <span className="val-mono" style={{ flex: 1, minWidth: 0, fontSize: 12, color: 'var(--text-h)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {pin.name}
        </span>
        {shots > 0 && (
          <IconBtn hint={`${shots} photo${shots === 1 ? '' : 's'} of this point`} label="Photos" size={24} onClick={onViewPhotos}>
            <CameraIcon size={13} />
          </IconBtn>
        )}
        <IconBtn hint="Close (Esc)" label="Close" size={24} onClick={onClose}><XIcon size={12} /></IconBtn>
      </div>

      <label className="val-mono" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 10, color: 'var(--text-dim)' }}>
        ROBOT
        <select
          value={robotId ?? ''}
          onChange={(e) => onPickRobot(e.target.value)}
          className="val-mono"
          style={{ flex: 1, fontSize: 11, background: 'var(--bg)', color: 'var(--text-h)', border: '1px solid var(--border)', borderRadius: 4, padding: '4px 6px' }}
        >
          {robots.map((r) => (
            <option key={r.robot_id} value={r.robot_id}>
              {r.robot_id}{r.online ? '' : ' (offline)'}{r.run && ['sending', 'executing', 'recovering', 'photos'].includes(r.run.state) ? ' · running' : ''}
            </option>
          ))}
        </select>
      </label>

      <div style={{ display: 'flex', gap: 6 }}>
        <SendButton mode="to" blocker={blockers.to} sending={sending} onSend={onSend} onHoverMode={onHoverMode}>
          <PlayIcon size={11} /> Go to
        </SendButton>
        <SendButton mode="through" blocker={blockers.through} sending={sending} onSend={onSend} onHoverMode={onHoverMode}>
          <LinksIcon size={13} /> Go through links
        </SendButton>
      </div>

      {sending && <Note><Spinner size={8} />Sending…</Note>}
      {!sending && working && <Note><Spinner size={8} />{WORKING_OUT}</Note>}
      {!sending && shared && <Note color={TEXT_TONE.warn}>{shared}</Note>}
      {!sending && own.map(([what, b]) => <Note key={what} color={TEXT_TONE.warn}>{what}: {b}</Note>)}
      {error && <Note color={TEXT_TONE.bad}>{error}</Note>}

      {photoOption.show && (
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--text-h)', cursor: 'pointer' }}>
          <input type="checkbox" checked={photoOption.checked} onChange={(e) => photoOption.onChange(e.target.checked)} />
          <CameraIcon size={12} /> Take photos on arrival
        </label>
      )}
      {photoNow.show && (
        <Hint text={photoNow.blocked ?? 'A photo from each camera here; they replace any taken before'}>
          <button
            className="btn-icon"
            disabled={Boolean(photoNow.blocked) || photoNow.taking}
            onClick={photoNow.onTake}
            style={{ fontSize: 11, padding: '5px 8px', display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            {photoNow.taking ? <Spinner size={8} /> : <CameraIcon size={12} />} Take photos now
          </button>
        </Hint>
      )}
    </div>
  )
}
