// Maps: C2's own store (/api/maps2d), import from a robot, raw files for robots (/api/c2maps).
import express from 'express'
import multer from 'multer'
import { MAP_ID_RE } from './graphs.js'
import { MAP_NAME_RE, isPng, parseMapYaml } from './mapStore.js'

const ROBOT_TIMEOUT_MS = 10000
const C2MAP_FILE_RE = /^([0-9a-f-]{36})\.(png|yaml)$/

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 256 * 1024 * 1024 } })

function validMeta(meta) {
  return meta && typeof meta.resolution === 'number' && meta.resolution > 0
    && Array.isArray(meta.origin) && meta.origin.length >= 2 && meta.origin.every(Number.isFinite)
}

// graphs: Mongo collection, to refuse deleting a map a graph uses and to list who uses each map.
export function mapsRouter({ store, fleetUrl, graphs = null, fetchImpl = fetch }) {
  const router = express.Router()

  async function usedBy(mapId) {
    if (!graphs) return []
    const docs = await graphs.find({ maps: mapId }, { projection: { name: 1 } }).toArray()
    return docs.map((d) => d.name).sort()
  }

  // GET from a robot or the fleet; network failures and timeouts are 502
  async function fetchFrom(url, what) {
    let res
    try {
      res = await fetchImpl(url, { signal: AbortSignal.timeout(ROBOT_TIMEOUT_MS) })
    } catch (err) {
      throw new HttpError(502, `${what} not reachable: ${err.cause?.message ?? err.message}`)
    }
    if (res.status === 404) throw new HttpError(404, `${what}: not found`)
    if (!res.ok) throw new HttpError(502, `${what} answered ${res.status}`)
    return res
  }

  async function robotUiUrl(robotId) {
    if (!/^[A-Za-z0-9_]{1,64}$/.test(robotId ?? '')) throw new HttpError(400, 'bad robot_id')
    const robot = await (await fetchFrom(`${fleetUrl}/robots/${robotId}`, `robot ${robotId}`)).json()
    if (!robot.ui_url) throw new HttpError(409, `robot ${robotId} has not handshaken since C2 started`)
    return robot.ui_url
  }

  const fail = (res, err) => {
    const status = err instanceof HttpError ? err.status : 500
    if (status === 500) console.error('[c2_ui] maps:', err)
    res.status(status).json({ error: err.message })
  }

  router.get('/api/maps2d', async (_req, res) => {
    const maps = store.list()
    let docs = []
    try {
      docs = graphs ? await graphs.find({}, { projection: { name: 1, maps: 1 } }).toArray() : []
    } catch (err) {
      console.error('[c2_ui] maps: graphs not read:', err.message)
    }
    res.json(maps.map((m) => ({
      ...m, used_by: docs.filter((g) => g.maps?.includes(m.map_id)).map((g) => g.name).sort(),
    })))
  })

  // Upload a map: multipart png + yaml (map_server format) [+ name]. Always a new map_id.
  router.post('/api/maps2d/upload', upload.fields([{ name: 'png', maxCount: 1 }, { name: 'yaml', maxCount: 1 }]), (req, res) => {
    const png = req.files?.png?.[0]?.buffer
    const yamlBuf = req.files?.yaml?.[0]?.buffer
    if (!isPng(png)) return res.status(400).json({ error: 'png must be a PNG image' })
    if (!yamlBuf) return res.status(400).json({ error: 'no yaml uploaded' })
    const y = parseMapYaml(yamlBuf.toString('utf-8'))
    const meta = { resolution: y.resolution, origin: y.origin }
    if (!validMeta(meta)) return res.status(400).json({ error: 'yaml needs a resolution and an origin [x, y, yaw]' })
    const given = req.body?.name || (typeof y.name === 'string' ? y.name : '')
    if (given && !MAP_NAME_RE.test(given)) return res.status(400).json({ error: 'name must match [A-Za-z0-9_]+' })
    const entry = store.add({ png, name: given || 'uploaded', resolution: meta.resolution, origin: meta.origin })
    res.status(201).json({ map_id: entry.map_id, name: entry.name })
  })

  // Map editor Save: same map_id, new image + meta {resolution, origin}
  router.put('/api/maps2d/:id/image', upload.single('png'), (req, res) => {
    if (!MAP_ID_RE.test(req.params.id)) return res.status(400).json({ error: 'bad map_id' })
    if (!isPng(req.file?.buffer)) return res.status(400).json({ error: 'png must be a PNG image' })
    let meta
    try { meta = JSON.parse(req.body?.meta ?? '') } catch { meta = null }
    if (!validMeta(meta)) return res.status(400).json({ error: 'meta needs a resolution and an origin [x, y, yaw]' })
    const entry = store.replace(req.params.id, { png: req.file.buffer, resolution: meta.resolution, origin: meta.origin })
    if (!entry) return res.status(404).json({ error: 'map not found' })
    res.json({ map_id: entry.map_id, name: entry.name })
  })

  router.patch('/api/maps2d/:id', express.json(), (req, res) => {
    const name = req.body?.name
    if (!MAP_ID_RE.test(req.params.id)) return res.status(400).json({ error: 'bad map_id' })
    if (typeof name !== 'string' || !MAP_NAME_RE.test(name)) return res.status(400).json({ error: 'name must match [A-Za-z0-9_]+' })
    const entry = store.rename(req.params.id, name)
    if (!entry) return res.status(404).json({ error: 'map not found' })
    res.json({ map_id: entry.map_id, name: entry.name })
  })

  router.delete('/api/maps2d/:id', async (req, res) => {
    if (!MAP_ID_RE.test(req.params.id)) return res.status(400).json({ error: 'bad map_id' })
    try {
      const users = await usedBy(req.params.id)
      if (users.length) return res.status(409).json({ error: `used by ${users.join(', ')}`, used_by: users })
      if (!store.remove(req.params.id)) return res.status(404).json({ error: 'map not found' })
      res.status(204).end()
    } catch (err) {
      console.error('[c2_ui] map delete failed:', err.message)
      res.status(503).json({ error: 'graph store unavailable' })
    }
  })

  router.get('/api/maps2d/:id/image', (req, res) => {
    const file = store.filePath(req.params.id, 'png')
    if (!file) return res.status(MAP_ID_RE.test(req.params.id) ? 404 : 400).json({ error: 'map not found' })
    res.set('Cache-Control', 'no-store')
    res.sendFile(file)
  })

  router.get('/api/maps2d/:id/meta', (req, res) => {
    const entry = MAP_ID_RE.test(req.params.id) ? store.get(req.params.id) : null
    if (!entry) return res.status(404).json({ error: 'map not found', map_id: req.params.id })
    res.json(entry)
  })

  // A new map (e.g. a Path Editor stitch): multipart png + name + meta {resolution, origin}
  router.post('/api/maps2d', upload.single('png'), (req, res) => {
    const name = req.body?.name
    if (typeof name !== 'string' || !MAP_NAME_RE.test(name)) {
      return res.status(400).json({ error: 'name must match [A-Za-z0-9_]+' })
    }
    if (!req.file) return res.status(400).json({ error: 'no png uploaded' })
    let meta
    try { meta = JSON.parse(req.body?.meta ?? '') } catch { meta = null }
    if (!validMeta(meta)) return res.status(400).json({ error: 'meta needs a resolution and an origin [x, y, yaw]' })
    const entry = store.add({ png: req.file.buffer, name, resolution: meta.resolution, origin: meta.origin })
    res.status(201).json({ map_id: entry.map_id, name: entry.name })
  })

  router.get('/api/robots/:robotId/maps', async (req, res) => {
    try {
      const ui = await robotUiUrl(req.params.robotId)
      res.json(await (await fetchFrom(`${ui}/api/maps2d`, `robot ${req.params.robotId}`)).json())
    } catch (err) {
      fail(res, err)
    }
  })

  // Copy one robot map into the store under a new map_id. Both files are fetched before
  // anything is written, so a failure leaves the store as it was.
  router.post('/api/maps2d/import', express.json(), async (req, res) => {
    const { robot_id: robotId, map_id: mapId } = req.body ?? {}
    try {
      if (!MAP_ID_RE.test(mapId ?? '')) throw new HttpError(400, 'bad map_id')
      const ui = await robotUiUrl(robotId)
      const what = `map ${mapId} on ${robotId}`
      const meta = await (await fetchFrom(`${ui}/api/maps2d/${mapId}/meta`, what)).json()
      const png = Buffer.from(await (await fetchFrom(`${ui}/api/maps2d/${mapId}/image`, what)).arrayBuffer())
      if (!validMeta(meta)) throw new HttpError(502, `${what} has no resolution / origin`)
      const name = MAP_NAME_RE.test(meta.name ?? '') ? meta.name : 'imported'
      const entry = store.add({ png, name, resolution: meta.resolution, origin: meta.origin })
      res.status(201).json({ map_id: entry.map_id, name: entry.name, source_map_id: mapId })
    } catch (err) {
      fail(res, err)
    }
  })

  // Raw files for robots: <base_url>/<map_id>.png | .yaml (handshake reply)
  router.get('/api/c2maps/:file', (req, res) => {
    const m = C2MAP_FILE_RE.exec(req.params.file)
    if (!m || !MAP_ID_RE.test(m[1])) return res.status(400).json({ error: 'bad file name' })
    const file = store.filePath(m[1], m[2])
    if (!file) return res.status(404).json({ error: 'map not found' })
    res.set('Cache-Control', 'no-store')
    res.sendFile(file)
  })

  return router
}
