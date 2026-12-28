import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MongoClient } from 'mongodb'
import { createTools } from '../assistantTools.js'
import { toHistory } from '../assistant.js'
import { MONGO_URL, fakeServer, tempDir } from './helpers.js'

const DB = 'c2_test_assistant_photos'
const jpg = (s) => Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from(s)])
const b64 = (s) => jpg(s).toString('base64')
const DAY = Date.parse('2026-06-01T04:00:00Z') / 1000   // noon in Singapore
let fleet, robotUi, mongo, db, run, dir, robots
const robot = (robot_id, extra = {}) => ({ robot_id, online: true, cameras: ['front', 'rear', 'thermal'], ui_url: robotUi.url, status: {}, ...extra })
const mission = (no, at, extra = {}) => ({ _id: `m_${no}`, mission_id: `m_${no}`, no, name: 'Patrol', robot_id: 'mock_01', state: 'completed', created_at: at, shots: [], anomalies: [], blocks: [], ...extra })
const shot = (n, at, place = 'POI1') => ({ key: `shot_${n}`, at, place, count: 2 })
const alert = (n, at, kind) => ({ n, at, kind, place: 'POI2', image: `incident_${n}` })
function files(id, index) {
  mkdirSync(join(dir, id), { recursive: true })
  writeFileSync(join(dir, id, 'index.json'), JSON.stringify(Object.fromEntries(Object.entries(index).map(([k, l]) => [k, { snapshots: l.map((c) => `${k}_${c}.jpg`) }]))))
  for (const [k, l] of Object.entries(index)) for (const c of l) writeFileSync(join(dir, id, `${k}_${c}.jpg`), jpg(`${id}/${k}_${c}`))
}

before(async () => {
  dir = tempDir()
  robotUi = await fakeServer((app) => {
    app.get('/camera/thermal.jpg', (_q, r) => r.status(503).json({ error: 'no camera' }))
    app.get('/camera/:f', (q, r) => r.type('jpg').send(jpg(q.params.f)))
  })
  fleet = await fakeServer((app) => {
    app.get('/robots', (_q, r) => r.json(robots))
    app.get('/missions/:id', async (q, r) => r.json(await db.collection('missions').findOne({ _id: q.params.id })))
    app.get('/logs', (_q, r) => r.json({ entries: [] }))
  })
  mongo = new MongoClient(MONGO_URL)
  db = mongo.db(DB)
  await db.dropDatabase()
  await db.collection('missions').insertMany([
    mission(1, DAY - 86400, { anomalies: [alert(1, DAY - 86400, 'fire')] }),
    mission(2, DAY, { robot_id: 'mock_02', shots: [shot(1, DAY + 10), shot(2, DAY + 20, 'POI3'), shot(3, DAY + 30), shot(4, DAY + 40)], anomalies: [alert(1, DAY + 15, 'intrusion')] }),
    mission(3, DAY + 100, { name: 'Empty' }),
    mission(4, DAY + 200, { name: 'Late', state: 'paused', need: { kind: 'anomaly', text: 'Fire detected', at: DAY + 210, block_id: 'x' }, anomalies: [alert(1, DAY + 210, 'fire')] }),
  ])
  files('m_1', { incident_1: ['incident'] })
  files('m_2', { shot_1: ['front', 'rear'], shot_2: ['front', 'rear'], shot_3: ['front', 'rear'], incident_1: ['incident'] })   // shot_4 is not here yet
  run = createTools({ fleetUrl: fleet.url, db, timeZone: 'Asia/Singapore', guides: [], photosDir: dir })
})
after(async () => { await db.dropDatabase(); await mongo.close(); await fleet.close(); await robotUi.close() })
beforeEach(() => { robots = [robot('mock_01'), robot('mock_02', { online: false }), robot('go2_01', { cameras: [] })] })

test('a camera picture is taken now, for the user and the LLM', async () => {
  const one = await run('camera_photo', { robot: 'mock 01' })
  assert.deepEqual(one.images, [b64('front.jpg')])
  assert.equal(one.photos[0].title, 'front camera')
  assert.match(one.photos[0].sub, /^mock_01 · \d\d:\d\d:\d\d$/)
  assert.ok(!one.content.includes('127.0.0.1'), 'no addresses to the LLM')
  assert.deepEqual((await run('camera_photo', { robot: 'mock_01', cameras: ['rear camera'] })).images, [b64('rear.jpg')])
  const all = await run('camera_photo', { robot: 'mock_01', cameras: ['all'] })
  assert.equal(all.images.length, 2)
  assert.match(all.content, /Missing: thermal: no picture/)
})

test('no picture gives the reason and nothing to show', async () => {
  for (const [args, why] of [[{ robot: 'mock_02' }, /offline/], [{ robot: 'go2_01' }, /sends no camera/], [{ robot: 'mock_01', cameras: ['top'] }, /no camera "top".*front, rear/], [{ robot: 'mock_01', cameras: ['thermal'] }, /No picture from mock_01/]]) {
    const out = await run('camera_photo', args)
    assert.match(out.content, why)
    assert.ok(!out.photos && !out.images)
  }
  robots[0].ui_url = 'http://127.0.0.1:1'
  const dead = await run('camera_photo', { robot: 'mock_01' })
  assert.match(dead.content, /did not answer/)
  assert.ok(!dead.content.includes('127.0.0.1'))
})

test('the newest alert, and those of one day or kind', async () => {
  const last = await run('show_photos', { kind: 'alerts', count: 1, robot: 'mock_02' })
  assert.deepEqual(last.photos, [{ title: 'Intrusion alert', sub: 'mock_02 · POI2 · Mon 1 Jun, 12:00', mission: { id: 'm_2', label: 'Patrol #2' } }])
  assert.deepEqual(last.images, [b64('m_2/incident_1_incident')])
  assert.match(last.content, /already dealt with/)
  assert.equal((await run('show_photos', { kind: 'fire', date: '2026-05-31' })).photos[0].mission.label, 'Patrol #1')
  assert.match((await run('show_photos', { kind: 'fire', date: '2026-05-01' })).content, /no pictures like that/)
})

test('the photos of one mission, a page at a time, with those still missing', async () => {
  const first = await run('show_photos', { mission: 'Patrol #2' })
  assert.equal(first.photos.length, 6)
  assert.deepEqual(first.photos.slice(-2).map((p) => p.title), ['front camera', 'rear camera'])
  assert.equal((await run('show_photos', { mission: 'patrol 2' })).photos.length, 6)
  assert.match(first.content, /1 more, older, not shown.*skip 6/)
  assert.match(first.content, /1 of these .* still on the robot/)
  assert.equal((await run('show_photos', { mission: '#2', skip: 6 })).photos.length, 1)
  assert.match((await run('show_photos', { mission: '2', skip: 20 })).content, /no more, 7 in all/)
  assert.deepEqual((await run('show_photos', { mission: 'patrol', kind: 'photos', camera: 'rear', place: 'poi 3' })).images, [b64('m_2/shot_2_rear')])
  assert.match((await run('show_photos', { mission: '#2', place: 'POI' })).content, /no pictures like that/)
  assert.match((await run('show_photos', { mission: 'Empty #3' })).content, /Empty #3 has no pictures/)
  assert.match((await run('show_photos', { mission: 'Nope' })).content, /No mission with pictures/)
})

test('explaining an alert shows its picture, or goes without when C2 has none yet', async () => {
  const without = await run('get_mission', { mission: 'Late #4' })
  assert.ok(!without.photos && !JSON.parse(without.content).alert_picture)
  files('m_4', { incident_1: ['incident'] })
  const out = await run('get_mission', { mission: 'Late #4' })
  assert.deepEqual(out.images, [b64('m_4/incident_1_incident')])
  assert.match(JSON.parse(out.content).next, /Missions page only/)
  assert.match((await run('show_photos', { mission: 'Late 4' })).content, /waits for an operator/)
})

test('a camera view opens by itself, only on a robot that has it', async () => {
  const { card } = await run('show_camera', { robot: 'mock_01', on: true, camera: 'rear' })
  assert.deepEqual([card.auto, card.on, card.target, card.camera], [true, true, 'mock_01', 'rear'])
  assert.equal((await run('show_camera', { robot: 'mock_01', on: true })).card.camera, null)
  assert.equal((await run('show_camera', { robot: 'mock_01', on: true, camera: 'all' })).card.camera, '*')
  assert.match((await run('show_camera', { robot: 'mock_02', on: true })).content, /offline/)
  assert.equal((await run('show_camera', { robot: 'mock_02', on: false })).card.on, false)
})

test('the LLM is told when a picture is no longer there', () => {
  const tool = (n) => ({ role: 'tool', tool_name: 'show_photos', content: `shown ${n}`, images: ['AAAA', 'AAAA', 'AAAA', 'AAAA'] })
  const out = toHistory([{ role: 'user', content: 'x' }, tool(1), tool(2)], 1e6)
  assert.ok(!out[1].images && /no longer attached/.test(out[1].content))
  assert.equal(out[2].images.length, 4)
})
