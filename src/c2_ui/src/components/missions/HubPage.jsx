import { useEffect, useMemo, useState } from 'react'
import { useActiveGraph } from '../../hooks/useActiveGraph'
import { useWorkflows } from '../../hooks/useWorkflows'
import { ClockIcon, FlagIcon } from '../ui/Icons'
import { HubCards } from '../ui/HubCards'
import { FlowIcon } from '../shell/Rail'
import { MissionsPage } from './MissionsPage'
import { SchedulesPage } from './SchedulesPage'
import { WorkflowsPage } from './WorkflowsPage'

const SECTIONS = [
  { id: 'missions', label: 'Missions', icon: FlagIcon, text: 'Start a workflow on a robot, follow it, and look back at past missions.' },
  { id: 'workflows', label: 'Workflows', icon: FlowIcon, text: 'Put skills together into a job a robot can do.' },
  { id: 'schedules', label: 'Schedules', icon: ClockIcon, text: 'Start missions by themselves, on the days and times you choose.' },
]

// Missions, Workflows and Schedules: three large choices, then the chosen section with a tab row.
// section (null: the choices) and opened, the mission shown, are App's: alerts lead here too.
export function HubPage({ section, onSection, opened, onOpenMission, missions, robots }) {
  const store = useWorkflows()
  const active = useActiveGraph()
  // The workflow editor is open: it takes the page, as the Graph Editor does
  const [editing, setEditing] = useState(false)
  const [starting, setStarting] = useState(null)
  useEffect(() => { setEditing(false) }, [section])
  const graph = store.graphs?.find((g) => g.id === active.graphId) ?? null
  const own = useMemo(() => store.workflows?.filter((w) => w.graph_id === active.graphId) ?? null, [store.workflows, active.graphId])
  const robotTypes = [...new Set(robots.map((r) => r.robot_info?.type).filter(Boolean))]

  if (!section) return <HubCards sections={SECTIONS} onPick={onSection} />
  return (
    <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: editing ? 'none' : 'flex', gap: 6 }}>
        {SECTIONS.map((s) => (
          <button
            key={s.id}
            data-guide={`go.${s.id}`}
            className="btn-icon"
            aria-current={section === s.id ? 'page' : undefined}
            onClick={() => onSection(s.id)}
            style={{ fontSize: 12, padding: '5px 14px', ...(section === s.id && { borderColor: 'var(--accent-bright)', color: 'var(--text-h)' }) }}
          >
            {s.label}
          </button>
        ))}
      </div>
      {store.error && section !== 'workflows' && <div role="alert" style={{ fontSize: 12, color: 'var(--danger)' }}>{store.error}</div>}
      {section === 'missions' && (
        <MissionsPage
          missions={missions} robots={robots} workflows={own} allWorkflows={store.workflows} graph={graph} active={active}
          opened={opened} onOpen={onOpenMission} starting={starting} onStarting={setStarting}
        />
      )}
      {section === 'workflows' && (
        <WorkflowsPage store={store} active={active} robotTypes={robotTypes} onEditing={setEditing} onStart={(w) => { setStarting({ workflow_id: w.id }); onSection('missions') }} />
      )}
      {section === 'schedules' && <SchedulesPage missions={missions} robots={robots} workflows={own} graph={graph} active={active} onOpenMission={onOpenMission} />}
    </div>
  )
}
