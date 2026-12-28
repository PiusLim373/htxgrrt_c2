// A centred dialog over a dimmed page; Escape or the backdrop closes it. guide: its data-guide name.
import { useEffect } from 'react'

export function Modal({ open, title, onClose, width = 460, guide, children, footer }) {
  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => { if (e.key === 'Escape') onClose?.() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])
  if (!open) return null
  return (
    <div
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.() }}
      style={{ position: 'fixed', inset: 0, zIndex: 200, background: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
    >
      <div className="panel" style={{ width, maxWidth: '94vw', maxHeight: '88vh', display: 'flex', flexDirection: 'column' }}>
        <div className="panel-header">
          <span>{title}</span>
          <button className="btn-icon" style={{ fontSize: 11, padding: '0 8px' }} onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div data-guide={guide} style={{ padding: 14, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12 }}>
          {children}
        </div>
        {footer && <div style={{ padding: '0 14px 14px', display: 'flex', gap: 8, justifyContent: 'flex-end' }}>{footer}</div>}
      </div>
    </div>
  )
}

// Yes / no on top of Modal.
export function ConfirmModal({ open, title, body, confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = false, busy = false, onConfirm, onCancel }) {
  return (
    <Modal
      open={open}
      title={title}
      onClose={onCancel}
      footer={(
        <>
          <button className="btn-icon" style={{ padding: '6px 14px' }} onClick={onCancel} disabled={busy}>{cancelLabel}</button>
          <button
            className="btn-icon"
            style={{ padding: '6px 14px', ...(danger ? { borderColor: '#DC2626', color: '#F87171' } : { borderColor: 'var(--accent-bright)', color: 'var(--text-h)' }) }}
            onClick={onConfirm}
            disabled={busy}
          >
            {confirmLabel}
          </button>
        </>
      )}
    >
      <div style={{ lineHeight: 1.5, color: 'var(--text-h)' }}>{body}</div>
    </Modal>
  )
}
