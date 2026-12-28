import { useEffect, useMemo, useRef, useState } from 'react'
import * as cams from '../lib/cameras'

const KEY = 'htxgrrt.c2.cameras'

// The camera panel's state, held above the pages so an anomaly opens its camera whatever page is
// shown. The frames themselves come only while the panel is on the screen.
export function useCameras(missions) {
  const [state, setState] = useState(() => {
    try { return cams.load(localStorage.getItem(KEY)) } catch { return cams.load(null) }
  })
  useEffect(() => { try { localStorage.setItem(KEY, cams.saved(state)) } catch { /* not kept */ } }, [state])

  const seen = useRef(new Map())
  const [alarms, setAlarms] = useState({})
  const shownAlarms = useRef({})
  useEffect(() => {
    const { seen: next, active } = cams.alarmsOf(seen.current, missions, Date.now())
    seen.current = next
    const old = shownAlarms.current
    const ended = Object.keys(old).filter((r) => !active[r])
    const fresh = Object.keys(active).filter((r) => active[r].key !== old[r]?.key)
    if (!ended.length && !fresh.length) return
    shownAlarms.current = active
    setAlarms(active)
    setState((s) => {
      const left = Object.keys(active).length
      const cleared = ended.reduce((x, r) => cams.clear(x, r, left), s)
      return fresh.reduce(cams.raise, cleared)
    })
  }, [missions])

  const actions = useMemo(() => Object.fromEntries(
    ['toggle', 'open', 'close', 'show', 'resize', 'enlarge', 'choose', 'place'].map((name) => [name, (...args) => setState((s) => cams[name](s, ...args))]),
  ), [])
  return { ...actions, state, alarms }
}
