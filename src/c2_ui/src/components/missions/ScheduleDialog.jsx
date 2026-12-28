import { useMemo, useState } from 'react'
import { Btn, Chip, Segmented } from '../ui/Page'
import { ConfirmModal, Modal } from '../ui/Modal'
import { SaveIcon, TrashIcon } from '../ui/Icons'
import { WEEKDAYS, clock, isoDay, whenText } from '../../lib/calendar'
import { changedPins, startProblems } from '../../lib/missionView'
import { cleanWhen, whenProblem } from '../../lib/scheduleForm'
import { destinations } from '../../lib/wfCheck'
import { deleteSchedule, saveSchedule } from '../../services/fleetApi'
import { PriorityChoice, Waypoints, WorkflowSelect } from './MissionForm'
import { Field, field } from './fields'

const REPEATS = [{ id: 'once', label: 'Once' }, { id: 'daily', label: 'Every day' }, { id: 'weekly', label: 'Weekly' }, { id: 'monthly', label: 'Monthly' }]
const TIMES = [{ id: 'one', label: 'At one time' }, { id: 'many', label: 'Several times a day' }]
const row = { display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-start' }
const small = { fontSize: 11.5, color: 'var(--text-dim)' }

function When({ when: w, onChange }) {
  const set = (patch) => onChange({ ...w, ...patch })
  const toggle = (d) => set({ days: w.days.includes(d) ? w.days.filter((x) => x !== d) : [...w.days, d] })
  const start = new Date(`${w.from}T00:00`)
  const repeat = (id) => set({ repeat: id, days: id === 'weekly' ? [(start.getDay() + 6) % 7] : id === 'monthly' ? [start.getDate()] : [] })
  const date = (key, label, extra) => (
    <Field label={label}><input type="date" style={field} value={w[key] ?? ''} onChange={(e) => set({ [key]: e.target.value || null })} {...extra} /></Field>
  )
  const time = (key, label) => <Field label={label}><input type="time" style={field} value={w[key] ?? ''} onChange={(e) => set({ [key]: e.target.value })} /></Field>
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'flex-start' }}>
      <Segmented label="Repeat" value={w.repeat} options={REPEATS} onChange={repeat} />
      {w.repeat === 'weekly' && <div role="group" aria-label="Days of the week" style={{ ...row, gap: 5 }}>{WEEKDAYS.map((d, i) => <Chip key={d} on={w.days.includes(i)} onClick={() => toggle(i)}>{d}</Chip>)}</div>}
      {w.repeat === 'monthly' && (
        <div>
          <div role="group" aria-label="Days of the month" className="sc-days">
            {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => <button key={d} aria-pressed={w.days.includes(d)} onClick={() => toggle(d)}>{d}</button>)}
          </div>
          {w.days.some((d) => d > 28) && <div style={{ ...small, marginTop: 5 }}>Months without that day are left out.</div>}
        </div>
      )}
      <Segmented label="Times" value={w.every_min ? 'many' : 'one'} options={TIMES} onChange={(id) => set(id === 'many' ? { every_min: 30, to_time: w.time < '17:00' ? '17:00' : '23:59' } : { every_min: null, to_time: null })} />
      <div style={row}>
        {w.repeat === 'once' && date('from', 'Date')}
        {w.every_min ? (
          <>
            <Field label="Every (minutes)">
              <input style={{ ...field, width: 90 }} inputMode="numeric" value={w.every_min === true ? '' : w.every_min} onChange={(e) => set({ every_min: Number(e.target.value.replace(/\D/g, '')) || true })} />
            </Field>
            {time('time', 'From')}
            {time('to_time', 'To')}
          </>
        ) : time('time', 'Time')}
      </div>
      {w.repeat !== 'once' && <div style={row}>{date('from', 'First day')}{date('until', 'Last day (optional)', { min: w.from })}</div>}
    </div>
  )
}

// A new schedule (start: the time clicked, or null) or an existing one. onDone(): saved or deleted.
export function ScheduleDialog({ schedule, start, workflows, graph, robots, onClose, onDone }) {
  const [form, setForm] = useState(() => {
    if (schedule) return schedule
    const at = start ?? new Date(Math.ceil(Date.now() / 1800e3) * 1800e3)
    return {
      name: '', workflow_id: workflows[0]?.id ?? null, pins: {}, robot_id: null, priority: workflows[0]?.priority ?? 50, enabled: true,
      when: { repeat: 'once', days: [], from: isoDay(at), until: null, time: clock(at), every_min: null, to_time: null },
    }
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [removing, setRemoving] = useState(false)
  const set = (patch) => { setError(''); setForm((f) => ({ ...f, ...patch })) }
  const wf = workflows.find((w) => w.id === form.workflow_id) ?? null
  const places = useMemo(() => destinations(graph), [graph])
  const bad = wf ? startProblems(wf, form.pins, graph) : null
  const problem = !wf ? 'Choose a workflow.' : bad.empty ? 'This workflow has no skills yet.'
    : bad.others ? 'Some skills of this workflow are not set up yet. Open the workflow to finish them.'
      : bad.waypoints ? 'Choose a waypoint where one is missing.' : whenProblem(form.when)
  const known = robots.some((r) => r.robot_id === form.robot_id)
  const act = async (fn) => {
    setBusy(true); setError('')
    try { await fn(); onDone() } catch (err) { setError(err.message); setBusy(false) }
  }
  const save = () => act(() => saveSchedule(schedule?.id ?? null, {
    name: form.name.trim() || wf.name, workflow_id: wf.id, pins: changedPins(wf, form.pins), robot_id: form.robot_id, priority: form.priority,
    enabled: form.enabled, when: cleanWhen(form.when),
  }))
  if (removing) {
    return (
      <ConfirmModal
        open title="DELETE SCHEDULE" danger busy={busy} confirmLabel="Delete" body={error || `Delete ${schedule.name}? Missions it already started stay.`}
        onCancel={() => { setRemoving(false); setError('') }} onConfirm={() => act(() => deleteSchedule(schedule.id))}
      />
    )
  }
  return (
    <Modal
      open title={schedule ? 'SCHEDULE' : 'NEW SCHEDULE'} guide="schedule.form" width={600} onClose={onClose}
      footer={(
        <>
          {schedule && <Btn danger icon={TrashIcon} disabled={busy} onClick={() => setRemoving(true)}>Delete</Btn>}
          <span role={error ? 'alert' : 'status'} style={{ flex: 1, alignSelf: 'center', fontSize: 12, lineHeight: 1.4, color: error || problem ? 'var(--danger)' : 'var(--text)' }}>
            {error || problem || whenText(cleanWhen(form.when))}
          </span>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn primary data-guide="schedule.save" icon={SaveIcon} disabled={Boolean(problem) || busy} onClick={save}>Save</Btn>
        </>
      )}
    >
      {!workflows.length && !schedule ? <span style={{ lineHeight: 1.5 }}>No workflows on the active graph yet. Make one in Workflows first.</span> : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <Field label="Name"><input style={field} maxLength={80} value={form.name} placeholder={wf?.name} onChange={(e) => set({ name: e.target.value })} /></Field>
          <When when={form.when} onChange={(when) => set({ when })} />
          <WorkflowSelect value={form.workflow_id} workflows={workflows} onChange={(id) => set({ workflow_id: id, pins: {}, priority: workflows.find((w) => w.id === id).priority })} />
          {wf && <Waypoints workflow={wf} pins={form.pins} places={places} onChange={(pins) => set({ pins })} />}
          <Field label="Robot" hint="Best robot is picked each time: free, enough battery, and nearest.">
            <select style={field} value={form.robot_id ?? ''} onChange={(e) => set({ robot_id: e.target.value || null })}>
              <option value="">Best robot</option>
              {form.robot_id && !known && <option value={form.robot_id}>{form.robot_id} (not in the fleet)</option>}
              {robots.map((r) => <option key={r.robot_id} value={r.robot_id}>{r.robot_id}</option>)}
            </select>
          </Field>
          <PriorityChoice value={form.priority} onChange={(priority) => set({ priority })} />
        </div>
      )}
    </Modal>
  )
}
