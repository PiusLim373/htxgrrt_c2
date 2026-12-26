import { useCameraFeed } from '../../hooks/useCameraFeed'
import { FPS } from '../../lib/cameras'
import { VideoOffIcon } from '../ui/Icons'

// Over a picture: that it is live, or that it is not any more and why.
export function FeedState({ state, why, small }) {
  if (state === 'live') return small ? null : <span className="cam-live">LIVE</span>
  return (
    <span className="cam-lost" role="status">
      {state === 'waiting' ? <span>Connecting…</span> : (
        <>
          <VideoOffIcon size={small ? 16 : 24} />
          <span style={{ fontWeight: 600 }}>No signal</span>
          {why && !small && <span style={{ fontSize: 11 }}>{why}</span>}
        </>
      )}
    </span>
  )
}

// One camera in a tile. small: slow, named, and clicked to become the large one.
export function CameraFeed({ robotId, camera, small = false, onClick }) {
  const { canvasRef, state, why, size } = useCameraFeed(robotId, camera, small ? FPS.small : FPS.large)
  const inside = (
    <>
      <canvas ref={canvasRef} className={state === 'lost' ? 'cam-old' : undefined} />
      <FeedState state={state} why={why} small={small} />
      {small && <span className="cam-name">{camera}</span>}
    </>
  )
  // The same element large and small, so its picture stays while it changes size
  return (
    <div
      className={small ? 'cam-feed cam-small' : 'cam-feed cam-large'}
      style={!small && size.width ? { aspectRatio: `${size.width} / ${size.height}` } : undefined}
      {...(small && {
        role: 'button', tabIndex: 0, title: `Make ${camera} the large one`, onClick,
        onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick() } },
      })}
    >
      {inside}
    </div>
  )
}
