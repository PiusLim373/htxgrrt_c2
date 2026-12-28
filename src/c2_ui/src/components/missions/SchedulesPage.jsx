import { useMemo, useState } from 'react'
import { Btn, Segmented } from '../ui/Page'
import { Modal } from '../ui/Modal'
import { PlusIcon } from '../ui/Icons'
import { addDays, clock, daysOf, shift, titleOf, whenText } from '../../lib/calendar'
import { useSchedules } from '../../hooks/useSchedules'
import { saveSchedule, skipStart } from '../../services/fleetApi'
import { Calendar } from './Calendar'
import { ScheduleDialog } from './ScheduleDialog'

const VIEW_KEY = 'htxgrrt.c2.calendarView'
const VIEWS = [{ id: 'day', label: 'Day' }, { id: 'week', label: 'Week' }, { id: 'month', label: 'Month' }]
const stamp = (sec) => new Date(sec * 1000).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

function ScheduleCard({ schedule: s, foreign, busy, onEdit, onToggle }) {
  return (
    <div className="ms-row" style={{ opacity: s.enabled ? 1 : 0.65 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <button className="ms-open c2-ellipsis" style={{ flex: 1, fontSize: 13, fontWeight: 600, color: 'var(--text-h)' }} title={`Edit ${s.name}`} onClick={onEdit}>{s.name}</button>
        <button className="sc-switch" role="switch" aria-checked={s.enabled} aria-label={`${s.name} is ${s.enabled ? 'on' : 'off'}`} disabled={busy} onClick={onToggle} />
      </div>
      <span className="ms-line">{whenText(s.when)}</span>
      <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>{!s.enabled ? 'Off' : s.next ? `Next: ${stamp(s.next)}` : 'No more starts'}</span>
      {foreign && <span className="ms-line" style={{ color: 'var(--warning)' }}>Its workflow is not on the active graph: it won’t start.</span>}
      {s.last?.why && <span className="ms-line" style={{ color: 'var(--warning)' }}>{stamp(s.last.at)} did not start: {s.last.why}</span>}
    </div>
  )
}

// One or several upcoming starts of a schedule: edit it, or leave a start out
function StartsDialog({ entry, schedule, busy, error, onSkip, onEdit, onClose }) {
  return (
    <Modal open title={schedule.name.toUpperCase()} width={420} onClose={onClose} footer={<><Btn onClick={onClose}>Close</Btn><Btn primary onClick={onEdit}>Edit schedule</Btn></>}>
      <span style={{ lineHeight: 1.5 }}>{whenText(schedule.when)}</span>
      {error && <span role="alert" style={{ color: 'var(--danger)' }}>{error}</span>}
      <div style={{ maxHeight: 300, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 5 }}>
        {(entry.items ?? [entry]).map((e) => {
          const skipped = schedule.skip.includes(e.at)
          return (
            <div key={e.key} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span style={{ flex: 1, color: skipped ? 'var(--text-dim)' : 'var(--text-h)', textDecoration: skipped ? 'line-through' : undefined }}>{stamp(e.at)}</span>
              <Btn small disabled={busy} aria-label={`${skipped ? 'Put back' : 'Skip'} ${clock(new Date(e.at * 1000))}`} onClick={() => onSkip(e.at, !skipped)}>{skipped ? 'Put back' : 'Skip this one'}</Btn>
            </div>
          )
        })}
      </div>
    </Modal>
  )
}

export function SchedulesPage({ missions, robots, workflows, graph, active, onOpenMission }) {
  const [view, setViewState] = useState(() => {
    const v = localStorage.getItem(VIEW_KEY)
    return VIEWS.some((o) => o.id === v) ? v : 'week'
  })
  const setView = (v) => { setViewState(v); localStorage.setItem(VIEW_KEY, v) }
  const [date, setDate] = useState(() => new Date())
  const [editing, setEditing] = useState(null)   // { schedule } or { start }
  const [opened, setOpened] = useState(null)     // an upcoming entry
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')
  const [from, to] = useMemo(() => { const d = daysOf(view, date); return [d[0].getTime() / 1000, addDays(d.at(-1), 1).getTime() / 1000] }, [view, date])
  const rev = missions.filter((m) => m.schedule_id).map((m) => `${m.mission_id}${m.state}${Boolean(m.need)}`).join()
  const { schedules, entries, error, refresh } = useSchedules(from, to, rev)

  const run = async (fn) => {
    setBusy(true); setFailed('')
    try { await fn(); refresh() } catch (err) { setFailed(err.message) } finally { setBusy(false) }
  }
  const toggle = ({ id, name, workflow_id, pins, robot_id, priority, enabled, when }) =>
    run(() => saveSchedule(id, { name, workflow_id, pins, robot_id, priority, when, enabled: !enabled }))
  const ready = Boolean(workflows && graph)
  const openEntry = (e) => { if (e.mission) onOpenMission(e.mission.mission_id); else { setFailed(''); setOpened(e) } }
  const openedSchedule = opened && schedules?.find((s) => s.id === opened.schedule_id)
  const toDay = (d) => { setDate(d); setView('day') }
  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', gap: 8 }}>
      <div className="panel" style={{ width: 300, flexShrink: 0, display: 'flex', flexDirection: 'column' }}>
        <div style={{ padding: 10, borderBottom: '1px solid var(--border)' }}>
          <Btn primary data-guide="schedules.new" icon={PlusIcon} disabled={!ready} onClick={() => setEditing({ start: null })} style={{ width: '100%' }}>New schedule</Btn>
        </div>
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 10, display: 'flex', flexDirection: 'column', gap: 7 }}>
          {(error || (failed && !opened)) && <span role="alert" style={{ fontSize: 12, color: 'var(--danger)' }}>{failed || error}</span>}
          {active.loaded && !active.graphId && <span style={{ fontSize: 12, lineHeight: 1.5, color: 'var(--warning)' }}>No active graph. Activate one in Graph Manager first.</span>}
          {schedules?.length === 0 && <span style={{ fontSize: 12, lineHeight: 1.6, color: 'var(--text-dim)' }}>No schedules yet. Click a time in the calendar to make one.</span>}
          {schedules?.map((s) => (
            <ScheduleCard key={s.id} schedule={s} busy={busy} foreign={Boolean(workflows) && !workflows.some((w) => w.id === s.workflow_id)} onEdit={() => ready && setEditing({ schedule: s })} onToggle={() => toggle(s)} />
          ))}
        </div>
      </div>
      <div className="panel" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderBottom: '1px solid var(--border)', flexWrap: 'wrap' }}>
          <Btn onClick={() => setDate(new Date())}>Today</Btn>
          <Btn aria-label="Earlier" onClick={() => setDate(shift(view, date, -1))}>‹</Btn>
          <Btn aria-label="Later" onClick={() => setDate(shift(view, date, 1))}>›</Btn>
          <span style={{ flex: 1, fontSize: 14.5, fontWeight: 600, color: 'var(--text-h)', marginLeft: 4 }}>{titleOf(view, date)}</span>
          <Segmented label="Calendar view" value={view} options={VIEWS} onChange={setView} />
        </div>
        <Calendar key={view === 'month' ? 'month' : 'time'} view={view} date={date} entries={entries} onNew={(start) => ready && setEditing({ start })} onOpen={openEntry} onDay={toDay} />
      </div>
      {openedSchedule && (
        <StartsDialog
          entry={opened} schedule={openedSchedule} busy={busy} error={failed} onClose={() => setOpened(null)}
          onSkip={(at, skip) => run(() => skipStart(openedSchedule.id, at, skip))}
          onEdit={() => { setOpened(null); if (ready) setEditing({ schedule: openedSchedule }) }}
        />
      )}
      {editing && ready && (
        <ScheduleDialog
          {...editing} workflows={workflows} graph={graph} robots={robots} onClose={() => setEditing(null)}
          onDone={() => { setEditing(null); refresh() }}
        />
      )}
    </div>
  )
}
