// Route graphs, /api/c2/graphs. Ported from tmms_ws app/tmms_c2/c2_backend.js; every map
// reference is a map_id (C2's map store), names are labels only.
import express from 'express'

export const MAP_ID_SRC = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
export const MAP_ID_RE = new RegExp(`^${MAP_ID_SRC}$`)
export const GRAPH_ID_RE = /^g_[a-z0-9]{1,32}$/
// Mapping points carry their map (poi_3@<map_id>), since one graph spans several maps.
const PIN_ID_SRC = `pin_[a-z0-9_]{1,64}|poi_\\d{1,9}(?:@${MAP_ID_SRC})?`
export const PIN_ID_RE = new RegExp(`^(?:${PIN_ID_SRC})$`)
const NAME_RE = /^[A-Za-z0-9_]{1,128}$/
const PIN_TYPES = new Set(['action', 'simple', 'home', 'charger', 'staging', 'map_switch'])
const MAX_PINS = 2000
const LINK_KEY_RE = new RegExp(`^(?:${PIN_ID_SRC})\\|(?:${PIN_ID_SRC})$`)
const MAX_MAPS = 50
const MAX_LINKS = 10000
// Mapping POIs (from the map files) hidden on one route; the map files are not touched.
const MAPPED_POI_RE = new RegExp(`^poi_\\d{1,9}@${MAP_ID_SRC}$`)

// A map switch's partner: the id of a map switch on another map of the same graph, or null.
function validPair(pair) {
  return pair == null || (typeof pair === 'string' && PIN_ID_RE.test(pair))
}

// Who places a switch pair's second pin (c2_ui src/lib/c2PairMatch.js); unset = not chosen.
const MATCHES = new Set(['lead', 'follow', 'off'])

// How far each map is turned on screen, in degrees: display only, shared by Path Editor and C2.
function validRotations(r) {
  if (r == null) return true
  if (typeof r !== 'object' || Array.isArray(r)) return false
  const entries = Object.entries(r)
  return entries.length <= MAX_MAPS && entries.every(([k, v]) => MAP_ID_RE.test(k)
    && typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 360)
}

// How map `from` sits on map `to` ("from|to"), found by matching their walls in the Path
// Editor: { turn (rad), tx, ty (m), score (0..1) }.
function validAlignments(a) {
  if (a == null) return true
  if (typeof a !== 'object' || Array.isArray(a)) return false
  const entries = Object.entries(a)
  const num = (v) => typeof v === 'number' && Number.isFinite(v)
  return entries.length <= MAX_MAPS * MAX_MAPS && entries.every(([k, v]) => {
    const [from, to] = k.split('|')
    return MAP_ID_RE.test(from ?? '') && MAP_ID_RE.test(to ?? '') && v && typeof v === 'object'
      && num(v.turn) && num(v.tx) && num(v.ty) && (v.score == null || num(v.score))
  })
}

function validPin(p) {
  return p && typeof p === 'object' && !Array.isArray(p)
    && typeof p.id === 'string' && PIN_ID_RE.test(p.id)
    && PIN_TYPES.has(p.type)
    && Number.isFinite(p.x) && Number.isFinite(p.y)
    && typeof p.map === 'string' && MAP_ID_RE.test(p.map)
    && validPair(p.pair)
    && (p.match == null || MATCHES.has(p.match))
}

// The graph's own fields; error text, or null when valid. hasMap(map_id): does C2 have it.
export function validateGraph(body, hasMap = () => true) {
  const { name, maps, pins, links = [], rotations = {}, hiddenPois = [], alignments = {} } = body ?? {}
  if (typeof name !== 'string' || !NAME_RE.test(name)) return 'name must match [A-Za-z0-9_]+'
  if (!Array.isArray(maps) || maps.length > MAX_MAPS
      || !maps.every((m) => typeof m === 'string' && MAP_ID_RE.test(m))) {
    return 'maps must be an array of map_ids'
  }
  const unknown = maps.find((m) => !hasMap(m))
  if (unknown) return `unknown map ${unknown}`
  if (!Array.isArray(pins) || pins.length > MAX_PINS || !pins.every(validPin)
      || !pins.every((p) => maps.includes(p.map))) {
    return 'pins must be an array of {id, type, map (map_id), x, y}, each on one of the maps'
  }
  if (!Array.isArray(hiddenPois) || hiddenPois.length > MAX_PINS
      || !hiddenPois.every((h) => typeof h === 'string' && MAPPED_POI_RE.test(h))) {
    return 'hiddenPois must be an array of mapping POI ids (poi_<n>@<map_id>)'
  }
  if (!validAlignments(alignments)) return 'alignments must map "<map_id>|<map_id>" to {turn, tx, ty, score}'
  if (!validRotations(rotations)) return 'rotations must map map_ids to degrees'
  if (!Array.isArray(links) || links.length > MAX_LINKS
      || !links.every((k) => typeof k === 'string' && LINK_KEY_RE.test(k))) {
    return 'links must be an array of "idA|idB" keys'
  }
  return null
}

// Upsert a validated graph; pins it no longer has are kept as deletedPins.
export async function saveGraph(graphs, id, body) {
  const { name, maps, pins, links = [], rotations = {}, hiddenPois = [], alignments = {} } = body
  const now = new Date().toISOString()
  const stored = await graphs.findOne({ _id: id }, { projection: { pins: 1 } })
  const keep = new Set(pins.map((p) => p.id))
  const removed = (stored?.pins ?? [])
    .filter((p) => !keep.has(p.id))
    .map((p) => ({ ...p, deletedAt: now }))
  await graphs.updateOne(
    { _id: id },
    {
      $set: { name, maps, pins, links, rotations, hiddenPois, alignments, updatedAt: now },
      $setOnInsert: { createdAt: now, deletedAt: null },
      ...(removed.length && { $push: { deletedPins: { $each: removed } } }),
    },
    { upsert: true },
  )
  return { updatedAt: now, deletedPins: removed.length }
}

export function toApi(doc) {
  return {
    id: doc._id,
    name: doc.name,
    maps: doc.maps,
    rotations: doc.rotations ?? {},
    hiddenPois: doc.hiddenPois ?? [],
    alignments: doc.alignments ?? {},
    pins: doc.pins,
    links: doc.links ?? [],
    updatedAt: doc.updatedAt,
  }
}

// settings: Mongo collection holding { _id: 'active_graph', graph_id } (c2_fleet reads it).
// store: the map store, so a graph only names maps C2 has.
// missions: c2_fleet's; the graph can't change under one that is still going.
export function graphsRouter(graphs, { settings, store, missions } = {}) {
  const router = express.Router()
  router.use(express.json({ limit: '2mb' }))
  const activeId = async () => (await settings?.findOne({ _id: 'active_graph' }))?.graph_id ?? null

  // The one graph every robot uses: its maps go to robots at handshake.
  router.get('/active-graph', async (_req, res) => {
    try {
      const id = await activeId()
      const doc = id ? await graphs.findOne({ _id: id, deletedAt: null }, { projection: { name: 1 } }) : null
      res.json({ graph_id: doc ? id : null, name: doc?.name ?? null })
    } catch (err) {
      console.error('[c2_ui] active graph read failed:', err.message)
      res.status(503).json({ error: 'graph store unavailable' })
    }
  })

  router.put('/active-graph', async (req, res) => {
    const id = req.body?.graph_id
    if (typeof id !== 'string' || !GRAPH_ID_RE.test(id)) return res.status(400).json({ error: 'bad graph id' })
    try {
      const doc = await graphs.findOne({ _id: id, deletedAt: null }, { projection: { name: 1 } })
      if (!doc) return res.status(404).json({ error: 'unknown graph' })
      if (missions && await activeId() !== id) {
        const live = await missions.countDocuments({ state: { $in: ['queued', 'running', 'paused'] } })
        if (live) {
          return res.status(409).json({ error: `${live} mission${live === 1 ? ' is' : 's are'} still queued, running or paused on the active graph: finish or cancel ${live === 1 ? 'it' : 'them'} first` })
        }
      }
      await settings.updateOne({ _id: 'active_graph' }, { $set: { graph_id: id } }, { upsert: true })
      res.json({ graph_id: id, name: doc.name })
    } catch (err) {
      console.error('[c2_ui] activate failed:', err.message)
      res.status(503).json({ error: 'graph store unavailable' })
    }
  })

  router.delete('/graphs/:id', async (req, res) => {
    const { id } = req.params
    if (!GRAPH_ID_RE.test(id)) return res.status(400).json({ error: 'bad graph id' })
    try {
      if (await activeId() === id) {
        return res.status(409).json({ error: 'the active graph cannot be deleted: activate another one first' })
      }
      const { deletedCount } = await graphs.deleteOne({ _id: id })
      if (!deletedCount) return res.status(404).json({ error: 'unknown graph' })
      res.status(204).end()
    } catch (err) {
      console.error(`[c2_ui] graph ${id} delete failed:`, err.message)
      res.status(503).json({ error: 'graph store unavailable' })
    }
  })

  router.get('/graphs', async (_req, res) => {
    try {
      const docs = await graphs
        .find({ deletedAt: null }, { projection: { deletedPins: 0 } })
        .sort({ createdAt: 1 })
        .toArray()
      res.json(docs.map(toApi))
    } catch (err) {
      console.error('[c2_ui] graphs list failed:', err.message)
      res.status(503).json({ error: 'graph store unavailable' })
    }
  })

  router.put('/graphs/:id', async (req, res) => {
    const { id } = req.params
    if (!GRAPH_ID_RE.test(id)) return res.status(400).json({ error: 'bad graph id' })
    const error = validateGraph(req.body, (m) => !store || Boolean(store.get(m)))
    if (error) return res.status(400).json({ error })
    try {
      res.json({ id, ...await saveGraph(graphs, id, req.body) })
    } catch (err) {
      console.error(`[c2_ui] graph ${id} save failed:`, err.message)
      res.status(503).json({ error: 'graph store unavailable' })
    }
  })

  return router
}
