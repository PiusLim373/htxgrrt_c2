import { degFromYaw } from '../../navplan_tester/lib/quat'
import { CheckIcon } from '../ui/Icons'
import { FillBtn, Spinner } from './ui'

const POSE = 'var(--pose-marker)'

function Step({ n, state, children, value }) {
  const on = state === 'on'
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 12, lineHeight: 1.35, color: on ? 'var(--text-h)' : 'var(--text-dim)' }}>
      <span
        style={{
          width: 20, height: 20, flexShrink: 0, borderRadius: '50%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          fontSize: 11, fontWeight: 700,
          background: on ? POSE : state === 'done' ? 'transparent' : 'var(--border)',
          color: on ? '#120A1C' : state === 'done' ? POSE : 'var(--text)',
        }}
      >
        {state === 'done' ? <CheckIcon size={16} /> : n}
      </span>
      <span style={{ flex: 1, minWidth: 0 }}>{children}</span>
      {value && <span className="val-mono" style={{ fontSize: 14, color: 'var(--text-h)' }}>{value}</span>}
    </div>
  )
}

// Setting the robot's pose by hand, in the colour its marker has on the map.
export function RelocalizeSteps({ state, posePin, mapLabel, placeHint, blocker, onCancel, onSend }) {
  const placed = Boolean(posePin)
  const sending = state === 'sending'
  return (
    <div
      data-guide="dashboard.pose"
      style={{
        display: 'flex', flexDirection: 'column', gap: 10, padding: 12,
        borderTop: `1px solid color-mix(in srgb, ${POSE} 40%, transparent)`,
        background: `color-mix(in srgb, ${POSE} 9%, transparent)`,
      }}
    >
      <Step n={1} state={placed ? 'done' : 'on'}>
        {placed ? `At ${posePin.x.toFixed(2)}, ${posePin.y.toFixed(2)} on ${mapLabel(posePin.map)}` : placeHint}
      </Step>
      <Step n={2} state={placed ? 'on' : 'next'} value={placed ? `${Math.round(degFromYaw(posePin.yaw ?? 0))}°` : null}>
        Drag the ring to the way it faces
      </Step>
      <div style={{ display: 'flex', gap: 8 }}>
        <button className="btn-icon" style={{ flex: 1, border: 'none', fontSize: 12 }} disabled={sending} onClick={onCancel}>Cancel</button>
        <FillBtn style={{ flex: 2 }} color={POSE} label="Send pose" hint={blocker} disabled={!placed || sending || Boolean(blocker)} onClick={onSend}>
          {sending && <Spinner />}
        </FillBtn>
      </div>
    </div>
  )
}
