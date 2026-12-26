import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Btn, Pill } from '../ui/Page'
import { CameraIcon, PauseIcon, PlayIcon, RotateIcon, StopIcon, WarnIcon } from '../ui/Icons'
import { Spinner } from '../dashboard/ui'
import { battery } from '../../lib/c2Status'
import { centred, popupAt, reveal, showPopup, startView } from '../../lib/flowView'
import { duration, gotoBlocks, isLive, linkNote, photosOnRobot, stateOf, stepState, tookSec } from '../../lib/missionView'
import { SKILLS, findBlock } from '../../lib/wfBlocks'
import { countsOf, picturesOf } from '../../lib/missionPictures'
import { useNow } from '../../hooks/useMission'
import { FLOW_W, FlowCanvas } from './FlowCanvas'
import { Intervention } from './Intervention'
import { CancelMission, Progress } from './MissionList'
import { MissionLog } from './MissionLog'
import { Anomalies, MissionPhotos, photoUrl, useMissionPhotos } from './MissionPhotos'
import { PicturePopup, Viewer } from './PicturePopup'

const NONE = new Map()
const dateTime = (sec) => new Date(sec * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const POPUP_W = 350
const OPEN_MS = 120      // the pointer only passes over a card
const CLOSE_MS = 220     // time to get from the card into its popup
const nameOf = (b) => (b?.type === 'goto' ? `Go to ${b.p.pin_name}` : SKILLS[b?.type]?.name ?? 'the skill')

// Where el is in the flow, whatever the zoom
function rectIn(flow, el) {
  const f = flow.getBoundingClientRect()
  const r = el.getBoundingClientRect()
  const scale = f.width / flow.offsetWidth
  return { left: (r.left - f.left) / scale, right: (r.right - f.left) / scale, top: (r.top - f.top) / scale, bottom: (r.bottom - f.top) / scale }
}

// The mission's flow, following the current skill; what the mission needs is asked beside that
// skill. hot, onHover, onPick: as FlowCanvas has them.
function Flow({ mission: m, pictures, hot, picked, onHover, onPick, busy, onResume, onCancel }) {
  const canvasRef = useRef(null)
  const flowRef = useRef(null)
  const popRef = useRef(null)
  const asking = useRef(false)
  const [view, setView] = useState({ scale: 1, x: 0, y: 0 })
  const [size, setSize] = useState(null)
  const [at, setAt] = useState(null)       // the current skill: { rect, pop }
  const names = useMemo(() => new Map(gotoBlocks(m.blocks).map((b) => [b.p.pin, b.p.pin_name])), [m.blocks])
  const need = m.need?.at ?? null
  useLayoutEffect(() => {
    const s = { width: canvasRef.current.clientWidth, height: canvasRef.current.clientHeight }
    setSize(s)
    setView(startView({ width: FLOW_W, height: flowRef.current.offsetHeight }, s))
  }, [])
  // A wider or narrower window keeps the flow where it was, seen from the middle
  useEffect(() => {
    let width = canvasRef.current.clientWidth
    const watch = new ResizeObserver(([e]) => {
      const by = (e.contentRect.width - width) / 2
      width = e.contentRect.width
      setSize({ width, height: e.contentRect.height })
      if (by && !asking.current) setView((v) => ({ ...v, x: v.x + by }))
    })
    watch.observe(canvasRef.current)
    return () => watch.disconnect()
  }, [])
  const flagged = need && m.need.kind === 'anomaly' ? pictures[m.at]?.find((g) => g.kind === 'anomaly') : null
  const picture = flagged?.files[0]?.file ?? null
  const ready = size !== null
  const width = need ? size?.width : 0
  useLayoutEffect(() => {
    const el = ready && m.at && flowRef.current.querySelector(`[data-block="${m.at}"]`)
    if (!el) return
    const rect = rectIn(flowRef.current, el)
    const s = { width: canvasRef.current.clientWidth, height: canvasRef.current.clientHeight }
    const back = asking.current && !need
    asking.current = need !== null
    if (need) {
      const pop = { width: POPUP_W, height: popRef.current.offsetHeight }
      setAt({ rect, pop })
      setView((v) => showPopup(v, rect, s, pop))
    } else {
      setAt(null)
      setView((v) => reveal(back ? centred(v, { width: FLOW_W }, s) : v, rect, s))
    }
  }, [m.at, need, ready, width, picture])   // the picture makes the popup taller
  const stepOf = useCallback((b) => stepState(m, b), [m])

  // The pictures of the skill under the pointer, or of the one clicked
  const [over, setOver] = useState(null)
  const [viewer, setViewer] = useState(null)    // { id, at }
  const timer = useRef(null)
  useEffect(() => () => clearTimeout(timer.current), [])
  const later = (id) => { clearTimeout(timer.current); timer.current = setTimeout(() => setOver(id), id ? OPEN_MS : CLOSE_MS) }
  const hover = (id) => { onHover(id); later(id) }
  const popId = picked ?? over
  const pop = popId && pictures[popId] && !(need && popId === m.at) ? popId : null
  const popRect = useMemo(() => {
    const el = ready && pop && flowRef.current.querySelector(`[data-block="${pop}"]`)
    return el ? rectIn(flowRef.current, el) : null
  }, [pop, ready])
  const itemsOf = (id) => pictures[id].flatMap((g) => g.files.map((f) => ({ ...f, g })))
  const openFile = (id, file) => setViewer({ id, at: itemsOf(id).findIndex((x) => x.file === file) })
  const place = need && at ? popupAt(view, at.rect, size, at.pop) : null
  return (
    <FlowCanvas
      canvasRef={canvasRef} flowRef={flowRef} view={view} onView={setView} blocks={m.blocks} names={names} problems={NONE}
      stepOf={stepOf} end={{ completed: 'complete', failed: 'fail' }[m.state]} hot={hot} selectedId={picked} onHover={hover} onSelect={onPick}
      countOf={(id) => countsOf(pictures[id])}
    >
      {pop && popRect && size && (
        <PicturePopup
          key={pop} mission={m} id={pop} groups={pictures[pop]} rect={popRect} view={view} size={size} avoid={Boolean(place?.side)} kept={pop === picked}
          onClose={() => onPick(null)} onOpen={openFile} onPointerEnter={() => later(pop)} onPointerLeave={() => later(null)}
        />
      )}
      {viewer && (
        <Viewer
          missionId={m.mission_id} name={nameOf(findBlock(m.blocks, viewer.id))} items={itemsOf(viewer.id)} at={viewer.at}
          onAt={(i) => setViewer((v) => ({ ...v, at: i }))} onClose={() => setViewer(null)}
        />
      )}
      {need && (
        <Intervention
          key={need} ref={popRef} mission={m} busy={busy} side={place?.side ?? true}
          picture={picture && (
            <button className="ms-photo pp-now" title="Click to enlarge" aria-label="Enlarge the picture" onClick={() => openFile(m.at, picture)}><img src={photoUrl(m.mission_id, picture)} alt="" /></button>
          )} onResume={onResume} onCancel={onCancel}
          style={{ width: POPUP_W, ...(place ? { left: place.left, top: place.top } : { visibility: 'hidden' }) }}
        />
      )}
      {place?.out && (
        <button className="ms-jump" style={place.top < size.height / 2 ? { top: 12 } : { bottom: 12 }} onClick={() => setView((v) => showPopup(v, at.rect, size, at.pop))}>
          <WarnIcon size={15} />Show what needs you
        </button>
      )}
    </FlowCanvas>
  )
}

const Fact = ({ label, children }) => (
  <div style={{ display: 'flex', gap: 8, fontSize: 12, lineHeight: 1.5 }}>
    <span style={{ width: 74, flexShrink: 0, color: 'var(--text-dim)' }}>{label}</span>
    <span style={{ color: 'var(--text-h)', minWidth: 0, overflowWrap: 'anywhere' }}>{children}</span>
  </div>
)

function Side({ mission: m, photos, robot, now, shown, kept, onLine }) {
  const batt = battery(Boolean(robot?.online), robot?.status?.battery_percentage, robot?.status?.navigation_state)
  const watching = m.va && isLive(m) ? findBlock(m.blocks, m.va)?.p.detect.join(' and ') : null
  const took = tookSec(m, now)
  const left = photosOnRobot(m)
  return (
    <aside className="wf-side ms-side" aria-label="Mission details">
      <div className="ms-facts">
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
      </div>
      <MissionLog mission={m} shown={shown} kept={kept} onLine={onLine} />
    </aside>
  )
}

// One mission: its flow with what is done, what it needs from the operator, and what happened.
// onAgain(mission): start the same workflow again.
export function MissionView({ mission: m, robots, actions, onAgain, back }) {
  const now = useNow(isLive(m))
  const [cancelling, setCancelling] = useState(null)   // { why }
  const [hover, setHover] = useState(null)             // the skill under the pointer
  const [picked, setPicked] = useState(null)           // the skill clicked, until clicked again
  const [line, setLine] = useState(null)               // the skills of the log line under it
  const shown = picked ?? hover
  const hot = useMemo(() => new Set(line ?? (shown ? [shown] : [])), [line, shown])
  const photos = useMissionPhotos(m)
  const pictures = useMemo(() => picturesOf(m, photos), [m, photos])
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
        {isLive(m) && !m.need && <Btn danger icon={StopIcon} disabled={busy} onClick={() => setCancelling({ why: '' })}>Cancel mission</Btn>}
        {!isLive(m) && <Btn icon={RotateIcon} onClick={() => onAgain(m)}>Run again</Btn>}
      </div>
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
        <Flow
          key={m.mission_id} mission={m} pictures={pictures} hot={hot} picked={picked} onHover={setHover} onPick={(id) => setPicked((old) => (id === old ? null : id))}
          busy={busy} onResume={(skip, why) => actions.resume(m.mission_id, skip, why)} onCancel={(why) => setCancelling({ why })}
        />
        <Side mission={m} photos={photos} robot={robots.find((r) => r.robot_id === m.robot_id)} now={now} shown={shown} kept={Boolean(picked)} onLine={setLine} />
      </div>
      <CancelMission mission={cancelling ? m : null} onClose={() => setCancelling(null)} onConfirm={(id) => actions.cancel(id, cancelling.why)} />
    </div>
  )
}
