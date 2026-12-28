// What the assistant's LLM can call. Reads answer at once. Commands are only checked and written
// on a card here: the browser sends them, by the same calls as the C2 buttons, after the user
// confirms. Missions and schedules are in assistantMissions.js, pictures in assistantPhotos.js. No tool edits workflows, maps or graphs.
//   run(name, args) -> { content: what the LLM reads, card?, ask?, guide?, photos? and images?: assistantPhotos.js,
//                      pending?: wait for the user }

import { createMissionTools, missionToolDefs } from './assistantMissions.js'
import { createPhotoTools, photoToolDefs } from './assistantPhotos.js'

const TIMEOUT_MS = 8000
const DESTINATIONS = new Set(['action', 'home', 'staging', 'charger'])   // DESTINATION_TYPES in c2_fleet planner.py
const TYPE_NAME = { action: 'Point of Interest', home: 'Home', staging: 'Staging', charger: 'Charger' }
const PREFIX = { action: 'POI', home: 'Home ', map_switch: 'Map switch ', staging: 'Staging ', charger: 'Charger ', simple: 'Simple waypoint ' }
const RUN_ENDED = new Set(['completed', 'cancelled', 'errored', 'rejected'])
const LOW_BATTERY = 20
const MAX_OPTIONS = 6

const fn = (name, description, properties = {}, required = []) =>
  ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } })
const robot = { type: 'string', description: 'The robot id, exactly as listed' }

export function toolDefs(guides) {
  const list = guides.map((g) => `${g.id}: ${g.when}`).join('; ')
  return [
    fn('get_robots', 'Live status of every robot: battery, state, location (which waypoint it is at), mission, and the problems that stop it from moving'),
    fn('get_waypoints', 'The waypoints of the active graph a robot can be sent to'),
    fn('get_missions', 'Missions queued, running or paused now, and the last ended ones'),
    fn('get_schedules', 'Schedules: their rule, robot and next starts'),
    fn('get_workflows', 'The workflows of the active graph, with their skills in order and how each is set up'),
    fn('get_logs', 'The event log, newest first: what happened to robots, routes and missions, and why', {
      robot: { type: 'string', description: 'Only this robot id' },
      hours: { type: 'number', description: 'How far back, 24 by default' },
      problems_only: { type: 'boolean', description: 'Only warnings and errors' },
    }),
    fn('send_robot', 'Send a robot to a waypoint. The user confirms on a card first', {
      robot, waypoint: { type: 'string', description: 'The waypoint name, e.g. POI4' },
      route: { type: 'string', enum: ['links', 'direct'], description: 'links: along the graph links (default). direct: the robot finds its own way' },
    }, ['robot', 'waypoint']),
    fn('charge_robot', 'Send a robot to the nearest free charger. The user confirms on a card first', { robot }, ['robot']),
    fn('pause_robot', 'Stop a robot now. It keeps its route and can be unpaused', { robot }, ['robot']),
    fn('unpause_robot', 'Let a paused robot move again. The user confirms on a card first', { robot }, ['robot']),
    fn('cancel_route', "Stop a robot and end its route. The user confirms on a card first", { robot }, ['robot']),
    fn('release_robot', 'Release a robot held at a station, so it can be sent again. The user confirms on a card first', { robot }, ['robot']),
    ...missionToolDefs(fn),
    ...photoToolDefs(fn),
    fn('ask_user', 'Ask the user something, with options to click. They can also type their own answer', {
      question: { type: 'string' }, options: { type: 'array', items: { type: 'string' }, description: '2 to 5 short options' },
    }, ['question', 'options']),
    ...(guides.length ? [fn('start_guide', `Show the user on screen where to click, step by step. ${list}`, {
      guide: { type: 'string', enum: guides.map((g) => g.id) },
    }, ['guide'])] : []),
  ]
}

const squash = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

// The pins a robot can be sent to, named as the UI does (src/lib/c2Pins.js displayName)
export function destinations(pins = []) {
  const byType = {}
  for (const p of pins) if (p.source !== 'mapping') (byType[p.type] ??= []).push(p)
  for (const l of Object.values(byType)) l.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  return pins.filter((p) => DESTINATIONS.has(p.type)).map((p) => {
    const own = byType[p.type] ?? []
    const i = own.indexOf(p)
    const n = i === -1 ? (p.order ?? 0) + 1 : i + 1
    const plain = p.type === 'home' && own.length <= 1 ? 'Home' : `${PREFIX[p.type]}${n}`
    return { id: p.id, type: p.type, name: p.label || plain, map: p.map }
  })
}

// Why a robot can't be sent anywhere now: c2_fleet's own checks, all of them at once
export function moveProblems(r) {
  const s = r.status ?? {}
  if (!r.online) return ['it is offline']
  return [
    s.c2_status !== 'connected' && 'it is not connected to C2',
    r.maps_ok !== true && 'its maps are out of date: restart the robot stack',
    s.localization_status !== 'localized' && 'it is not localized: relocalize it first (guide: relocalize)',
    s.walking_enabled === false && `it is not in walking mode (${s.robot_mode || 'unknown'}): make it walk from the robot UI`,
    s.is_paused && 'it is paused: unpause it first (unpause_robot)',
    s.navigation_state === 'station' && 'it is held at a station: release it first (release_robot)',
    r.mission?.state === 'running' && `it is on mission ${r.mission.label}: pause or cancel the mission first (pause_mission, cancel_mission)`,
  ].filter(Boolean)
}

const activeRun = (r) => (r.run && !RUN_ENDED.has(r.run.state) ? r.run : null)

// Where a robot stands: c2_fleet says which waypoint it is at, else the nearest one it can be sent to
export function placeOf(r, pins = []) {
  const s = r.status ?? {}
  const at = s.pose?.position
  if (!r.online || s.localization_status !== 'localized' || !at) return 'unknown'
  if (r.at_waypoint) return `at ${r.at_waypoint.name || r.at_waypoint.id}`
  const spot = new Map(pins.map((p) => [p.id, p]))
  const [near] = destinations(pins).filter((d) => d.map === s.current_map_id)
    .map((d) => ({ name: d.name, m: Math.hypot(spot.get(d.id).x - at.x, spot.get(d.id).y - at.y) })).sort((a, b) => a.m - b.m)
  if (!near) return 'no waypoint on its map'
  return `not at a waypoint, nearest is ${near.name}, ${near.m.toFixed(1)} m away in a straight line`
}

function robotFacts(r, mapName, pins) {
  const s = r.online ? r.status ?? {} : {}
  const run = activeRun(r)
  const battery = Number.isFinite(s.battery_percentage) ? Math.round(s.battery_percentage) : null
  return {
    robot: r.robot_id, online: Boolean(r.online),
    ...(r.online && {
      state: s.navigation_state, battery_percent: battery, paused: Boolean(s.is_paused), localization: s.localization_status,
      map: mapName(s.current_map_id) ?? 'unknown', location: placeOf(r, pins),
    }),
    ...(run && { route: `to ${run.target?.name} (${run.state})` }),
    ...(r.returning && { returning: 'on its way back to a charger' }),
    ...(r.mission && { mission: `${r.mission.label}: ${r.mission.need ? 'waits for an operator. Call get_mission for the reason before you answer' : `${r.mission.state}, ${r.mission.step}`}` }),
    ...(battery !== null && battery < LOW_BATTERY && s.navigation_state !== 'charging' && { warning: 'low battery' }),
    ...(r.online && { cameras: r.cameras?.length ? r.cameras : 'none' }),
    cannot_move_because: moveProblems(r),
  }
}

const ON_FAIL = { intervene: 'request intervention', retry: 'retry once, then request intervention', skip: 'skip', fail: 'fail the mission' }
const SKILL = {
  goto: (p) => `Go to ${p.pin_name || 'a waypoint'}${p.mode === 'to' ? ', finding its own way' : ''}`,
  photos: () => 'Take photos', wait: (p) => `Wait ${p.sec} s`,
  repeat: (p) => `Repeat ${p.times} times`, ask: (p) => `Wait for operator: "${p.text}"`, notify: (p) => `Notify operator: "${p.text}"`,
  va: (p) => (p.on ? `Video analytics on for ${(p.detect ?? []).join(' and ')}, then ${p.next === 'report' ? 'report only' : 'request intervention'}` : 'Video analytics off'),
  sound: (p) => (p.on ? `Sound on: ${p.clip}, ${String(p.play).replace('_', ' ')}` : 'Sound off'),
}
// A workflow's skills with their settings, as the LLM reads them
export const describeSkills = (blocks = []) => blocks.map((b) => {
  const p = b.p ?? {}
  const inside = b.blocks?.length && !(b.type === 'va' && !p.on) ? ` [${b.type === 'va' ? 'at a detection: ' : ''}${describeSkills(b.blocks).join('; ')}]` : ''
  return `${SKILL[b.type]?.(p) ?? b.type}${p.on_fail ? ` (if it fails: ${ON_FAIL[p.on_fail] ?? p.on_fail})` : ''}${inside}`
})

export function createTools({ fleetUrl, db, mapName = () => null, timeZone, guides, photosDir = null }) {
  const fleet = async (path, json) => {
    const res = await fetch(fleetUrl + path, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      ...(json && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(json) }),
    })
    const body = await res.json().catch(() => null)
    if (!res.ok) throw new Error(typeof body?.detail === 'string' ? body.detail : `C2 answered HTTP ${res.status}`)
    return body
  }
  const clock = (at) => (at ? new Date(at * 1000).toLocaleString('en-GB', { timeZone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : null)
  const activeGraph = async () => {
    const id = (await db.collection('settings').findOne({ _id: 'active_graph' }))?.graph_id
    return id ? db.collection('graphs').findOne({ _id: id, deletedAt: null }) : null
  }
  const findRobot = async (name) => {
    const robots = await fleet('/robots')
    const hit = robots.find((r) => r.robot_id === name) ?? robots.find((r) => squash(r.robot_id) === squash(name))
    if (!hit) throw new Error(`No robot is called "${name}". Robots: ${robots.map((r) => r.robot_id).join(', ') || 'none'}.`)
    return hit
  }
  const stuck = (r, list) => ({ content: `Not possible now. ${r.robot_id}: ${list.join('; ')}. Tell the user. If one of your tools can fix it, offer that first.` })
  const card = (c) => ({ card: c, pending: true, content: 'Shown to the user on a card, not decided yet.' })
  // A command that only needs the robot to be reachable
  const reach = (r) => (!r.online ? ['it is offline'] : r.status?.c2_status !== 'connected' ? ['it is not connected to C2'] : [])

  const robotState = async (id) => {
    const [robots, g] = await Promise.all([fleet('/robots'), activeGraph()])
    const r = robots.find((x) => x.robot_id === id)
    return r ? robotFacts(r, mapName, g?.pins) : 'not in the fleet'
  }

  const pictures = createPhotoTools({ db, clock, findRobot, squash, card, timeZone, photosDir })

  const tools = {
    ...createMissionTools({ fleet, db, clock, activeGraph, findRobot, robotState, destinations, squash, card, timeZone, alertPhoto: pictures.alertPhoto }),
    ...pictures.tools,
    async get_robots() {
      const [robots, g] = await Promise.all([fleet('/robots'), activeGraph()])
      return JSON.stringify(robots.map((r) => robotFacts(r, mapName, g?.pins)))
    },
    async get_waypoints() {
      const g = await activeGraph()
      if (!g) return 'No graph is active. One is activated in Maps and Graphs, Graph Manager.'
      return JSON.stringify({ graph: g.name, waypoints: destinations(g.pins).map((d) => ({ name: d.name, type: TYPE_NAME[d.type], map: mapName(d.map) ?? undefined })) })
    },
    async get_missions() {
      const [live, past] = await Promise.all([
        db.collection('missions').find({ state: { $in: ['queued', 'running', 'paused'] } }).sort({ created_at: 1 }).limit(20).toArray(),
        fleet('/missions?limit=5'),
      ])
      const facts = (m) => ({
        mission: `${m.name} #${m.no}`, state: m.state, robot: m.robot_id ?? 'none yet', progress: `${m.done ?? 0}/${m.total ?? 0}`,
        ...(m.need && { waits_for_operator: m.need.text, more: 'call get_mission before you explain it' }), ...(m.queue_why && { queued_because: m.queue_why }), ...(m.message && { message: m.message }),
        started: clock(m.started_at), ended: clock(m.ended_at),
      })
      return JSON.stringify({ now: live.map(facts), last_ended: past.missions.map(facts) })
    },
    async get_workflows() {
      const g = await activeGraph()
      if (!g) return 'No graph is active, so no workflow can run.'
      const list = await db.collection('workflows').find({ graph_id: g._id }).toArray()
      // A schedule's name is easily taken for a workflow's
      const schedules = await fleet('/schedules').catch(() => [])
      return JSON.stringify({
        workflows: list.map((w) => ({ name: w.name, priority: w.priority, robot_type: w.robot_type ?? 'any', skills: describeSkills(w.blocks) })),
        ...(schedules.length && { schedules_are_not_workflows: `${[...new Set(schedules.map((s) => s.name))].join(', ')}: use the schedule tools for these` }),
      })
    },
    async get_logs({ robot: name, hours, problems_only }) {
      const span = Math.min(Math.max(Number(hours) || 24, 0.1), 24 * 14)
      const q = new URLSearchParams({ limit: '40', since: String(Date.now() / 1000 - span * 3600) })
      if (name) q.set('robot', (await findRobot(name)).robot_id)
      if (problems_only) { q.append('severity', 'warning'); q.append('severity', 'error') }
      const { entries } = await fleet(`/logs?${q}`)
      if (!entries.length) return `Nothing in the log in the last ${span} hours.`
      return entries.map((e) => `${clock(e.at)} ${e.robot_id ?? 'C2'} ${e.severity}: ${e.message}`).join('\n')
    },

    async send_robot({ robot: name, waypoint, route }) {
      const r = await findRobot(name)
      const g = await activeGraph()
      if (!g) return 'No graph is active, so robots cannot be sent anywhere.'
      const places = destinations(g.pins)
      const hits = places.filter((d) => squash(d.name) === squash(waypoint))
      if (hits.length !== 1) return `${hits.length ? `${hits.length} waypoints are` : 'No waypoint is'} called "${waypoint}". Waypoints: ${places.map((d) => d.name).join(', ')}.`
      const bad = moveProblems(r)
      if (bad.length) return stuck(r, bad)
      const mode = route === 'direct' ? 'to' : 'through'
      const plan = (await fleet(`/robots/${encodeURIComponent(r.robot_id)}/plan`, { target_pin_id: hits[0].id }))[mode]
      if (!plan.ok) return `C2 can't plan it: ${plan.reason}`
      const run = activeRun(r)
      return card({
        kind: 'send', robot: r.robot_id, title: `Send ${r.robot_id} to ${hits[0].name}`,
        notes: [
          `${mode === 'through' ? 'Along the links' : 'The robot finds its own way'}${Number.isFinite(plan.length_m) ? `, about ${Math.round(plan.length_m)} m` : ''}`,
          run && !r.returning && `This cancels its current route to ${run.target?.name}`,
        ].filter(Boolean),
        body: { target_pin_id: hits[0].id, mode, expect_stops: plan.stops.map((s) => s.id), replace: Boolean(run) },
      })
    },
    async charge_robot({ robot: name }) {
      const r = await findRobot(name)
      if (r.online && r.status?.navigation_state === 'charging') return `${r.robot_id} is already charging.`
      const bad = moveProblems(r)
      if (activeRun(r) && !r.returning) bad.push(`it has a route to ${r.run.target?.name}: cancel it first (cancel_route)`)
      if (bad.length) return stuck(r, bad)
      return card({ kind: 'charge', robot: r.robot_id, title: `Send ${r.robot_id} to charge`, notes: ['To the nearest free charger'] })
    },
    async pause_robot({ robot: name }) {
      const r = await findRobot(name)
      if (r.online && r.status?.is_paused) return `${r.robot_id} is already paused.`
      if (reach(r).length) return stuck(r, reach(r))
      return { ...card({ kind: 'pause', auto: true, robot: r.robot_id, title: `Pause ${r.robot_id}`, notes: [] }), content: 'Pausing now.' }
    },
    async unpause_robot({ robot: name }) {
      const r = await findRobot(name)
      if (reach(r).length) return stuck(r, reach(r))
      if (!r.status?.is_paused) return `${r.robot_id} is not paused.`
      const run = activeRun(r)
      return card({ kind: 'unpause', robot: r.robot_id, title: `Unpause ${r.robot_id}`, notes: [run ? `It may move at once, to ${run.target?.name}` : 'C2 can move it again'] })
    },
    async cancel_route({ robot: name }) {
      const r = await findRobot(name)
      if (reach(r).length) return stuck(r, reach(r))
      if (r.mission) return `${r.robot_id} is on mission ${r.mission.label}. Its route belongs to the mission: cancel the mission (cancel_mission) or pause it (pause_mission).`
      const run = activeRun(r)
      if (!run) return `${r.robot_id} has no route to cancel.`
      return card({ kind: 'cancel', robot: r.robot_id, title: `Cancel ${r.robot_id}'s route`, notes: [`It stops, and its route to ${run.target?.name} ends`] })
    },
    async release_robot({ robot: name }) {
      const r = await findRobot(name)
      if (reach(r).length) return stuck(r, reach(r))
      if (r.status?.navigation_state !== 'station') return `${r.robot_id} is not held at a station.`
      return card({ kind: 'release', robot: r.robot_id, title: `Release ${r.robot_id} from the station`, notes: ['Check that nobody is working on it'] })
    },

    async ask_user({ question, options }) {
      const list = (Array.isArray(options) ? options : []).filter((o) => typeof o === 'string' && o.trim()).slice(0, MAX_OPTIONS)
      if (typeof question !== 'string' || !question.trim()) return 'ask_user needs a question.'
      return { content: 'Not answered yet.', pending: true, ask: { question, options: list } }
    },
    async start_guide({ guide }) {
      const g = guides.find((x) => x.id === guide)
      if (!g) return `There is no guide "${guide}".`
      return { content: `The guide "${g.title}" is running on the user's screen.`, guide: g }
    },
  }

  return async function run(name, args) {
    if (!Object.hasOwn(tools, name)) return { content: `There is no tool "${name}".` }
    try {
      const out = await tools[name](args && typeof args === 'object' ? args : {})
      return typeof out === 'string' ? { content: out } : out
    } catch (err) {
      return { content: `That failed: ${err.message}` }
    }
  }
}
