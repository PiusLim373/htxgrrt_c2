// Robot commands from the C2 page. The browser never commands a robot itself
// (c2_revamp.md 3.2): c2_fleet sends them over MQTT. Each resolves with c2_fleet's answer
// ({success, message}, or a run) and rejects with its `detail`.
import { api } from './api'

const robotUrl = (robotId, path) => `/api/fleet/robots/${encodeURIComponent(robotId)}${path}`
const post = (robotId, path, json) => api(robotUrl(robotId, path), { method: 'POST', json })

export const relocalize = (robotId, { map, x, y, yaw }) => post(robotId, '/relocalize', { map_id: map, x, y, yaw })
export const setPaused = (robotId, paused) => post(robotId, '/pause', { paused })
export const cancel = (robotId) => post(robotId, '/cancel')
export const release = (robotId) => post(robotId, '/release')
// c2_fleet picks the nearest free charger and starts a run there
export const charge = (robotId) => post(robotId, '/charge')
export const takePhotos = (robotId, graphId, pinId) => post(robotId, '/photos', { graph_id: graphId, pin_id: pinId })
// body: { target_pin_id, mode: 'to' | 'through', photos, expect_stops }
export const startRun = (robotId, body) => post(robotId, '/runs', body)
