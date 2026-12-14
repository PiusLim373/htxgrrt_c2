import { useEffect, useState } from 'react'
import { Modal } from '../ui/Modal'
import { api } from '../../lib/api'

const STATE = {
  new: { text: 'new', color: '#4ADE80' },
  same: { text: 'unchanged', color: 'var(--text-dim)' },
  differs: { text: 'overwritten', color: '#FBBF24' },
}

// A graph zip from Download: checked first (dry run), then written on Confirm.
export function UploadGraphModal({ open, onClose, onUploaded }) {
  const [file, setFile] = useState(null)
  const [plan, setPlan] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => { if (open) { setFile(null); setPlan(null); setError(''); setBusy(false) } }, [open])

  const send = async (dryRun) => {
    const form = new FormData()
    form.append('file', file)
    setBusy(true); setError('')
    try {
      const res = await api(`/api/c2/graphs/package${dryRun ? '?dry_run=1' : ''}`, { method: 'POST', form })
      if (dryRun) setPlan(res)
      else { onUploaded?.(res); onClose() }
    } catch (err) {
      setError(err.message)
      setPlan(null)
    } finally {
      setBusy(false)
    }
  }

  const overwritten = plan?.maps.filter((m) => m.state === 'differs') ?? []
  return (
    <Modal
      open={open}
      title="UPLOAD GRAPH"
      width={560}
      onClose={onClose}
      footer={(
        <>
          <button className="btn-icon" style={{ padding: '6px 14px' }} onClick={onClose}>Cancel</button>
          {plan
            ? <button className="btn-icon" style={{ padding: '6px 14px', borderColor: 'var(--accent-bright)', color: 'var(--text-h)' }} disabled={busy} onClick={() => send(false)}>Confirm upload</button>
            : <button className="btn-icon" style={{ padding: '6px 14px' }} disabled={!file || busy} onClick={() => send(true)}>Check zip</button>}
        </>
      )}
    >
      <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span style={{ color: 'var(--text-dim)' }}>Graph zip (as downloaded from a C2)</span>
        <input type="file" accept=".zip,application/zip" style={{ fontSize: 12, color: 'var(--text-h)' }} onChange={(e) => { setFile(e.target.files?.[0] ?? null); setPlan(null) }} />
      </label>
      {plan && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ color: 'var(--text-h)' }}>
            Graph <span className="val-mono">{plan.graph.name}</span>
            {plan.graph.exists ? <span style={{ color: '#FBBF24' }}> replaces the graph with the same id</span> : ' is new'}
          </div>
          {plan.maps.map((m) => (
            <div key={m.map_id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '4px 0', borderBottom: '1px solid var(--border)' }}>
              <span className="val-mono">{m.name || '—'} <span style={{ color: 'var(--text-dim)' }}>{m.map_id.slice(0, 8)}</span></span>
              <span style={{ color: STATE[m.state].color }}>
                {STATE[m.state].text}{m.state === 'differs' && m.used_by.length ? ` · also in ${m.used_by.join(', ')}` : ''}
              </span>
            </div>
          ))}
          {overwritten.length > 0 && (
            <div style={{ color: '#FBBF24', lineHeight: 1.5 }}>
              Overwritten maps change for every graph that uses them, and robots holding the old
              files show maps out of date until they sync again.
            </div>
          )}
        </div>
      )}
      {error && <div style={{ color: '#F87171' }}>{error}</div>}
    </Modal>
  )
}
