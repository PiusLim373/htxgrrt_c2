// c2_ui: serves the C2 app (dist/) and its API. Run: node server/c2_backend.js
//
//   /api/health          mongo + c2_fleet
//   /api/c2/graphs       route graphs (graphs.js)
//   /api/c2/workflows    workflows, each tied to a graph (workflows.js)
//   /api/maps2d, /api/robots/:id/maps, /api/c2maps   C2's map store (maps.js)
//   /api/route-photos    photos of route POIs, written by c2_fleet (routePhotos.js)
//   /api/assistant       the chat with the local LLM (assistant.js)
//   /api/fleet/*         proxied to c2_fleet (HTTP + websocket)
import express from 'express'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { MongoClient } from 'mongodb'
import { createProxyMiddleware } from 'http-proxy-middleware'
import { graphsRouter } from './graphs.js'
import { graphPackageRouter } from './graphPackage.js'
import { createMapStore } from './mapStore.js'
import { mapsRouter } from './maps.js'
import { routePhotosRouter } from './routePhotos.js'
import { workflowsRouter } from './workflows.js'
import { assistantRouter } from './assistant.js'

const HEALTH_TIMEOUT_MS = 2000

async function fleetUp(fleetUrl) {
  try {
    const res = await fetch(`${fleetUrl}/health`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) })
    return res.ok || res.status === 503   // 503 = fleet up, its own deps down
  } catch {
    return false
  }
}

export async function createApp({ mongoUrl, db, mapsDir, photosDir = '/data/photos', fleetUrl, distDir = null, assistant = null }) {
  const client = new MongoClient(mongoUrl, { serverSelectionTimeoutMS: 3000 })
  const database = client.db(db)
  const app = express()

  // Robots and the browser reach c2_fleet through here; x-forwarded-* give it their address
  const fleetProxy = createProxyMiddleware({
    target: fleetUrl,
    pathFilter: '/api/fleet',
    pathRewrite: { '^/api/fleet': '' },
    xfwd: true,
    ws: true,
    logger: console,
    on: {
      error: (err, _req, res) => {
        if (res && typeof res.status === 'function' && !res.headersSent) {
          res.status(502).json({ error: `c2_fleet not reachable: ${err.message}` })
        } else {
          res?.destroy?.()
        }
      },
    },
  })
  app.use(fleetProxy)

  app.get('/api/health', async (_req, res) => {
    const [mongo, fleet] = await Promise.all([
      database.command({ ping: 1 }).then(() => true, () => false),
      fleetUp(fleetUrl),
    ])
    const ok = mongo && fleet
    res.status(ok ? 200 : 503).json({ ok, mongo, fleet })
  })

  const store = createMapStore(mapsDir)
  const graphs = database.collection('graphs')
  app.use('/api/c2', graphsRouter(graphs, { settings: database.collection('settings'), store, missions: database.collection('missions') }))
  app.use('/api/c2', graphPackageRouter({ graphs, store }))
  app.use('/api/c2', workflowsRouter(database.collection('workflows')))
  app.use(mapsRouter({ store, fleetUrl, graphs }))
  app.use(routePhotosRouter({ photosDir }))

  if (assistant) app.use('/api/assistant', assistantRouter({ db: database, store, fleetUrl, photosDir, ...assistant }))

  if (distDir) {
    app.use(express.static(distDir, { extensions: ['html'] }))
  }

  return { app, fleetProxy, db: database, close: () => client.close() }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const port = Number(process.env.C2_PORT || 3010)
  const { app, fleetProxy } = await createApp({
    mongoUrl: process.env.MONGO_URL || 'mongodb://127.0.0.1:27017',
    db: process.env.C2_DB || 'c2',
    mapsDir: process.env.MAPS_DIR || '/data/maps',
    photosDir: process.env.PHOTOS_DIR || '/data/photos',
    fleetUrl: `http://127.0.0.1:${process.env.C2_FLEET_PORT || 3002}`,
    distDir: path.join(here, '..', 'dist'),
    assistant: {
      dir: process.env.C2_LLM_DIR || '/app/c2_llm',
      timeZone: process.env.C2_TZ || undefined,
      warm: true,
      llm: {
        url: process.env.C2_LLM_URL || 'http://127.0.0.1:11434',
        model: process.env.C2_LLM_MODEL || 'qwen3.8:27b',
        think: process.env.C2_LLM_THINK || 'low',
        context: Number(process.env.C2_LLM_CONTEXT || 32768),
      },
    },
  })
  const server = app.listen(port, '0.0.0.0', () => console.log(`[c2_ui] listening on :${port}`))
  server.on('upgrade', fleetProxy.upgrade)
}
