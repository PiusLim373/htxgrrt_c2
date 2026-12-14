import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { listGraphs, listRoutePhotos, saveGraph } from '../lib/c2Store'
import { normalizeGraph } from '../lib/c2Pins'

const DEBOUNCE_MS = 600
const RETRY_MS = 3000

// A graph's content as text, keys sorted, without its save time: two graphs are the same
// when these match.
function contentKey(g) {
  const { updatedAt, ...rest } = g // eslint-disable-line no-unused-vars
  return JSON.stringify(rest, (_, v) => (v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]]))
    : v))
}

// manual: saved only by save() (the Path Editor). Otherwise every change is saved shortly after
// it is made, and once more when the page closes.
// Manual mode also gives: dirtyIds (graphs that differ from their saved copy), save(id | graph),
// discard(id) (back to the saved copy) and rebase(id, fn) (apply fn to the saved copy too, for
// edits the editor makes by itself, which are not the user's changes).
export function useC2GraphStore({ manual = false } = {}) {
  const [graphs, setGraphs] = useState([])
  const [loaded, setLoaded] = useState(false)
  const [status, setStatus] = useState('loading')
  const [kick, setKick] = useState(0)

  const graphsRef = useRef(graphs)
  const dirtyRef = useRef(new Map())
  const versionRef = useRef(0)
  const inFlightRef = useRef(false)
  const retryTimerRef = useRef(null)
  const savedRef = useRef(new Map())
  const [savedTick, setSavedTick] = useState(0)

  useEffect(() => { graphsRef.current = graphs }, [graphs])

  useEffect(() => {
    let stopped = false
    let timer = null
    const attempt = () => {
      listGraphs()
        .then((raw) => {
          if (stopped) return
          const stored = raw.map(normalizeGraph)
          for (const g of stored) if (!savedRef.current.has(g.id)) savedRef.current.set(g.id, g)
          setSavedTick((t) => t + 1)
          setGraphs((prev) => [...stored, ...prev.filter((g) => !stored.some((s) => s.id === g.id))])
          setStatus(dirtyRef.current.size ? 'saving' : 'saved')
          setLoaded(true)
        })
        .catch((err) => {
          if (stopped) return
          console.warn('[C2] pin store unavailable:', err.message)
          setStatus('offline')
          timer = setTimeout(attempt, RETRY_MS)
        })
    }
    attempt()
    return () => { stopped = true; clearTimeout(timer) }
  }, [])

  const updateGraphs = useCallback((updater) => {
    setGraphs((prev) => {
      const next = updater(prev)
      if (next === prev) return prev
      const before = new Map(prev.map((g) => [g.id, g]))
      for (const g of next) {
        if (before.get(g.id) !== g) dirtyRef.current.set(g.id, ++versionRef.current)
      }
      return next
    })
  }, [])

  useEffect(() => {
    if (manual || !loaded || dirtyRef.current.size === 0) return
    setStatus((s) => (s === 'retrying' ? s : 'saving'))

    const timer = setTimeout(async () => {
      if (inFlightRef.current) return
      inFlightRef.current = true
      let failed = false
      for (const [id, version] of [...dirtyRef.current]) {
        const graph = graphsRef.current.find((g) => g.id === id)
        if (!graph) { dirtyRef.current.delete(id); continue }
        try {
          await saveGraph(graph)
          if (dirtyRef.current.get(id) === version) dirtyRef.current.delete(id)
        } catch (err) {
          failed = true
          console.warn(`[C2] saving graph ${graph.name} failed:`, err.message)
        }
      }
      inFlightRef.current = false

      if (failed) {
        setStatus('retrying')
        clearTimeout(retryTimerRef.current)
        retryTimerRef.current = setTimeout(() => setKick((k) => k + 1), RETRY_MS)
      } else if (dirtyRef.current.size) {
        setKick((k) => k + 1)
      } else {
        setStatus('saved')
      }
    }, DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [graphs, loaded, kick, manual])

  useEffect(() => {
    if (manual) return undefined
    const flushNow = () => {
      for (const id of dirtyRef.current.keys()) {
        const graph = graphsRef.current.find((g) => g.id === id)
        if (graph) saveGraph(graph, { keepalive: true }).catch(() => {})
      }
    }
    window.addEventListener('pagehide', flushNow)
    return () => {
      window.removeEventListener('pagehide', flushNow)
      clearTimeout(retryTimerRef.current)
      flushNow()
    }
  }, [manual])

  // -- manual mode -----------------------------------------------------------
  const dirtyIds = useMemo(() => {
    if (!manual) return NO_IDS
    const out = new Set()
    for (const g of graphs) {
      const saved = savedRef.current.get(g.id)
      if (!saved || contentKey(saved) !== contentKey(g)) out.add(g.id)
    }
    return out
  }, [manual, graphs, savedTick])

  // Saves one graph (by id, or the graph itself when it is not in state yet). Resolves true when saved.
  const save = useCallback(async (which) => {
    const graph = typeof which === 'string' ? graphsRef.current.find((g) => g.id === which) : which
    if (!graph) return false
    setStatus('saving')
    try {
      await saveGraph(graph)
      savedRef.current.set(graph.id, graph)
      dirtyRef.current.delete(graph.id)
      setSavedTick((t) => t + 1)
      setStatus('saved')
      return true
    } catch (err) {
      console.warn(`[C2] saving graph ${graph.name} failed:`, err.message)
      setStatus('failed')
      return false
    }
  }, [])

  // Back to the saved copy; a graph never saved goes away. Returns the saved copy or null.
  const discard = useCallback((id) => {
    const saved = savedRef.current.get(id) ?? null
    setGraphs((prev) => (saved ? prev.map((g) => (g.id === id ? saved : g)) : prev.filter((g) => g.id !== id)))
    dirtyRef.current.delete(id)
    return saved
  }, [])

  const rebase = useCallback((id, fn) => {
    const saved = savedRef.current.get(id)
    if (!saved) return
    savedRef.current.set(id, { ...saved, ...fn(saved) })
    setSavedTick((t) => t + 1)
  }, [])

  return { graphs, updateGraphs, status, dirtyIds, save, discard, rebase }
}

const NO_IDS = new Set()

// Photos C2 has taken of one route's own POIs: { pin_x: { takenAt, snapshots } }.
export function useRoutePhotos(routeId) {
  const [photos, setPhotos] = useState({})
  const reload = useCallback(() => {
    if (!routeId) { setPhotos({}); return }
    listRoutePhotos(routeId).then(setPhotos).catch(() => setPhotos({}))
  }, [routeId])
  useEffect(reload, [reload])
  return { photos, reload }
}
