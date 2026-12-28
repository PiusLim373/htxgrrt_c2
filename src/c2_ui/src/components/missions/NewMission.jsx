import { useEffect, useMemo, useState } from 'react'
import { Btn } from '../ui/Page'
import { Modal } from '../ui/Modal'
import { PlayIcon } from '../ui/Icons'
import { Spinner } from '../dashboard/ui'
import { changedPins, startProblems } from '../../lib/missionView'
import { destinations } from '../../lib/wfCheck'
import { createMission, lastWorkflow, missionCandidates } from '../../services/fleetApi'
import { PriorityChoice, Waypoints } from './MissionForm'
import { WorkflowCarousel } from './WorkflowCarousel'

const RANK_MS = 3000
const MISSING = { va: 'no video analytics', sound: 'no sound' }

function RobotRow({ name, note, tone, checked, disabled = false, onPick }) {
  return (
    <label className={checked ? 'ms-pick ms-on' : 'ms-pick'} aria-disabled={disabled}>
      <input type="radio" name="robot" checked={checked} disabled={disabled} onChange={onPick} style={{ accentColor: 'var(--accent-bright)' }} />
      <span style={{ color: 'var(--text-h)', fontWeight: 600, whiteSpace: 'nowrap' }}>{name}</span>
      <span style={{ flex: 1, textAlign: 'right', color: tone ?? 'var(--text-dim)', fontSize: 11.5, lineHeight: 1.4 }}>{note}</span>
    </label>
  )
}

const facts = (c) => [
  c.length_m !== null && `${c.length_m.toFixed(0)} m away`, c.battery !== null && `battery ${Math.round(c.battery)}%`,
  ...c.missing.map((k) => `${MISSING[k]}: skipped`),
].filter(Boolean).join(', ')

// Starts a workflow of the active graph. start: { workflow_id, pins?, robot_id?, priority? } to
// begin with; without a workflow, the one of the last mission someone started. onCreated(mission id).
export function NewMission({ start, workflows, graph, onClose, onCreated }) {
  const [form, setForm] = useState(() => ({ pins: {}, robot_id: null, ...start }))
  const [last, setLast] = useState()   // undefined: not answered yet
  const [ranked, setRanked] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { lastWorkflow().then((r) => setLast(r.workflow_id), () => setLast(null)) }, [])
  const wf = workflows.find((w) => w.id === (form.workflow_id ?? last)) ?? (last === undefined || form.workflow_id ? null : workflows[0] ?? null)
  const places = useMemo(() => destinations(graph), [graph])
  const bad = wf ? startProblems(wf, form.pins, graph) : null
  const ready = Boolean(wf) && !bad.empty && !bad.waypoints && !bad.others
  const priority = form.priority ?? wf?.priority ?? 50
  const set = (patch) => { setError(''); setForm((f) => ({ ...f, ...patch })) }
  const pins = wf ? changedPins(wf, form.pins) : {}
  const ask = ready ? JSON.stringify({ workflow_id: wf.id, pins }) : null

  // Who could take it, kept fresh while the dialog is open
  useEffect(() => {
    setRanked(null)
    if (!ask) return undefined
    let stop = false
    const read = () => missionCandidates(JSON.parse(ask)).then((r) => { if (!stop) setRanked(r) }).catch((err) => { if (!stop) setError(err.message) })
    read()
    const t = setInterval(read, RANK_MS)
    return () => { stop = true; clearInterval(t) }
  }, [ask])

  const best = ranked?.find((c) => !c.why)
  const chosen = form.robot_id ? ranked?.find((c) => c.robot_id === form.robot_id) : best
  const submit = async () => {
    setBusy(true); setError('')
    try {
      const m = await createMission({ workflow_id: wf.id, pins, robot_id: form.robot_id, priority })
      onCreated(m.mission_id)
    } catch (err) { setError(err.message); setBusy(false) }
  }
  const outcome = !ready || !ranked ? '' : chosen && !chosen.why ? `Starts now on ${chosen.robot_id}.`
    : chosen && !chosen.able ? `${chosen.robot_id} can’t run missions: choose another robot.`
      : form.robot_id ? `Waits in the queue for ${form.robot_id}.` : 'No robot is free: waits in the queue.'
  return (
    <Modal
      open title="NEW MISSION" guide="mission.form" width={1080} onClose={onClose}
      footer={(
        <>
          <span style={{ flex: 1, alignSelf: 'center', fontSize: 12, color: error ? 'var(--danger)' : 'var(--text)' }} role={error ? 'alert' : 'status'}>{error || outcome}</span>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn primary data-guide="mission.start" icon={PlayIcon} disabled={!ready || busy || chosen?.able === false} onClick={submit}>{chosen && !chosen.why ? 'Start mission' : 'Add to queue'}</Btn>
        </>
      )}
    >
      {!workflows.length ? <span style={{ lineHeight: 1.5 }}>No workflows on the active graph yet. Make one in Workflows first.</span> : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <WorkflowCarousel workflows={workflows} graph={graph} value={wf?.id ?? null} lastId={last} onChange={(id) => { if (id !== wf?.id) set({ workflow_id: id, pins: {}, priority: undefined }) }} />
          {bad?.empty && <span style={{ color: 'var(--danger)' }}>This workflow has no skills yet.</span>}
          {bad?.others > 0 && <span style={{ color: 'var(--danger)', lineHeight: 1.5 }}>{bad.others} skill{bad.others === 1 ? ' is' : 's are'} not set up yet. Open the workflow to finish {bad.others === 1 ? 'it' : 'them'}.</span>}
          {bad?.waypoints > 0 && <span style={{ color: 'var(--danger)', lineHeight: 1.5 }}>Choose a waypoint where one is missing.</span>}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 340px), 1fr))', gap: '16px 26px', alignItems: 'start' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              {wf && <Waypoints workflow={wf} pins={form.pins} places={places} onChange={(p) => set({ pins: p })} />}
              {wf && <PriorityChoice value={priority} onChange={(v) => set({ priority: v })} />}
            </div>
            {ready && (
              <div role="radiogroup" aria-label="Robot" style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <span style={{ fontSize: 11.5, color: 'var(--text-dim)' }}>Robot</span>
                <RobotRow name="Best robot" checked={form.robot_id === null} onPick={() => set({ robot_id: null })} note={!ranked ? <Spinner /> : best ? `Now: ${best.robot_id}` : 'None is free now'} />
                {ranked?.map((c) => (
                  <RobotRow key={c.robot_id} name={c.robot_id} checked={form.robot_id === c.robot_id} onPick={() => set({ robot_id: c.robot_id })} disabled={!c.able} note={c.able ? c.why ?? facts(c) : 'It has no mission executor'} tone={c.able && c.why ? 'var(--warning)' : undefined} />
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </Modal>
  )
}
