import { useEffect, useState } from 'react'
import { AddRobotModal } from './AddRobotModal'
import { ConfirmModal } from '../ui/Modal'
import { NavBadge, TEXT_TONE } from '../dashboard/ui'
import { Btn, Card, Page, Pill } from '../ui/Page'
import { BatteryIcon, ExternalIcon, PlusIcon, TrashIcon, WarnIcon } from '../ui/Icons'
import { battery } from '../../lib/c2Status'
import { acceptIp, deleteRobot, listPending } from '../../services/fleetApi'

const PENDING_POLL_MS = 2000

const when = (sec) => (sec ? new Date(sec * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—')

function ago(sec) {
  if (sec == null) return 'never'
  if (sec < 60) return `${Math.round(sec)} s ago`
  if (sec < 3600) return `${Math.round(sec / 60)} min ago`
  if (sec < 86400) return `${Math.round(sec / 3600)} h ago`
  return `${Math.round(sec / 86400)} d ago`
}

function Field({ label, children }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
      <span style={{ fontSize: 10.5, letterSpacing: '0.06em', color: 'var(--text-dim)', textTransform: 'uppercase' }}>{label}</span>
      <span style={{ fontSize: 12.5, color: 'var(--text-h)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {children}
      </span>
    </div>
  )
}

function MapsPill({ ok }) {
  if (ok == null) return <Pill>Unknown</Pill>
  return ok ? <Pill tone="ok">Up to date</Pill> : <Pill tone="warn" icon={WarnIcon}>Out of date</Pill>
}

function RobotCard({ r, onDelete }) {
  const info = r.robot_info ?? {}
  const kind = [info.make, info.model].filter(Boolean).join(' ')
  const batt = battery(r.online, r.status?.battery_percentage, r.status?.navigation_state)
  return (
    <article className="panel" style={{ borderRadius: 8, padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
          <span className="val-mono" style={{ fontSize: 15, fontWeight: 600 }}>{r.robot_id}</span>
          <span style={{ fontSize: 11.5, color: 'var(--text-dim)' }}>
            {[kind, info.type].filter(Boolean).join(' · ') || 'Unknown robot'}
          </span>
        </div>
        <NavBadge live={r.online} navState={r.status?.navigation_state} />
        {batt && (
          <span
            className={batt.tone === 'bad' ? 'val-mono c2-attention' : 'val-mono'}
            title="Battery"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, color: batt.tone ? TEXT_TONE[batt.tone] : 'var(--text-h)' }}
          >
            <BatteryIcon size={18} level={batt.level} charging={batt.charging} />{batt.text}
          </span>
        )}
        <span style={{ flex: 1 }} />
        {r.ui_url && (
          <Btn small icon={ExternalIcon} onClick={() => window.open(r.ui_url, '_blank', 'noopener,noreferrer')}>Robot UI</Btn>
        )}
        <Btn small danger icon={TrashIcon} onClick={onDelete} aria-label={`Delete ${r.robot_id}`}>Delete</Btn>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: '12px 18px' }}>
        <Field label="IP address"><span className="val-mono" style={{ fontSize: 12.5 }}>{r.ip || '—'}</span></Field>
        <Field label="Ports">
          <span className="val-mono" style={{ fontSize: 12.5 }}>UI {r.ui_port ?? '—'} · rosbridge {r.rosbridge_port ?? '—'}</span>
        </Field>
        <Field label="Maps"><MapsPill ok={r.maps_ok} /></Field>
        <Field label="Graph">{r.graph_name || '—'}</Field>
        <Field label="Cameras">{r.cameras?.length ? r.cameras.join(', ') : 'None'}</Field>
        <Field label="Last status">{r.online ? 'Live' : ago(r.status_age)}</Field>
        {r.run?.state === 'waiting' && (
          <Field label="Route">
            <span style={{ fontSize: 12.5, color: 'var(--warning)' }}>{r.run.message}</span>
          </Field>
        )}
        <Field label="Last handshake">{when(r.handshake_at)}</Field>
        <Field label="Added">{when(r.added_at)}</Field>
      </div>
    </article>
  )
}

export function FleetPage({ robots }) {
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
  const online = robots.filter((r) => r.online).length

  return (
    <Page
      title="Fleet"
      subtitle={robots.length ? `${robots.length} robot${robots.length === 1 ? '' : 's'} · ${online} online` : 'No robots yet'}
      actions={<Btn primary data-guide="fleet.add" icon={PlusIcon} onClick={() => setAdding(true)}>Add robot</Btn>}
    >
      {moved.map((p) => (
        <div
          key={p.ip}
          style={{
            display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', borderRadius: 8, fontSize: 12.5,
            color: 'var(--warning)', border: '1px solid color-mix(in srgb, var(--warning) 50%, transparent)',
            background: 'color-mix(in srgb, var(--warning) 10%, transparent)',
          }}
        >
          <WarnIcon size={16} />
          <span style={{ flex: 1, color: 'var(--text-h)' }}>
            <b>{p.robot_id}</b> is calling from a new IP address, <span className="val-mono" style={{ fontSize: 12.5 }}>{p.ip}</span>. C2 refuses it until you accept.
          </span>
          <Btn primary small disabled={busy} onClick={() => run(() => acceptIp(p.robot_id))}>Accept new IP</Btn>
        </div>
      ))}
      {error && <div style={{ fontSize: 12, color: 'var(--danger)' }}>{error}</div>}

      {robots.length === 0 ? (
        <Card>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '18px 4px', fontSize: 12.5, color: 'var(--text)', lineHeight: 1.6 }}>
            <span style={{ fontSize: 14, color: 'var(--text-h)', fontWeight: 600 }}>Add your first robot</span>
            <span>1. On the robot, set C2_IP to this C2's address.</span>
            <span>2. Start the robot's stack. While it starts up it calls C2.</span>
            <span>3. Press Add robot and type the robot's IP address.</span>
          </div>
        </Card>
      ) : (
        robots.map((r) => <RobotCard key={r.robot_id} r={r} onDelete={() => setRemoving(r.robot_id)} />)
      )}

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
    </Page>
  )
}
