import { useEffect, useRef, useState } from 'react'
import { planPreview } from '../services/fleetApi'
import { previewKey, toPlan } from '../lib/c2Preview'

const WAIT_MS = 300
const EMPTY = { to: null, through: null, destReason: null, loading: false, error: null }

// c2_fleet's two previews to a target, for the robot where it is now. Asked again 300 ms
// after the robot, the target, its 5 cm position or `graphKey` changes; older replies are dropped.
export function usePlanPreview(robotId, targetPinId, pose, graphKey = '') {
  const key = previewKey(pose)
  const [state, setState] = useState(EMPTY)
  const seq = useRef(0)
  const asked = useRef('')
  useEffect(() => {
    const my = ++seq.current
    if (!robotId || !targetPinId) { asked.current = ''; setState(EMPTY); return undefined }
    // Another robot or target: drop the old preview at once; a small move keeps it meanwhile.
    const what = `${robotId}|${targetPinId}|${graphKey}`
    setState((s) => (asked.current === what ? { ...s, loading: true } : { ...EMPTY, loading: true }))
    asked.current = what
    const t = setTimeout(() => {
      planPreview(robotId, targetPinId)
        .then((r) => {
          if (my !== seq.current) return
          setState({ to: toPlan(r.to), through: toPlan(r.through), destReason: r.dest_reason ?? null, loading: false, error: null })
        })
        .catch((e) => { if (my === seq.current) setState({ ...EMPTY, error: e.message }) })
    }, WAIT_MS)
    return () => clearTimeout(t)
  }, [robotId, targetPinId, key, graphKey])
  return state
}
