// Photos C2 took of a route's own POIs, read only (c2_fleet writes them):
//   GET /api/route-photos/:graphId             index.json, {} when none
//   GET /api/route-photos/:graphId/file/:file  one photo
import express from 'express'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

const ID_RE = /^[A-Za-z0-9_@.-]{1,128}$/
const FILE_RE = /^[A-Za-z0-9_@.-]{1,200}\.(jpg|png)$/
export const okId = (s) => ID_RE.test(s) && !s.includes('..')
export const okFile = (s) => FILE_RE.test(s) && !s.includes('..')

export function routePhotosRouter({ photosDir }) {
  const router = express.Router()

  router.get('/api/route-photos/:graphId', async (req, res) => {
    const { graphId } = req.params
    if (!okId(graphId)) return res.status(400).json({ error: 'bad graph id' })
    try {
      const index = JSON.parse(await readFile(path.join(photosDir, graphId, 'index.json'), 'utf8'))
      return res.json(index && typeof index === 'object' && !Array.isArray(index) ? index : {})
    } catch {
      return res.json({})
    }
  })

  router.get('/api/route-photos/:graphId/file/:file', (req, res) => {
    const { graphId, file } = req.params
    if (!okId(graphId) || !okFile(file)) return res.status(400).json({ error: 'bad name' })
    res.sendFile(file, { root: path.join(photosDir, graphId), dotfiles: 'deny' }, (err) => {
      if (err && !res.headersSent) res.status(404).json({ error: 'no such photo' })
    })
  })

  return router
}
