import { commandBlocker } from '../../lib/c2Blocker'
import { showsCharge } from '../../lib/c2Status'
import { BoltIcon, PauseIcon, PlayIcon, StopIcon, UnlockIcon } from '../ui/Icons'
import { FillBtn, Spinner, TEXT_TONE, TONE } from './ui'

// Pause and Cancel (Release at a station, Charge when idle), which work whatever the robot's maps.
// compact: icons only, for a closed row. chargeBlock: why Charge cannot be used on this graph.
export function RobotControls({ robot: r, busy, onPause, onCancel, onRelease, onCharge, chargeBlock = null, compact = false }) {
  const paused = Boolean(r.online && r.status?.is_paused)
  const atStation = Boolean(r.online && r.status?.navigation_state === 'station')
  const pauseBlock = commandBlocker(r, 'pause')
  const cancelBlock = commandBlocker(r, 'cancel')
  const releaseBlock = commandBlocker(r, 'station_release')
  const charge = Boolean(onCharge) && showsCharge(r)
  const chargeBlocked = charge ? commandBlocker(r, 'navplan') ?? chargeBlock : null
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
      {atStation ? (
        <FillBtn
          color={TONE.station}
          disabled={Boolean(releaseBlock) || busy}
          hint={releaseBlock ?? 'Let C2 use this robot again'}
          label="Release"
          compact={compact}
          onClick={() => onRelease(r)}
        >
          <UnlockIcon size={size} strokeWidth={2.6} />
        </FillBtn>
      ) : charge ? (
        <FillBtn
          color={TEXT_TONE.charging}
          outline
          disabled={Boolean(chargeBlocked) || busy}
          hint={chargeBlocked ?? 'Send it to the nearest free charger'}
          label="Charge"
          compact={compact}
          onClick={() => onCharge(r)}
        >
          <BoltIcon size={size} strokeWidth={2.4} />
        </FillBtn>
      ) : (
        <FillBtn
          color={TEXT_TONE.bad}
          outline
          disabled={Boolean(cancelBlock) || busy}
          hint={cancelBlock ?? 'Stop the robot and end its route'}
          label="Cancel route"
          compact={compact}
          onClick={() => onCancel(r)}
        >
          <StopIcon size={size} />
        </FillBtn>
      )}
    </div>
  )
}
