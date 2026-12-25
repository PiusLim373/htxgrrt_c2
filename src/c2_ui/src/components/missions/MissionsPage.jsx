import { useEffect, useState } from 'react'
import { Btn, Segmented } from '../ui/Page'
import { PlusIcon } from '../ui/Icons'
import { useMission, useMissionActions } from '../../hooks/useMission'
import { isLive } from '../../lib/missionView'
import { MissionHistory } from './MissionHistory'
import { MissionList } from './MissionList'
import { MissionView } from './MissionView'
import { NewMission } from './NewMission'

const VIEWS = [{ id: 'overview', label: 'Overview' }, { id: 'history', label: 'History' }]
const Empty = ({ children }) => (
  <div className="panel" style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, textAlign: 'center', fontSize: 12.5, lineHeight: 1.6, color: 'var(--text-dim)' }}>{children}</div>
)

// missions: the live list from the websocket. workflows: the active graph's, allWorkflows: every one.
// opened { id } / onOpen(id): the mission shown; App keeps it, so an alert can open one.
// starting / onStarting: the New mission dialog's first choices, or null.
export function MissionsPage({ missions, robots, workflows, allWorkflows, graph, active, opened, onOpen, starting, onStarting }) {
  const [view, setView] = useState('overview')
  const [past, setPast] = useState(null)   // a mission opened from History
  const actions = useMissionActions()
  useEffect(() => { if (opened) { setView('overview'); setPast(null) } }, [opened])
  const id = past ?? opened?.id ?? missions[0]?.mission_id ?? null
  const { mission, error } = useMission(id, missions.find((m) => m.mission_id === id))
  const live = missions.filter(isLive).length

  const again = (m) => {
    const wf = workflows.find((w) => w.id === m.workflow_id)
    if (!wf) { onStarting({}); return }
    const pins = {}
    const read = (list) => list.forEach((b) => { if (b.type === 'goto') pins[b.id] = b.p.pin; read(b.blocks ?? []) })
    read(m.blocks)
    onStarting({ workflow_id: wf.id, pins, robot_id: m.want_robot, priority: m.priority })
  }
  const detail = (back) => (mission
    ? <MissionView key={id} mission={mission} robots={robots} actions={actions} onAgain={again} back={back} />
    : <Empty>{error || 'Loading…'}</Empty>)
  const choose = (v) => { setView(v); setPast(null) }
  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <Segmented label="Missions view" value={view} options={VIEWS} onChange={choose} />
        <span style={{ flex: 1, fontSize: 12, color: 'var(--text-dim)' }}>
          {active.loaded && (active.graphId ? <>Active graph: <span style={{ color: 'var(--text-h)' }}>{active.name}</span></> : 'No active graph: activate one in Graph Manager to start missions.')}
        </span>
        <Btn primary icon={PlusIcon} disabled={!active.graphId || !workflows} onClick={() => onStarting({})}>New mission</Btn>
      </div>
      {past ? detail(<Btn small onClick={() => setPast(null)}>← History</Btn>)
        : view === 'history' ? (
          <MissionHistory robots={robots} workflows={allWorkflows ?? []} ended={missions.find((m) => !isLive(m))?.mission_id} onOpen={setPast} />
        ) : !id ? (
          <Empty><span>Nothing is running or queued.<br />Start a workflow with New mission, or look at past ones in History.</span></Empty>
        ) : (
          <div style={{ flex: 1, minHeight: 0, display: 'flex', gap: 8 }}>
            <div className="panel" role="region" aria-label={`${live} missions going`} style={{ width: 340, flexShrink: 0, overflowY: 'auto', padding: 10 }}>
              {!missions.length && <span style={{ fontSize: 12, color: 'var(--text-dim)' }}>Nothing is running or queued.</span>}
              <MissionList missions={missions} selectedId={id} onSelect={(mid) => { actions.clearError(); onOpen(mid) }} actions={actions} />
            </div>
            {detail(null)}
          </div>
        )}
      {starting && workflows && graph && (
        <NewMission
          start={starting} workflows={workflows} graph={graph} onClose={() => onStarting(null)}
          onCreated={(mid) => { onStarting(null); choose('overview'); onOpen(mid) }}
        />
      )}
    </div>
  )
}
