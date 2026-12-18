import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Btn, Card, Page, Pill, fieldStyle } from '../ui/Page'
import { ChevronIcon, ErrorIcon, InfoIcon, RefreshIcon, SearchIcon, WarnIcon, XIcon } from '../ui/Icons'
import { SEVERITIES, logQuery, mergeNewer, presetRange } from '../../lib/logQuery'
import { listLogs, logsMeta } from '../../services/fleetApi'

const PAGE_SIZE = 200
const LIVE_POLL_MS = 2000
const SEVERITY = {
  info: { label: 'Info', tone: 'idle', icon: InfoIcon },
  warning: { label: 'Warning', tone: 'warn', icon: WarnIcon },
  error: { label: 'Error', tone: 'bad', icon: ErrorIcon },
}
const KIND_LABEL = {
  connection: 'Connection', fleet: 'Fleet', navigation: 'Navigation', localization: 'Localization',
  robot: 'Robot', battery: 'Battery', maps: 'Maps', route: 'Route', command: 'Command', photos: 'Photos',
}
const PRESETS = [
  { id: '1h', label: 'Last hour' },
  { id: 'today', label: 'Today' },
  { id: '24h', label: 'Last 24 h' },
  { id: '7d', label: 'Last 7 days' },
]

const pad = (n) => String(n).padStart(2, '0')
const toInput = (d) => (d ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}` : '')
const fromInput = (v) => (v ? new Date(v) : null)
const stamp = (sec) => {
  const d = new Date(sec * 1000)
  return { date: `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` }
}

function Chip({ on, onClick, children, tone }) {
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

const Label = ({ children }) => (
  <span style={{ fontSize: 10.5, letterSpacing: '0.06em', color: 'var(--text-dim)', textTransform: 'uppercase', minWidth: 64 }}>{children}</span>
)

const TONE_VAR = { idle: 'var(--info)', warn: 'var(--warning)', bad: 'var(--danger)' }

export function LogsPage({ robots }) {
  const [filters, setFilters] = useState(() => ({
    robots: [], severities: [...SEVERITIES], kinds: [], text: '', preset: '24h', ...presetRange('24h'),
  }))
  const [text, setText] = useState('')
  const [entries, setEntries] = useState([])
  const [next, setNext] = useState(null)
  const [state, setState] = useState({ loading: true, error: '' })
  const [open, setOpen] = useState(null)
  const [retention, setRetention] = useState(null)
  const reqId = useRef(0)

  useEffect(() => { logsMeta().then((m) => setRetention(m.retention_days)).catch(() => {}) }, [])
  // Typing settles before it filters
  useEffect(() => {
    const t = setTimeout(() => setFilters((f) => (f.text === text ? f : { ...f, text })), 300)
    return () => clearTimeout(t)
  }, [text])

  const load = useCallback(async () => {
    const id = ++reqId.current
    setState({ loading: true, error: '' })
    try {
      const out = await listLogs(logQuery(filters, { limit: PAGE_SIZE }))
      if (id !== reqId.current) return
      setEntries(out.entries)
      setNext(out.next)
      setState({ loading: false, error: '' })
    } catch (err) {
      if (id === reqId.current) setState({ loading: false, error: err.message })
    }
  }, [filters])
  useEffect(() => { load() }, [load])

  // Live: with no end time, newer entries arrive on top
  const live = !filters.until
  const newest = entries[0]?.cursor
  useEffect(() => {
    if (!live || state.loading || state.error) return undefined
    const t = setInterval(() => {
      const id = reqId.current
      listLogs(logQuery(filters, { after: newest, limit: PAGE_SIZE }))
        .then((out) => { if (id === reqId.current && out.entries.length) setEntries((list) => mergeNewer(list, out.entries)) })
        .catch(() => {})
    }, LIVE_POLL_MS)
    return () => clearInterval(t)
  }, [live, newest, filters, state.loading, state.error])

  const older = async () => {
    const id = reqId.current
    try {
      const out = await listLogs(logQuery(filters, { before: next, limit: PAGE_SIZE }))
      if (id !== reqId.current) return
      setEntries((list) => [...list, ...out.entries])
      setNext(out.next)
    } catch (err) {
      setState({ loading: false, error: err.message })
    }
  }

  const set = (patch) => setFilters((f) => ({ ...f, ...patch }))
  const toggle = (key, v) => setFilters((f) => {
    const has = f[key].includes(v)
    return { ...f, [key]: has ? f[key].filter((x) => x !== v) : [...f[key], v] }
  })
  const robotIds = useMemo(() => {
    const ids = new Set(robots.map((r) => r.robot_id))
    for (const e of entries) if (e.robot_id) ids.add(e.robot_id)
    for (const r of filters.robots) ids.add(r)
    return [...ids].sort()
  }, [robots, entries, filters.robots])
  const filtered = filters.robots.length || filters.kinds.length || filters.text
    || filters.severities.length < SEVERITIES.length || filters.preset !== '24h'
  const clear = () => {
    setText('')
    setFilters({ robots: [], severities: [...SEVERITIES], kinds: [], text: '', preset: '24h', ...presetRange('24h') })
  }

  return (
    <Page
      fill
      width={1400}
      title="Logs"
      subtitle={`What happened to each robot and what C2 sent it.${retention ? ` Kept for ${retention} days.` : ''}`}
      actions={(
        <>
          {live ? (
            <Pill tone="ok" title="New entries appear as they happen">
              <span className="animate-pulse" style={{ width: 6, height: 6, borderRadius: '50%', background: 'currentColor' }} />LIVE
            </Pill>
          ) : <Pill>PAUSED: an end time is set</Pill>}
          <Btn icon={RefreshIcon} onClick={() => set(filters.preset !== 'custom' ? presetRange(filters.preset) : {})}>Refresh</Btn>
        </>
      )}
    >
      <Card pad={12}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <Label>Robots</Label>
          <Chip on={!filters.robots.length} onClick={() => set({ robots: [] })}>All robots</Chip>
          {robotIds.map((id) => (
            <Chip key={id} on={filters.robots.includes(id)} onClick={() => toggle('robots', id)}>
              <span className="val-mono">{id}</span>
            </Chip>
          ))}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <Label>Severity</Label>
          {SEVERITIES.map((s) => {
            const { label, tone, icon: Icon } = SEVERITY[s]
            return (
              <Chip key={s} tone={TONE_VAR[tone]} on={filters.severities.includes(s)} onClick={() => toggle('severities', s)}>
                <Icon size={12} />{label}
              </Chip>
            )
          })}
          <span style={{ width: 14 }} />
          <Label>Event</Label>
          <select
            aria-label="Event type"
            value={filters.kinds[0] ?? ''}
            onChange={(e) => set({ kinds: e.target.value ? [e.target.value] : [] })}
            style={{ ...fieldStyle, padding: '4px 8px' }}
          >
            <option value="">All events</option>
            {Object.entries(KIND_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <span style={{ width: 14 }} />
          <Label>Mission</Label>
          <select aria-label="Mission" disabled style={{ ...fieldStyle, padding: '4px 8px', opacity: 0.55 }} title="Missions are coming soon">
            <option>Coming soon</option>
          </select>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <Label>Time</Label>
          {PRESETS.map((p) => (
            <Chip key={p.id} on={filters.preset === p.id} onClick={() => set({ preset: p.id, ...presetRange(p.id) })}>{p.label}</Chip>
          ))}
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <input
              type="datetime-local"
              aria-label="From"
              value={toInput(filters.since)}
              onChange={(e) => set({ preset: 'custom', since: fromInput(e.target.value) })}
              style={{ ...fieldStyle, padding: '4px 8px' }}
            />
            <span style={{ fontSize: 12, color: 'var(--text-dim)' }}>to</span>
            <input
              type="datetime-local"
              aria-label="To"
              value={toInput(filters.until)}
              onChange={(e) => set({ preset: 'custom', until: fromInput(e.target.value) })}
              style={{ ...fieldStyle, padding: '4px 8px' }}
            />
            {filters.until && <Btn small icon={XIcon} onClick={() => set({ until: null })}>Now</Btn>}
          </span>
          <span style={{ flex: 1 }} />
          <span style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
            <span style={{ position: 'absolute', left: 8, color: 'var(--text-dim)', display: 'inline-flex' }}><SearchIcon size={13} /></span>
            <input
              aria-label="Search messages"
              placeholder="Search messages"
              value={text}
              onChange={(e) => setText(e.target.value)}
              style={{ ...fieldStyle, paddingLeft: 27, width: 220 }}
            />
          </span>
          {filtered && <Btn small onClick={clear}>Clear filters</Btn>}
        </div>
      </Card>

      <Card pad={0} style={{ flex: 1, minHeight: 0 }}>
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead>
              <tr>
                {['Time', 'Severity', 'Robot', 'Event', 'Message', 'From', ''].map((h, i) => (
                  <th
                    key={h || i}
                    style={{
                      position: 'sticky', top: 0, zIndex: 1, background: 'var(--panel-bg)', textAlign: 'left',
                      padding: '9px 12px', fontSize: 10.5, fontWeight: 500, letterSpacing: '0.06em', textTransform: 'uppercase',
                      color: 'var(--text-dim)', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap',
                    }}
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => {
                const sev = SEVERITY[e.severity] ?? SEVERITY.info
                const t = stamp(e.at)
                const isOpen = open === e.id
                const cell = { padding: '8px 12px', borderBottom: isOpen ? 'none' : '1px solid var(--border)', verticalAlign: 'middle' }
                return (
                  <Fragment key={e.id}>
                    <tr
                      onClick={() => setOpen(isOpen ? null : e.id)}
                      style={{ cursor: 'pointer', background: isOpen ? 'var(--panel-bg-alt)' : undefined }}
                      className="c2-log-row"
                    >
                      <td style={{ ...cell, whiteSpace: 'nowrap' }} className="val-mono">
                        <span style={{ color: 'var(--text-dim)' }}>{t.date}</span> {t.time}
                      </td>
                      <td style={cell}><Pill tone={sev.tone} icon={sev.icon}>{sev.label}</Pill></td>
                      <td style={{ ...cell, whiteSpace: 'nowrap' }} className="val-mono">{e.robot_id || '—'}</td>
                      <td style={{ ...cell, whiteSpace: 'nowrap', color: 'var(--text)' }}>{KIND_LABEL[e.kind] ?? e.kind}</td>
                      <td style={{ ...cell, color: 'var(--text-h)', lineHeight: 1.45, width: '100%' }}>{e.message}</td>
                      <td style={{ ...cell, whiteSpace: 'nowrap', color: 'var(--text-dim)' }}>{e.source === 'c2' ? 'C2' : 'Robot'}</td>
                      <td style={{ ...cell, color: 'var(--text-dim)' }}><ChevronIcon size={13} up={isOpen} /></td>
                    </tr>
                    {isOpen && (
                      <tr style={{ background: 'var(--panel-bg-alt)' }}>
                        <td colSpan={7} style={{ padding: '2px 12px 12px', borderBottom: '1px solid var(--border)' }}>
                          <div style={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '4px 16px', fontSize: 11.5 }}>
                            <span style={{ color: 'var(--text-dim)' }}>Time</span>
                            <span className="val-mono">{new Date(e.at * 1000).toLocaleString([], { dateStyle: 'full', timeStyle: 'medium' })}</span>
                            {e.run_id && (<><span style={{ color: 'var(--text-dim)' }}>Route run</span><span className="val-mono">{e.run_id}</span></>)}
                            {e.data && Object.entries(e.data).map(([k, v]) => (
                              <Fragment key={k}>
                                <span style={{ color: 'var(--text-dim)' }}>{(k[0].toUpperCase() + k.slice(1)).replace(/_/g, ' ')}</span>
                                <span className="val-mono">{typeof v === 'object' ? JSON.stringify(v) : String(v)}</span>
                              </Fragment>
                            ))}
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
          {!entries.length && (
            <div style={{ padding: '48px 16px', textAlign: 'center', fontSize: 12.5, color: state.error ? 'var(--danger)' : 'var(--text-dim)' }}>
              {state.error ? `Logs unavailable: ${state.error}` : state.loading ? 'Loading…' : 'Nothing logged for these filters.'}
            </div>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', borderTop: '1px solid var(--border)', fontSize: 11.5, color: 'var(--text-dim)' }}>
          <span>{entries.length} entr{entries.length === 1 ? 'y' : 'ies'}{next ? ', more older' : ''}</span>
          {state.error && entries.length > 0 && <span style={{ color: 'var(--danger)' }}>{state.error}</span>}
          <span style={{ flex: 1 }} />
          {next && <Btn small onClick={older}>Load older</Btn>}
        </div>
      </Card>
    </Page>
  )
}
