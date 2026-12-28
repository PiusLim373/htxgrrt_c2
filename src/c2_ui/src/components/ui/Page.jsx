// Pieces shared by the full pages (Fleet, Logs, Settings, Missions): a titled scroll column,
// cards, buttons with an icon, a segmented choice and a tone pill.
import { TEXT_TONE } from '../dashboard/ui'

export function Page({ title, subtitle, actions, width = 1080, children, fill = false, guide }) {
  return (
    <div data-guide={guide} style={{ flex: 1, minWidth: 0, minHeight: 0, overflowY: fill ? 'hidden' : 'auto', display: 'flex', justifyContent: 'center' }}>
      <div
        style={{
          width: '100%', maxWidth: width, padding: '14px 18px 24px', display: 'flex', flexDirection: 'column', gap: 14,
          ...(fill && { minHeight: 0 }),
        }}
      >
        <header style={{ display: 'flex', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, flex: 1, minWidth: 220 }}>
            <h1 style={{ margin: 0, fontSize: 18, fontWeight: 600, color: 'var(--text-h)', letterSpacing: '0.01em' }}>{title}</h1>
            {subtitle && <span style={{ fontSize: 12, color: 'var(--text-dim)' }}>{subtitle}</span>}
          </div>
          {actions && <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>{actions}</div>}
        </header>
        {children}
      </div>
    </div>
  )
}

export function Card({ title, hint, actions, children, pad = 14, style }) {
  return (
    <section className="panel" style={{ borderRadius: 8, display: 'flex', flexDirection: 'column', ...style }}>
      {(title || actions) && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '11px 14px', borderBottom: '1px solid var(--border)' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: 1, minWidth: 0 }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-h)' }}>{title}</span>
            {hint && <span style={{ fontSize: 11.5, color: 'var(--text-dim)', lineHeight: 1.4 }}>{hint}</span>}
          </div>
          {actions}
        </div>
      )}
      <div style={{ padding: pad, display: 'flex', flexDirection: 'column', gap: 10, minHeight: 0, flex: 1 }}>{children}</div>
    </section>
  )
}

// A bordered button with an icon. primary: the action the card is for; solid: the one thing to
// do here. danger: red.
export function Btn({ icon: Icon, children, primary, solid, danger, small, style, ...rest }) {
  const color = danger ? 'var(--danger)' : undefined
  return (
    <button
      className="btn-icon"
      {...rest}
      style={{
        gap: 6, fontFamily: 'var(--font-sans)', fontSize: small ? 11 : 12, padding: small ? '3px 9px' : '6px 12px',
        borderRadius: 6, whiteSpace: 'nowrap',
        ...(primary && {
          borderColor: 'var(--accent-bright)', color: 'var(--text-h)',
          background: 'color-mix(in srgb, var(--accent-bright) 22%, transparent)',
        }),
        ...(solid && { borderColor: 'var(--accent-bright)', background: 'var(--accent-bright)', color: '#fff', fontWeight: 600, justifyContent: 'center' }),
        ...(danger && { color, borderColor: `color-mix(in srgb, ${color} 55%, transparent)` }),
        ...style,
      }}
    >
      {Icon && <Icon size={small ? 12 : 14} />}
      {children}
    </button>
  )
}

// One choice of a few, as joined buttons. options: [{ id, label, icon }]
export function Segmented({ value, options, onChange, label }) {
  return (
    <div role="radiogroup" aria-label={label} style={{ display: 'inline-flex', border: '1px solid var(--border)', borderRadius: 6, overflow: 'hidden' }}>
      {options.map((o, i) => {
        const on = o.id === value
        const Icon = o.icon
        return (
          <button
            key={o.id}
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.id)}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 14px', fontSize: 12, cursor: 'pointer',
              border: 'none', borderLeft: i ? '1px solid var(--border)' : 'none',
              background: on ? 'color-mix(in srgb, var(--accent-bright) 24%, transparent)' : 'transparent',
              color: on ? 'var(--text-h)' : 'var(--text)', fontWeight: on ? 600 : 400,
            }}
          >
            {Icon && <Icon size={14} />}{o.label}
          </button>
        )
      })}
    </div>
  )
}

// A small tinted pill: tone ok | warn | busy | bad, or none (grey).
export function Pill({ tone, children, icon: Icon, title }) {
  const color = tone === 'idle' ? 'var(--info)' : tone ? TEXT_TONE[tone] : 'var(--text-dim)'
  return (
    <span
      title={title}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 5, padding: '2px 8px', borderRadius: 999, flexShrink: 0,
        fontSize: 10.5, fontWeight: 600, letterSpacing: '0.03em', whiteSpace: 'nowrap', color,
        background: `color-mix(in srgb, ${color} 14%, transparent)`,
        border: `1px solid color-mix(in srgb, ${color} 35%, transparent)`,
      }}
    >
      {Icon && <Icon size={11} />}
      {children}
    </span>
  )
}

export const fieldStyle = {
  padding: '6px 9px', fontSize: 12, borderRadius: 6, border: '1px solid var(--border)',
  background: 'var(--panel-bg-alt)', color: 'var(--text-h)', minWidth: 0,
}

// A filter that is on or off
export function Chip({ on, onClick, children, tone }) {
  return (
    <button
      aria-pressed={on}
      onClick={onClick}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 5, padding: '4px 10px', borderRadius: 999, fontSize: 11.5,
        cursor: 'pointer', whiteSpace: 'nowrap',
        border: `1px solid ${on ? (tone ?? 'var(--accent-bright)') : 'var(--border)'}`,
        background: on ? `color-mix(in srgb, ${tone ?? 'var(--accent-bright)'} 18%, transparent)` : 'transparent',
        color: on ? 'var(--text-h)' : 'var(--text-dim)',
      }}
    >
      {children}
    </button>
  )
}

// The name in front of a row of filters
export const Label = ({ children }) => (
  <span style={{ fontSize: 10.5, letterSpacing: '0.06em', color: 'var(--text-dim)', textTransform: 'uppercase', minWidth: 64 }}>{children}</span>
)
