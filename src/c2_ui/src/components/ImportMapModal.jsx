import { useEffect, useState } from 'react'
import { newestFirst } from '../lib/dates'

// Import from robot: pick a robot (one that has handshaken, so C2 knows its map API), then one
// of its maps. C2 copies it into its own store under a new map_id.
async function getJson(url, init) {
  const res = await fetch(url, init)
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error || body.detail || `HTTP ${res.status}`)
  return body
}

const row = {
  display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
  padding: '7px 9px', borderRadius: 4, border: '1px solid var(--border)',
}

export function ImportMapModal({ open, onClose, onImported }) {
  const [robots, setRobots] = useState(null)
  const [robotId, setRobotId] = useState(null)
  const [maps, setMaps] = useState(null)
  const [busy, setBusy] = useState(null)
  const [error, setError] = useState('')
  const [done, setDone] = useState([])

  useEffect(() => {
    if (!open) return
    setRobots(null); setRobotId(null); setMaps(null); setError(''); setDone([])
    getJson('/api/fleet/robots')
      .then((list) => {
        const ready = list.filter((r) => r.ui_url)
        setRobots(ready)
        if (ready.length === 1) setRobotId(ready[0].robot_id)
      })
      .catch((err) => setError(`Could not read the robot list: ${err.message}`))
  }, [open])

  useEffect(() => {
    if (!open || !robotId) return
    setMaps(null); setError('')
    getJson(`/api/robots/${encodeURIComponent(robotId)}/maps`)
      .then((list) => setMaps(newestFirst(list)))
      .catch((err) => { setMaps([]); setError(`Could not read ${robotId}'s maps: ${err.message}`) })
  }, [open, robotId])

  if (!open) return null

  const importOne = async (m) => {
    setBusy(m.map_id); setError('')
    try {
      const body = await getJson('/api/maps2d/import', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ robot_id: robotId, map_id: m.map_id }),
      })
      setDone((d) => [...d, m.map_id])
      onImported?.(body)
    } catch (err) {
      setError(`Import of ${m.name} failed: ${err.message}`)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div
      onClick={onClose}
      style={{ position: 'fixed', inset: 0, zIndex: 200, background: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
    >
      <div
        className="panel"
        onClick={(e) => e.stopPropagation()}
        style={{ width: 'min(560px, 92vw)', maxHeight: '80vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
      >
        <div className="panel-header">
          <span>IMPORT FROM ROBOT</span>
          <button className="btn-icon" style={{ fontSize: 11, padding: '0 8px' }} onClick={onClose}>✕</button>
        </div>
        <div data-guide="import.form" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8, overflowY: 'auto' }}>
          <div style={{ fontSize: 12, color: 'var(--text-dim)', lineHeight: 1.5 }}>
            The map is copied into C2 with a new id. Importing the same map again makes another copy.
          </div>

          {robots === null && !error && <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>Reading robots…</div>}
          {robots?.length === 0 && (
            <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>
              No robot has connected to C2 yet. Start one with its C2 handshake on (C2_BYPASS=0).
            </div>
          )}
          {robots?.length > 0 && (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {robots.map((r) => (
                <button
                  key={r.robot_id}
                  className="btn-icon val-mono"
                  style={{
                    fontSize: 11, padding: '5px 10px',
                    ...(r.robot_id === robotId && { borderColor: 'var(--accent-bright)', color: 'var(--text-h)' }),
                  }}
                  onClick={() => setRobotId(r.robot_id)}
                >
                  {r.robot_id}{r.online ? '' : ' (offline)'}
                </button>
              ))}
            </div>
          )}

          {robotId && maps === null && <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>Reading {robotId}'s maps…</div>}
          {robotId && maps?.length === 0 && !error && <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>{robotId} has no maps.</div>}
          {maps?.map((m) => (
            <div key={m.map_id} style={row}>
              <div style={{ minWidth: 0 }}>
                <div className="val-mono" style={{ fontSize: 12, color: 'var(--text-h)', wordBreak: 'break-all' }}>{m.name || '(no name)'}</div>
                <div className="val-mono" style={{ fontSize: 10, color: 'var(--text-dim)' }}>
                  {m.map_id.slice(0, 8)}{m.width ? ` · ${m.width}×${m.height} px` : ''}{m.created_at ? ` · ${m.created_at.slice(0, 10)}` : ''}{m.source === 'c2' ? ' · from C2' : ''}
                </div>
              </div>
              <button
                className="btn-icon"
                style={{ fontSize: 11, padding: '5px 10px', flexShrink: 0 }}
                disabled={busy !== null}
                onClick={() => importOne(m)}
              >
                {busy === m.map_id ? 'Importing…' : done.includes(m.map_id) ? '✓ Import again' : '⇩ Import'}
              </button>
            </div>
          ))}

          {error && <div style={{ fontSize: 12, color: '#F87171' }}>{error}</div>}
        </div>
      </div>
    </div>
  )
}
