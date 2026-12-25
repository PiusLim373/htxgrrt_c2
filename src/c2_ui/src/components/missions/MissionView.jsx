import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Btn, Pill } from '../ui/Page'
import { CameraIcon, PauseIcon, PlayIcon, RotateIcon, StopIcon, WarnIcon } from '../ui/Icons'
import { Spinner } from '../dashboard/ui'
import { battery } from '../../lib/c2Status'
import { reveal, startView } from '../../lib/flowView'
import { duration, gotoBlocks, isLive, linkNote, photosOnRobot, stateOf, stepState, tookSec } from '../../lib/missionView'
import { SKILLS, findBlock } from '../../lib/wfBlocks'
import { useNow } from '../../hooks/useMission'
import { FLOW_W, FlowCanvas } from './FlowCanvas'
import { CancelMission, Progress } from './MissionList'
import { Anomalies, MissionPhotos, useMissionPhotos } from './MissionPhotos'

const NONE = new Map()
const time = (sec) => new Date(sec * 1000).toLocaleTimeString('en-GB')
const dateTime = (sec) => new Date(sec * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const EVENT_TONE = { warning: 'var(--warning)', error: 'var(--danger)' }
const nameOf = (b) => (b?.type === 'goto' ? `Go to ${b.p.pin_name}` : SKILLS[b?.type]?.name ?? 'the skill')

// The mission's flow, following the current skill
function Flow({ mission: m }) {
  const canvasRef = useRef(null)
  const flowRef = useRef(null)
  const [view, setView] = useState({ scale: 1, x: 0, y: 0 })
  const names = useMemo(() => new Map(gotoBlocks(m.blocks).map((b) => [b.p.pin, b.p.pin_name])), [m.blocks])
  const size = () => ({ width: canvasRef.current.clientWidth, height: canvasRef.current.clientHeight })
  useLayoutEffect(() => { setView(startView({ width: FLOW_W, height: flowRef.current.offsetHeight }, size())) }, [])
  // A wider or narrower window keeps the flow where it was, seen from the middle
  useEffect(() => {
    let width = canvasRef.current.clientWidth
    const watch = new ResizeObserver(([e]) => {
      const by = (e.contentRect.width - width) / 2
      width = e.contentRect.width
      if (by) setView((v) => ({ ...v, x: v.x + by }))
    })
    watch.observe(canvasRef.current)
    return () => watch.disconnect()
  }, [])
  useEffect(() => {
    const el = m.at && flowRef.current.querySelector(`[data-block="${m.at}"]`)
    if (!el) return
    const r = el.getBoundingClientRect()
    const box = canvasRef.current.getBoundingClientRect()
    setView((v) => reveal(v, {
      left: (r.left - box.left - v.x) / v.scale, right: (r.right - box.left - v.x) / v.scale,
      top: (r.top - box.top - v.y) / v.scale, bottom: (r.bottom - box.top - v.y) / v.scale,
    }, size()))
  }, [m.at])
  const stepOf = useCallback((b) => stepState(m, b), [m])
  return (
    <FlowCanvas
      canvasRef={canvasRef} flowRef={flowRef} view={view} onView={setView} blocks={m.blocks} names={names} problems={NONE}
      stepOf={stepOf} end={{ completed: 'complete', failed: 'fail' }[m.state]}
    />
  )
}

// What went wrong, or what the mission asks, and the ways on
function Intervention({ mission: m, busy, actions, onCancel }) {
  const block = findBlock(m.blocks, m.at)
  const ask = m.need.kind === 'ask'
  const go = (skip) => actions.resume(m.mission_id, skip)
  return (
    <div role="alert" className="ms-need">
      <WarnIcon size={20} style={{ color: 'var(--warning)', flexShrink: 0 }} />
      <div style={{ flex: '1 1 240px', minWidth: 0 }}>
        <div style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--text-h)', overflowWrap: 'anywhere' }}>{m.need.text}</div>
        <div style={{ fontSize: 12, marginTop: 2 }}>
          {ask ? 'The mission waits until you continue it.' : m.need.kind === 'anomaly' ? `${m.robot_id} stopped where it is. Continue once this is resolved.` : `${m.robot_id} waits where it is.`}
        </div>
      </div>
      <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {ask ? <Btn primary icon={PlayIcon} disabled={busy} onClick={() => go(false)}>Continue</Btn> : (
          <>
            <Btn primary icon={RotateIcon} disabled={busy} onClick={() => go(false)} title={nameOf(block)}>Redo this skill</Btn>
            <Btn icon={PlayIcon} disabled={busy} onClick={() => go(true)}>Go to next skill</Btn>
          </>
        )}
        <Btn danger icon={StopIcon} disabled={busy} onClick={onCancel}>Cancel mission</Btn>
      </span>
    </div>
  )
}

const Fact = ({ label, children }) => (
  <div style={{ display: 'flex', gap: 8, fontSize: 12, lineHeight: 1.5 }}>
    <span style={{ width: 74, flexShrink: 0, color: 'var(--text-dim)' }}>{label}</span>
    <span style={{ color: 'var(--text-h)', minWidth: 0, overflowWrap: 'anywhere' }}>{children}</span>
  </div>
)

function Side({ mission: m, robot, now }) {
  const batt = battery(Boolean(robot?.online), robot?.status?.battery_percentage, robot?.status?.navigation_state)
  const watching = m.va && isLive(m) ? findBlock(m.blocks, m.va)?.p.detect.join(' and ') : null
  const took = tookSec(m, now)
  const photos = useMissionPhotos(m)
  const left = photosOnRobot(m)
  return (
    <aside className="wf-side wf-settings" aria-label="Mission details">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <Fact label="Robot">{m.robot_id ?? (m.want_robot ? `${m.want_robot} (when free)` : 'Best robot (when free)')}</Fact>
        {m.robot_id && isLive(m) && <Fact label="Battery">{batt ? batt.text : robot?.online ? 'Unknown' : 'Robot is offline'}</Fact>}
        <Fact label="Priority">{m.priority}</Fact>
        <Fact label="Created">{dateTime(m.created_at)}{m.schedule_id ? ', by a schedule' : ''}</Fact>
        {took !== null && <Fact label={m.ended_at ? 'Took' : 'Running for'}>{duration(took)}</Fact>}
        {watching && <Fact label="Watching for">{watching}</Fact>}
        {m.state === 'queued' && m.queue_why && <Fact label="Waiting">{m.queue_why.split('; ').map((t) => <div key={t}>{t}</div>)}</Fact>}
      </div>
      {m.anomalies.length > 0 && (
        <div>
          <div className="wf-side-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}><WarnIcon size={14} />Anomalies</div>
          <Anomalies mission={m} photos={photos} />
        </div>
      )}
      {m.shots.length > 0 && (
        <div>
          <div className="wf-side-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}><CameraIcon size={14} />Photos</div>
          <MissionPhotos mission={m} photos={photos} />
        </div>
      )}
      {left > 0 && <div role="status" style={{ fontSize: 12 }}>{left} photo{left === 1 ? '' : 's'} still on {m.robot_id}</div>}
      <div>
        <div className="wf-side-title">Activity</div>
        <ol className="ms-log">
          {[...m.events].reverse().map((e, i) => (
            <li key={m.events.length - i}>
              <span className="val-mono" style={{ color: 'var(--text-dim)', flexShrink: 0 }}>{time(e.at)}</span>
              <span style={{ color: EVENT_TONE[e.severity] ?? 'var(--text)', minWidth: 0, overflowWrap: 'anywhere' }}>{e.text}</span>
            </li>
          ))}
        </ol>
      </div>
    </aside>
  )
}

// One mission: its flow with what is done, what it needs from the operator, and what happened.
// onAgain(mission): start the same workflow again.
export function MissionView({ mission: m, robots, actions, onAgain, back }) {
  const now = useNow(isLive(m))
  const [cancelling, setCancelling] = useState(false)
  const { label, tone } = stateOf(m)
  const busy = actions.busy === m.mission_id
  const link = linkNote(m)
  return (
    <div className="panel" style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 12px', borderBottom: '1px solid var(--border)', flexWrap: 'wrap' }}>
        {back}
        <span className="c2-ellipsis" style={{ fontSize: 14.5, fontWeight: 600, color: 'var(--text-h)' }}>{m.name}</span>
        <span className="val-mono" style={{ fontSize: 12, color: 'var(--text-dim)' }}>#{m.no}</span>
        <Pill tone={tone}>{label}</Pill>
        <span style={{ flex: 1 }} />
        {busy && <Spinner />}
        {m.state === 'running' && !m.wish && <Btn icon={PauseIcon} disabled={busy} onClick={() => actions.pause(m.mission_id)}>Pause</Btn>}
        {m.state === 'running' && m.wish && <Btn icon={PlayIcon} disabled={busy} onClick={() => actions.resume(m.mission_id)}>Don’t pause</Btn>}
        {m.state === 'paused' && !m.need && <Btn primary icon={PlayIcon} disabled={busy} onClick={() => actions.resume(m.mission_id)}>Resume</Btn>}
        {isLive(m) && !m.need && <Btn danger icon={StopIcon} disabled={busy} onClick={() => setCancelling(true)}>Cancel mission</Btn>}
        {!isLive(m) && <Btn icon={RotateIcon} onClick={() => onAgain(m)}>Run again</Btn>}
      </div>
      {m.need && <Intervention mission={m} busy={busy} actions={actions} onCancel={() => setCancelling(true)} />}
      {actions.error && <div role="alert" style={{ padding: '7px 12px', fontSize: 12, color: 'var(--danger)', borderBottom: '1px solid var(--border)' }}>{actions.error}</div>}
      {link && <div role="status" style={{ padding: '7px 12px', fontSize: 12, color: 'var(--warning)', borderBottom: '1px solid var(--border)' }}>{link}</div>}
      {m.started_at && (
        <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 5 }}>
          <Progress mission={m} />
          {!m.need && <span style={{ fontSize: 12, color: m.waiting ? 'var(--warning)' : m.state === 'failed' ? 'var(--danger)' : 'var(--text)' }}>
            {m.waiting || (m.state === 'running' ? `${nameOf(findBlock(m.blocks, m.at))}${m.until ? `: ${duration(m.until - now)} left` : ''}` : m.message)}
          </span>}
        </div>
      )}
      <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
        <Flow key={m.mission_id} mission={m} />
        <Side mission={m} robot={robots.find((r) => r.robot_id === m.robot_id)} now={now} />
      </div>
      <CancelMission mission={cancelling ? m : null} onClose={() => setCancelling(false)} onConfirm={actions.cancel} />
    </div>
  )
}
