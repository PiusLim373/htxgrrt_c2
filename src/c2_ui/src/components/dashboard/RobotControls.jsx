import { commandBlocker } from '../../lib/c2Blocker'
import { PauseIcon, PlayIcon, StopIcon } from '../ui/Icons'
import { FillBtn, Spinner, TEXT_TONE, TONE } from './ui'

// Pause and Cancel, which work whatever the robot's maps. compact: icons only, for a closed row.
export function RobotControls({ robot: r, busy, onPause, onCancel, compact = false }) {
  const paused = Boolean(r.online && r.status?.is_paused)
  const pauseBlock = commandBlocker(r, 'pause')
  const cancelBlock = commandBlocker(r, 'cancel')
  const size = compact ? 14 : 15
  return (
    <div style={{ display: 'flex', gap: compact ? 6 : 8, flexShrink: 0 }}>
      <FillBtn
        color={paused ? TONE.warn : TEXT_TONE.warn}
        outline={!paused}
        flash={paused}
        disabled={Boolean(pauseBlock) || busy}
        hint={pauseBlock ?? (paused ? 'Navigation takes control again' : 'Navigation and C2 stop driving it')}
        label={paused ? 'Unpause' : 'Pause'}
        compact={compact}
        onClick={() => onPause(r)}
      >
        {busy ? <Spinner /> : paused ? <PlayIcon size={size} fill="currentColor" /> : <PauseIcon size={size} strokeWidth={4} />}
      </FillBtn>
      <FillBtn
        color="#DC2626"
        ink="#FFFFFF"
        disabled={Boolean(cancelBlock) || busy}
        hint={cancelBlock ?? 'Stop the robot and end its route'}
        label="Cancel route"
        compact={compact}
        onClick={() => onCancel(r)}
      >
        <StopIcon size={size} />
      </FillBtn>
    </div>
  )
}
