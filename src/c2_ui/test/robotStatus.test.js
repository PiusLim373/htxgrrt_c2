import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isBarePrefix, todayPrefix } from '../src/lib/dates.js'
import { battery, navBadge, robotAlerts } from '../src/lib/c2Status.js'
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
  assert.deepEqual(battery(true, 80), { text: '80%', level: 80, tone: null })
  assert.equal(battery(true, 40).tone, 'warn')
  assert.equal(battery(true, 20).tone, 'bad')
  assert.equal(battery(true, 140).level, 100)
  assert.equal(battery(true, undefined), null)
  assert.equal(battery(false, 80), null)
})
