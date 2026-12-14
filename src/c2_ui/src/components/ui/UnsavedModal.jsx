import { WarnIcon } from './Icons'

// "Unsaved changes": Save and leave / Discard / Stay. busy: a save is running; error: the last save failed.
// saveBlock: why Save and leave is not offered (then only Stay / Discard).
export function UnsavedModal({ open, name, busy = false, error = '', saveBlock = '', onSave, onDiscard, onStay }) {
  if (!open) return null
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      style={{ background: 'rgba(0,0,0,0.75)', backdropFilter: 'blur(4px)' }}
      role="dialog"
      aria-modal="true"
      onKeyDown={(e) => { if (e.key === 'Escape') onStay() }}
    >
      <div className="rounded-lg p-6 flex flex-col gap-4" style={{ width: 380, background: 'var(--panel-bg)', border: '1px solid var(--accent)' }}>
        <div className="flex items-center gap-2">
          <WarnIcon size={18} style={{ color: 'var(--warning)' }} />
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, letterSpacing: '0.08em', color: 'var(--text-dim)' }}>
            UNSAVED CHANGES
          </span>
        </div>
        <div style={{ fontSize: 13, color: 'var(--text)', lineHeight: 1.5 }}>
          <strong style={{ color: 'var(--text-h)' }}>{name} has changes that are not saved.</strong>
          <br />
          {saveBlock ? 'Stay and save them, or discard them.' : 'Save them before leaving, or discard them.'}
        </div>
        {saveBlock && <div style={{ fontSize: 12, color: 'var(--text-dim)', lineHeight: 1.5 }}>{saveBlock}</div>}
        {error && <div style={{ fontSize: 12, color: 'var(--danger)' }}>{error}</div>}
        <div className="flex gap-3 justify-end mt-1">
          <button className="btn-icon px-4 py-1.5 text-xs" onClick={onStay} autoFocus disabled={busy}>Stay</button>
          <button className="btn-icon px-4 py-1.5 text-xs" onClick={onDiscard} disabled={busy} style={{ color: 'var(--danger)' }}>
            Discard
          </button>
          {!saveBlock && <button
            className="px-4 py-1.5 rounded text-xs font-medium"
            style={{ background: 'var(--accent-bright)', color: '#fff', fontFamily: 'var(--font-mono)', border: 'none', cursor: busy ? 'wait' : 'pointer' }}
            onClick={onSave}
            disabled={busy}
          >
            {busy ? 'Saving…' : 'Save and leave'}
          </button>}
        </div>
      </div>
    </div>
  )
}
