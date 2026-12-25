import { useCallback, useEffect, useMemo, useState } from 'react'
import { Btn, Card, Chip, Label, Pill, fieldStyle } from '../ui/Page'
import { CameraIcon, SearchIcon, WarnIcon, XIcon } from '../ui/Icons'
import { ENDED, duration, missionQuery, stateOf, tookSec } from '../../lib/missionView'
import { PRESETS, fromInput, presetRange, toInput } from '../../lib/logQuery'
import { listMissions } from '../../services/fleetApi'

const PAGE = 50
const START = { robots: [], states: ENDED, workflow: '', text: '', preset: '7d' }
const fresh = () => ({ ...START, ...presetRange('7d') })
const TONE = { completed: 'var(--success)', failed: 'var(--danger)' }
const HEAD = ['Ended', 'Result', 'Mission', 'Robot', 'Skills', 'Took', '', 'Last message']

// Past missions, with the Logs page's filters. ended: changes when another one ends.
export function MissionHistory({ robots, workflows, ended, onOpen }) {
  const [filters, setFilters] = useState(fresh)
  const [text, setText] = useState('')
  const [data, setData] = useState({ missions: [], next: null, loading: true, error: '' })
  useEffect(() => {
    const t = setTimeout(() => setFilters((f) => (f.text === text ? f : { ...f, text })), 300)
    return () => clearTimeout(t)
  }, [text])
  const read = useCallback((before) => listMissions(missionQuery(filters, { before, limit: PAGE })), [filters])
  useEffect(() => {
    let stop = false
    read().then((out) => { if (!stop) setData({ ...out, loading: false, error: '' }) })
      .catch((err) => { if (!stop) setData((d) => ({ ...d, loading: false, error: err.message })) })
    return () => { stop = true }
  }, [read, ended])
  const older = () => read(data.next)
    .then((out) => setData((d) => ({ ...d, missions: [...d.missions, ...out.missions], next: out.next })))
    .catch((err) => setData((d) => ({ ...d, error: err.message })))

  const set = (patch) => setFilters((f) => ({ ...f, ...patch }))
  const toggle = (key, v) => setFilters((f) => ({ ...f, [key]: f[key].includes(v) ? f[key].filter((x) => x !== v) : [...f[key], v] }))
  const robotIds = useMemo(() => [...new Set([...robots.map((r) => r.robot_id), ...filters.robots, ...data.missions.map((m) => m.robot_id).filter(Boolean)])].sort(), [robots, filters.robots, data.missions])
  const filtered = filters.robots.length || filters.states.length < ENDED.length || filters.workflow || filters.text || filters.preset !== '7d'
  const bar = { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }
  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <Card pad={12}>
        <div style={bar}>
          <Label>Robots</Label>
          <Chip on={!filters.robots.length} onClick={() => set({ robots: [] })}>All robots</Chip>
          {robotIds.map((id) => <Chip key={id} on={filters.robots.includes(id)} onClick={() => toggle('robots', id)}><span className="val-mono">{id}</span></Chip>)}
        </div>
        <div style={bar}>
          <Label>Result</Label>
          {ENDED.map((s) => <Chip key={s} tone={TONE[s]} on={filters.states.includes(s)} onClick={() => toggle('states', s)}>{stateOf({ state: s }).label}</Chip>)}
          <span style={{ width: 14 }} />
          <Label>Workflow</Label>
          <select aria-label="Workflow" value={filters.workflow} onChange={(e) => set({ workflow: e.target.value })} style={{ ...fieldStyle, padding: '4px 8px', maxWidth: 240 }}>
            <option value="">All workflows</option>
            {workflows.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        </div>
        <div style={bar}>
          <Label>Time</Label>
          {PRESETS.map((p) => <Chip key={p.id} on={filters.preset === p.id} onClick={() => set({ preset: p.id, ...presetRange(p.id) })}>{p.label}</Chip>)}
          <input type="datetime-local" aria-label="From" value={toInput(filters.since)} onChange={(e) => set({ preset: 'custom', since: fromInput(e.target.value) })} style={{ ...fieldStyle, padding: '4px 8px' }} />
          <span style={{ fontSize: 12, color: 'var(--text-dim)' }}>to</span>
          <input type="datetime-local" aria-label="To" value={toInput(filters.until)} onChange={(e) => set({ preset: 'custom', until: fromInput(e.target.value) })} style={{ ...fieldStyle, padding: '4px 8px' }} />
          {filters.until && <Btn small icon={XIcon} onClick={() => set({ until: null })}>Now</Btn>}
          <span style={{ flex: 1 }} />
          <span style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
            <span style={{ position: 'absolute', left: 8, color: 'var(--text-dim)', display: 'inline-flex' }}><SearchIcon size={13} /></span>
            <input aria-label="Search missions" placeholder="Name, message or #number" value={text} onChange={(e) => setText(e.target.value)} style={{ ...fieldStyle, paddingLeft: 27, width: 220 }} />
          </span>
          {filtered && <Btn small onClick={() => { setText(''); setFilters(fresh()) }}>Clear filters</Btn>}
        </div>
      </Card>
      <Card pad={0} style={{ flex: 1, minHeight: 0 }}>
        <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
          <table className="ms-table">
            <thead><tr>{HEAD.map((h, i) => <th key={h || i}>{h}</th>)}</tr></thead>
            <tbody>
              {data.missions.map((m) => {
                const { label, tone } = stateOf(m)
                const took = tookSec(m, m.ended_at)
                return (
                  <tr key={m.mission_id} className="c2-log-row" tabIndex={0} onClick={() => onOpen(m.mission_id)} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(m.mission_id) }}>
                    <td className="val-mono">{new Date(m.ended_at * 1000).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</td>
                    <td><Pill tone={tone}>{label}</Pill></td>
                    <td style={{ color: 'var(--text-h)' }}>{m.name} <span className="val-mono" style={{ color: 'var(--text-dim)' }}>#{m.no}</span></td>
                    <td className="val-mono">{m.robot_id ?? 'Not started'}</td>
                    <td className="val-mono">{m.done}/{m.total}</td>
                    <td>{took === null ? '' : duration(took)}</td>
                    <td>
                      <span style={{ display: 'inline-flex', gap: 10 }}>
                        {m.anomalies > 0 && <span title={`${m.anomalies} anomal${m.anomalies === 1 ? 'y' : 'ies'}`} style={{ display: 'inline-flex', gap: 3, alignItems: 'center', color: 'var(--warning)' }}><WarnIcon size={13} />{m.anomalies}</span>}
                        {m.shots > 0 && <span title={`Photos taken ${m.shots} time${m.shots === 1 ? '' : 's'}`} style={{ display: 'inline-flex', gap: 3, alignItems: 'center' }}><CameraIcon size={13} />{m.shots}</span>}
                      </span>
                    </td>
                    <td style={{ width: '100%', whiteSpace: 'normal' }}>{m.message}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {!data.missions.length && (
            <div style={{ padding: '48px 16px', textAlign: 'center', fontSize: 12.5, color: data.error ? 'var(--danger)' : 'var(--text-dim)' }}>
              {data.error || (data.loading ? 'Loading…' : 'No missions for these filters.')}
            </div>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', borderTop: '1px solid var(--border)', fontSize: 11.5, color: 'var(--text-dim)' }}>
          <span>{data.missions.length} mission{data.missions.length === 1 ? '' : 's'}{data.next ? ', more older' : ''}</span>
          <span style={{ flex: 1 }} />
          {data.next && <Btn small onClick={older}>Load older</Btn>}
        </div>
      </Card>
    </div>
  )
}
