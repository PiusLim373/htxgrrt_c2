import { api } from '../lib/api'

// The fleet in c2_fleet (/api/fleet): robots register by calling C2, then the user adds them.
export const listPending = (ip) => api(`/api/fleet/pending${ip ? `?ip=${encodeURIComponent(ip)}` : ''}`)
export const addRobot = (ip) => api('/api/fleet/robots', { method: 'POST', json: { ip } })
export const acceptIp = (robotId) => api(`/api/fleet/robots/${encodeURIComponent(robotId)}/accept-ip`, { method: 'POST' })
export const deleteRobot = (robotId) => api(`/api/fleet/robots/${encodeURIComponent(robotId)}`, { method: 'DELETE' })

// Routes: c2_fleet plans them (the browser only shows them) and runs them.
export const planPreview = (robotId, targetPinId) =>
  api(`/api/fleet/robots/${encodeURIComponent(robotId)}/plan`, { method: 'POST', json: { target_pin_id: targetPinId } })
export const listRuns = (robotId, limit = 20) =>
  api(`/api/fleet/runs?robot_id=${encodeURIComponent(robotId)}&limit=${limit}`)

// The event log (c2_fleet /logs): filtered pages, newest first.
export const listLogs = (query) => api(`/api/fleet/logs?${query}`)
export const logsMeta = () => api('/api/fleet/logs/meta')
export const setLogRetention = (days) => api('/api/fleet/logs/retention', { method: 'PUT', json: { days } })
