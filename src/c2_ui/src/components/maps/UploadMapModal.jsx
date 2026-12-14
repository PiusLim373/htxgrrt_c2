import { useEffect, useState } from 'react'
import { Modal } from '../ui/Modal'
import { api } from '../../lib/api'

const fileInput = { fontSize: 12, color: 'var(--text-h)' }

// A map from files: the png and its map_server yaml. C2 gives it a new map_id.
export function UploadMapModal({ open, onClose, onUploaded }) {
  const [png, setPng] = useState(null)
  const [yaml, setYaml] = useState(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => { if (open) { setPng(null); setYaml(null); setName(''); setError(''); setBusy(false) } }, [open])

  const upload = async () => {
    const form = new FormData()
    form.append('png', png)
    form.append('yaml', yaml)
    if (name) form.append('name', name)
    setBusy(true); setError('')
    try {
      const saved = await api('/api/maps2d/upload', { method: 'POST', form })
      onUploaded?.(saved)
      onClose()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      title="UPLOAD MAP"
      onClose={onClose}
      footer={(
        <>
          <button className="btn-icon" style={{ padding: '6px 14px' }} onClick={onClose}>Cancel</button>
          <button className="btn-icon" style={{ padding: '6px 14px' }} disabled={!png || !yaml || busy} onClick={upload}>Upload</button>
        </>
      )}
    >
      <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span style={{ color: 'var(--text-dim)' }}>Map image (.png)</span>
        <input type="file" accept=".png,image/png" style={fileInput} onChange={(e) => setPng(e.target.files?.[0] ?? null)} />
      </label>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span style={{ color: 'var(--text-dim)' }}>Map yaml (.yaml, map_server format)</span>
        <input type="file" accept=".yaml,.yml" style={fileInput} onChange={(e) => setYaml(e.target.files?.[0] ?? null)} />
      </label>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span style={{ color: 'var(--text-dim)' }}>Name (optional, else the yaml's)</span>
        <input
          value={name}
          onChange={(e) => setName(e.target.value.replace(/[^A-Za-z0-9_]/g, ''))}
          className="val-mono"
          style={{ padding: '6px 8px', background: 'var(--panel-bg-alt)', color: 'var(--text-h)', border: '1px solid var(--border)', borderRadius: 4 }}
        />
      </label>
      {error && <div style={{ color: '#F87171' }}>{error}</div>}
    </Modal>
  )
}
