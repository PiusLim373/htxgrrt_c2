// A graph as one zip, to move it between C2s: graph.json + maps/<map_id>.png + .yaml.
// Upload checks everything before it writes anything; maps keep their map_id and bytes.
import express from 'express'
import multer from 'multer'
import { unzipSync, zipSync, strToU8 } from 'fflate'
import { GRAPH_ID_RE, MAP_ID_SRC, saveGraph, toApi, validateGraph } from './graphs.js'
import { MAP_NAME_RE, isPng, parseMapYaml } from './mapStore.js'

export const FORMAT = 'htxgrrt_graph'
export const VERSION = 1
const MAX_ZIP = 256 * 1024 * 1024
const MAX_UNPACKED = 1024 * 1024 * 1024
const MAP_ENTRY_RE = new RegExp(`^maps/(${MAP_ID_SRC})\\.(png|yaml)$`)

class PackageError extends Error {}

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_ZIP } })

const sameBytes = (a, b) => Buffer.from(a).equals(Buffer.from(b))

// The zip's graph and its map files; PackageError names what is wrong.
export function readPackage(buffer) {
  const bad = []
  let unpacked = 0
  let files
  try {
    files = unzipSync(new Uint8Array(buffer), {
      filter: (f) => {
        if (f.name.endsWith('/')) return false
        if (f.name !== 'graph.json' && !MAP_ENTRY_RE.test(f.name)) {
          bad.push(f.name)
          return false
        }
        unpacked += f.originalSize
        if (unpacked > MAX_UNPACKED) throw new PackageError('zip unpacks too large')
        return true
      },
    })
  } catch (err) {
    if (err instanceof PackageError) throw err
    throw new PackageError('not a zip file')
  }
  if (bad.length) throw new PackageError(`unexpected entries in the zip: ${bad.slice(0, 5).join(', ')}`)
  if (!files['graph.json']) throw new PackageError('graph.json missing')

  let doc
  try { doc = JSON.parse(Buffer.from(files['graph.json']).toString('utf-8')) } catch { doc = null }
  if (doc?.format !== FORMAT || doc?.version !== VERSION || typeof doc.graph !== 'object' || !doc.graph) {
    throw new PackageError(`graph.json is not a ${FORMAT} v${VERSION} file`)
  }
  const graph = doc.graph
  if (typeof graph.id !== 'string' || !GRAPH_ID_RE.test(graph.id)) throw new PackageError('bad graph id')

  const maps = {}
  for (const [name, data] of Object.entries(files)) {
    const m = MAP_ENTRY_RE.exec(name)
    if (m) (maps[m[1]] ??= {})[m[2]] = Buffer.from(data)
  }
  const error = validateGraph(graph, (id) => Boolean(maps[id]?.png && maps[id]?.yaml))
  if (error) throw new PackageError(error.startsWith('unknown map') ? `${error}: its png and yaml must be in the zip` : error)
  const extra = Object.keys(maps).find((id) => !graph.maps.includes(id))
  if (extra) throw new PackageError(`unexpected entries in the zip: map ${extra} is not in the graph`)

  for (const id of graph.maps) {
    const { png, yaml } = maps[id]
    if (!isPng(png)) throw new PackageError(`map ${id}: png is not a PNG image`)
    const y = parseMapYaml(yaml.toString('utf-8'))
    if (!(typeof y.resolution === 'number' && y.resolution > 0) || !Array.isArray(y.origin) || !y.origin.every(Number.isFinite)) {
      throw new PackageError(`map ${id}: yaml needs a resolution and an origin`)
    }
    if (y.map_id != null && y.map_id !== id) throw new PackageError(`map ${id}: yaml says map_id ${y.map_id}`)
    if (y.name != null && !MAP_NAME_RE.test(String(y.name))) throw new PackageError(`map ${id}: bad name`)
    maps[id].name = y.name == null ? '' : String(y.name)
  }
  return { graph, maps }
}

// graphs: Mongo collection; store: the map store.
export function graphPackageRouter({ graphs, store }) {
  const router = express.Router()

  router.get('/graphs/:id/package', async (req, res) => {
    const { id } = req.params
    if (!GRAPH_ID_RE.test(id)) return res.status(400).json({ error: 'bad graph id' })
    try {
      const doc = await graphs.findOne({ _id: id, deletedAt: null })
      if (!doc) return res.status(404).json({ error: 'unknown graph' })
      const { updatedAt: _u, ...graph } = toApi(doc)
      const entries = { 'graph.json': strToU8(JSON.stringify({ format: FORMAT, version: VERSION, graph }, null, 2)) }
      for (const m of graph.maps) {
        const files = store.rawFiles(m)
        if (!files) return res.status(409).json({ error: `map ${m} of this graph is missing from C2` })
        entries[`maps/${m}.png`] = new Uint8Array(files.png)
        entries[`maps/${m}.yaml`] = new Uint8Array(files.yaml)
      }
      res.set('Content-Type', 'application/zip')
      res.set('Content-Disposition', `attachment; filename="${graph.name}.zip"`)
      res.send(Buffer.from(zipSync(entries)))
    } catch (err) {
      console.error(`[c2_ui] graph ${id} package failed:`, err.message)
      res.status(503).json({ error: 'graph store unavailable' })
    }
  })

  // ?dry_run=1: what would change, nothing written. Otherwise maps first, then the graph.
  router.post('/graphs/package', upload.single('file'), async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'no zip uploaded' })
    let pkg
    try {
      pkg = readPackage(req.file.buffer)
    } catch (err) {
      if (err instanceof PackageError) return res.status(400).json({ error: err.message })
      throw err
    }
    const { graph, maps } = pkg
    try {
      const others = await graphs.find({ _id: { $ne: graph.id }, maps: { $in: graph.maps } },
        { projection: { name: 1, maps: 1 } }).toArray()
      const summary = graph.maps.map((id) => {
        const have = store.rawFiles(id)
        const state = !have ? 'new'
          : sameBytes(have.png, maps[id].png) && sameBytes(have.yaml, maps[id].yaml) ? 'same' : 'differs'
        const usedBy = others.filter((g) => g.maps.includes(id)).map((g) => g.name).sort()
        return { map_id: id, name: maps[id].name, state, used_by: usedBy }
      })
      if (req.query.dry_run) {
        const exists = Boolean(await graphs.findOne({ _id: graph.id }, { projection: { _id: 1 } }))
        return res.json({ graph: { id: graph.id, name: graph.name, exists }, maps: summary })
      }
      for (const m of summary) {
        if (m.state !== 'same') store.putRaw(m.map_id, maps[m.map_id].png, maps[m.map_id].yaml)
      }
      await saveGraph(graphs, graph.id, graph)
      res.json({ id: graph.id, name: graph.name })
    } catch (err) {
      console.error('[c2_ui] graph upload failed:', err.message)
      res.status(503).json({ error: 'graph store unavailable' })
    }
  })

  return router
}
