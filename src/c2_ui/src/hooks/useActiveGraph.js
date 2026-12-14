import { useEffect, useState } from 'react'
import { api } from '../lib/api'

const POLL_MS = 5000

// The active graph ({ graph_id, name }), re-read every few seconds and when the tab regains focus.
// loaded is false until the first answer.
export function useActiveGraph() {
  const [state, setState] = useState({ loaded: false, graphId: null, name: null, error: '' })
  useEffect(() => {
    let stop = false
    const read = () => api('/api/c2/active-graph')
      .then((a) => { if (!stop) setState({ loaded: true, graphId: a.graph_id, name: a.name, error: '' }) })
      .catch((err) => { if (!stop) setState((s) => ({ ...s, error: err.message })) })
    read()
    const t = setInterval(read, POLL_MS)
    window.addEventListener('focus', read)
    return () => { stop = true; clearInterval(t); window.removeEventListener('focus', read) }
  }, [])
  return state
}
