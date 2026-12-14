import { useEffect, useRef, useState } from 'react'
import { ChevronIcon, GridIcon, LayersIcon, SheetIcon, XIcon } from './Icons'

// The map pages' "what am I looking at" dropdown: Overview (all maps side by side), Stacked View
// (all maps on one) or one map. mode: 'overview' | 'stacked' | 'map'; current: the map shown in
// 'map' mode. maps: [{ id, label, tags?: node, onRemove?: () => void }]. The all-maps items need
// two maps or more.
export function ViewMenu({ mode, current, maps, onOverview, onStacked, onMap, stackedHint }) {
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

  const many = maps.length > 1
  const shown = maps.find((m) => m.id === current)
  const [Icon, text] = mode === 'overview' ? [GridIcon, 'Overview']
    : mode === 'stacked' ? [LayersIcon, 'Stacked View']
      : [SheetIcon, shown?.label ?? 'No map']
  const pick = (fn) => () => { setOpen(false); fn() }

  return (
    <span ref={ref} style={{ position: 'relative', display: 'inline-flex' }}>
      <button
        className="btn-icon"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        style={{
          fontSize: 11, padding: '4px 10px', display: 'inline-flex', alignItems: 'center', gap: 7,
          borderColor: 'var(--accent-bright)', color: 'var(--text-h)',
          background: 'color-mix(in srgb, var(--accent-bright) 18%, transparent)',
        }}
      >
        <Icon size={13} />
        <span className={mode === 'map' ? 'val-mono' : undefined}>{text}</span>
        <ChevronIcon size={12} up={open} />
      </button>
      {open && (
        <div
          role="menu"
          className="panel"
          style={{
            position: 'absolute', top: 'calc(100% + 6px)', left: 0, zIndex: 30, minWidth: 280, padding: 6,
            display: 'flex', flexDirection: 'column', gap: 1, boxShadow: '0 8px 20px rgba(0,0,0,0.5)',
          }}
        >
          {many && (
            <>
              <MenuHead>ALL MAPS</MenuHead>
              <MenuItem on={mode === 'overview'} onClick={pick(onOverview)} hint="Every map side by side">
                <GridIcon size={13} />Overview
              </MenuItem>
              <MenuItem on={mode === 'stacked'} onClick={pick(onStacked)} hint={stackedHint}>
                <LayersIcon size={13} />Stacked View
              </MenuItem>
            </>
          )}
          <MenuHead>INDIVIDUAL MAP VIEW</MenuHead>
          {maps.map((m) => (
            <MenuItem
              key={m.id} on={mode === 'map' && m.id === current} onClick={pick(() => onMap(m.id))}
              hint={`Show ${m.label} alone`}
              trail={m.onRemove && (
                <button
                  className="btn-icon"
                  onClick={(e) => { e.stopPropagation(); setOpen(false); m.onRemove() }}
                  title={`Remove ${m.label} from this graph`}
                  aria-label={`Remove ${m.label}`}
                  style={{ padding: 3, border: 'none', background: 'transparent', color: 'var(--text-dim)' }}
                >
                  <XIcon size={12} />
                </button>
              )}
            >
              <SheetIcon size={13} />
              <span className="val-mono">{m.label}</span>
              {m.tags}
            </MenuItem>
          ))}
        </div>
      )}
    </span>
  )
}

const MenuHead = ({ children }) => (
  <div className="val-mono" style={{ fontSize: 9, fontWeight: 600, letterSpacing: '0.08em', color: 'var(--text-dim)', padding: '6px 8px 3px' }}>
    {children}
  </div>
)

function MenuItem({ on, onClick, hint, trail, children }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center' }}>
      <button
        role="menuitemradio"
        aria-checked={on}
        className="c2-menu-item"
        onClick={onClick}
        title={hint}
        style={{
          flex: 1, display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 4,
          border: 'none', fontSize: 11.5, textAlign: 'left', cursor: 'pointer',
          color: on ? 'var(--text-h)' : 'var(--text)',
          background: on ? 'color-mix(in srgb, var(--accent-bright) 22%, transparent)' : 'transparent',
        }}
      >
        {children}
      </button>
      {trail}
    </div>
  )
}

// Small tags for map rows: ROBOT (the robot is on it), ROUTE (the route stops on it), or a count.
export const MapTag = ({ tone = 'accent', children }) => (
  <span
    className="val-mono"
    style={{
      fontSize: 9, fontWeight: 700, padding: '1px 5px', borderRadius: 3, display: 'inline-flex', alignItems: 'center', gap: 3,
      ...(tone === 'robot'
        ? { color: 'var(--success)', background: 'color-mix(in srgb, var(--success) 15%, transparent)' }
        : tone === 'dim'
          ? { color: 'var(--text-dim)', fontWeight: 500 }
          : { color: 'var(--accent-bright)', border: '1px solid color-mix(in srgb, var(--accent-bright) 45%, transparent)' }),
    }}
  >
    {children}
  </span>
)
