import { useEffect, useState } from 'react'
import { AddRobotModal } from './AddRobotModal'
import { ConfirmModal } from '../ui/Modal'
import { acceptIp, deleteRobot, listPending } from '../../services/fleetApi'

const PENDING_POLL_MS = 2000
const cell = { padding: '7px 10px', borderBottom: '1px solid var(--border)', textAlign: 'left', whiteSpace: 'nowrap' }
const head = { ...cell, color: 'var(--text-dim)', fontWeight: 500, fontSize: 11, letterSpacing: '0.06em' }

const mapsText = (r) => (r.maps_ok == null ? '—' : r.maps_ok ? 'up to date' : 'out of date')

function Section({ title, children, actions }) {
  return (
    <section className="panel" style={{ display: 'flex', flexDirection: 'column' }}>
      <div className="panel-header">
        <span>{title}</span>
        <span style={{ display: 'flex', gap: 6 }}>{actions}</span>
      </div>
      <div style={{ padding: 12 }}>{children}</div>
    </section>
  )
}

export function SettingsPage({ robots, theme, onTheme }) {
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [moved, setMoved] = useState([])

  // Registered robots calling from a new IP wait for Accept here.
  useEffect(() => {
    let stop = false
    const poll = () => listPending()
      .then((list) => { if (!stop) setMoved(list.filter((p) => p.kind === 'ip_changed')) })
      .catch(() => {})
    poll()
    const t = setInterval(poll, PENDING_POLL_MS)
    return () => { stop = true; clearInterval(t) }
  }, [])

  const run = async (fn) => {
    setBusy(true); setError('')
    try { await fn() } catch (err) { setError(err.message) } finally { setBusy(false) }
  }

  return (
    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
      <Section title="APPEARANCE">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 12 }}>
          <span style={{ color: 'var(--text-dim)' }}>Theme</span>
          {['dark', 'light'].map((t) => (
            <button
              key={t}
              className="btn-icon"
              aria-pressed={theme === t}
              onClick={() => onTheme(t)}
              style={{ padding: '5px 14px', ...(theme === t && { borderColor: 'var(--accent-bright)', color: 'var(--text-h)' }) }}
            >
              {t === 'dark' ? 'Dark' : 'Light'}
            </button>
          ))}
        </div>
      </Section>

      <Section
        title={`ROBOTS · ${robots.length}`}
        actions={<button className="btn-icon" style={{ fontSize: 11, padding: '2px 10px' }} onClick={() => setAdding(true)}>+ Add robot</button>}
      >
        {moved.map((p) => (
          <div key={p.ip} style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8, padding: '7px 10px', border: '1px solid #FBBF24', borderRadius: 4, fontSize: 12 }}>
            <span style={{ flex: 1, color: '#FBBF24' }}>{p.robot_id} is calling from a new IP {p.ip} ({p.reason})</span>
            <button className="btn-icon" style={{ padding: '3px 12px' }} disabled={busy} onClick={() => run(() => acceptIp(p.robot_id))}>Accept</button>
          </div>
        ))}
        {robots.length === 0 ? (
          <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>
            No robots yet. Set C2_IP on the robot, start it, then Add robot with its IP.
          </div>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead>
              <tr>
                {['ROBOT', 'TYPE', 'MAKE', 'MODEL', 'IP', 'PORTS (UI / ROSBRIDGE)', 'STATUS', 'MAPS', 'GRAPH', ''].map((h) => <th key={h} style={head}>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {robots.map((r) => (
                <tr key={r.robot_id}>
                  <td style={{ ...cell, color: 'var(--text-h)' }} className="val-mono">{r.robot_id}</td>
                  <td style={cell}>{r.robot_info?.type || '—'}</td>
                  <td style={cell}>{r.robot_info?.make || '—'}</td>
                  <td style={cell}>{r.robot_info?.model || '—'}</td>
                  <td style={cell} className="val-mono">{r.ip}</td>
                  <td style={cell} className="val-mono">{r.ui_port} / {r.rosbridge_port}</td>
                  <td style={{ ...cell, color: r.online ? '#4ADE80' : 'var(--text-dim)' }}>
                    {r.online ? `online · ${r.status?.navigation_state || '?'}` : 'offline'}
                  </td>
                  <td style={{ ...cell, color: r.maps_ok === false ? '#FBBF24' : undefined }}>{mapsText(r)}</td>
                  <td style={cell}>{r.graph_name || '—'}</td>
                  <td style={{ ...cell, textAlign: 'right' }}>
                    <button className="btn-icon" style={{ fontSize: 11, padding: '2px 10px' }} onClick={() => setRemoving(r.robot_id)}>Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {error && <div style={{ marginTop: 8, fontSize: 12, color: '#F87171' }}>{error}</div>}
      </Section>

      <AddRobotModal open={adding} onClose={() => setAdding(false)} />
      <ConfirmModal
        open={Boolean(removing)}
        title="DELETE ROBOT"
        danger
        busy={busy}
        confirmLabel="Delete"
        body={`Remove ${removing} from C2? C2 stops using its status at once, and its next handshake is refused until it is added again.`}
        onCancel={() => setRemoving(null)}
        onConfirm={() => run(async () => { await deleteRobot(removing); setRemoving(null) })}
      />
    </div>
  )
}
