import { useEffect, useState } from 'react'
import { Modal } from '../ui/Modal'
import { addRobot, listPending } from '../../services/fleetApi'

const POLL_MS = 1000
const IP_RE = /^[0-9a-fA-F.:]{3,64}$/

const Field = ({ label, value }) => (
  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, padding: '4px 0', borderBottom: '1px solid var(--border)' }}>
    <span style={{ color: 'var(--text-dim)' }}>{label}</span>
    <span className="val-mono" style={{ color: 'var(--text-h)' }}>{value || '—'}</span>
  </div>
)

// Type the robot's IP; while that robot is calling C2 (initializing, C2_IP set to this C2)
// its details fill in from its handshake, and Add registers it.
export function AddRobotModal({ open, onClose, onAdded }) {
  const [ip, setIp] = useState('')
  const [caller, setCaller] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => { if (open) { setIp(''); setCaller(null); setError(''); setBusy(false) } }, [open])

  const ipOk = IP_RE.test(ip.trim())
  useEffect(() => {
    setCaller(null)
    if (!open || !ipOk) return undefined
    let stop = false
    const poll = () => listPending(ip.trim())
      .then((list) => { if (!stop) setCaller(list[0] ?? null) })
      .catch(() => { if (!stop) setCaller(null) })
    poll()
    const t = setInterval(poll, POLL_MS)
    return () => { stop = true; clearInterval(t) }
  }, [open, ip, ipOk])

  const add = async () => {
    setBusy(true); setError('')
    try {
      const robot = await addRobot(ip.trim())
      onAdded?.(robot)
      onClose()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const info = caller?.robot_info ?? {}
  const canAdd = caller?.kind === 'new' && !busy
  return (
    <Modal
      open={open}
      title="ADD ROBOT"
      onClose={onClose}
      footer={(
        <>
          <button className="btn-icon" style={{ padding: '6px 14px' }} onClick={onClose}>Cancel</button>
          <button
            className="btn-icon"
            style={{ padding: '6px 14px', borderColor: canAdd ? 'var(--accent-bright)' : undefined, color: canAdd ? 'var(--text-h)' : undefined }}
            data-guide="fleet.confirm"
            disabled={!canAdd}
            onClick={add}
          >
            Add robot
          </button>
        </>
      )}
    >
      <label data-guide="fleet.ip" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span style={{ color: 'var(--text-dim)' }}>Robot IP address</span>
        <input
          autoFocus
          value={ip}
          onChange={(e) => setIp(e.target.value)}
          placeholder="192.168.1.5"
          className="val-mono"
          style={{ padding: '6px 8px', background: 'var(--panel-bg-alt)', color: 'var(--text-h)', border: '1px solid var(--border)', borderRadius: 4 }}
        />
      </label>
      {ipOk && !caller && (
        <div style={{ color: 'var(--text-dim)', lineHeight: 1.5 }}>
          No robot is calling C2 from {ip.trim()}. Set C2_IP on the robot to this C2; it calls only
          while it is initializing (after its stack starts).
        </div>
      )}
      {caller && (
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <Field label="Robot ID" value={caller.robot_id} />
          <Field label="Type" value={info.type} />
          <Field label="Make" value={info.make} />
          <Field label="Model" value={info.model} />
          <Field label="UI port" value={caller.ui_port} />
          <Field label="Rosbridge port" value={caller.rosbridge_port} />
          {caller.kind !== 'new' && <div style={{ marginTop: 8, color: '#FBBF24' }}>{caller.reason}</div>}
        </div>
      )}
      {error && <div style={{ color: '#F87171' }}>{error}</div>}
    </Modal>
  )
}
