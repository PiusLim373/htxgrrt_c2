import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { battery, routeLine } from '../../lib/c2Status'
import { WORKING_OUT } from '../../lib/c2Steps'
import { C2PinGlyph } from '../ui/C2PinGlyph'
import { BatteryIcon, CameraIcon, ChevronIcon, LinksIcon, PlayIcon, StandingIcon, XIcon } from '../ui/Icons'
import { Hint, IconBtn, NavBadge, Note, Spinner, TEXT_TONE } from './ui'

// The card beside a clicked destination pin: pick a robot and a priority, then Go through links
// or Go to. Not modal; sends at once (c2_fleet replans, refuses a route that changed, and
// replaces a route the robot is running).

const WIDTH = 380
const OFFSET_PX = 22
const MARGIN = 8
const PRESETS = [50, 51, 75, 100]
const TYPE_LABEL = { action: 'POINT OF INTEREST', home: 'HOME', charger: 'CHARGER', staging: 'STAGING' }
const LABEL = { fontSize: 10, letterSpacing: '0.08em', color: 'var(--text-dim)', marginBottom: 5 }
const FIELD = { background: 'var(--bg)', color: 'var(--text-h)', border: '1px solid var(--border)', borderRadius: 6 }

function Battery({ robot: r }) {
  const b = battery(r.online, r.status?.battery_percentage, r.status?.navigation_state)
  if (!b) return null
  const color = b.charging ? TEXT_TONE.charging : b.tone ? TEXT_TONE[b.tone] : 'var(--text)'
  return (
    <span className="val-mono" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color, flexShrink: 0 }}>
      <BatteryIcon size={15} level={b.level} charging={b.charging} />{b.text}
    </span>
  )
}

// The robot dropdown: each robot with its navigation state, battery and any running route.
function RobotPicker({ robots, robotId, onPick }) {
  const [open, setOpen] = useState(false)
  const boxRef = useRef(null)
  useEffect(() => {
    if (!open) return undefined
    const onDown = (e) => { if (!boxRef.current?.contains(e.target)) setOpen(false) }
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false) } }
    document.addEventListener('pointerdown', onDown)
    window.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('pointerdown', onDown); window.removeEventListener('keydown', onKey, true) }
  }, [open])
  const current = robots.find((r) => r.robot_id === robotId)
  return (
    <div ref={boxRef} style={{ position: 'relative' }}>
      <button
        type="button"
        className="c2-robot-pick"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        style={{ ...FIELD, width: '100%', display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', cursor: 'pointer', borderColor: open ? 'var(--accent-bright)' : 'var(--border)' }}
      >
        <StandingIcon size={16} />
        <span className="val-mono c2-ellipsis" style={{ fontSize: 13, minWidth: 0 }}>{current?.robot_id ?? 'No robot'}</span>
        {current && <NavBadge live={Boolean(current.online)} navState={current.status?.navigation_state} />}
        <span style={{ flex: 1 }} />
        {current && <Battery robot={current} />}
        <ChevronIcon size={14} up={open} />
      </button>
      {open && (
        <div role="listbox" className="c2-robot-list">
          {robots.map((r) => {
            const line = routeLine(r)
            return (
              <button
                type="button"
                role="option"
                aria-selected={r.robot_id === robotId}
                key={r.robot_id}
                className={r.robot_id === robotId ? 'on' : undefined}
                onClick={() => { onPick(r.robot_id); setOpen(false) }}
                style={{ opacity: r.online ? 1 : 0.5 }}
              >
                <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0, alignItems: 'flex-start' }}>
                  <span className="val-mono c2-ellipsis" style={{ fontSize: 13, color: 'var(--text-h)' }}>{r.robot_id}</span>
                  {line && <span className="val-mono c2-ellipsis" style={{ fontSize: 10, color: 'var(--text-dim)' }}>{line}</span>}
                </span>
                <NavBadge live={Boolean(r.online)} navState={r.status?.navigation_state} />
                <span style={{ flex: 1 }} />
                <Battery robot={r} />
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

function PriorityPicker({ value, onChange }) {
  const preset = PRESETS.includes(value)
  return (
    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
      {PRESETS.map((v) => (
        <button
          type="button"
          key={v}
          className={`c2-pri-chip val-mono${v === value ? ' on' : ''}`}
          aria-pressed={v === value}
          onClick={() => onChange(v)}
        >
          {v}
        </button>
      ))}
      <input
        type="number"
        min={0}
        max={100}
        step={1}
        aria-label="Priority"
        value={value}
        onChange={(e) => {
          const v = Math.round(Number(e.target.value))
          if (Number.isFinite(v)) onChange(Math.max(0, Math.min(100, v)))
        }}
        className="val-mono"
        style={{ ...FIELD, width: 62, fontSize: 12, padding: '6px 6px', borderColor: preset ? 'var(--border)' : 'var(--accent-bright)' }}
      />
    </div>
  )
}

function SendButton({ mode, blocker, sending, onSend, onHoverMode, main, children }) {
  const off = Boolean(blocker) || sending
  return (
    <Hint
      text={blocker ?? (mode === 'to'
        ? 'Send the destination (and any map switches); the robot finds its own way'
        : "Follow the route's links, shortest way")}
      style={{ flex: main ? 3 : 1, display: 'flex' }}
    >
      <button
        className={`c2-send-btn${main ? ' main' : ''}`}
        disabled={off}
        onClick={() => onSend(mode)}
        onPointerEnter={() => onHoverMode(mode)}
        onPointerLeave={() => onHoverMode(null)}
      >
        {children}
      </button>
    </Hint>
  )
}

export function SendPopover({
  anchor, bounds, pin, robots, robotId, onPickRobot, blockers, sending, error, replacing,
  onHoverMode, onSend, onViewPhotos, photoOption, photoNow, priority, onClose,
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
  const own = shared ? [] : [['Through links', blockers.through], ['Go to', blockers.to]]
    .filter(([, b]) => b && b !== WORKING_OUT)

  return (
    <div
      ref={boxRef}
      className="npt-card"
      onPointerDown={(e) => e.stopPropagation()}
      style={{ position: 'absolute', left, top, width: WIDTH, zIndex: 8, padding: 14, display: 'flex', flexDirection: 'column', gap: 12, borderRadius: 8 }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <C2PinGlyph type={pin.type} size={16} />
        <span className="val-mono c2-ellipsis" style={{ flex: 1, minWidth: 0, fontSize: 15, fontWeight: 600, color: 'var(--text-h)' }}>
          {pin.name}
        </span>
        {TYPE_LABEL[pin.type] && (
          <span className="val-mono" style={{ fontSize: 9.5, letterSpacing: '0.05em', padding: '2px 6px', borderRadius: 4, border: '1px solid var(--border)', color: 'var(--text-dim)', flexShrink: 0 }}>
            {TYPE_LABEL[pin.type]}
          </span>
        )}
        {shots > 0 && (
          <IconBtn hint={`${shots} photo${shots === 1 ? '' : 's'} of this point`} label="Photos" size={28} onClick={onViewPhotos}>
            <CameraIcon size={14} />
          </IconBtn>
        )}
        <IconBtn hint="Close (Esc)" label="Close" size={28} onClick={onClose}><XIcon size={12} /></IconBtn>
      </div>

      <div>
        <div className="val-mono" style={LABEL}>ROBOT</div>
        <RobotPicker robots={robots} robotId={robotId} onPick={onPickRobot} />
      </div>

      <Hint text="0 to 100. When robots want the same waypoint or link, the higher priority goes first; equal ones go in the order sent">
        <div style={{ width: '100%' }}>
          <div className="val-mono" style={LABEL}>PRIORITY</div>
          <PriorityPicker value={priority.value} onChange={priority.onChange} />
        </div>
      </Hint>

      <div style={{ display: 'flex', gap: 8 }}>
        <SendButton mode="through" main blocker={blockers.through} sending={sending} onSend={onSend} onHoverMode={onHoverMode}>
          <LinksIcon size={15} /> Go through links
        </SendButton>
        <SendButton mode="to" blocker={blockers.to} sending={sending} onSend={onSend} onHoverMode={onHoverMode}>
          <PlayIcon size={11} /> Go to
        </SendButton>
      </div>

      {replacing && !sending && <Note color={TEXT_TONE.warn}>Sending cancels {robotId}&apos;s current route{replacing === true ? '' : ` to ${replacing}`}</Note>}
      {sending && <Note><Spinner size={8} />Sending…</Note>}
      {!sending && working && <Note><Spinner size={8} />{WORKING_OUT}</Note>}
      {!sending && shared && <Note color={TEXT_TONE.warn}>{shared}</Note>}
      {!sending && own.map(([what, b]) => <Note key={what} color={TEXT_TONE.warn}>{what}: {b}</Note>)}
      {error && <Note color={TEXT_TONE.bad}>{error}</Note>}

      {photoOption.show && (
        <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, color: 'var(--text-h)', cursor: 'pointer', borderTop: '1px solid var(--border)', paddingTop: 10 }}>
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
