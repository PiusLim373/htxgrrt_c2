import { useCallback, useEffect, useState } from 'react'
import { api } from '../lib/api'
import { listGraphs } from '../lib/c2Store'
import { normalizeGraph } from '../lib/c2Pins'

// Every saved workflow and graph, re-read when the window regains focus. workflows and graphs
// are null until the first answer. save and remove throw when C2 refuses.
export function useWorkflows() {
  const [state, setState] = useState({ workflows: null, graphs: null, error: '' })
  const refresh = useCallback(() => Promise.all([api('/api/c2/workflows'), listGraphs()])
    .then(([workflows, graphs]) => setState({ workflows, graphs: graphs.map(normalizeGraph), error: '' }))
    .catch((err) => setState((s) => ({ ...s, error: `Could not read the workflows: ${err.message}` }))), [])
  useEffect(() => {
    refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [refresh])
  const save = useCallback(async ({ id, name, graph_id, priority, robot_type = null, blocks }) => {
    await api(`/api/c2/workflows/${id}`, { method: 'PUT', json: { name, graph_id, priority, robot_type, blocks } })
    refresh()
  }, [refresh])
  const remove = useCallback(async (id) => {
    await api(`/api/c2/workflows/${id}`, { method: 'DELETE' })
    refresh()
  }, [refresh])
  return { ...state, refresh, save, remove }
}
