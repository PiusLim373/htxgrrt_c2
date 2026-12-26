import { RobotControls } from './RobotControls'
import { returnLine } from '../../lib/c2Status'
import { NavBadge, Note, RobotWarn, RUN_TONE, TEXT_TONE } from './ui'

// A robot that is not the selected one: its name, where it is or goes, its state, Pause and Cancel.
export function RobotRow({ robot: r, onSelect, mapLabel, onPause, onCancel, onRelease, onCharge, chargeBlock, busy, result, warnings, cameraButton }) {
  const live = Boolean(r.online)
  const mapId = live ? r.status?.current_map_id : null
  const run = r.run
  const going = run && RUN_TONE[run.state] === 'busy'
  return (
    <div
      className="npt-card c2-robot-row"
      onClick={() => onSelect(r.robot_id)}
      style={{ boxShadow: 'none', flexShrink: 0, padding: '9px 12px', cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: 6 }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
            <span className="c2-ellipsis" style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-h)' }}>{r.robot_id}</span>
            {cameraButton}
          </span>
          <span className="c2-ellipsis" style={{ fontSize: 11, color: 'var(--text-dim)' }}>
            {r.mission ? `${r.mission.label}: ${r.mission.need ? 'Request Intervention' : r.mission.state === 'paused' ? 'paused' : r.mission.step}` : returnLine(r) ?? (going ? `To ${run.target?.name}` : mapId ? mapLabel(mapId) : live ? 'no map' : 'no status')}
          </span>
        </div>
        <RobotWarn warnings={warnings} />
        <NavBadge live={live} navState={r.status?.navigation_state} />
        <RobotControls robot={r} busy={busy} onPause={onPause} onCancel={onCancel} onRelease={onRelease} onCharge={onCharge} chargeBlock={chargeBlock} compact />
      </div>
      {result && <Note color={result.ok ? TEXT_TONE.ok : TEXT_TONE.bad}>{result.message}</Note>}
    </div>
  )
}
