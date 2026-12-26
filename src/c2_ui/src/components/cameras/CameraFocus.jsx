import { useEffect } from 'react'
import { useCameraFeed } from '../../hooks/useCameraFeed'
import { useCameraZoom } from '../../hooks/useCameraZoom'
import { feedsOf, FPS } from '../../lib/cameras'
import { Btn } from '../ui/Page'
import { FeedState } from './CameraFeed'
import { AlarmBar, CameraSelect } from './CameraTile'

function Picture({ robotId, camera, bar, children }) {
  const { canvasRef, state, why, size } = useCameraFeed(robotId, camera, FPS.large)
  const { viewportRef, atFit, reset, handlers } = useCameraZoom(canvasRef, size)
  return (
    <>
      <div className="cam-head" style={{ cursor: 'default', borderBottom: '1px solid var(--border)' }}>
        {children(<Btn small disabled={atFit} title="Show the whole picture again" onClick={reset}>Reset view</Btn>)}
      </div>
      {bar}
      <div ref={viewportRef} className="cam-zoom" {...handlers}>
        <canvas ref={canvasRef} className={state === 'lost' ? 'cam-old' : undefined} />
        <FeedState state={state} why={why} />
      </div>
    </>
  )
}

// A robot's camera over the whole map: scroll to zoom, drag to move. The fleet panel stays in reach.
export function CameraFocus({ robot, cams, onOpenMission }) {
  const id = robot.robot_id
  const { large } = feedsOf(cams.state, id, robot.cameras)
  const alarm = cams.alarms[id]
  const { enlarge } = cams
  useEffect(() => {
    // Before the Dashboard's own Escape
    const onKey = (e) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); enlarge(null) } }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [enlarge])
  return (
    <div className={alarm ? 'cam-focus cam-alarm' : 'cam-focus'}>
      {large && (
        <Picture key={large} robotId={id} camera={large} bar={alarm && <AlarmBar alarm={alarm} onOpenMission={onOpenMission} />}>
          {(resetButton) => (
            <>
              <span style={{ flex: 1, fontSize: 13, fontWeight: 600, color: 'var(--text-h)' }}>{id}</span>
              <CameraSelect robotId={id} cameras={robot.cameras} value={large} onChange={(c) => cams.choose(id, c, true)} />
              {resetButton}
              <Btn small primary title="Close the enlarged view (Esc)" onClick={() => enlarge(null)}>Back to map</Btn>
            </>
          )}
        </Picture>
      )}
    </div>
  )
}
