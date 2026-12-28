import { useEffect, useState } from 'react'
import { GraphEditor } from '../GraphEditor'
import { HubCards } from '../ui/HubCards'
import { LinksIcon, MapsIcon } from '../ui/Icons'
import { GraphManager } from './GraphManager'
import { MapManager } from './MapManager'

const TABS = [
  { id: 'graphs', label: 'Graph Manager', icon: LinksIcon, text: 'Place waypoints and links on your maps, and choose the graph that C2 runs.' },
  { id: 'maps', label: 'Map Manager', icon: MapsIcon, text: 'Import maps, clean them up, and keep them in order.' },
]

// Two large choices, then the chosen manager with a tab row.
// tab (null: the choices) / onTab live in App, so the Dashboard can open Graph Manager.
// homeTick: bumped when the rail's Maps and Graphs button is clicked on this page: back to the choices.
export function MapsAndGraphsPage({ tab, onTab, homeTick = 0 }) {
  // null: the managers; { graphId }: the Graph Editor (graphId null = a new graph)
  const [editing, setEditing] = useState(null)
  // The Map Editor is open: it takes the page, as the Path Editor does
  const [mapEditing, setMapEditing] = useState(false)
  useEffect(() => { setEditing(null) }, [homeTick])

  if (editing) {
    return <GraphEditor key={editing.graphId ?? 'new'} graphId={editing.graphId} onClose={() => setEditing(null)} />
  }
  if (!tab) return <HubCards sections={TABS} onPick={onTab} />
  return (
    <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: mapEditing ? 'none' : 'flex', gap: 6 }}>
        {TABS.map((t) => (
          <button
            key={t.id}
            data-guide={`go.${t.id}`}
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
