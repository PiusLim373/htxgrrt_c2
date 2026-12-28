import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { navBadge } from '../../lib/c2Status'
import { WarnSignIcon } from '../ui/Icons'

// Small pieces shared by the Dashboard's panel and its pin popover.

// busy: wait for it (always with a spinner). idle: a robot free to be sent.
export const TONE = {
  ok: '#4ADE80', warn: '#FBBF24', busy: '#A78BFA', bad: '#F87171', idle: '#60A5FA',
  station: '#F472B6', charging: '#2DD4BF',
}
// The same tones for text and lines, which follow the theme.
export const TEXT_TONE = {
  ok: 'var(--success)', warn: 'var(--warning)', busy: 'var(--busy)', bad: 'var(--danger)',
  station: 'var(--station)', charging: 'var(--charging)',
}
const INK = '#120A1C'
export const RUN_TONE = {
  sending: 'busy', executing: 'busy', waiting: 'warn', recovering: 'busy', photos: 'busy',
  completed: 'ok', cancelled: 'warn', errored: 'bad', rejected: 'bad',
}

export function Spinner({ size = 10 }) {
  return (
    <span
      className="animate-spin"
      style={{
        display: 'inline-block', width: size, height: size, marginRight: 6, verticalAlign: '-1px', flexShrink: 0,
        border: '2px solid currentColor', borderTopColor: 'transparent', borderRadius: '50%',
      }}
    />
  )
}

export const Note = ({ children, color }) => (
  <div style={{ fontSize: 11, lineHeight: 1.5, color: color ?? 'var(--text-dim)' }}>{children}</div>
)

// Hover text, drawn in a portal so the panel's scroll box does not clip it.
export function Hint({ text, children, style }) {
  const ref = useRef(null)
  const [at, setAt] = useState(null)
  const show = () => {
    const r = ref.current?.getBoundingClientRect()
    if (r) setAt({ x: r.left + r.width / 2, top: r.top, bottom: r.bottom })
  }
  const below = at && at.bottom + 60 < window.innerHeight
  return (
    <span
      ref={ref}
      onPointerEnter={show}
      onPointerLeave={() => setAt(null)}
      onPointerDown={() => setAt(null)}
      style={{ display: 'inline-flex', ...style }}
    >
      {children}
      {text && at && createPortal(
        <div
          role="tooltip"
          style={{
            position: 'fixed', zIndex: 1000, pointerEvents: 'none', maxWidth: 260,
            left: Math.min(Math.max(8, at.x - 130), window.innerWidth - 268),
            ...(below ? { top: at.bottom + 6 } : { bottom: window.innerHeight - at.top + 6 }),
            padding: '5px 8px', borderRadius: 4, fontSize: 11, lineHeight: 1.45,
            background: 'var(--panel-bg)', color: 'var(--text-h)', border: '1px solid var(--border)',
            boxShadow: '0 6px 18px rgba(0,0,0,0.45)',
          }}
        >
          {text}
        </div>,
        document.body,
      )}
    </span>
  )
}

// The warning sign on a robot that needs someone; the reasons on hover. Nothing without any.
export function RobotWarn({ warnings, size = 16 }) {
  if (!warnings?.length) return null
  return (
    <Hint text={warnings.map((w) => <span key={w} style={{ display: 'block' }}>{w}</span>)}>
      <span className="c2-attention" role="img" aria-label={`Warning: ${warnings.join('; ')}`} style={{ display: 'inline-flex', color: TEXT_TONE.warn }}><WarnSignIcon size={size} /></span>
    </Hint>
  )
}

// A square icon button with hover text. active: toggled on.
export function IconBtn({ hint, onClick, disabled, active, tone, size = 26, children, label }) {
  return (
    <Hint text={hint}>
      <button
        className="btn-icon"
        aria-label={label ?? (typeof hint === 'string' ? hint : undefined)}
        aria-pressed={active}
        disabled={disabled}
        onClick={(e) => { e.stopPropagation(); onClick?.(e) }}
        style={{
          width: size, height: size, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          ...(tone && { borderColor: tone, color: tone }),
          ...(active && {
            borderColor: 'var(--accent-bright)', color: 'var(--text-h)',
            background: 'color-mix(in srgb, var(--accent-bright) 24%, transparent)',
          }),
        }}
      >
        {children}
      </button>
    </Hint>
  )
}

// A solid button. compact: the icon alone, its label on hover.
// outline: a coloured border and text on no fill. flash: draws the eye (see .c2-attention).
export function FillBtn({ color, ink = INK, hint, label, disabled, onClick, compact, outline, flash, style, children }) {
  return (
    <Hint text={compact && !hint ? label : hint} style={compact ? undefined : { flex: 1, ...style }}>
      <button
        className={flash && !disabled ? 'c2-fill c2-attention' : 'c2-fill'}
        aria-label={label}
        disabled={disabled}
        onClick={(e) => { e.stopPropagation(); onClick?.(e) }}
        style={{
          ...(outline ? { background: 'transparent', color, boxShadow: `inset 0 0 0 1.5px ${color}` } : { background: color, color: ink }),
          ...(compact ? { width: 30, height: 30 } : { flex: 1, height: 34, padding: '0 10px' }),
        }}
      >
        {children}{!compact && label}
      </button>
    </Hint>
  )
}

// The robot's navigation state: a solid pill, so it reads at a glance.
export function NavBadge({ live, navState }) {
  const { text, tone, spin } = navBadge(live, navState)
  const color = tone ? INK : 'var(--text-dim)'
  return (
    <span
      className="val-mono"
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 7, padding: '6px 12px 6px 10px', flexShrink: 0,
        borderRadius: 999, fontSize: 10.5, fontWeight: 700, letterSpacing: '0.04em', whiteSpace: 'nowrap',
        color, background: tone ? TONE[tone] : 'transparent', border: `1px solid ${tone ? 'transparent' : 'var(--border)'}`,
      }}
    >
      {spin ? (
        <span
          className="animate-spin"
          style={{ width: 10, height: 10, boxSizing: 'border-box', borderRadius: '50%', border: `2px solid ${color}`, borderTopColor: 'transparent' }}
        />
      ) : (
        <span className={navState === 'navigating' && live ? 'animate-pulse' : undefined} style={{ width: 7, height: 7, borderRadius: '50%', background: color }} />
      )}
      {text}
    </span>
  )
}

const LABEL = { fontSize: 10, letterSpacing: '0.08em', color: 'var(--text-dim)', whiteSpace: 'nowrap' }

export function Reading({ label, value, unit, clip }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
      <span style={LABEL}>{label}</span>
      <span className={clip ? 'val-mono c2-ellipsis' : 'val-mono'} title={clip ? value : undefined} style={{ fontSize: 14, whiteSpace: 'nowrap', color: 'var(--text-h)' }}>
        {value ?? '—'}
        {value != null && unit && <span style={{ fontSize: 10, color: 'var(--text-dim)', marginLeft: 3 }}>{unit}</span>}
      </span>
    </div>
  )
}

export function DetailRow({ label, value, tone }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, padding: '1px 0' }}>
      <span style={LABEL}>{label}</span>
      <span
        className="val-mono"
        style={{
          fontSize: 11, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
          color: value && tone ? tone : 'var(--text-h)',
        }}
      >
        {value || '—'}
      </span>
    </div>
  )
}
