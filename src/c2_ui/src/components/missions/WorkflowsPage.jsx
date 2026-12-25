import { useMemo, useState } from 'react'
import { ConfirmModal } from '../ui/Modal'
import { WarnIcon } from '../ui/Icons'
import { Pill } from '../ui/Page'
import { Card, CardGrid } from '../maps/CardGrid'
import { ago, small } from '../maps/table'
import { copyBlocks, newWorkflowId, walk } from '../../lib/wfBlocks'
import { problems } from '../../lib/wfCheck'
import { SkillIcon } from './SkillIcon'
import { WorkflowEditor } from './WorkflowEditor'

const MAX_ICONS = 14

function SkillStrip({ blocks }) {
  const list = []
  walk(blocks, (b) => list.push(b))
  return (
    <div style={{ width: '100%', height: '100%', display: 'flex', flexWrap: 'wrap', gap: 5, alignContent: 'center', justifyContent: 'center', padding: 12 }}>
      {list.slice(0, MAX_ICONS).map((b) => <SkillIcon key={b.id} type={b.type} off={b.p.on === false} size={26} />)}
      {list.length > MAX_ICONS && <span style={{ fontSize: 11, alignSelf: 'center' }}>+{list.length - MAX_ICONS}</span>}
      {!list.length && <span style={{ fontSize: 11.5, color: 'var(--text-dim)', alignSelf: 'center' }}>No skills yet</span>}
    </div>
  )
}

// The workflows of the active graph; those of other graphs on request.
// store: useWorkflows(). onStart(workflow): start a mission from it.
export function WorkflowsPage({ store, active, robotTypes, onEditing, onStart }) {
  const { workflows, graphs, error, save, remove } = store
  const [showOthers, setShowOthers] = useState(false)
  const [editing, setEditing] = useState(null)
  const [removing, setRemoving] = useState(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')

  const graphById = useMemo(() => new Map((graphs ?? []).map((g) => [g.id, g])), [graphs])
  const open = (workflow, isNew = false) => { setFailed(''); setEditing({ workflow, isNew }); onEditing(true) }
  const close = () => { setEditing(null); onEditing(false) }
  if (editing) {
    return <WorkflowEditor key={editing.workflow.id} initial={editing.workflow} isNew={editing.isNew} graphs={graphs ?? []} robotTypes={robotTypes} activeGraphId={active.graphId} onSave={save} onClose={close} />
  }

  const loaded = workflows && active.loaded
  const own = loaded ? workflows.filter((w) => w.graph_id === active.graphId) : []
  const others = loaded ? workflows.filter((w) => w.graph_id !== active.graphId) : []
  const shown = [...own, ...(showOthers ? others : [])]
  const run = async (fn) => {
    setBusy(true); setFailed('')
    try { await fn() } catch (err) { setFailed(err.message) } finally { setBusy(false) }
  }
  const startGraph = active.graphId ?? graphs?.[0]?.id
  return (
    <div className="panel" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div className="panel-header">
        <span>WORKFLOWS · {loaded ? own.length : '…'}{active.name && <span style={{ color: 'var(--text-h)', marginLeft: 10 }}>{active.name}</span>}</span>
        <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          {others.length > 0 && (
            <button className="btn-icon" style={small} aria-pressed={showOthers} onClick={() => setShowOthers((v) => !v)}>
              {showOthers ? 'Hide' : 'Show'} workflows from other graphs ({others.length})
            </button>
          )}
          <button
            className="btn-icon" style={small} disabled={!loaded || !startGraph}
            title={loaded && !startGraph ? 'Make a graph first: a workflow needs its waypoints' : undefined}
            onClick={() => open({ id: newWorkflowId(), name: 'New workflow', graph_id: startGraph, priority: 50, robot_type: null, blocks: [] }, true)}
          >
            ＋ New workflow
          </button>
        </span>
      </div>
      <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: 12 }}>
        {(error || failed) && <div role="alert" style={{ marginBottom: 8, fontSize: 12, color: 'var(--danger)' }}>{failed || error}</div>}
        {active.loaded && !active.graphId && <div style={{ marginBottom: 10, fontSize: 12, color: 'var(--warning)' }}>No active graph. Activate one in Graph Manager to see its workflows.</div>}
        {loaded && active.graphId && own.length === 0 && (
          <div style={{ marginBottom: 10, fontSize: 12, color: 'var(--text-dim)' }}>No workflows on {active.name} yet: make one with New workflow.</div>
        )}
        <CardGrid size={270}>
          {shown.map((w) => {
            const graph = graphById.get(w.graph_id) ?? null
            const bad = problems(w, graph).size
            return (
              <Card
                key={w.id}
                thumb={<SkillStrip blocks={w.blocks} />}
                title={w.name}
                badge={bad > 0 && <Pill tone="bad" icon={WarnIcon} title={`${bad} skill${bad === 1 ? ' needs' : 's need'} attention`}>{bad}</Pill>}
                subtitle={`${graph?.name ?? 'Graph deleted'} · priority ${w.priority} · ${ago(w.updatedAt)}`}
                onOpen={() => open(w)}
                openHint={`Open ${w.name}`}
                menu={[
                  ...(w.graph_id === active.graphId ? [{ label: 'Start mission', onClick: () => onStart(w) }] : []),
                  { label: 'Open', onClick: () => open(w) },
                  { label: 'Duplicate', onClick: () => run(() => save({ ...w, id: newWorkflowId(), name: `${w.name.slice(0, 75)} copy`, blocks: copyBlocks(w.blocks) })) },
                  { label: 'Delete', danger: true, onClick: () => setRemoving(w) },
                ]}
              />
            )
          })}
        </CardGrid>
      </div>
      <ConfirmModal
        open={Boolean(removing)}
        title="DELETE WORKFLOW"
        danger
        busy={busy}
        confirmLabel="Delete"
        body={`Delete ${removing?.name}? This can't be undone.`}
        onCancel={() => setRemoving(null)}
        onConfirm={() => run(async () => { await remove(removing.id); setRemoving(null) })}
      />
    </div>
  )
}
