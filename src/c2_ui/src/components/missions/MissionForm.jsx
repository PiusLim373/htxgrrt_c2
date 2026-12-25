import { Segmented } from '../ui/Page'
import { gotoBlocks } from '../../lib/missionView'
import { PRIORITIES } from '../../lib/wfBlocks'
import { Field, WaypointSelect, field } from './fields'

export function WorkflowSelect({ value, workflows, onChange }) {
  const known = workflows.some((w) => w.id === value)
  return (
    <Field label="Workflow" bad={!known && Boolean(value)} hint={!known && value ? 'This workflow is not on the active graph any more.' : undefined}>
      <select style={{ ...field, ...(!known && { borderColor: 'var(--danger)' }) }} value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
        {!known && <option value={value ?? ''} disabled>{value ? 'Not available' : 'Choose a workflow'}</option>}
        {workflows.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
      </select>
    </Field>
  )
}

// A dropdown for each Go to waypoint of the workflow. pins: { block id: waypoint id } chosen here.
export function Waypoints({ workflow, pins, places, onChange }) {
  const list = gotoBlocks(workflow.blocks)
  if (!list.length) return null
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <span style={{ fontSize: 11.5, color: 'var(--text-dim)' }}>Waypoints, in the order of the workflow</span>
      {list.map((b, i) => {
        const pin = pins[b.id] ?? b.p.pin
        const changed = pin !== b.p.pin && places.some((d) => d.id === b.p.pin)
        return (
          <div key={b.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="val-mono" style={{ width: 18, textAlign: 'right', fontSize: 11, color: 'var(--text-dim)' }}>{i + 1}</span>
            <span style={{ flex: 1, minWidth: 0 }}>
              <WaypointSelect p={{ pin, pin_name: b.p.pin_name }} places={places} label={`Waypoint ${i + 1}`} onChange={(p) => onChange({ ...pins, [b.id]: p.pin })} />
            </span>
            <span style={{ width: 62, fontSize: 11 }}>
              {changed && <button className="ms-link" onClick={() => onChange({ ...pins, [b.id]: b.p.pin })} title={`Back to ${b.p.pin_name}`}>Reset</button>}
            </span>
          </div>
        )
      })}
    </div>
  )
}

export const PriorityChoice = ({ value, onChange }) => (
  <div style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 11.5, color: 'var(--text-dim)', alignItems: 'flex-start' }}>
    Priority
    <Segmented label="Priority" value={value} onChange={onChange} options={[...new Set([...PRIORITIES, value])].sort((a, b) => a - b).map((v) => ({ id: v, label: String(v) }))} />
  </div>
)
