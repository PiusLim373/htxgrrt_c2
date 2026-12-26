// What the Missions pages say about a mission, kept out of the JSX so it can be tested.
// c2_fleet runs missions (missions.py); times are epoch seconds.
import { SKILLS, findBlock, pathTo, updateBlock, walk } from './wfBlocks'
import { problems } from './wfCheck'

export const ENDED = ['completed', 'failed', 'cancelled']
export const isLive = (m) => !ENDED.includes(m.state)

const STATES = {
  queued: { label: 'Queued', tone: 'idle' },
  running: { label: 'Running', tone: 'ok' },
  paused: { label: 'Paused', tone: 'warn' },
  completed: { label: 'Completed', tone: 'ok' },
  failed: { label: 'Failed', tone: 'bad' },
  cancelled: { label: 'Cancelled', tone: undefined },
}
export const stateOf = (m) => (m.need ? { label: 'Request Intervention', tone: 'warn' } : STATES[m.state])

// The Overview's lists, empty ones left out: [{ id, label, items }]
export function groups(missions) {
  const of = (id, label, test) => ({ id, label, items: missions.filter(test) })
  return [
    of('needs', 'Request Intervention', (m) => Boolean(m.need)),
    of('running', 'Running', (m) => !m.need && (m.state === 'running' || m.state === 'paused')),
    of('queue', 'Queue', (m) => m.state === 'queued'),
    of('ended', 'Just finished', (m) => !isLive(m)),
  ].filter((g) => g.items.length)
}

// The cards over every page for missions waiting for someone, newest first: { cards: [{ key, m }],
// more }. hidden: keys the operator hid; a mission that asks again has a new key.
const MAX_CARDS = 3
export function needCards(missions, hidden) {
  const all = missions.filter((m) => m.need)
    .map((m) => ({ key: `${m.mission_id}|${m.need.at}`, m }))
    .filter((c) => !hidden.has(c.key))
    .sort((a, b) => b.m.need.at - a.m.need.at)
  return { cards: all.slice(0, MAX_CARDS), more: Math.max(0, all.length - MAX_CARDS) }
}

const clock = (sec) => new Date(sec * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })

// What the operator should know about the robot and C2 not hearing each other, or null.
export function linkNote(m) {
  const r = m.robot_id
  if (!isLive(m)) return m.owed ? `${r} has not confirmed this yet: it may still be carrying on.` : null
  if (!r) return null
  const heard = m.offline_since ? ` Last heard from it at ${clock(m.offline_since)}.` : ''
  if (!m.sent) return heard ? `Sending to ${r} once it is back.${heard}` : `Sending to ${r}`
  if (m.wish === 'pause') return `Pausing when ${r} is back.${heard}`
  return heard ? `Last heard from ${r} at ${clock(m.offline_since)}. It carries on with the skills that don’t need C2.` : null
}

// Photos taken that C2 has not received yet. uploaded: null on missions from before it was kept.
export function photosOnRobot({ shots, anomalies, uploaded }) {
  if (!uploaded) return 0
  const here = new Set(uploaded)
  return shots.reduce((n, s) => n + (here.has(s.key) ? 0 : s.count), 0)
    + anomalies.filter((a) => a.image && !here.has(a.image)).length
}

// How a block is doing: { state, text? } or null when its turn has not come.
export function stepState(m, block) {
  if (block.type !== 'repeat') return m.steps[block.id] ? { state: m.steps[block.id] } : null
  const lap = m.laps[block.id]
  if (!lap) return null
  const inside = m.at && pathTo(m.blocks, m.at)?.some((b) => b.id === block.id)
  if (!inside || m.state === 'completed') return { state: 'done' }
  return { state: isLive(m) ? 'running' : 'skipped', text: `Lap ${lap} of ${block.p.times}` }
}

// -- the log -----------------------------------------------------------------

const lapText = (laps) => (laps.length ? `Lap ${laps.join('.')}` : '')

const HOW = { Retried: 'Retry', Continued: 'Continue', Cancelled: 'Cancel mission' }

// What the operator chose at an intervention, from its log line: { how, why } or null
export function resolutionOf(text) {
  const [, word, why] = text.match(/^(?:(Retried|Continued|Cancelled)|.* skipped) by the operator(?:: (.*))?$/s) ?? []
  return word || / skipped by the operator/.test(text) ? { how: HOW[word] ?? 'Skip', why: why ?? '' } : null
}

// Missions from before the log told skills and mission apart (no also) put these on the last skill
const OF_MISSION = /^(Completed$|Cancelled|Stopped on |Video analytics and sound turned off$)/
const skillOf = (e) => (e.also || !OF_MISSION.test(e.text) ? e.block_id : null)

// The activity, oldest first: [{ at, text, severity, name, type, blocks, lap, resolution }]. blocks: the skill a
// line belongs to, then others it is about; empty for the mission itself.
export const logLines = (m) => {
  let asked = false      // cancelling resolves something only when the mission waits for the operator
  return m.events.map((e) => {
    const line = lineOf(m, e)
    if (e.text.startsWith('Request intervention')) asked = true
    const resolution = asked ? resolutionOf(e.text) : null
    if (resolution) asked = false
    return { ...line, resolution }
  })
}

function lineOf(m, e) {
  const { at, text, severity, also, laps } = e
  const id = skillOf(e)
  const type = (id && findBlock(m.blocks, id)?.type) || null
  return { at, text, severity, type, name: type ? SKILLS[type].name : 'Mission', blocks: type ? [id, ...(also ?? [])] : also ?? [], lap: lapText(laps ?? []) }
}

// What the log has on a skill and those in its lane: { lines: Set of indexes, runs: [{ lap, at,
// line, going }] }, a run for every lap. at, line: its last line; going: it is not over.
export function runsOf(m, id) {
  const path = pathTo(m.blocks, id)
  const lines = new Set()
  if (!path) return { lines, runs: [] }
  const inside = new Set()
  walk([path.at(-1)], (b) => inside.add(b.id))
  const depth = path.filter((b) => b.type === 'repeat').length
  const runs = new Map()
  const put = (laps, run) => { const lap = lapText(laps.slice(0, depth)); runs.set(lap, { ...runs.get(lap), lap, ...run }) }
  m.events.forEach((e, i) => {
    const own = inside.has(skillOf(e))
    if (own) put(e.laps ?? [], { at: e.at, line: i, going: false })
    if (own || e.also?.some((x) => inside.has(x))) lines.add(i)
  })
  if (isLive(m) && m.at && inside.has(m.at)) {
    put(path.filter((b) => b.type === 'repeat' && m.laps[b.id]).map((b) => m.laps[b.id]), { going: true })
  }
  return { lines, runs: [...runs.values()] }
}

// Ready-made reasons for the ways out of an intervention
export const REASONS = {
  anomaly: ['False positive', 'Testing', 'Checked, all clear', 'Handled on site'],
  other: ['Testing', 'Checked, all clear', 'Handled on site'],
}
export const MAX_REASON = 200

export function duration(sec) {
  const s = Math.max(0, Math.round(sec))
  if (s < 60) return `${s} s`
  if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60} s`
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`
}

// How long it has been going, or took; null before it starts
export const tookSec = (m, now) => (m.started_at ? (m.ended_at ?? now) - m.started_at : null)

// The History page's filters as c2_fleet's /missions query
export function missionQuery(filters, page = {}) {
  const p = new URLSearchParams()
  for (const r of filters.robots) p.append('robot', r)
  if (filters.states.length < ENDED.length) for (const s of filters.states) p.append('state', s)
  if (filters.workflow) p.set('workflow', filters.workflow)
  if (filters.text.trim()) p.set('q', filters.text.trim())
  if (filters.since) p.set('since', String(filters.since.getTime() / 1000))
  if (filters.until) p.set('until', String(filters.until.getTime() / 1000))
  if (page.before) p.set('before', page.before)
  if (page.limit) p.set('limit', String(page.limit))
  return p.toString()
}

// -- starting one ------------------------------------------------------------

export const gotoBlocks = (blocks) => {
  const out = []
  walk(blocks, (b) => { if (b.type === 'goto') out.push(b) })
  return out
}

// The blocks with the waypoints chosen for this mission. pins: { goto block id: waypoint id }
export const withPins = (blocks, pins) => gotoBlocks(blocks)
  .reduce((list, b) => (pins[b.id] ? updateBlock(list, b.id, { pin: pins[b.id] }) : list), blocks)

// What stops a workflow from running with these waypoints: { waypoints, others } counts
export function startProblems(workflow, pins, graph) {
  const bad = problems({ ...workflow, blocks: withPins(workflow.blocks, pins) }, graph)
  const waypoints = gotoBlocks(workflow.blocks).filter((b) => bad.has(b.id)).length
  return { waypoints, others: bad.size - waypoints, empty: !workflow.blocks.length }
}

// Only the choices that differ from the workflow and still exist in it
export const changedPins = (workflow, pins) => Object.fromEntries(gotoBlocks(workflow.blocks)
  .filter((b) => pins[b.id] && pins[b.id] !== b.p.pin).map((b) => [b.id, pins[b.id]]))
