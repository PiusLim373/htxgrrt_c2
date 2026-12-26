import { FollowIcon, LidarIcon, TargetIcon } from '../ui/Icons'
import { Hint, TEXT_TONE } from './ui'

export function Tool({ hint, on, tone, disabled, onClick, children }) {
  return (
    <Hint text={hint}>
      <button
        className="btn-icon"
        aria-pressed={on}
        disabled={disabled}
        onClick={onClick}
        style={{
          fontSize: 11, padding: '4px 10px', gap: 6,
          ...(on && { borderColor: 'var(--accent-bright)', color: 'var(--text-h)', background: 'color-mix(in srgb, var(--accent-bright) 18%, transparent)' }),
          ...(tone && { borderColor: tone, color: tone }),
        }}
      >
        {children}
      </button>
    </Hint>
  )
}

// What the map shows of the selected robot. View only: nothing here reaches the robot.
export function MapTools({ robotId, find, lidar, follow }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--robot-marker)', whiteSpace: 'nowrap', marginRight: 2 }}>{robotId}</span>
      <Tool hint={find.hint} disabled={!find.usable} onClick={find.run}><TargetIcon size={14} />Find</Tool>
      <Tool
        hint={lidar.on && lidar.problem ? `No scan: ${lidar.problem}` : lidar.on ? 'Hide its lidar scan' : 'Show its lidar scan'}
        on={lidar.on}
        tone={lidar.on && lidar.problem ? TEXT_TONE.warn : undefined}
        onClick={lidar.run}
      >
        <LidarIcon size={14} off={!lidar.on} />Lidar
      </Tool>
      <Tool
        hint={!follow.usable ? 'Works when one map is shown' : follow.on ? 'The map changes when it switches map' : 'Change the map when it switches map'}
        on={follow.on && follow.usable}
        disabled={!follow.usable}
        onClick={follow.run}
      >
        <FollowIcon size={13} />Follow
      </Tool>
    </div>
  )
}
