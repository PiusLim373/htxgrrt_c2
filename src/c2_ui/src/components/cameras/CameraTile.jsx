import { ALL, feedsOf } from '../../lib/cameras'
import { DETECT } from '../../lib/wfBlocks'
import { Btn } from '../ui/Page'
import { ExpandIcon, GripIcon, WarnIcon, XIcon } from '../ui/Icons'
import { CameraFeed } from './CameraFeed'

export function CameraSelect({ robotId, cameras, value, withAll, onChange }) {
  if (cameras.length < 2) return <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>{cameras[0]}</span>
  return (
    <select className="cam-select" aria-label={`Camera of ${robotId}`} value={value} onChange={(e) => onChange(e.target.value)}>
      {cameras.map((c) => <option key={c} value={c}>{c}</option>)}
      {withAll && <option value={ALL}>All cameras</option>}
    </select>
  )
}

export function AlarmBar({ alarm, onOpenMission }) {
  return (
    <div className="cam-alarm-bar" role="alert">
      <WarnIcon size={16} />
      <span style={{ flex: 1 }}>{DETECT[alarm.kind] ?? alarm.kind} detected</span>
      <Btn small primary onClick={() => onOpenMission(alarm.missionId)}>Open mission</Btn>
    </div>
  )
}

// A robot in the camera panel. Its header is what it is dragged by (onDragStart).
export function CameraTile({ robot, cams, alarm, dragging, landed, onDragStart, onOpenMission }) {
  const id = robot.robot_id
  const { large, small, all } = feedsOf(cams.state, id, robot.cameras)
  // In a fixed order, so a camera made large keeps its element
  const shown = robot.cameras.filter((c) => c === large || small.includes(c))
  return (
    <div data-camera-tile={id} className={`cam-tile${alarm ? ' cam-alarm' : ''}${dragging ? ' cam-dragging' : ''}${landed ? ' wf-landed' : ''}`}>
      <div className="cam-head" onPointerDown={(e) => { if (e.button === 0 && !e.target.closest('button, select')) onDragStart(e, id) }} title="Drag to rearrange">
        <GripIcon size={13} style={{ color: 'var(--text-dim)', flexShrink: 0 }} />
        <span className="c2-ellipsis" style={{ flex: 1, fontSize: 13, fontWeight: 600, color: 'var(--text-h)' }}>{id}</span>
        <CameraSelect robotId={id} cameras={robot.cameras} value={all ? ALL : large ?? ''} withAll onChange={(c) => cams.choose(id, c)} />
        <button className="cam-btn" title="Enlarge over the map" aria-label={`Enlarge ${id}`} onClick={() => cams.enlarge(id)}><ExpandIcon size={14} /></button>
        <button className="cam-btn" title="Close" aria-label={`Close the camera of ${id}`} onClick={() => cams.close(id)}><XIcon size={14} /></button>
      </div>
      {alarm && <AlarmBar alarm={alarm} onOpenMission={onOpenMission} />}
      {shown.length ? (
        <div className="cam-feeds" style={{ gridTemplateColumns: `repeat(${Math.min(3, Math.max(2, small.length))}, 1fr)` }}>
          {shown.map((c) => <CameraFeed key={c} robotId={id} camera={c} small={c !== large} onClick={() => cams.choose(id, c, true)} />)}
        </div>
      ) : <div style={{ padding: 14, fontSize: 12, color: 'var(--text-dim)' }}>This robot has no cameras.</div>}
    </div>
  )
}
