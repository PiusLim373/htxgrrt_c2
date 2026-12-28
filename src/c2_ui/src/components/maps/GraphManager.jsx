import { useCallback, useEffect, useMemo, useState } from 'react'
import { ConfirmModal } from '../ui/Modal'
import { RenameModal } from './RenameModal'
import { UploadGraphModal } from './UploadGraphModal'
import { ago, cell, head, small, when } from './table'
import { Card, CardGrid, useViewMode } from './CardGrid'
import { GraphThumb } from './Thumbs'
import { normaliseMapEntry } from '../../lib/c2Coords'
import { normalizeGraph } from '../../lib/c2Pins'
import { api } from '../../lib/api'
import { workflowList } from '../../lib/wfCheck'

// C2's graphs: the active one goes to every robot at handshake.
export function GraphManager({ onEdit, onNew }) {
  const [graphs, setGraphs] = useState(null)
  const [maps, setMaps] = useState([])
  const [active, setActive] = useState(null)
  const [workflows, setWorkflows] = useState([])
  const [error, setError] = useState('')
  const [uploading, setUploading] = useState(false)
  const [renaming, setRenaming] = useState(null)
  const [removing, setRemoving] = useState(null)
  const [activating, setActivating] = useState(null)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(() => {
    Promise.all([api('/api/c2/graphs'), api('/api/maps2d'), api('/api/c2/active-graph')])
      .then(([g, m, a]) => { setGraphs(g); setMaps(m); setActive(a.graph_id) })
      .catch((err) => setError(`Could not read the graphs: ${err.message}`))
    api('/api/c2/workflows').then(setWorkflows).catch(() => {})
  }, [])
  useEffect(() => { refresh() }, [refresh])

  const { view, size, setSize, controls: viewToggle } = useViewMode('htxgrrt.c2.graphsView')
  const normal = useMemo(() => new Map((graphs ?? []).map((g) => [g.id, normalizeGraph(g)])), [graphs])
  const byId = useMemo(() => new Map(maps.map(normaliseMapEntry).filter(Boolean).map((m) => [m.map_id, m])), [maps])
  const mapName = (id) => maps.find((m) => m.map_id === id)?.name ?? `${id.slice(0, 8)} (missing)`
  const run = async (fn) => {
    setBusy(true); setError('')
    try { await fn() } catch (err) { setError(err.message) } finally { setBusy(false); refresh() }
  }

  const tied = workflows.filter((w) => w.graph_id === removing?.id)
  const sorted = (graphs ?? []).slice().sort((a, b) => (b.id === active) - (a.id === active)
    || (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
  return (
    <div className="panel" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div className="panel-header">
        <span>GRAPH MANAGER · {graphs?.length ?? '…'}</span>
        <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          {viewToggle}
          <button data-guide="graphs.new" className="btn-icon" style={small} onClick={onNew}>＋ New graph</button>
          <button className="btn-icon" style={small} onClick={() => setUploading(true)}>⇪ Upload zip</button>
        </span>
      </div>
      <div data-guide="graphs.list" style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: 12 }}>
        {error && <div style={{ marginBottom: 8, fontSize: 12, color: '#F87171' }}>{error}</div>}
        {graphs && !active && (
          <div style={{ marginBottom: 10, fontSize: 12, color: '#FBBF24' }}>
            No active graph: robots get no maps from C2 and the Dashboard has nothing to show. Activate one.
          </div>
        )}
        {graphs && graphs.length === 0 && (
          <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>No graphs yet: make one with New graph, or upload a zip.</div>
        )}
        {graphs && graphs.length > 0 && view === 'icons' && (
          <CardGrid size={size} onSize={setSize}>
            {sorted.map((g) => {
              const isActive = g.id === active
              const own = g.pins.filter((p) => p.source !== 'mapping').length
              const n = g.maps.length
              return (
                <Card
                  key={g.id}
                  thumb={<GraphThumb graph={normal.get(g.id)} byId={byId} />}
                  title={g.name}
                  badge={isActive && <span style={{ fontSize: 9.5, fontWeight: 700, padding: '1px 7px', borderRadius: 9, border: '1px solid var(--success)', color: 'var(--success)', flexShrink: 0 }}>ACTIVE</span>}
                  subtitle={`${n} map${n === 1 ? '' : 's'} · ${own} point${own === 1 ? '' : 's'} · ${ago(g.updatedAt)}`}
                  onOpen={() => onEdit(g.id)}
                  openHint={`Open ${g.name} in the Path Editor. Maps: ${g.maps.map(mapName).join(', ') || 'none'}`}
                  menu={[
                    { label: 'Open in Path Editor', onClick: () => onEdit(g.id) },
                    { label: 'Activate', onClick: () => setActivating(g), disabled: isActive, title: isActive ? 'Already the active graph' : undefined },
                    { label: 'Rename', onClick: () => setRenaming(g) },
                    { label: 'Download zip', href: `/api/c2/graphs/${g.id}/package`, download: `${g.name}.zip` },
                    { label: 'Delete', onClick: () => setRemoving(g), danger: true, disabled: isActive, title: isActive ? 'The active graph cannot be deleted: activate another one first' : undefined },
                  ]}
                />
              )
            })}
          </CardGrid>
        )}
        {graphs && graphs.length > 0 && view === 'list' && (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead>
              <tr>{['NAME', 'MAPS', 'POINTS', 'LINKS', 'UPDATED', ''].map((h) => <th key={h} style={head}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {sorted.map((g) => {
                const isActive = g.id === active
                const own = g.pins.filter((p) => p.source !== 'mapping').length
                return (
                  <tr key={g.id}>
                    <td style={{ ...cell, color: 'var(--text-h)' }} className="val-mono">
                      {g.name}
                      {isActive && <span style={{ marginLeft: 8, fontSize: 10, padding: '1px 7px', borderRadius: 9, border: '1px solid #4ADE80', color: '#4ADE80' }}>ACTIVE</span>}
                    </td>
                    <td style={cell}>{g.maps.map(mapName).join(', ') || '—'}</td>
                    <td style={cell} className="val-mono">{own}</td>
                    <td style={cell} className="val-mono">{(g.links ?? []).length}</td>
                    <td style={cell}>{when(g.updatedAt)}</td>
                    <td style={{ ...cell, textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <span style={{ display: 'inline-flex', gap: 5 }}>
                        <button className="btn-icon" style={small} onClick={() => onEdit(g.id)}>✎ Edit</button>
                        <button className="btn-icon" style={small} disabled={isActive} onClick={() => setActivating(g)}>Activate</button>
                        <button className="btn-icon" style={small} onClick={() => setRenaming(g)}>Rename</button>
                        <a className="btn-icon" style={{ ...small, textDecoration: 'none' }} href={`/api/c2/graphs/${g.id}/package`} download={`${g.name}.zip`}>⇩ zip</a>
                        <button
                          className="btn-icon"
                          style={small}
                          disabled={isActive}
                          title={isActive ? 'The active graph cannot be deleted: activate another one first' : undefined}
                          onClick={() => setRemoving(g)}
                        >
                          Delete
                        </button>
                      </span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>

      <UploadGraphModal open={uploading} onClose={() => setUploading(false)} onUploaded={refresh} />
      <RenameModal
        open={Boolean(renaming)}
        title="RENAME GRAPH"
        current={renaming?.name}
        taken={(graphs ?? []).map((g) => g.name)}
        onClose={() => setRenaming(null)}
        onSave={async (name) => {
          const { id, updatedAt: _u, ...rest } = renaming
          await api(`/api/c2/graphs/${id}`, { method: 'PUT', json: { ...rest, name } })
          refresh()
        }}
      />
      <ConfirmModal
        open={Boolean(activating)}
        title="ACTIVATE GRAPH"
        busy={busy}
        confirmLabel="Activate"
        body={`Make ${activating?.name} the active graph? Robots get its maps at their next handshake; robots already connected show maps out of date until their stack restarts.`}
        onCancel={() => setActivating(null)}
        onConfirm={() => run(async () => { await api('/api/c2/active-graph', { method: 'PUT', json: { graph_id: activating.id } }); setActivating(null) })}
      />
      <ConfirmModal
        open={Boolean(removing)}
        title="DELETE GRAPH"
        danger
        busy={busy}
        confirmLabel="Delete"
        body={`Delete ${removing?.name}? Its points and links are gone; its maps stay in Map Manager. Download its zip first to keep a copy.${tied.length ? ` Used by ${workflowList(tied)}: they stay, but need another graph.` : ''}`}
        onCancel={() => setRemoving(null)}
        onConfirm={() => run(async () => { await api(`/api/c2/graphs/${removing.id}`, { method: 'DELETE' }); setRemoving(null) })}
      />
    </div>
  )
}
