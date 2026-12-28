// The assistant's server (/api/assistant), and the commands behind its cards.
import { api } from '../lib/api'
import { cancel, charge, release, setPaused, startRun } from '../lib/c2Commands'
import { cancelMission, createMission, getMission, pauseMission, resumeMission, saveSchedule, skipStart } from './fleetApi'

export const assistantHealth = () => api('/api/assistant/health')

// Calls onEvent for each line of the answer; rejects when it can't be reached or breaks off
export async function streamChat(body, onEvent, signal) {
  const res = await fetch('/api/assistant/chat', { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  if (!res.ok) throw new Error(res.status === 413 ? 'The pictures are too large.' : (await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`)
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let buf = ''
  let ended = false
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    const lines = (buf + value).split('\n')
    buf = lines.pop()
    for (const l of lines) {
      if (!l) continue
      const e = JSON.parse(l)
      ended ||= e.type === 'done' || e.type === 'error'
      onEvent(e)
    }
  }
  if (!ended) throw new Error('The answer broke off.')
}

const SETTLE_MS = 6000
const SETTLE_POLL_MS = 400

// Reads until done(it) or time is up; the last one read
async function poll(read, done) {
  const end = Date.now() + SETTLE_MS
  for (;;) {
    const it = await read().catch(() => null)
    if ((it && done(it)) || Date.now() >= end) return it
    await new Promise((resolve) => setTimeout(resolve, SETTLE_POLL_MS))
  }
}
// Waits until the robot reports the change, so the assistant doesn't read its old state
const until = (robotId, done) => poll(() => api(`/api/fleet/robots/${encodeURIComponent(robotId)}`), (r) => r.status && done(r.status))

const RUN_BAD = new Set(['rejected', 'errored', 'cancelled'])
const ofRun = (run) => (RUN_BAD.has(run.state) ? { ok: false, message: run.message || 'The robot refused' }
  : { ok: true, message: run.state === 'waiting' ? `Waiting for its turn on the route to ${run.target?.name}` : `On its way to ${run.target?.name}` })
const ofReply = (r, message) => ({ ok: r.success, message: r.success ? message : r.message || 'The robot refused' })

// What an operator can do with a mission, by the action of its card
const MISSION = {
  resume: async (c) => { await resumeMission(c.mission_id, false, c.why); return `${c.mission} goes on` },
  skip: async (c) => { await resumeMission(c.mission_id, true, c.why); return `${c.mission} goes on with the next skill` },
  cancel: async (c) => {
    const m = await cancelMission(c.mission_id, c.why)
    return `${c.mission} is cancelled${m.owed ? `. ${m.robot_id} has not confirmed it yet, it may still be carrying on` : ''}`
  },
}

// A schedule started early can leave out its planned start (action skip)
async function startMission({ body, planned }, action) {
  const { mission_id, name, no } = await createMission(body)
  const label = `${name} #${no}`
  let left = ''
  if (planned && action === 'skip') {
    left = await skipStart(planned.schedule_id, planned.at, true).then(
      () => `. The planned start on ${planned.when} is skipped`,
      (err) => `. The planned start on ${planned.when} could NOT be skipped: ${err.message}`)
  }
  const m = await poll(() => getMission(mission_id), (x) => x.state !== 'queued' || x.queue_why)
  return `${!m || m.state === 'queued' ? `${label} waits in the queue${m?.queue_why ? `: ${m.queue_why}` : ''}` : `${label} started on ${m.robot_id}`}${left}`
}

const startsNext = (s) => (s.next ? `, next start ${new Date(s.next * 1000).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : '')

const SEND = {
  send: async ({ robot, body }) => ofRun(await startRun(robot, body)),
  charge: async ({ robot }) => ofRun(await charge(robot)),
  pause: async ({ robot }) => ofReply(await setPaused(robot, true), `${robot} is paused`),
  unpause: async ({ robot }) => {
    const out = ofReply(await setPaused(robot, false), `${robot} is unpaused`)
    if (out.ok) await until(robot, (s) => !s.is_paused)
    return out
  },
  cancel: async ({ robot }) => ofReply(await cancel(robot), `${robot}'s route is cancelled`),
  release: async ({ robot }) => {
    const out = ofReply(await release(robot), `${robot} is released`)
    if (out.ok) await until(robot, (s) => s.navigation_state !== 'station')
    return out
  },
  mission: async (card, action) => ({ ok: true, message: await MISSION[action](card) }),
  mission_pause: async (card) => {
    const m = await pauseMission(card.mission_id)
    return { ok: true, message: m.wish === 'pause' ? `${card.mission} pauses as soon as ${m.robot_id} can be reached` : `${card.mission} is ${m.state}` }
  },
  mission_start: async (card, action) => ({ ok: true, message: await startMission(card, action) }),
  schedule_save: async ({ schedule_id, body }) => {
    const s = await saveSchedule(schedule_id, body)
    return { ok: true, message: `${s.name} is ${schedule_id ? 'saved' : 'created'} and ${s.enabled ? `on${startsNext(s)}` : 'off'}` }
  },
  schedule_skip: async ({ schedule_id, at, skip, schedule, when }) => {
    await skipStart(schedule_id, at, skip)
    return { ok: true, message: `${schedule}: the start on ${when} is ${skip ? 'skipped' : 'planned again'}` }
  },
}

// Sends a card's command, as the C2 buttons do: { ok, message }. action: for a card with several.
export async function sendCard(card, action) {
  try { return await SEND[card.kind](card, action) } catch (err) { return { ok: false, message: err.message } }
}
