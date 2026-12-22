import { useEffect, useRef, useState } from 'react'
import { planPreview } from '../services/fleetApi'
import { previewKey, toPlan } from '../lib/c2Preview'
import { createThrottle } from '../lib/c2Throttle'

const WAIT_MS = 300
const EMPTY = { to: null, through: null, destReason: null, loading: false, error: null }

// c2_fleet's two previews to a target, for the robot where it is now (c2_fleet reads the live
// pose). Asked 300 ms after the robot, the target or `graphKey` changes, and at most every
// 300 ms while its 5 cm position keeps changing; older replies are dropped.
export function usePlanPreview(robotId, targetPinId, pose, graphKey = '') {
  const key = previewKey(pose)
  const [state, setState] = useState(EMPTY)
  const seq = useRef(0)
  const asker = useRef(null)

  useEffect(() => {
    if (!robotId || !targetPinId) { setState(EMPTY); return undefined }
    setState({ ...EMPTY, loading: true })
    const ask = () => {
      const my = ++seq.current
      planPreview(robotId, targetPinId)
        .then((r) => {
          if (my !== seq.current) return
          setState({ to: toPlan(r.to), through: toPlan(r.through), destReason: r.dest_reason ?? null, loading: false, error: null })
        })
        .catch((e) => { if (my === seq.current) setState({ ...EMPTY, error: e.message }) })
    }
    const t = createThrottle(WAIT_MS, ask)
    asker.current = t
    t.poke()
    return () => { t.cancel(); asker.current = null; seq.current += 1 }
  }, [robotId, targetPinId, graphKey])

  // A small move keeps the shown preview meanwhile
  useEffect(() => {
    if (!asker.current) return
    setState((s) => (s.loading ? s : { ...s, loading: true }))
    asker.current.poke()
  }, [key])

  return state
}
