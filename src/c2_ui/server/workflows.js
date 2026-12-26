// Workflows, /api/c2/workflows: the skills an operator put together, tied to one graph.
// The shape is checked here; what is still missing (no waypoint yet, a deleted one) is the
// editor's to show (src/lib/wfCheck.js), so an unfinished workflow can be saved,
// but not an empty one.
import express from 'express'
import { GRAPH_ID_RE, PIN_ID_RE } from './graphs.js'

const WORKFLOW_ID_RE = /^w_[a-z0-9]{1,32}$/
const ROBOT_TYPE_RE = /^[A-Za-z0-9_-]{1,40}$/
const BLOCK_ID_RE = /^b_[a-z0-9]{1,32}$/
const MAX_BLOCKS = 200
const MAX_LEVELS = 5
const MAX_NAME = 80
const MAX_TEXT = 200
const MAX_NUMBER = 100000

const oneOf = (...values) => (v) => values.includes(v)
const text = (v) => typeof v === 'string' && v.length <= MAX_TEXT
const count = (v) => Number.isInteger(v) && v >= 0 && v <= MAX_NUMBER
const bool = (v) => typeof v === 'boolean'
const onFail = oneOf('intervene', 'retry', 'skip', 'fail')
const DETECT = ['intrusion', 'fire']

const TYPES = {
  repeat: { p: { times: count }, lane: true },
  wait: { p: { sec: count } },
  ask: { p: { text } },
  notify: { p: { text } },
  goto: {
    p: {
      pin: (v) => v === null || (typeof v === 'string' && PIN_ID_RE.test(v)),
      pin_name: text, mode: oneOf('through', 'to'), on_fail: onFail,
    },
  },
  photos: { p: { on_fail: onFail } },
  va: {
    p: {
      on: bool, next: oneOf('intervene', 'report'),
      detect: (v) => Array.isArray(v) && v.length <= DETECT.length && v.every((d) => DETECT.includes(d)),
    },
    lane: true,
    takes: ['sound', 'photos', 'notify'],
  },
  sound: { p: { on: bool, clip: oneOf('siren', 'announcement', 'chime'), play: oneOf('once', 'loop', 'until_resolved') } },
}

// The blocks with only known settings; throws an Error saying what is wrong
function cleanBlocks(blocks, seen = new Set(), level = 1, takes = null) {
  if (!Array.isArray(blocks)) throw new Error('blocks must be an array')
  if (blocks.length && level > MAX_LEVELS) throw new Error(`skills can be at most ${MAX_LEVELS} levels deep`)
  return blocks.map((b) => {
    const type = typeof b?.type === 'string' && Object.hasOwn(TYPES, b.type) ? TYPES[b.type] : null
    if (!type) throw new Error('unknown skill')
    if (takes && !takes.includes(b.type)) throw new Error(`${b.type} cannot go in the anomaly lane`)
    if (typeof b.id !== 'string' || !BLOCK_ID_RE.test(b.id) || seen.has(b.id)) throw new Error('bad or repeated skill id')
    seen.add(b.id)
    if (seen.size > MAX_BLOCKS) throw new Error(`a workflow can have at most ${MAX_BLOCKS} skills`)
    if (Boolean(type.lane) !== (b.blocks !== undefined)) throw new Error(`${b.type}: wrong lane`)
    const p = {}
    for (const [key, ok] of Object.entries(type.p)) {
      if (!ok(b.p?.[key])) throw new Error(`${b.type}: bad ${key}`)
      p[key] = b.p[key]
    }
    return { id: b.id, type: b.type, p, ...(type.lane && { blocks: cleanBlocks(b.blocks, seen, level + 1, type.takes) }) }
  })
}

function cleanWorkflow(body) {
  const name = typeof body?.name === 'string' ? body.name.trim() : ''
  if (!name || name.length > MAX_NAME) throw new Error(`name must be 1 to ${MAX_NAME} characters`)
  if (typeof body.graph_id !== 'string' || !GRAPH_ID_RE.test(body.graph_id)) throw new Error('a workflow needs a graph')
  if (!Number.isInteger(body.priority) || body.priority < 0 || body.priority > 100) throw new Error('priority must be 0 to 100')
  const robotType = body.robot_type ?? null   // null: any robot
  if (robotType !== null && (typeof robotType !== 'string' || !ROBOT_TYPE_RE.test(robotType))) throw new Error('bad robot type')
  const blocks = cleanBlocks(body.blocks)
  if (!blocks.length) throw new Error('add at least one skill')
  return { name, graph_id: body.graph_id, priority: body.priority, robot_type: robotType, blocks }
}

const toApi = ({ _id, name, graph_id, priority, robot_type = null, blocks, updatedAt }) => ({ id: _id, name, graph_id, priority, robot_type, blocks, updatedAt })

export function workflowsRouter(workflows) {
  const router = express.Router()
  router.use(express.json({ limit: '1mb' }))
  const unavailable = (res, what, err) => {
    console.error(`[c2_ui] workflow ${what} failed:`, err.message)
    res.status(503).json({ error: 'workflow store unavailable' })
  }
  router.param('id', (_req, res, next, id) => (WORKFLOW_ID_RE.test(id) ? next() : res.status(400).json({ error: 'bad workflow id' })))

  router.get('/workflows', async (_req, res) => {
    try {
      res.json((await workflows.find({}).sort({ updatedAt: -1 }).toArray()).map(toApi))
    } catch (err) { unavailable(res, 'list', err) }
  })

  router.put('/workflows/:id', async (req, res) => {
    let clean
    try { clean = cleanWorkflow(req.body) } catch (err) { return res.status(400).json({ error: err.message }) }
    const now = new Date().toISOString()
    try {
      await workflows.updateOne({ _id: req.params.id }, { $set: { ...clean, updatedAt: now }, $setOnInsert: { createdAt: now } }, { upsert: true })
      res.json({ id: req.params.id, updatedAt: now })
    } catch (err) { unavailable(res, 'save', err) }
  })

  router.delete('/workflows/:id', async (req, res) => {
    try {
      const { deletedCount } = await workflows.deleteOne({ _id: req.params.id })
      if (!deletedCount) return res.status(404).json({ error: 'unknown workflow' })
      res.status(204).end()
    } catch (err) { unavailable(res, 'delete', err) }
  })
  return router
}
