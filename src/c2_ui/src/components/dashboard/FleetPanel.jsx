import { RobotRow } from './RobotRow'
import { Note, TEXT_TONE } from './ui'

// The Dashboard's left panel: the robots, nothing else. The selected one shows its details.
export function FleetPanel({ robots, selectedId, onSelect, mapLabel, onPause, onCancel, busyId, results, details }) {
  const live = robots.filter((r) => r.online).length
  return (
    <div className="panel flex flex-col" style={{ width: 360, flexShrink: 0, overflow: 'hidden' }}>
      <div className="panel-header">
        <span>C2 — FLEET</span>
        <span className="val-mono" style={{ fontSize: 10, color: live ? TEXT_TONE.ok : 'var(--text-dim)' }}>
          {live}/{robots.length} online
        </span>
      </div>
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
        {robots.length === 0 && <Note>No robots yet: add one in Settings.</Note>}
        {robots.map((r) => (r.robot_id === selectedId
          ? <div key={r.robot_id} style={{ flexShrink: 0 }}>{details}</div>
          : (
            <RobotRow
              key={r.robot_id}
              robot={r}
              onSelect={onSelect}
              mapLabel={mapLabel}
              onPause={onPause}
              onCancel={onCancel}
              busy={busyId === r.robot_id}
              result={results[r.robot_id] ?? null}
            />
          )))}
      </div>
    </div>
  )
}
