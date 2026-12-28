import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isBarePrefix, todayPrefix } from '../src/lib/dates.js'
import { atWaypoint, battery, navBadge, robotAlerts, robotWarnings, returnLine, showsCharge, routeLine } from '../src/lib/c2Status.js'
import { readyChecks } from '../src/lib/c2Steps.js'

const loc = { ok: true, text: 'Localized on Room A' }
const checks = (over = {}) => readyChecks({ statusLive: true, walking: true, mode: 'balance_stand', loc, paused: false, ...over })
const alerts = (over = {}, rest = {}) => robotAlerts({ live: true, navState: 'idle', mapsOk: true, checks: checks(over), ...rest })

test('each state has its badge: idle stands out, waiting states spin, offline is an outline', () => {
  assert.deepEqual(navBadge(true, 'idle'), { text: 'IDLE', tone: 'idle', spin: false })
  assert.deepEqual(navBadge(true, 'navigating'), { text: 'NAVIGATING', tone: 'ok', spin: false })
  for (const s of ['initializing', 'map_switching']) {
    assert.deepEqual([navBadge(true, s).tone, navBadge(true, s).spin], ['busy', true])
  }
  assert.equal(navBadge(true, 'map_switching').text, 'MAP SWITCHING')
  assert.equal(navBadge(true, 'paused').tone, 'warn')
  assert.equal(navBadge(true, 'canceled').tone, 'idle')
  for (const s of ['unlocalized', 'navigation_failed', 'error']) assert.equal(navBadge(true, s).tone, 'bad')
  assert.deepEqual(navBadge(false, 'navigating'), { text: 'OFFLINE', tone: null, spin: false })
  assert.deepEqual(navBadge(true, ''), { text: 'UNKNOWN', tone: null, spin: false })
})

test('waiting looks like idle; station and charging have their own tones', () => {
  assert.deepEqual(navBadge(true, 'waiting'), { text: 'WAITING', tone: 'idle', spin: false })
  assert.deepEqual(navBadge(true, 'station'), { text: 'STATION', tone: 'station', spin: false })
  assert.deepEqual(navBadge(true, 'charging'), { text: 'CHARGING', tone: 'charging', spin: false })
})

test('at a station the badge says it, so no extra warning', () => {
  assert.deepEqual(alerts({ navState: 'station' }, { navState: 'station' }), [])
})

test('a ready robot shows no warnings', () => assert.deepEqual(alerts(), []))

test('each unmet condition shows with the button that fixes it', () => {
  const out = alerts({ walking: false, loc: { ok: false, text: 'Not localized on any map' } }, { mapsOk: false })
  assert.deepEqual(out.map((a) => [a.key, a.fix]), [['maps', null], ['walking', 'ui'], ['localized', 'relocalize']])
  assert.equal(out[2].text, 'Not localized on any map')
})

test('what the badge already says is not repeated', () => {
  assert.deepEqual(alerts({ paused: true }, { navState: 'paused' }), [])
  assert.deepEqual(alerts({ statusLive: false }, { live: false }), [])
  assert.deepEqual(alerts({ walking: false }, { navState: 'initializing' }), [])
  assert.deepEqual(alerts({ loc: { ok: 'busy', text: 'Switching map' } }, { navState: 'map_switching' }), [])
})

test('a date alone is not a name', () => {
  assert.equal(todayPrefix(new Date(2026, 11, 1)), '261201_')
  assert.equal(isBarePrefix('261201_'), true)
  assert.equal(isBarePrefix('261201_lab'), false)
  assert.equal(isBarePrefix('lab_'), false)
})

test('battery: a plain number until it runs low, nothing without a reading', () => {
  assert.deepEqual(battery(true, 80), { text: '80%', level: 80, tone: null, charging: false })
  assert.equal(battery(true, 40).tone, 'warn')
  assert.equal(battery(true, 20).tone, 'bad')
  assert.equal(battery(true, 140).level, 100)
  assert.equal(battery(true, undefined), null)
  assert.equal(battery(false, 80), null)
})

test('a charging robot shows a green charging battery, even when low', () => {
  assert.deepEqual(battery(true, 15, 'charging'), { text: '15%', level: 15, tone: 'ok', charging: true })
  assert.equal(battery(true, 15, 'idle').charging, false)
  assert.equal(battery(true, 15, 'paused').tone, 'bad')
})

test('Charge replaces Cancel only on an idle or canceled robot with no route running', () => {
  const r = (navState, run = null, online = true) => ({ online, status: { navigation_state: navState }, run })
  assert.equal(showsCharge(r('idle')), true)
  assert.equal(showsCharge(r('canceled')), true)
  assert.equal(showsCharge(r('idle', { state: 'waiting' })), false)
  assert.equal(showsCharge(r('idle', { state: 'completed' })), true)
  assert.equal(showsCharge(r('navigating')), false)
  assert.equal(showsCharge(r('charging')), false)
  assert.equal(showsCharge(r('idle', null, false)), false)
})

test('robot list line: where a running route goes and its priority', () => {
  const run = { state: 'executing', target: { name: 'POI2' }, priority: 75 }
  assert.equal(routeLine({ online: true, run }), 'To POI2 · priority 75')
  assert.equal(routeLine({ online: true, run: { ...run, state: 'completed' } }), null)
  assert.equal(routeLine({ online: false, run }), null)
})

const robotOf = (over = {}, status = {}) => ({
  robot_id: 'r1', online: true, maps_ok: true, mission: null, run: null,
  status: { navigation_state: 'idle', localization_status: 'localized', current_map_id: 'm1', walking_enabled: true, is_paused: false, ...status },
  ...over,
})
const where = { graphMaps: ['m1'], label: (m) => m }

test('the warning sign: a mission waiting for someone comes first, even with the robot offline', () => {
  assert.deepEqual(robotWarnings(robotOf(), where), [])
  const mission = { label: 'Patrol #3', need: true }
  assert.deepEqual(robotWarnings(robotOf({ mission }), where), ['Patrol #3: Request Intervention'])
  assert.deepEqual(robotWarnings(robotOf({ mission, online: false }), where), ['Patrol #3: Request Intervention'])
  assert.equal(robotWarnings(robotOf({ mission, maps_ok: false }), where).length, 2)
})

test('the warning sign: what stops a route, the same for every robot; not what the badge says', () => {
  assert.equal(robotWarnings(robotOf({ maps_ok: false }), where).length, 1)
  assert.equal(robotWarnings(robotOf({}, { walking_enabled: false }), where).length, 1)
  assert.match(robotWarnings(robotOf({}, { localization_status: 'failed' }), where)[0], /localize/)
  assert.deepEqual(robotWarnings(robotOf({}, { is_paused: true, navigation_state: 'paused' }), where), [])
  assert.deepEqual(robotWarnings(robotOf({}, { localization_status: 'pending', navigation_state: 'map_switching' }), where), [])
  assert.deepEqual(robotWarnings(robotOf({ online: false }), where), [])
})

test('a robot on its way back to a charger, or waiting to go, says so', () => {
  const run = { origin: 'return', state: 'executing', target: { name: 'Charger 2' } }
  assert.equal(returnLine({ online: true, run }), 'Returning to Charger 2')
  assert.equal(returnLine({ online: true, run: { ...run, state: 'completed' } }), null)
  assert.equal(returnLine({ online: true, run: { ...run, origin: 'operator' } }), null)
  assert.equal(returnLine({ online: true, run: null, returning: { why: 'No free charger.' } }), 'Waiting to return to a charger: No free charger.')
  assert.equal(returnLine({ online: true, run: null, returning: { why: '' } }), null)
})

test('a robot at a waypoint shows its name, else its id, else its pose', () => {
  assert.equal(atWaypoint({ at_waypoint: { id: 'p1', name: 'POI2' } }), 'POI2')
  assert.equal(atWaypoint({ at_waypoint: { id: 'p1', name: ' ' } }), 'p1')
  assert.equal(atWaypoint({ at_waypoint: null }), null)
})
