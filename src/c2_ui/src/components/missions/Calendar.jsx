import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { HOUR_PX, WEEKDAYS, addDays, bundle, byDay, clock, daysOf, isoDay, layout } from '../../lib/calendar'
import { stateOf } from '../../lib/missionView'
import { TEXT_TONE } from '../dashboard/ui'

const HOURS = Array.from({ length: 24 }, (_, h) => h)
const FIRST_HOUR = 7
const SLOT_MIN = 30
const MONTH_ROWS = 3
const NONE = []

const toneOf = (e) => (e.mission ? TEXT_TONE[stateOf(e.mission).tone] ?? 'var(--info)' : 'var(--accent-bright)')
const stateText = (e) => (e.mission ? stateOf(e.mission).label : e.skipped ? 'Skipped' : 'Upcoming')

function Entry({ entry: e, onOpen, style }) {
  const at = clock(new Date(e.at * 1000))
  const text = `${at} ${e.name}${e.count ? `, ${e.count} starts` : ''}: ${stateText(e)}`
  return (
    <button
      className={['sc-entry', e.skipped && 'sc-skipped', e.mission && 'sc-past'].filter(Boolean).join(' ')}
      style={{ '--c': toneOf(e), ...style }} title={text} aria-label={text}
      onClick={(ev) => { ev.stopPropagation(); onOpen(e) }}
    >
      <span className="sc-time">{at}</span><span className="c2-ellipsis">{e.name}</span>{e.count && <span className="sc-count">×{e.count}</span>}
    </button>
  )
}

function DayColumn({ day, entries, now, onNew, onOpen }) {
  const [hover, setHover] = useState(null)
  const slotAt = (ev) => {
    const y = ev.clientY - ev.currentTarget.getBoundingClientRect().top
    return Math.max(0, Math.min(1440 - SLOT_MIN, Math.floor((y / HOUR_PX) * (60 / SLOT_MIN)) * SLOT_MIN))
  }
  const at = (min) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, min)
  const passed = hover !== null && at(hover + SLOT_MIN) <= now
  return (
    <div
      className="sc-day" style={{ height: 24 * HOUR_PX }}
      onPointerMove={(e) => setHover(e.target === e.currentTarget ? slotAt(e) : null)} onPointerLeave={() => setHover(null)}
      onClick={(e) => { if (e.target === e.currentTarget && at(slotAt(e) + SLOT_MIN) > now) onNew(at(slotAt(e))) }}
    >
      {hover !== null && !passed && <span className="sc-hover" style={{ top: (hover / 60) * HOUR_PX, height: (SLOT_MIN / 60) * HOUR_PX }}>＋ {clock(at(hover))}</span>}
      {isoDay(day) === isoDay(now) && <span className="sc-now" style={{ top: ((now.getHours() * 60 + now.getMinutes()) / 60) * HOUR_PX }} />}
      {layout(bundle(entries)).map(({ entry, top, col, cols }) => (
        <Entry key={entry.key} entry={entry} onOpen={onOpen} style={{ position: 'absolute', top, left: `calc(${(100 * col) / cols}% + 2px)`, width: `calc(${100 / cols}% - 5px)` }} />
      ))}
    </div>
  )
}

function TimeGrid({ days, entries, now, onNew, onOpen, onDay }) {
  const scroll = useRef(null)
  useLayoutEffect(() => { scroll.current.scrollTop = FIRST_HOUR * HOUR_PX }, [])
  const columns = { gridTemplateColumns: `52px repeat(${days.length}, minmax(0, 1fr))` }
  return (
    <div ref={scroll} style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
      <div className="sc-head" style={columns}>
        <span />
        {days.map((d) => (
          <button key={isoDay(d)} className={isoDay(d) === isoDay(now) ? 'sc-date sc-today' : 'sc-date'} onClick={() => onDay(d)}>
            {WEEKDAYS[(d.getDay() + 6) % 7]} <b>{d.getDate()}</b>
          </button>
        ))}
      </div>
      <div style={{ display: 'grid', ...columns }}>
        <div style={{ position: 'relative' }}>
          {HOURS.slice(1).map((h) => <span key={h} className="sc-hour" style={{ top: h * HOUR_PX }}>{String(h).padStart(2, '0')}:00</span>)}
        </div>
        {days.map((d) => <DayColumn key={isoDay(d)} day={d} entries={entries.get(isoDay(d)) ?? NONE} now={now} onNew={onNew} onOpen={onOpen} />)}
      </div>
    </div>
  )
}

function MonthGrid({ days, month, entries, now, onNew, onOpen, onDay }) {
  return (
    <div style={{ flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column' }}>
      <div className="sc-head" style={{ gridTemplateColumns: 'repeat(7, minmax(0, 1fr))' }}>{WEEKDAYS.map((w) => <span key={w} className="sc-date">{w}</span>)}</div>
      <div className="sc-month">
        {days.map((d) => {
          const own = bundle(entries.get(isoDay(d)) ?? NONE, 'day')
          const shown = own.length > MONTH_ROWS + 1 ? own.slice(0, MONTH_ROWS) : own
          const nine = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 9)
          const today = isoDay(d) === isoDay(now)
          const canAdd = addDays(d, 1) > now
          return (
            <div
              key={isoDay(d)} className={canAdd ? 'sc-cell sc-can' : 'sc-cell'} style={{ opacity: d.getMonth() === month ? 1 : 0.5 }}
              onClick={(e) => { if (e.target === e.currentTarget && canAdd) onNew(nine > now ? nine : new Date(now.getTime() + 3600e3)) }}
            >
              <button className={today ? 'sc-num sc-today' : 'sc-num'} aria-label={`Open ${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}`} onClick={() => onDay(d)}>{d.getDate()}</button>
              {shown.map((e) => <Entry key={e.key} entry={e} onOpen={onOpen} />)}
              {own.length > shown.length && <button className="ms-link" style={{ fontSize: 11 }} onClick={() => onDay(d)}>{own.length - shown.length} more</button>}
            </div>
          )
        })}
      </div>
    </div>
  )
}

// The calendar around a date: view day | week | month. onNew(Date): an empty time was clicked;
// onOpen(entry); onDay(Date): show that day alone.
export function Calendar({ view, date, entries, onNew, onOpen, onDay }) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 20000); return () => clearInterval(t) }, [])
  const props = { days: daysOf(view, date), entries: byDay(entries), now, onNew, onOpen, onDay }
  return view === 'month' ? <MonthGrid {...props} month={date.getMonth()} /> : <TimeGrid {...props} />
}
