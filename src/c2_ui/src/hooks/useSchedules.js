import { useCallback, useEffect, useState } from 'react'
import { listSchedules, readCalendar } from '../services/fleetApi'

const POLL_MS = 15000

// The schedules, and the calendar's entries in [start, end) (epoch seconds): starts to come and
// the missions schedules made. rev: anything that means "read again".
export function useSchedules(start, end, rev) {
  const [state, setState] = useState({ schedules: null, entries: [], error: '' })
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let stop = false
    const read = () => Promise.all([listSchedules(), readCalendar(start, end)])
      .then(([schedules, cal]) => {
        if (stop) return
        const name = new Map(schedules.map((s) => [s.id, s.name]))
        setState({
          schedules, error: '',
          entries: [
            ...cal.starts.map((s) => ({ ...s, key: `${s.schedule_id}|${s.at}`, name: name.get(s.schedule_id) })),
            ...cal.missions.map((m) => ({ key: m.mission_id, at: m.created_at, schedule_id: m.schedule_id, name: m.name, mission: m })),
          ],
        })
      })
      .catch((err) => { if (!stop) setState((s) => ({ ...s, error: `Could not read the schedules: ${err.message}` })) })
    read()
    const t = setInterval(read, POLL_MS)
    return () => { stop = true; clearInterval(t) }
  }, [start, end, rev, tick])
  return { ...state, refresh: useCallback(() => setTick((t) => t + 1), []) }
}
