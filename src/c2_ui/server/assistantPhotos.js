// The assistant's pictures: a robot's camera now, and the photos and alerts of missions. The user
// sees them in the chat and the LLM sees them too: { photos: [{ title, sub, mission? }], images }
// in the same order. show_camera only opens a camera on the Dashboard.
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { numbered } from './assistantMissions.js'
import { okFile, okId } from './routePhotos.js'
import { today } from './scheduleTimes.js'

export const MAX_SHOWN = 6
const FRAME_TIMEOUT_MS = 5000
const MAX_BYTES = 8 * 1024 * 1024
const MISSIONS_READ = 200
const ALERT = { fire: 'Fire alert', intrusion: 'Intrusion alert' }
const SEEN = 'The user sees this in the chat, and you see the pictures too'

const str = (description) => ({ type: 'string', description })
const robot = str('The robot id, exactly as listed')

export const photoToolDefs = (fn) => [
  fn('camera_photo', "Take a picture through a robot's cameras now and show it in the chat. Also use it to see for yourself what is in front of a robot", {
    robot, cameras: { type: 'array', items: { type: 'string' }, description: 'Camera names, e.g. front, or "all". Leave out for the main one' },
  }, ['robot']),
  fn('show_photos', 'Show stored pictures of missions in the chat: photos the robots took and pictures of fire and intrusion alerts. The newest by default', {
    mission: str('Only this mission, e.g. "Patrol #12". A name alone means its newest mission with pictures'),
    kind: { type: 'string', enum: ['alerts', 'fire', 'intrusion', 'photos'], description: 'alerts: fire and intrusion. photos: those taken by the workflow. Leave out for all' },
    robot: str('Only from this robot id'), place: str('Only at this waypoint, e.g. POI1'), camera: str('Only this camera, e.g. front'),
    date: str('Only from this day, YYYY-MM-DD'),
    count: { type: 'integer', description: `How many, up to ${MAX_SHOWN}. 1 for "the last one"` }, skip: { type: 'integer', description: 'To show more: how many were already shown' },
  }),
  fn('show_camera', "Open or close a robot's live camera on the Dashboard, as its camera button does", {
    robot, on: { type: 'boolean', description: 'false to close it' }, camera: str('Which one, or "all". Leave out to keep the one shown last'),
  }, ['robot', 'on']),
]

const isPicture = (b) => (b[0] === 0xff && b[1] === 0xd8) || b.subarray(0, 4).toString('latin1') === '\x89PNG'

export function createPhotoTools({ db, clock, findRobot, squash, card, timeZone, photosDir }) {
  const timeNow = () => new Date().toLocaleTimeString('en-GB', { timeZone })

  // The names the user meant, of the cameras a robot has. Throws when one isn't there.
  function pick(r, wanted) {
    const have = r.cameras ?? []
    if (!have.length) throw new Error(`${r.robot_id} sends no camera pictures to C2.`)
    const list = (Array.isArray(wanted) ? wanted : [wanted]).filter(Boolean)
    if (list.some((c) => squash(c) === 'all')) return have
    return [...new Set(list.map((c) => {
      const hit = have.find((h) => squash(h) === squash(c).replace(/(camera|cam|view)+$/, ''))
      if (!hit) throw new Error(`${r.robot_id} has no camera "${c}". It has: ${have.join(', ')}.`)
      return hit
    }))]
  }

  async function frame(r, camera) {
    let res
    try {
      res = await fetch(`${r.ui_url}/camera/${encodeURIComponent(camera)}.jpg`, { signal: AbortSignal.timeout(FRAME_TIMEOUT_MS) })
    } catch { throw new Error('the robot did not answer') }
    const data = res.ok ? Buffer.from(await res.arrayBuffer()) : null
    if (!data || data.length > MAX_BYTES || !isPicture(data)) throw new Error('no picture from it now')
    return data
  }

  // The files C2 has of a mission: { key: [file] }
  async function filesOf(id) {
    if (!photosDir || !okId(id)) return {}
    try {
      const index = JSON.parse(await readFile(path.join(photosDir, id, 'index.json'), 'utf8'))
      return Object.fromEntries(Object.entries(index).map(([k, v]) => [k, (v.snapshots ?? []).filter(okFile)]))
    } catch { return {} }
  }
  const read = (id, file) => readFile(path.join(photosDir, id, file)).then((b) => (b.length <= MAX_BYTES && isPicture(b) ? b : null), () => null)

  const label = (m) => `${m.name} #${m.no}`
  // Every shot and alert of a mission: { m, key, at, place, alert? }
  const eventsOf = (m) => [
    ...(m.shots ?? []).map((s) => ({ m, key: s.key, at: s.at, place: s.place })),
    ...(m.anomalies ?? []).map((a) => ({ m, key: a.image, at: a.at, place: a.place, alert: a.kind })),
  ]

  const waits = (p) => p.m.need?.kind === 'anomaly' && p.m.anomalies.at(-1).at === p.at

  // Reads pictures and puts them in one answer. list: [{ m, id, file, at, place, alert, camera }]
  async function answer(list) {
    const data = await Promise.all(list.map((p) => read(p.id, p.file)))
    const got = list.filter((_, i) => data[i])
    const title = (p) => (p.alert ? ALERT[p.alert] ?? `${p.alert} alert` : `${p.camera} camera`)
    const facts = (p) => [p.m.robot_id, p.place, clock(p.at)].filter(Boolean)
    return {
      count: got.length,
      text: got.map((p, i) => `${i + 1}. ${[title(p), ...facts(p), label(p.m)].join(', ')}${p.alert ? (waits(p) ? ' (waits for an operator on the Missions page)' : ' (already dealt with, nothing to decide)') : ''}`).join('\n'),
      images: data.filter(Boolean).map((b) => b.toString('base64')),
      photos: got.map((p) => ({ title: title(p), sub: facts(p).join(' · '), mission: { id: p.id, label: label(p.m) } })),
    }
  }

  const tools = {
    async camera_photo({ robot: name, cameras }) {
      const r = await findRobot(name)
      if (!r.online) return `${r.robot_id} is offline, so its cameras can't be seen. show_photos can show older pictures of it.`
      const chosen = pick(r, cameras)
      const list = (chosen.length ? chosen : r.cameras.slice(0, 1)).slice(0, MAX_SHOWN)
      const got = await Promise.all(list.map((c) => frame(r, c).then((b) => ({ c, b }), (err) => ({ c, err }))))
      const ok = got.filter((g) => g.b)
      const bad = got.filter((g) => g.err).map((g) => `${g.c}: ${g.err.message}`).join('; ')
      if (!ok.length) return `No picture from ${r.robot_id}. ${bad}.`
      const at = timeNow()
      return {
        content: `${SEEN}. ${r.robot_id} at ${at}: ${ok.map((g, i) => `${i + 1}. ${g.c} camera`).join(', ')}.${bad ? ` Missing: ${bad}.` : ''}`,
        images: ok.map((g) => g.b.toString('base64')),
        photos: ok.map((g) => ({ title: `${g.c} camera`, sub: `${r.robot_id} · ${at}` })),
      }
    },

    async show_photos({ mission, kind, robot: name, place, camera, date, count, skip }) {
      const query = { $or: [{ 'shots.0': { $exists: true } }, { 'anomalies.0': { $exists: true } }] }
      if (name) query.robot_id = (await findRobot(name)).robot_id
      const want = squash(mission)
      const no = Number(String(mission ?? '').match(/(\d+)\s*$/)?.[1])
      let missions = await db.collection('missions')
        .find(query, { projection: { mission_id: 1, name: 1, no: 1, robot_id: 1, need: 1, shots: 1, anomalies: 1 } }).sort({ created_at: -1 }).limit(MISSIONS_READ).toArray()
      let byName = false
      if (want) {
        const exact = missions.filter((m) => numbered(m, mission, squash))
        byName = !exact.length
        missions = byName ? missions.filter((m) => squash(m.name) === want) : exact
        if (!missions.length) {
          const known = no ? await db.collection('missions').findOne({ no }) : null
          return known && numbered(known, mission, squash) ? `${label(known)} has no pictures.` : `No mission with pictures is called "${mission}".`
        }
      }
      const fits = (e) => (!kind || (kind === 'photos' ? !e.alert : kind === 'alerts' ? e.alert : e.alert === kind))
        && (!place || squash(e.place) === squash(place)) && (!date || today(timeZone, e.at * 1000) === date)
      let events = missions.map((m) => eventsOf(m).filter(fits)).filter((l) => l.length)
      if (byName && !date) events = events.slice(0, 1)
      events = events.flat().sort((a, b) => b.at - a.at)
      if (!events.length) return 'C2 has no pictures like that.'

      const files = new Map(await Promise.all([...new Set(events.map((e) => e.m.mission_id))].map(async (id) => [id, await filesOf(id)])))
      const pictures = []
      let missing = 0
      for (const e of events) {
        const own = (e.key && files.get(e.m.mission_id)[e.key]) || []
        if (!own.length) missing += 1
        for (const file of own) {
          const cam = file.slice(e.key.length + 1).replace(/\.\w+$/, '')
          if (!camera || e.alert || squash(cam) === squash(camera).replace(/(camera|cam|view)+$/, '')) pictures.push({ ...e, id: e.m.mission_id, file, camera: cam })
        }
      }
      const away = missing ? ` ${missing} of these alerts or photo stops have no picture in C2: it was not taken, or is still on the robot.` : ''
      if (!pictures.length) return `Nothing to show.${away}`
      const from = Math.max(0, Math.trunc(Number(skip)) || 0)
      const page = pictures.slice(from, from + Math.min(Math.max(1, Math.trunc(Number(count)) || MAX_SHOWN), MAX_SHOWN))
      if (!page.length) return `There are no more, ${pictures.length} in all.`
      const out = await answer(page.sort((a, b) => a.at - b.at))
      if (!out.count) return 'C2 has lost the files of these pictures.'
      const more = pictures.length - from - page.length
      return { content: `${SEEN}, oldest first:\n${out.text}\n${more > 0 ? `${more} more, older, not shown: say so, and call again with skip ${from + page.length} if the user wants them.` : 'There are no more.'}${away}`, images: out.images, photos: out.photos }
    },

    async show_camera({ robot: name, on, camera }) {
      const r = await findRobot(name)
      if (on === false) return { ...card({ kind: 'camera', auto: true, on: false, target: r.robot_id, title: `Close ${r.robot_id}'s camera`, notes: [] }), content: 'Closing now.' }
      if (!r.online) return `${r.robot_id} is offline, so its camera can't be shown.`
      const cams = pick(r, camera)
      const all = squash(camera) === 'all'
      return { ...card({ kind: 'camera', auto: true, on: true, target: r.robot_id, camera: all ? '*' : cams[0] ?? null, title: `Show ${r.robot_id}'s ${all ? 'cameras' : cams[0] ? `${cams[0]} camera` : 'camera'} on the Dashboard`, notes: [] }), content: 'Opening now.' }
    },
  }

  // The picture of a mission's last alert, for explaining it: { images, photos, content } or null
  async function alertPhoto(m) {
    const last = eventsOf(m).filter((e) => e.alert).sort((a, b) => b.at - a.at)[0]
    const file = last?.key && (await filesOf(m.mission_id))[last.key]?.[0]
    if (!file) return null
    const out = await answer([{ ...last, id: m.mission_id, file }])
    return out.count ? { images: out.images, photos: out.photos } : null
  }
  return { tools, alertPhoto }
}
