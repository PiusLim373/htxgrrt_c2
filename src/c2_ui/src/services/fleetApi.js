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

// Missions and schedules (c2_fleet /missions, /schedules).
const mission = (id, verb, json = {}) => api(`/api/fleet/missions/${encodeURIComponent(id)}/${verb}`, { method: 'POST', json })
export const createMission = (json) => api('/api/fleet/missions', { method: 'POST', json })
export const missionCandidates = (json) => api('/api/fleet/missions/candidates', { method: 'POST', json })
export const lastWorkflow = () => api('/api/fleet/missions/last-workflow')
export const getMission = (id) => api(`/api/fleet/missions/${encodeURIComponent(id)}`)
export const listMissions = (query) => api(`/api/fleet/missions?${query}`)
export const pauseMission = (id) => mission(id, 'pause')
export const resumeMission = (id, skip = false, why = '') => mission(id, 'resume', { skip, why })
export const cancelMission = (id, why = '') => mission(id, 'cancel', { why })

export const listSchedules = () => api('/api/fleet/schedules')
export const saveSchedule = (id, json) => api(`/api/fleet/schedules${id ? `/${id}` : ''}`, { method: id ? 'PUT' : 'POST', json })
export const deleteSchedule = (id) => api(`/api/fleet/schedules/${id}`, { method: 'DELETE' })
export const skipStart = (id, at, skip) => api(`/api/fleet/schedules/${id}/skip`, { method: 'POST', json: { at, skip } })
export const readCalendar = (start, end) => api(`/api/fleet/schedules/calendar?start=${start}&end=${end}`)

// The event log (c2_fleet /logs): filtered pages, newest first.
export const listLogs = (query) => api(`/api/fleet/logs?${query}`)
export const logsMeta = () => api('/api/fleet/logs/meta')
export const readAutoReturn = () => api('/api/fleet/settings/auto-return')
export const setAutoReturn = (enabled) => api('/api/fleet/settings/auto-return', { method: 'PUT', json: { enabled } })
export const setLogRetention = (days) => api('/api/fleet/logs/retention', { method: 'PUT', json: { days } })
