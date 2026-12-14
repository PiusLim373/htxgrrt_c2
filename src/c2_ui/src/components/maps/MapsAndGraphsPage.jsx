import { useEffect, useState } from 'react'
import { GraphEditor } from '../GraphEditor'
import { GraphManager } from './GraphManager'
import { MapManager } from './MapManager'

const TABS = [
  { id: 'maps', label: 'Map Manager' },
  { id: 'graphs', label: 'Graph Manager' },
]

// tab / onTab live in App, so the Dashboard can open Graph Manager.
// homeTick: bumped when the rail's Maps and Graphs button is clicked on this page: back to the managers.
export function MapsAndGraphsPage({ tab, onTab, homeTick = 0 }) {
  // null: the managers; { graphId }: the Graph Editor (graphId null = a new graph)
  const [editing, setEditing] = useState(null)
  // The Map Editor is open: it takes the page, as the Path Editor does
  const [mapEditing, setMapEditing] = useState(false)
  useEffect(() => { setEditing(null) }, [homeTick])

  if (editing) {
    return <GraphEditor key={editing.graphId ?? 'new'} graphId={editing.graphId} onClose={() => setEditing(null)} />
  }
  return (
    <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: mapEditing ? 'none' : 'flex', gap: 6 }}>
        {TABS.map((t) => (
          <button
            key={t.id}
            className="btn-icon"
            onClick={() => onTab(t.id)}
            style={{ fontSize: 12, padding: '5px 14px', ...(tab === t.id && { borderColor: 'var(--accent-bright)', color: 'var(--text-h)' }) }}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'maps' && <MapManager key={homeTick} onEditing={setMapEditing} />}
      {tab === 'graphs' && <GraphManager onEdit={(graphId) => setEditing({ graphId })} onNew={() => setEditing({ graphId: null })} />}
    </div>
  )
}
