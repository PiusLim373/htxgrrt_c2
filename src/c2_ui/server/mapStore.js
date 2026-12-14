// C2's map store: <dir>/<map_id>.png + .yaml, the same layout and yaml text as a robot's
// (goaway_ui ui_backend.js, map_manager map_store.py), so robots can load the files as they are.
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { MAP_ID_RE } from './graphs.js'

export const MAP_NAME_RE = /^[A-Za-z0-9_]+$/
// map_server: occ = (255 - pixel) / 255; same thresholds as the robots
const MAP_FREE_THRESH = 0.15
const MAP_OCCUPIED_THRESH = 0.65

const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')

// Flat `key: value` + `origin: [x, y, yaw]` + # comments: all a map yaml holds.
export function parseMapYaml(text) {
  const out = {}
  for (const rawLine of text.split('\n')) {
    const line = rawLine.replace(/\s+#.*$/, '').trim()
    if (!line || line.startsWith('#') || line.startsWith('-')) continue
    const sep = line.indexOf(':')
    if (sep < 0) continue
    const key = line.slice(0, sep).trim()
    const value = line.slice(sep + 1).trim()
    if (!key) continue
    if (value.startsWith('[') && value.endsWith(']')) {
      out[key] = value.slice(1, -1).split(',').map((v) => Number(v.trim()))
    } else if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      out[key] = value.slice(1, -1)
    } else {
      out[key] = value !== '' && !Number.isNaN(Number(value)) ? Number(value) : value
    }
  }
  return out
}

export function mapYamlText({ mapId, name, createdAt, resolution, origin }) {
  const [ox = 0, oy = 0, oyaw = 0] = origin
  return [
    `image: ${mapId}.png`,
    'mode: trinary',
    `resolution: ${resolution}`,
    `origin: [${ox}, ${oy}, ${oyaw}]`,
    'negate: 0',
    `occupied_thresh: ${MAP_OCCUPIED_THRESH}`,
    `free_thresh: ${MAP_FREE_THRESH}`,
    `map_id: ${mapId}`,
    `name: '${name}'`,
    `created_at: '${createdAt}'`,
  ].join('\n') + '\n'
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
export const isPng = (buf) => Buffer.isBuffer(buf) && buf.length >= 24 && buf.subarray(0, 8).equals(PNG_SIGNATURE)

// Width / height from the PNG's IHDR (big-endian at 16 / 20), without decoding it.
export function pngSize(buf) {
  if (buf.length < 24 || buf.toString('ascii', 1, 4) !== 'PNG') return null
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
}

function readPngSize(file) {
  let fd
  try {
    fd = fs.openSync(file, 'r')
    const header = Buffer.alloc(24)
    fs.readSync(fd, header, 0, 24, 0)
    return pngSize(header)
  } catch {
    return null
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

// tmp + rename, so no reader sees half a file
function writeAtomic(file, data) {
  fs.writeFileSync(`${file}.tmp`, data)
  fs.renameSync(`${file}.tmp`, file)
}

export function createMapStore(dir) {
  const filePath = (id, ext) => {
    if (!MAP_ID_RE.test(id) || (ext !== 'png' && ext !== 'yaml')) return null
    const file = path.join(dir, `${id}.${ext}`)
    return fs.existsSync(file) ? file : null
  }

  // A map is the pair: half of one is not listed
  const get = (id) => {
    const png = filePath(id, 'png')
    const yaml = filePath(id, 'yaml')
    if (!png || !yaml) return null
    let meta
    try {
      meta = parseMapYaml(fs.readFileSync(yaml, 'utf-8'))
    } catch {
      return null
    }
    const size = readPngSize(png)
    const stat = fs.statSync(png)
    return {
      map_id: id,
      name: meta.name == null ? '' : String(meta.name),
      source: 'c2',
      created_at: typeof meta.created_at === 'string' ? meta.created_at : null,
      pngBytes: stat.size,
      mtime: stat.mtime.toISOString(),
      width: size?.width ?? null,
      height: size?.height ?? null,
      resolution: typeof meta.resolution === 'number' ? meta.resolution : null,
      origin: Array.isArray(meta.origin) ? meta.origin : null,
    }
  }

  // Newest first by name, then created_at (as the robot lists)
  const list = () => {
    if (!fs.existsSync(dir)) return []
    const ids = fs.readdirSync(dir).filter((f) => f.endsWith('.png')).map((f) => f.slice(0, -4))
      .filter((id) => MAP_ID_RE.test(id))
    return ids.map(get).filter(Boolean)
      .sort((a, b) => b.name.localeCompare(a.name) || (b.created_at ?? '').localeCompare(a.created_at ?? ''))
  }

  // A new map with a new id: png first, yaml last, so a crash leaves no listed half-map
  const add = ({ png, name, resolution, origin }) => {
    const mapId = randomUUID()
    fs.mkdirSync(dir, { recursive: true })
    writeAtomic(path.join(dir, `${mapId}.png`), png)
    writeAtomic(path.join(dir, `${mapId}.yaml`), mapYamlText({ mapId, name, createdAt: nowIso(), resolution, origin }))
    return get(mapId)
  }

  const yamlOf = (id) => parseMapYaml(fs.readFileSync(path.join(dir, `${id}.yaml`), 'utf-8'))
  const yamlFields = (id, y) => ({
    mapId: id,
    name: y.name == null ? '' : String(y.name),
    createdAt: typeof y.created_at === 'string' ? y.created_at : nowIso(),
    resolution: y.resolution,
    origin: Array.isArray(y.origin) ? y.origin : [0, 0, 0],
  })

  // Same map_id, new image (map editor Save): name and created_at kept. null if no such map.
  const replace = (id, { png, resolution, origin }) => {
    if (!get(id)) return null
    const y = yamlFields(id, yamlOf(id))
    writeAtomic(path.join(dir, `${id}.png`), png)
    writeAtomic(path.join(dir, `${id}.yaml`), mapYamlText({ ...y, resolution, origin }))
    return get(id)
  }

  const rename = (id, name) => {
    if (!get(id)) return null
    writeAtomic(path.join(dir, `${id}.yaml`), mapYamlText({ ...yamlFields(id, yamlOf(id)), name }))
    return get(id)
  }

  // yaml first, so a crash never leaves a listed half-map
  const remove = (id) => {
    if (!get(id)) return false
    fs.rmSync(path.join(dir, `${id}.yaml`), { force: true })
    fs.rmSync(path.join(dir, `${id}.png`), { force: true })
    return true
  }

  // Files exactly as given (graph zip upload), so their hash matches the source C2's
  const putRaw = (id, png, yaml) => {
    fs.mkdirSync(dir, { recursive: true })
    writeAtomic(path.join(dir, `${id}.png`), png)
    writeAtomic(path.join(dir, `${id}.yaml`), yaml)
    return get(id)
  }

  const rawFiles = (id) => (get(id)
    ? { png: fs.readFileSync(path.join(dir, `${id}.png`)), yaml: fs.readFileSync(path.join(dir, `${id}.yaml`)) }
    : null)

  return { list, get, filePath, add, replace, rename, remove, putRaw, rawFiles }
}
