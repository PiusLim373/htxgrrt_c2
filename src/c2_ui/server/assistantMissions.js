// The assistant's mission and schedule tools. Like assistantTools.js they only read and check:
// starting, answering or changing something ends on a card the browser sends. On purpose there is
// nothing here that edits workflows, maps or graphs, or deletes a schedule.
import { WEEKDAYS, cleanWhen, nextStarts, today, whenProblem, whenText } from './scheduleTimes.js'

const LIVE = ['queued', 'running', 'paused']
const MAX_WHY = 200
const MAX_NAME = 80
const LOG_LINES = 15
const LOG_BEFORE_SEC = 600
const SHOWN_STARTS = 3
const SKIP_LOOKAHEAD = 200
const MISSING = { va: 'video analytics', sound: 'sound' }
const SKILL = { repeat: 'Repeat', wait: 'Wait', ask: 'Wait for operator', notify: 'Notify operator', goto: 'Go to waypoint', photos: 'Take photos', va: 'Video analytics', sound: 'Sound' }
// What an operator should understand by each kind of intervention
const NEED = {
  ask: 'The workflow asks an operator to approve before it goes on. Nothing is broken.',
  failed: 'A skill failed, so the mission stopped there.',
  restart: "The robot's software restarted in the middle of the mission.",
  anomaly: 'Video analytics raised an intrusion or fire alert.',
}
const ALERT_RULE = 'Intrusion and fire alerts are decided on the Missions page only, because someone has to look at the photos first. Explain the alert, say that, and offer the guide answer_alert. The chat cannot retry, continue or cancel this mission.'

const str = (description) => ({ type: 'string', description })
const mission = str('The mission as listed, e.g. "Patrol #12"')
const schedule = str('The schedule as listed by get_schedules')
const robot = str('The robot id. Leave out for the best free robot')
const waypoints = {
  type: 'array', description: 'Only to go somewhere else than the workflow says', items: {
    type: 'object', properties: { from: str('The waypoint in the workflow, e.g. POI4'), to: str('The waypoint to go to instead') }, required: ['from', 'to'],
  },
}
const reason = str("The user's reason, if they gave one, for the mission log")
const rule = {
  repeat: { type: 'string', enum: ['once', 'daily', 'weekly', 'monthly'] },
  weekdays: { type: 'array', items: { type: 'string', enum: WEEKDAYS }, description: 'For weekly. "Every weekday" is Mon to Fri' },
  month_days: { type: 'array', items: { type: 'integer' }, description: 'For monthly, 1 to 31' },
  first_date: str('YYYY-MM-DD. For once: the date. Otherwise the first day, today by default'),
  last_date: str('YYYY-MM-DD, or "none" for no last day'),
  time: str('Start time HH:MM, 24 hours'),
  every_minutes: { type: 'integer', description: 'Only to start several times a day, with until_time. 0 for once a day' },
  until_time: str('HH:MM, the end of the starts of a day'),
}

export const missionToolDefs = (fn) => [
  fn('get_mission', 'One mission in detail: what it is doing or what went wrong, its skills, log, and how it can go on. Read it before explaining a mission', { mission }, ['mission']),
  fn('offer_mission_choices', 'For a mission that waits for an operator: shows a card with your summary and the buttons to retry or continue, go to the next skill, or cancel', {
    mission, summary: str('What went wrong or what is asked, and what the robot was doing, in one to three plain sentences'),
  }, ['mission', 'summary']),
  fn('start_mission', 'Run a workflow now, or queue it when no robot is free. The user confirms on a card first', { workflow: str('The workflow name'), robot, waypoints }, ['workflow']),
  fn('pause_mission', 'Pause a running mission now. It can go on later', { mission }, ['mission']),
  fn('continue_mission', 'Let a paused mission go on: the current skill again, or the next one with skip. The user confirms on a card first', {
    mission, skip: { type: 'boolean', description: 'Leave out the current skill and go to the next' }, reason,
  }, ['mission']),
  fn('cancel_mission', 'End a mission for good. The user confirms on a card first', { mission, reason }, ['mission']),
  fn('create_schedule', 'Start a workflow by itself at set times. The user confirms on a card first', {
    workflow: str('The workflow name'), name: str('Only if the user gave it a name'), ...rule, robot, waypoints,
  }, ['workflow', 'time']),
  fn('change_schedule', 'Change a schedule, or turn it on or off. Give only what changes. The user confirms on a card first', {
    schedule, on: { type: 'boolean', description: 'Turn it on or off' }, new_name: str('A new name'), ...rule,
    robot: str('The robot id, or "best" for the best free robot'), waypoints,
  }, ['schedule']),
  fn('skip_scheduled_start', 'Leave out one start of a schedule, or put a skipped one back. The user confirms on a card first', {
    schedule, date: str('YYYY-MM-DD, the next start by default'), time: str('HH:MM, when it starts several times that day'),
    put_back: { type: 'boolean', description: 'Put a skipped start back' },
  }, ['schedule']),
  fn('start_schedule_now', "Start a schedule's mission now instead of waiting. The card also lets the user keep or skip its planned start, so don't ask about that", { schedule }, ['schedule']),
]

// "patrol 12" for "Patrol Workflow #12": the number, and the start of the name if one is given
export function numbered(m, text, squash) {
  const [, words, no] = String(text ?? '').match(/^(.*?)#?\s*(\d+)\s*$/s) ?? []
  return Boolean(no) && Number(no) === m.no && squash(m.name).startsWith(squash(words).replace(/(mission|workflow)$/, ''))
}
const labelOf = (m) => `${m.name} #${m.no}`
const walk = (blocks = []) => blocks.flatMap((b) => [b, ...walk(b.blocks)])
const stepName = (b) => (!b ? '' : b.type === 'goto' ? `Go to ${b.p?.pin_name || 'a waypoint'}` : ['va', 'sound'].includes(b.type) ? `${SKILL[b.type]} ${b.p?.on ? 'on' : 'off'}` : SKILL[b.type] ?? b.type)
const joined = (list) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0] ?? '')
const pad = (t) => (typeof t === 'string' && /^\d:\d\d$/.test(t.trim()) ? `0${t.trim()}` : typeof t === 'string' ? t.trim() : t)
const whyText = (v) => (typeof v === 'string' ? v.trim().slice(0, MAX_WHY) : '')
const given = (v) => v !== undefined && v !== null && v !== ''

export function createMissionTools({ fleet, db, clock, activeGraph, findRobot, robotState, destinations, squash, card, timeZone, alertPhoto = async () => null }) {
  const liveMissions = () => db.collection('missions').find({ state: { $in: LIVE } }).sort({ created_at: 1 }).toArray()

  // The one mission meant by "Patrol #12", "12", "patrol" or a robot id; live ones first
  async function findMission(name) {
    const live = await liveMissions()
    const want = squash(name)
    const no = Number(String(name ?? '').match(/#?\s*(\d+)\s*$/)?.[1])
    const exact = live.filter((m) => numbered(m, name, squash))
    const loose = live.filter((m) => squash(m.name) === want || squash(m.robot_id) === want)
    const hits = !want ? live : exact.length ? exact : loose
    if (hits.length === 1) return hits[0]
    if (hits.length > 1) throw new Error(`${hits.length} missions match "${name}": ${hits.map((m) => `${labelOf(m)} (${m.state})`).join(', ')}. Ask which one.`)
    const past = no ? await db.collection('missions').findOne({ no }) : null
    if (past && numbered(past, name, squash)) return past
    throw new Error(`No mission going on is called "${name}". Going on: ${live.map((m) => `${labelOf(m)} (${m.state})`).join(', ') || 'none'}.`)
  }
  const over = (m) => (LIVE.includes(m.state) ? null : `${labelOf(m)} is over: ${m.state}.`)
  const nowAt = (m) => walk(m.blocks).find((b) => b.id === m.at)

  async function findWorkflow(name) {
    const g = await activeGraph()
    if (!g) throw new Error('No graph is active, so no workflow can run.')
    const all = await db.collection('workflows').find({ graph_id: g._id }).toArray()
    const hits = all.filter((w) => squash(w.name) === squash(name))
    if (hits.length === 1) return { g, wf: hits[0] }
    throw new Error(`${hits.length ? `${hits.length} workflows are` : 'No workflow of the active graph is'} called "${name}". Workflows: ${all.map((w) => w.name).join(', ') || 'none'}.`)
  }

  // Other waypoints for the Go to skills: { pins: { block id: waypoint id }, notes }. base: those already changed.
  function swapped(wf, g, swaps, base = {}) {
    const places = destinations(g.pins)
    const nameOf = (id) => places.find((p) => p.id === id)?.name ?? '?'
    const gotos = walk(wf.blocks).filter((b) => b.type === 'goto')
    const at = (b, pins) => pins[b.id] ?? b.p.pin
    const pins = { ...base }
    const notes = []
    for (const { from, to } of Array.isArray(swaps) ? swaps : []) {
      const target = places.find((p) => squash(p.name) === squash(to))
      if (!target) throw new Error(`No waypoint is called "${to}". Waypoints: ${places.map((p) => p.name).join(', ')}.`)
      const hits = gotos.filter((b) => squash(nameOf(at(b, base))) === squash(from))
      if (!hits.length) throw new Error(`${wf.name} doesn't go to "${from}". It goes to ${joined([...new Set(gotos.map((b) => nameOf(at(b, base))))]) || 'no waypoint'}.`)
      for (const b of hits) pins[b.id] = target.id
      notes.push(`${target.name} instead of ${nameOf(at(hits[0], base))}`)
    }
    for (const b of gotos) if (pins[b.id] === b.p.pin) delete pins[b.id]
    return { pins, notes }
  }

  // Who would run it: { robot_id, note, extra }. Throws when it can never run.
  async function runner(wf, pins, name) {
    const ranked = await fleet('/missions/candidates', { workflow_id: wf._id, pins })
    const fits = (c) => !wf.robot_type || c.type === wf.robot_type
    if (name) {
      const c = ranked.find((x) => x.robot_id === name)
      if (!c) throw new Error(`C2 does not know ${name}.`)
      if (!c.able || !fits(c)) throw new Error(`${name} can't run ${wf.name}: ${c.why ?? 'it is not the right robot'}.`)
      return { c, robot_id: name, now: !c.why, note: c.why ? `Waits in the queue for ${name}: ${c.why}` : `${name} starts it now` }
    }
    const able = ranked.filter((c) => c.able && fits(c))
    const c = able.find((x) => !x.why)
    if (!able.length) throw new Error(`No robot can run ${wf.name}: ${ranked.map((x) => `${x.robot_id}: ${x.why ?? 'not the right robot'}`).join('; ') || 'the fleet is empty'}.`)
    return { c, robot_id: null, now: Boolean(c), note: c ? `Best robot now: ${c.robot_id}` : `No robot is free, so it waits in the queue. ${able.map((x) => `${x.robot_id}: ${x.why}`).join('; ')}` }
  }

  const goesTo = (wf, g, pins) => {
    const names = new Map(destinations(g.pins).map((p) => [p.id, p.name]))
    const list = [...new Set(walk(wf.blocks).filter((b) => b.type === 'goto').map((b) => names.get(pins[b.id] ?? b.p.pin) ?? 'a missing waypoint'))]
    return list.length ? `Goes to ${joined(list)}` : null
  }

  async function startCard({ wf, g, pins, swaps, robotName, priority, title, extra = [], planned }) {
    const who = await runner(wf, pins, robotName)
    const same = (await liveMissions()).filter((m) => m.workflow_id === wf._id)
    return card({
      kind: 'mission_start', label: who.now ? 'Start' : 'Add to queue', title,
      notes: [
        who.note, goesTo(wf, g, pins),
        swaps.length && `${joined(swaps)}, only for this mission`,
        ...(who.c?.missing ?? []).map((k) => `${who.c.robot_id} has no ${MISSING[k] ?? k}: skipped`),
        ...same.map((m) => `${labelOf(m)} is already ${m.state}${m.robot_id ? ` on ${m.robot_id}` : ''}`),
        ...extra,
      ].filter(Boolean),
      body: { workflow_id: wf._id, pins, robot_id: who.robot_id, priority: priority ?? wf.priority ?? 50 },
      ...(planned && {
        planned,
        actions: [{ do: 'keep', label: `${who.now ? 'Start' : 'Queue'}, keep the planned start` }, { do: 'skip', label: `${who.now ? 'Start' : 'Queue'}, skip the planned start` }],
      }),
    })
  }

  // -- schedules ---------------------------------------------------------------------

  // Schedules with a name of their own: equal names also say when they start
  async function schedules() {
    const list = await fleet('/schedules')
    const count = (f) => list.reduce((n, s) => n.set(f(s), (n.get(f(s)) ?? 0) + 1), new Map())
    const names = count((s) => squash(s.name))
    const full = (s) => (names.get(squash(s.name)) > 1 ? `${s.name} (${whenText(s.when)})` : s.name)
    const fulls = count(full)
    const seen = new Map()
    return list.map((s) => {
      const label = full(s)
      const n = (seen.get(label) ?? 0) + 1
      seen.set(label, n)
      return { ...s, label: fulls.get(label) > 1 ? `${label}, number ${n}` : label }
    })
  }
  async function findSchedule(name) {
    const list = await schedules()
    const hits = list.filter((s) => squash(s.label) === squash(name))
    const found = hits.length ? hits : list.filter((s) => squash(s.name) === squash(name))
    if (found.length === 1) return found[0]
    if (found.length) throw new Error(`${found.length} schedules are called "${name}". Ask which one: ${found.map((s) => s.label).join(' / ')}.`)
    throw new Error(`No schedule is called "${name}". Schedules: ${list.map((s) => s.label).join(' / ') || 'none'}.`)
  }
  const starts = (when, skip = [], n = SHOWN_STARTS) => nextStarts(when, timeZone, n, (at) => !skip.includes(at))
  const nextNote = (list) => `Next: ${list.map(clock).join('; ')}`
  const dayOf = (at) => today(timeZone, at * 1000)
  const timeOf = (at) => new Date(at * 1000).toLocaleTimeString('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

  // The rule with what the LLM gave over what was there
  function ruled(a, old) {
    const days = given(a.weekdays) && a.weekdays.length ? { repeat: 'weekly', days: a.weekdays.map((d) => WEEKDAYS.findIndex((w) => w.toLowerCase() === String(d).slice(0, 3).toLowerCase())) }
      : given(a.month_days) && a.month_days.length ? { repeat: 'monthly', days: a.month_days.map(Number) } : null
    const repeat = given(a.repeat) ? a.repeat : days?.repeat ?? old?.repeat ?? (given(a.first_date) ? 'once' : null)
    const w = { ...old, repeat, days: days?.repeat === repeat ? days.days : old?.repeat === repeat ? old.days : [] }
    if (given(a.first_date)) w.from = a.first_date
    else if (!old && repeat !== 'once') w.from = today(timeZone)
    if (given(a.last_date)) w.until = /^none$/i.test(a.last_date) ? null : a.last_date
    if (given(a.time)) w.time = pad(a.time)
    if (given(a.every_minutes)) w.every_min = a.every_minutes || null
    if (given(a.until_time)) w.to_time = pad(a.until_time)
    return cleanWhen(w)
  }
  const RULE_KEYS = Object.keys(rule)
  const checkRobot = async (wf, pins, name) => { if (name) await runner(wf, pins, name) }

  return {
    async get_mission({ mission: name }) {
      const found = await findMission(name)
      const m = await fleet(`/missions/${encodeURIComponent(found.mission_id ?? found._id)}`)
      const need = m.need
      const line = (e) => `${clock(e.at)} ${e.severity}: ${e.text}`
      const since = (need?.at ?? m.ended_at ?? 0) - LOG_BEFORE_SEC
      const troubled = m.robot_id && (need || m.state === 'failed')
      const warnings = troubled ? (await fleet(`/logs?${new URLSearchParams([['limit', '10'], ['robot', m.robot_id], ['since', String(since)], ['severity', 'warning'], ['severity', 'error']])}`).catch(() => ({ entries: [] }))).entries : []
      const picture = need?.kind === 'anomaly' ? await alertPhoto(m) : null
      const content = JSON.stringify({
        mission: labelOf(m), state: m.state, robot: m.robot_id ?? 'none yet', progress: `${m.done ?? 0}/${m.total ?? 0} skills`,
        ...(m.at && { now_at: stepName(nowAt(m)) }),
        skills: walk(m.blocks).map((b) => `${stepName(b)}${m.steps?.[b.id] ? `: ${m.steps[b.id]}` : ''}`),
        ...(m.queue_why && m.state === 'queued' && { queued_because: m.queue_why }), ...(m.message && { message: m.message }), ...(m.waiting && { waiting_for: m.waiting }),
        ...(m.offline_since && { robot_not_heard_since: clock(m.offline_since) }),
        ...(m.anomalies?.length && { alerts: m.anomalies.map((a) => `${a.kind} at ${clock(a.at)}`) }),
        ...((m.shots?.length || m.anomalies?.length) && { pictures: 'show_photos shows them' }),
        ...(picture && { alert_picture: 'The user sees the picture of this alert in the chat, and you see it too' }),
        ...(need && {
          waits_for_operator: need.text, meaning: NEED[need.kind] ?? NEED.failed, since: clock(need.at),
          ...(need.block_id && { held_up_at: stepName(walk(m.blocks).find((b) => b.id === need.block_id)) }),
        }),
        ...(troubled && { robot_now: await robotState(m.robot_id) }),
        log: (m.events ?? []).slice(-LOG_LINES).map(line),
        ...(warnings.length && { robot_warnings: warnings.map((e) => `${clock(e.at)} ${e.severity}: ${e.message}`) }),
        ...(need && { next: need.kind === 'anomaly' ? ALERT_RULE : 'Call offer_mission_choices with your summary, so the user can answer here.' }),
      })
      return picture ? { content, ...picture } : content
    },

    async offer_mission_choices({ mission: name, summary }) {
      const m = await findMission(name)
      if (over(m)) return over(m)
      if (!m.need) return `${labelOf(m)} doesn't wait for an operator, it is ${m.state}.`
      if (m.need.kind === 'anomaly') return ALERT_RULE
      const ask = m.need.kind === 'ask'
      return card({
        kind: 'mission', mission_id: m.mission_id, mission: labelOf(m), title: `${labelOf(m)} needs you: ${m.need.text}`,
        notes: [typeof summary === 'string' && summary.trim(), !ask && m.robot_id && `${m.robot_id} waits at: ${stepName(nowAt(m))}`].filter(Boolean),
        actions: [
          { do: 'resume', label: ask ? 'Continue' : 'Retry' },
          ...(ask ? [] : [{ do: 'skip', label: 'Go to next skill' }]),
          { do: 'cancel', label: 'Cancel mission' },
        ],
      })
    },

    async start_mission({ workflow, robot: robotName, waypoints: swaps }) {
      const { g, wf } = await findWorkflow(workflow)
      const { pins, notes } = swapped(wf, g, swaps)
      const name = given(robotName) ? (await findRobot(robotName)).robot_id : null
      return startCard({ wf, g, pins, swaps: notes, robotName: name, title: `Start ${wf.name}${name ? ` on ${name}` : ''}` })
    },

    async pause_mission({ mission: name }) {
      const m = await findMission(name)
      if (over(m)) return over(m)
      if (m.state !== 'running') return `${labelOf(m)} is not running, it is ${m.state}.`
      return { ...card({ kind: 'mission_pause', auto: true, mission_id: m.mission_id, mission: labelOf(m), title: `Pause ${labelOf(m)}`, notes: [] }), content: 'Pausing now.' }
    },

    async continue_mission({ mission: name, skip, reason: said }) {
      const m = await findMission(name)
      if (over(m)) return over(m)
      if (m.need?.kind === 'anomaly') return ALERT_RULE
      if (m.state === 'queued') return `${labelOf(m)} has not started: it waits in the queue. ${m.queue_why ?? ''}`
      if (m.state === 'running' && !m.wish) return `${labelOf(m)} is running.${skip ? ' To skip a skill, pause it first (pause_mission).' : ''}`
      const at = stepName(nowAt(m))
      const ask = m.need?.kind === 'ask'
      const next = Boolean(skip) && !ask && m.state === 'paused'
      const why = whyText(said)
      const label = next ? 'Go to next skill' : m.need && !ask ? 'Retry' : 'Continue'
      return card({
        kind: 'mission', mission_id: m.mission_id, mission: labelOf(m), why, title: `${label}: ${labelOf(m)}`,
        notes: [
          m.need && `It waits for an operator: ${m.need.text}`,
          next ? `${m.robot_id} leaves out "${at}" and goes on with the next skill` : m.state === 'running' ? 'The pause is taken back' : ask ? `${m.robot_id} goes on with the next skill` : `${m.robot_id} goes on with "${at}"`,
          why && `Reason for the log: ${why}`,
        ].filter(Boolean),
        actions: [{ do: next ? 'skip' : 'resume', label }],
      })
    },

    async cancel_mission({ mission: name, reason: said }) {
      const m = await findMission(name)
      if (over(m)) return over(m)
      if (m.need?.kind === 'anomaly') return ALERT_RULE
      const why = whyText(said)
      return card({
        kind: 'mission', mission_id: m.mission_id, mission: labelOf(m), why, title: `Cancel ${labelOf(m)}`,
        notes: [m.state === 'queued' ? 'It leaves the queue' : `${m.robot_id} stops, ${m.done ?? 0} of ${m.total ?? 0} skills done. It can't be continued afterwards`, why && `Reason for the log: ${why}`].filter(Boolean),
        actions: [{ do: 'cancel', label: 'Cancel mission' }],
      })
    },

    async get_schedules() {
      const [list, workflows] = await Promise.all([schedules(), db.collection('workflows').find({}, { projection: { name: 1 } }).toArray()])
      const names = new Map(workflows.map((w) => [w._id, w.name]))
      return JSON.stringify(list.map((s) => ({
        schedule: s.label, on: s.enabled, rule: whenText(s.when), workflow: names.get(s.workflow_id) ?? 'deleted', robot: s.robot_id ?? 'best robot',
        next_starts: s.enabled ? starts(s.when, s.skip).map(clock) : [],
        ...(s.enabled && s.skip.some((at) => at > Date.now() / 1000) && { skipped: s.skip.filter((at) => at > Date.now() / 1000).map(clock) }),
        ...(s.last?.why && { last_start_failed: `${clock(s.last.at)}: ${s.last.why}` }),
      })))
    },

    async create_schedule(a) {
      const { g, wf } = await findWorkflow(a.workflow)
      const when = ruled(a, null)
      if (!when.repeat) return 'How often? Ask the user: once (which date), every day, or on which days.'
      const bad = whenProblem(when)
      if (bad) return bad
      const next = starts(when)
      if (!next.length) return `${whenText(when)} has already passed. Ask for another time.`
      const { pins, notes } = swapped(wf, g, a.waypoints)
      const name = given(a.robot) ? (await findRobot(a.robot)).robot_id : null
      await checkRobot(wf, pins, name)
      const taken = new Set((await fleet('/schedules')).map((s) => squash(s.name)))
      const base = (given(a.name) ? String(a.name).trim() : wf.name).slice(0, MAX_NAME - 4)
      let title = base
      for (let n = 2; taken.has(squash(title)); n++) title = `${base} ${n}`
      return card({
        kind: 'schedule_save', label: 'Create schedule', schedule_id: null, title: `New schedule: ${title}`,
        notes: [whenText(when), `Starts ${wf.name} on ${name ?? 'the best free robot'}`, goesTo(wf, g, pins), notes.length && joined(notes), nextNote(next)].filter(Boolean),
        body: { name: title, workflow_id: wf._id, pins, robot_id: name, priority: wf.priority ?? 50, enabled: true, when },
      })
    },

    async change_schedule(a) {
      const s = await findSchedule(a.schedule)
      const body = Object.fromEntries(['name', 'workflow_id', 'pins', 'robot_id', 'priority', 'enabled', 'when'].map((k) => [k, s[k]]))
      const notes = []
      const change = (what, from, to) => { if (from !== to) notes.push(`${what}: ${from} → ${to}`) }
      if (given(a.new_name)) { body.name = String(a.new_name).trim().slice(0, MAX_NAME); change('Name', s.name, body.name) }
      if (RULE_KEYS.some((k) => given(a[k]))) {
        const when = ruled(a, s.when)
        const bad = whenProblem(when)
        if (bad) return bad
        change('When', whenText(s.when), whenText(when))
        body.when = JSON.stringify(when) === JSON.stringify(cleanWhen(s.when)) ? s.when : when
      }
      if (given(a.robot) || a.waypoints?.length) {
        const g = await activeGraph()
        const wf = await db.collection('workflows').findOne({ _id: s.workflow_id })
        if (!wf) return `The workflow of ${s.label} was deleted, so it can't start anything.`
        if (wf.graph_id !== g?._id) return `The workflow of ${s.label} belongs to a graph that is not active.`
        if (a.waypoints?.length) {
          const swap = swapped(wf, g, a.waypoints, s.pins)
          body.pins = swap.pins
          notes.push(...swap.notes)
        }
        if (given(a.robot)) body.robot_id = /^(the )?best\b/i.test(a.robot) ? null : (await findRobot(a.robot)).robot_id
        await checkRobot(wf, body.pins, body.robot_id)
        change('Robot', s.robot_id ?? 'best robot', body.robot_id ?? 'best robot')
      }
      if (typeof a.on === 'boolean') { body.enabled = a.on; change('Schedule', s.enabled ? 'on' : 'off', a.on ? 'on' : 'off') }
      if (!notes.length) return `Nothing would change: ${s.label} is already like that.`
      const moved = body.when !== s.when
      const next = starts(body.when, moved ? [] : s.skip)
      if ((body.enabled || moved) && !next.length) return `${whenText(body.when)} has already passed, so it would never start. Ask for a new date or time.`
      if (moved && s.skip.some((at) => at > Date.now() / 1000)) notes.push('Starts skipped before are no longer skipped')
      notes.push(body.enabled ? nextNote(next) : s.enabled ? 'It starts nothing until it is turned on again. A mission already going is not stopped' : 'It is off, so it starts nothing yet')
      const verb = typeof a.on === 'boolean' && a.on !== s.enabled ? (a.on ? 'Turn on' : 'Turn off') : 'Change'
      return card({ kind: 'schedule_save', label: verb === 'Change' ? 'Save' : verb, schedule_id: s.id, title: `${verb} ${s.label}`, notes, body })
    },

    async skip_scheduled_start({ schedule: name, date, time, put_back }) {
      const s = await findSchedule(name)
      if (!s.enabled) return `${s.label} is off, so it has no starts.`
      const back = Boolean(put_back)
      const open = nextStarts(s.when, timeZone, SKIP_LOOKAHEAD, (at) => s.skip.includes(at) === back)
      const hits = open.filter((at) => (!given(date) || dayOf(at) === date) && (!given(time) || timeOf(at) === pad(time)))
      const kind = back ? 'skipped start' : 'start'
      if (!hits.length) return `${s.label} has no ${kind} ${given(date) || given(time) ? 'then' : 'coming'}. ${open.length ? `The next: ${open.slice(0, 5).map(clock).join('; ')}.` : ''}`
      const thatDay = hits.filter((at) => dayOf(at) === dayOf(hits[0]))
      if (given(date) && !given(time) && thatDay.length > 1) return `It starts ${thatDay.length} times that day: ${thatDay.map(timeOf).join(', ')}. Only one can be ${back ? 'put back' : 'skipped'} at a time: ask which.`
      const [at] = hits
      const after = nextStarts(s.when, timeZone, 1, (t) => (t === at ? back : !s.skip.includes(t)))
      return card({
        kind: 'schedule_skip', label: back ? 'Put back' : 'Skip', schedule_id: s.id, at, skip: !back, schedule: s.label, when: clock(at),
        title: `${back ? 'Put back' : 'Skip'} ${s.label}, ${clock(at)}`,
        notes: [back ? 'It starts then after all' : 'Only this start. It can be put back', after.length ? `Next start: ${clock(after[0])}` : 'No other start is planned'],
      })
    },

    async start_schedule_now({ schedule: name }) {
      const s = await findSchedule(name)
      const [g, wf] = await Promise.all([activeGraph(), db.collection('workflows').findOne({ _id: s.workflow_id })])
      if (!wf) return `The workflow of ${s.label} was deleted, so it can't start anything.`
      if (wf.graph_id !== g?._id) return `The workflow of ${s.label} belongs to a graph that is not active.`
      const [next] = s.enabled ? starts(s.when, s.skip, 1) : []
      return startCard({
        wf, g, pins: s.pins ?? {}, swaps: [], robotName: s.robot_id, priority: s.priority, title: `Start ${s.label} now`,
        extra: [next && `Its next planned start is ${clock(next)}`],
        ...(next && { planned: { schedule_id: s.id, at: next, when: clock(next) } }),
      })
    },
  }
}
