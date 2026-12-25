import { useEffect, useRef, useState } from 'react'
import { needCards } from '../../lib/missionView'
import { Btn } from '../ui/Page'
import { InfoIcon, WarnIcon, XIcon } from '../ui/Icons'

const TOAST_MS = 12000
const label = (m) => `${m.name} #${m.no}`

// Bottom right over every page, beside the map's zoom buttons: the missions that wait for an
// operator (until answered or hidden), then what missions tell the operator while they keep going
// (Notify operator, a reported anomaly), which leave by themselves. showNeeds: off on the
// Missions page, which lists them itself.
export function MissionAlerts({ missions, onOpen, showNeeds }) {
  const [hidden, setHidden] = useState(() => new Set())
  const [toasts, setToasts] = useState([])
  const seen = useRef(null)
  useEffect(() => {
    const first = seen.current === null
    if (first && !missions.length) return
    seen.current ??= new Map()
    const fresh = missions.filter((m) => m.notice && seen.current.get(m.mission_id) !== m.notice.at)
    for (const m of fresh) seen.current.set(m.mission_id, m.notice.at)
    // Those from before this page opened are old news
    const now = Date.now() / 1000
    const add = fresh.filter((m) => !first || now - m.notice.at < 5).map((m) => ({ key: `${m.mission_id}|${m.notice.at}`, id: m.mission_id, label: label(m), ...m.notice }))
    if (add.length) setToasts((list) => [...list, ...add].slice(-4))
  }, [missions])
  useEffect(() => {
    if (!toasts.length) return undefined
    const t = setTimeout(() => setToasts((list) => list.slice(1)), TOAST_MS)
    return () => clearTimeout(t)
  }, [toasts])
  const { cards, more } = needCards(showNeeds ? missions : [], hidden)
  if (!cards.length && !toasts.length) return null
  return (
    <div className="ms-alerts">
      {cards.map(({ key, m }) => (
        <div key={key} role="alert" className="ms-alert" style={{ '--tone': 'var(--warning)' }}>
          <WarnIcon size={18} className="c2-attention" style={{ color: 'var(--warning)', flexShrink: 0, marginTop: 1 }} />
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
            <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--warning)' }}>Request Intervention</span>
            <span className="c2-ellipsis" style={{ fontSize: 11, color: 'var(--text-dim)' }}>{label(m)}{m.robot_id ? ` on ${m.robot_id}` : ''}</span>
            <span className="ms-line" style={{ fontSize: 12.5, color: 'var(--text-h)' }}>{m.need.text}</span>
          </div>
          <span style={{ alignSelf: 'center', flexShrink: 0 }}><Btn small primary title="Open the mission" onClick={() => onOpen(m.mission_id)}>Open</Btn></span>
          <button className="ms-open" style={{ alignSelf: 'flex-start' }} title="Hide: the mission keeps waiting" aria-label="Hide" onClick={() => setHidden((s) => new Set(s).add(key))}><XIcon size={13} /></button>
        </div>
      ))}
      {more > 0 && <div className="ms-alert" style={{ fontSize: 11.5, color: 'var(--text)' }}>{more} more mission{more === 1 ? '' : 's'} waiting</div>}
      {toasts.map((t) => {
        const Icon = t.severity === 'info' ? InfoIcon : WarnIcon
        const color = t.severity === 'info' ? 'var(--info)' : 'var(--warning)'
        return (
          <div key={t.key} role="status" className="ms-alert" style={{ '--tone': color }}>
            <Icon size={17} style={{ color, flexShrink: 0, marginTop: 1 }} />
            <button className="ms-open" style={{ flex: 1 }} onClick={() => { setToasts((list) => list.filter((x) => x !== t)); onOpen(t.id) }}>
              <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>{t.label}</span>
              <span style={{ fontSize: 12.5, lineHeight: 1.45, color: 'var(--text-h)', overflowWrap: 'anywhere' }}>{t.text}</span>
            </button>
            <button className="ms-open" style={{ alignSelf: 'flex-start' }} aria-label="Dismiss" onClick={() => setToasts((list) => list.filter((x) => x !== t))}><XIcon size={13} /></button>
          </div>
        )
      })}
    </div>
  )
}
