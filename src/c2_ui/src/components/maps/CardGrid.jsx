import { useCallback, useEffect, useRef, useState } from 'react'
import { GridIcon, ListIcon, MoreIcon } from '../ui/Icons'

// The managers' icon view: a grid of cards with a picture, a name and a ⋯ menu of actions.

// Card widths (px) the size slider moves between.
const SIZE_MIN = 150
const SIZE_MAX = 460
const SIZE_DEFAULT = 230
const clampSize = (v) => Math.min(SIZE_MAX, Math.max(SIZE_MIN, Math.round(v)))

// Icons | List and the icon size, remembered per manager under storageKey.
// Returns { view, size, setSize, controls } (controls: the switch, plus the slider in icon view).
export function useViewMode(storageKey) {
  const [view, setView] = useState(() => (localStorage.getItem(storageKey) === 'list' ? 'list' : 'icons'))
  const [size, setSizeRaw] = useState(() => clampSize(Number(localStorage.getItem(`${storageKey}.size`)) || SIZE_DEFAULT))
  const setSize = useCallback((v) => setSizeRaw((s) => clampSize(typeof v === 'function' ? v(s) : v)), [])
  useEffect(() => { try { localStorage.setItem(storageKey, view) } catch {} }, [storageKey, view])
  useEffect(() => { try { localStorage.setItem(`${storageKey}.size`, String(size)) } catch {} }, [storageKey, size])
  const controls = (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
      {view === 'icons' && (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--text-dim)' }} title="Icon size (Ctrl + scroll over the icons)">
          <GridIcon size={10} />
          <input
            type="range" min={SIZE_MIN} max={SIZE_MAX} step={10} value={size}
            onChange={(e) => setSize(Number(e.target.value))}
            aria-label="Icon size"
            className="c2-size-slider"
          />
          <GridIcon size={15} />
        </span>
      )}
      <span style={{ display: 'inline-flex', border: '1px solid var(--border)', borderRadius: 5, overflow: 'hidden' }}>
        {[['icons', GridIcon, 'Icons'], ['list', ListIcon, 'List']].map(([id, Icon, text]) => (
          <button
            key={id}
            onClick={() => setView(id)}
            aria-pressed={view === id}
            title={`${text} view`}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 5, padding: '2px 9px', fontSize: 11, border: 'none', cursor: 'pointer',
              textTransform: 'none', letterSpacing: 0,
              background: view === id ? 'var(--accent-bright)' : 'transparent', color: view === id ? '#fff' : 'var(--text)',
            }}
          >
            <Icon size={12} />{text}
          </button>
        ))}
      </span>
    </span>
  )
  return { view, size, setSize, controls }
}

// size: card width (px). onSize: Ctrl + wheel over the grid zooms it.
export function CardGrid({ size = SIZE_DEFAULT, onSize, children }) {
  const ref = useRef(null)
  useEffect(() => {
    const el = ref.current
    if (!el || !onSize) return undefined
    const onWheel = (e) => {
      if (!e.ctrlKey) return
      e.preventDefault()
      onSize((s) => s * (e.deltaY < 0 ? 1.1 : 1 / 1.1))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [onSize])
  return (
    <div ref={ref} style={{ display: 'grid', gridTemplateColumns: `repeat(auto-fill, minmax(${size}px, 1fr))`, gap: size < 200 ? 8 : 12 }}>
      {children}
    </div>
  )
}

// thumb: the picture; badge: next to the title; menu: [{ label, onClick | href+download, disabled, title, danger }]
export function Card({ thumb, title, badge, subtitle, onOpen, openHint, menu }) {
  return (
    <div
      className="c2-card"
      role="button"
      tabIndex={0}
      title={openHint}
      onClick={onOpen}
      onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onOpen() } }}
    >
      <div className="c2-card-thumb">{thumb}</div>
      <div style={{ padding: '8px 10px 9px', display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
          <span className="val-mono c2-ellipsis" style={{ fontSize: 12, color: 'var(--text-h)', fontWeight: 600 }}>{title}</span>
          {badge}
        </div>
        <div className="c2-ellipsis" style={{ fontSize: 11, color: 'var(--text-dim)' }}>{subtitle}</div>
      </div>
      {menu?.length > 0 && <CardMenu items={menu} />}
    </div>
  )
}

function CardMenu({ items }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  useEffect(() => {
    if (!open) return undefined
    const away = (e) => { if (!ref.current?.contains(e.target)) setOpen(false) }
    const esc = (e) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc) }
  }, [open])
  const stop = (e) => e.stopPropagation()
  return (
    <div ref={ref} className={open ? 'c2-card-menu open' : 'c2-card-menu'} onClick={stop} onKeyDown={stop}>
      <button className="c2-card-more" onClick={() => setOpen((v) => !v)} aria-haspopup="menu" aria-expanded={open} aria-label="More actions" title="More actions">
        <MoreIcon size={16} />
      </button>
      {open && (
        <div role="menu" className="panel" style={{ position: 'absolute', top: 'calc(100% + 4px)', right: 0, zIndex: 20, minWidth: 170, padding: 5, boxShadow: '0 8px 20px rgba(0,0,0,0.5)', display: 'flex', flexDirection: 'column', gap: 1 }}>
          {items.map((it) => {
            const style = {
              display: 'block', textAlign: 'left', padding: '6px 9px', borderRadius: 4, fontSize: 12, border: 'none', background: 'transparent',
              textDecoration: 'none', cursor: it.disabled ? 'not-allowed' : 'pointer', opacity: it.disabled ? 0.45 : 1,
              color: it.danger ? 'var(--danger)' : 'var(--text-h)',
            }
            return it.href && !it.disabled ? (
              <a key={it.label} role="menuitem" className="c2-menu-row" href={it.href} download={it.download} style={style} title={it.title} onClick={() => setOpen(false)}>{it.label}</a>
            ) : (
              <button
                key={it.label} role="menuitem" className="c2-menu-row" style={style} title={it.title} disabled={it.disabled}
                onClick={() => { setOpen(false); it.onClick?.() }}
              >
                {it.label}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
