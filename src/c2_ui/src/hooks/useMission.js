import { useCallback, useEffect, useState } from 'react'
import { cancelMission, getMission, pauseMission, resumeMission } from '../services/fleetApi'

// One mission in full (blocks, steps, activity), read again whenever live (its line on the
// websocket, if any) says it changed.
export function useMission(id, live) {
  const [state, setState] = useState({ mission: null, error: '' })
  const rev = live?.rev
  useEffect(() => {
    if (!id) return undefined
    let stop = false
    getMission(id)
      .then((mission) => { if (!stop) setState({ mission, error: '' }) })
      .catch((err) => { if (!stop) setState((s) => ({ ...s, error: err.message })) })
    return () => { stop = true }
  }, [id, rev])
  return { mission: state.mission?.mission_id === id ? state.mission : null, error: state.error }
}

// Pause, resume and cancel, one at a time. why: the operator's reason, for the log. busy: the mission waiting for C2's answer.
export function useMissionActions() {
  const [busy, setBusy] = useState(null)
  const [error, setError] = useState('')
  const act = useCallback(async (id, fn) => {
    setBusy(id); setError('')
    try { await fn() } catch (err) { setError(err.message) } finally { setBusy(null) }
  }, [])
  return {
    busy, error, clearError: useCallback(() => setError(''), []),
    pause: (id) => act(id, () => pauseMission(id)),
    resume: (id, skip, why) => act(id, () => resumeMission(id, skip, why)),
    cancel: (id, why) => act(id, () => cancelMission(id, why)),
  }
}

// The time in epoch seconds, ticking while on
export function useNow(on = true) {
  const [now, setNow] = useState(() => Date.now() / 1000)
  useEffect(() => {
    if (!on) return undefined
    const t = setInterval(() => setNow(Date.now() / 1000), 1000)
    return () => clearInterval(t)
  }, [on])
  return now
}
