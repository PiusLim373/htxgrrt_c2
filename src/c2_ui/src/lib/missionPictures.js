// Which pictures of a mission belong to which skill, and in which lap. Kept out of the JSX so it can
// be tested.
import { resolutionOf } from './missionView'
import { pathTo } from './wfBlocks'

const NEAR_S = 5     // an anomaly and its log line are written together
const cameraOf = (file, key) => file.slice(key.length + 1).replace(/\.\w+$/, '')

function lapName(m, id, laps) {
  if (!laps?.length) return ''
  const times = pathTo(m.blocks, id)?.filter((b) => b.type === 'repeat').map((b) => b.p.times) ?? []
  return laps.length === 1 ? `Lap ${laps[0]} of ${times[0]}` : `Lap ${laps.join('.')}`
}

// The log line of an anomaly: it names the skill that was held up
const lineOf = (m, a) => m.events
  .filter((e) => e.block_id === a.va && / detected/.test(e.text) && Math.abs(e.at - a.at) < NEAR_S)
  .sort((x, y) => Math.abs(x.at - a.at) - Math.abs(y.at - a.at))[0]

// { block id: [{ key, kind: 'photos' | 'anomaly', at, place, lap, files: [{ file, camera }], ... }] },
// newest first. A shot is with the skill that took it, an anomaly with the video analytics that
// flagged it and the skill it held up. files is empty until C2 has them. An anomaly has also n, what,
// va, held and resolution: what the operator chose.
export function picturesOf(m, photos) {
  const out = {}
  const put = (id, group) => { (out[id] ??= []).push(group) }
  const filesOf = (key) => (photos[key]?.snapshots ?? []).map((file) => ({ file, camera: cameraOf(file, key) }))
  m.shots.forEach((s, i) => {
    const next = m.shots.slice(i + 1).find((x) => x.block_id === s.block_id)?.at ?? Infinity
    const line = m.events.find((e) => e.block_id === s.block_id && e.at > s.at - 1 && e.at < next && / taken/.test(e.text))
    put(s.block_id, { key: s.key, kind: 'photos', at: s.at, place: s.place, count: s.count, lap: lapName(m, s.block_id, line?.laps), files: filesOf(s.key) })
  })
  m.anomalies.forEach((a) => {
    const line = lineOf(m, a)
    const held = line?.also?.[0] ?? null
    const laps = held && m.events.filter((e) => e.block_id === held && e.at <= a.at).at(-1)?.laps
    const answer = held && m.events.find((e) => e.at > a.at && resolutionOf(e.text))
    const group = { key: `anomaly_${a.n}`, kind: 'anomaly', at: a.at, place: a.place, n: a.n, what: a.kind, va: a.va, held, resolution: answer ? resolutionOf(answer.text) : null, lap: held ? lapName(m, held, laps) : '', image: a.image, files: a.image ? filesOf(a.image) : [] }
    put(a.va, group)
    if (held && held !== a.va) put(held, group)
  })
  for (const list of Object.values(out)) list.sort((a, b) => b.at - a.at)
  return out
}

// What a skill's card says it has: { photos, anomalies }
export function countsOf(groups = []) {
  return {
    photos: groups.reduce((n, g) => n + (g.kind === 'photos' ? g.count : 0), 0),
    anomalies: groups.filter((g) => g.kind === 'anomaly').length,
  }
}
