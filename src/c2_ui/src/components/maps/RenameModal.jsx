import { useEffect, useState } from 'react'
import { Modal } from '../ui/Modal'

const NAME_RE = /^[A-Za-z0-9_]{1,128}$/

// A new name ([A-Za-z0-9_]); onSave(name) resolves or throws with the reason.
export function RenameModal({ open, title, current, taken = [], onSave, onClose }) {
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open) { setName(current ?? ''); setError(''); setBusy(false) } }, [open, current])

  const clash = name !== current && taken.includes(name)
  const ok = NAME_RE.test(name) && name !== current && !clash
  const save = async () => {
    setBusy(true); setError('')
    try { await onSave(name); onClose() } catch (err) { setError(err.message) } finally { setBusy(false) }
  }
  return (
    <Modal
      open={open}
      title={title}
      onClose={onClose}
      footer={(
        <>
          <button className="btn-icon" style={{ padding: '6px 14px' }} onClick={onClose}>Cancel</button>
          <button className="btn-icon" style={{ padding: '6px 14px' }} disabled={!ok || busy} onClick={save}>Rename</button>
        </>
      )}
    >
      <input
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value.replace(/[^A-Za-z0-9_]/g, ''))}
        onKeyDown={(e) => { if (e.key === 'Enter' && ok) save() }}
        className="val-mono"
        style={{ padding: '6px 8px', background: 'var(--panel-bg-alt)', color: 'var(--text-h)', border: '1px solid var(--border)', borderRadius: 4 }}
      />
      {clash && <div style={{ color: '#FBBF24' }}>That name is already used.</div>}
      {error && <div style={{ color: '#F87171' }}>{error}</div>}
    </Modal>
  )
}
