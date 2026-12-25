import { useState } from 'react'
import { ConfirmModal } from '../ui/Modal'
import { PauseIcon, PlayIcon, StopIcon } from '../ui/Icons'
import { Pill } from '../ui/Page'
import { IconBtn, Note } from '../dashboard/ui'
import { duration, groups, isLive, linkNote, stateOf, tookSec } from '../../lib/missionView'
import { useNow } from '../../hooks/useMission'

export function Progress({ mission: m }) {
  const tone = m.need ? 'var(--warning)' : m.state === 'failed' ? 'var(--danger)' : m.state === 'paused' ? 'var(--text-dim)' : 'var(--success)'
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <div role="progressbar" aria-valuemin={0} aria-valuemax={m.total} aria-valuenow={m.done} style={{ flex: 1, height: 4, borderRadius: 2, background: 'var(--border)', overflow: 'hidden' }}>
        <div style={{ width: `${(100 * m.done) / Math.max(1, m.total)}%`, height: '100%', background: tone, transition: 'width 0.3s' }} />
      </div>
      <span className="val-mono" style={{ fontSize: 10, color: 'var(--text-dim)' }}>{m.done}/{m.total}</span>
    </div>
  )
}

// What a mission is doing now, in one line
function lineOf(m, now) {
  if (m.state === 'queued') return m.queue_why ? `Waiting for a robot. ${m.queue_why}` : 'Waiting for a robot'
  if (!isLive(m)) return linkNote(m) ?? m.message
  if (m.need) return m.need.text
  if (linkNote(m)) return linkNote(m)
  if (m.waiting) return m.waiting
  if (m.state === 'paused') return m.message
  return m.until ? `${m.step}: ${duration(m.until - now)} left` : m.step
}

function Row({ mission: m, now, selected, onSelect, actions, onCancel }) {
  const { label, tone } = stateOf(m)
  const live = isLive(m)
  const took = tookSec(m, now)
  const busy = actions.busy === m.mission_id
  return (
    <div className={selected ? 'ms-row ms-on' : 'ms-row'}>
      <button className="ms-open" aria-pressed={selected} onClick={() => onSelect(m.mission_id)}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
          <span className="c2-ellipsis" style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-h)' }}>{m.name}</span>
          <span className="val-mono" style={{ fontSize: 11, color: 'var(--text-dim)', flex: 1 }}>#{m.no}</span>
          <Pill tone={tone}>{label}</Pill>
        </span>
        <span className="ms-line" title={lineOf(m, now)} style={m.need || m.waiting || linkNote(m) ? { color: 'var(--warning)' } : undefined}>{lineOf(m, now)}</span>
        {m.started_at && <Progress mission={m} />}
      </button>
      <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--text-dim)' }}>
        <span className="c2-ellipsis" style={{ flex: 1 }}>
          {[m.robot_id ?? m.want_robot ?? 'Best robot', `priority ${m.priority}`, took !== null && duration(took)].filter(Boolean).join(' · ')}
        </span>
        {m.state === 'running' && !m.wish && <IconBtn hint="Pause the mission and its robot" disabled={busy} onClick={() => actions.pause(m.mission_id)}><PauseIcon size={13} strokeWidth={4} /></IconBtn>}
        {m.state === 'paused' && !m.need && <IconBtn hint="Resume" tone="var(--success)" disabled={busy} onClick={() => actions.resume(m.mission_id)}><PlayIcon size={13} fill="currentColor" /></IconBtn>}
        {live && <IconBtn hint="Cancel the mission" tone="var(--danger)" disabled={busy} onClick={() => onCancel(m)}><StopIcon size={13} /></IconBtn>}
      </span>
    </div>
  )
}

export function CancelMission({ mission: m, onClose, onConfirm }) {
  return (
    <ConfirmModal
      open={Boolean(m)} title="CANCEL MISSION" danger confirmLabel="Cancel mission" cancelLabel="Keep it"
      body={m ? `Cancel ${m.name} #${m.no}? ${!m.robot_id ? '' : m.offline_since ? `${m.robot_id} is offline and carries on until it hears this. ` : `${m.robot_id} stops, then returns to a charger if that is on in Settings. `}${m.state === 'paused' && !m.need ? 'It stays paused until you unpause it on the Dashboard. ' : ''}A cancelled mission can’t be resumed.` : ''}
      onCancel={onClose}
      onConfirm={() => { onConfirm(m.mission_id); onClose() }}
    />
  )
}

// Every mission that is queued or going, and the ones that just ended.
export function MissionList({ missions, selectedId, onSelect, actions }) {
  const now = useNow()
  const [cancelling, setCancelling] = useState(null)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {actions.error && <Note color="var(--danger)">{actions.error}</Note>}
      {groups(missions).map((g) => (
        <section key={g.id} aria-label={g.label} style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
          <h3 style={{ margin: 0, fontSize: 11.5, fontWeight: 600, color: g.id === 'needs' ? 'var(--warning)' : 'var(--text-dim)' }}>{g.label} · {g.items.length}</h3>
          {g.items.map((m) => (
            <Row key={m.mission_id} mission={m} now={now} selected={m.mission_id === selectedId} onSelect={onSelect} actions={actions} onCancel={setCancelling} />
          ))}
        </section>
      ))}
      <CancelMission mission={cancelling} onClose={() => setCancelling(null)} onConfirm={actions.cancel} />
    </div>
  )
}
