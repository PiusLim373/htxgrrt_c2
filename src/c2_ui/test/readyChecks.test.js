import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readyChecks, sendBlocker, WORKING_OUT } from '../src/lib/c2Steps.js'

const loc = { ok: true, text: 'Localized on Room A', hint: false }
const base = { statusLive: true, walking: true, mode: 'balance_stand', loc, paused: false, navState: 'idle' }

test('ready checks come in order: connected, walking, localized, not paused, released', () => {
  const c = readyChecks(base)
  assert.deepEqual(c.map((x) => x.key), ['connected', 'walking', 'localized', 'unpaused', 'released'])
  assert.ok(c.every((x) => x.ok === true))
})

test('offline fails every check', () => {
  const c = readyChecks({ ...base, statusLive: false })
  assert.ok(c.every((x) => x.ok !== true))
  assert.equal(c[0].text, 'No status from the robot')
})

test('not walking, lost and paused each name the problem', () => {
  const c = readyChecks({ ...base, walking: false, mode: 'damping', loc: { ok: false, text: 'Not localized on any map' }, paused: true })
  assert.equal(c[1].ok, false)
  assert.equal(c[1].text, 'Not in walking mode (damping): open the robot UI and WALK')
  assert.deepEqual([c[2].ok, c[2].text], [false, 'Not localized on any map'])
  assert.equal(c[3].ok, false)
})

test('walking comes only from walking_enabled, not from being unpaused', () => {
  const c = readyChecks({ ...base, walking: false, mode: 'balance_stand', paused: false })
  assert.equal(c[1].ok, false)
  assert.equal(readyChecks({ ...base, walking: false, mode: '' })[1].text,
    'Not in walking mode (no robot state): open the robot UI and WALK')
})

test('robots without walking_enabled fall back to the lying modes', () => {
  assert.equal(readyChecks({ ...base, walking: undefined, mode: 'joint_lock' })[1].ok, true)
  const c = readyChecks({ ...base, walking: undefined, mode: 'damping' })
  assert.equal(c[1].ok, false)
  assert.match(c[1].text, /lying limp/)
})

test('a run\'s own map switch is busy, not a failure', () => {
  const c = readyChecks({ ...base, loc: { ok: 'busy', text: 'Switching map' } })
  assert.equal(c[2].ok, 'busy')
})

const okPreview = {
  to: { ok: true, stops: [] }, through: { ok: false, reason: 'No links reach Bay' },
  destReason: null, loading: false, error: null,
}
const sb = (over = {}) => sendBlocker({ navBlock: null, checks: readyChecks(base), switching: false, preview: okPreview, mode: 'to', ...over })

test('a ready robot with a plan can send', () => {
  assert.equal(sb(), null)
})

test('a failed plan gives its own reason', () => {
  assert.equal(sb({ mode: 'through' }), 'No links reach Bay')
})

test('command blocker wins, then a map switch, then readiness', () => {
  assert.equal(sb({ navBlock: 'robot is offline', switching: true }), 'robot is offline')
  assert.match(sb({ switching: true }), /Switching maps/)
  assert.match(sb({ checks: readyChecks({ ...base, paused: true }) }), /Paused/)
})

test('a running route does not block: the new one replaces it', () => {
  assert.equal(sb({ checks: readyChecks({ ...base, navState: 'navigating' }) }), null)
})

test('destination and preview errors come before the plan', () => {
  assert.equal(sb({ preview: { ...okPreview, destReason: 'Not a destination' } }), 'Not a destination')
  assert.equal(sb({ preview: { ...okPreview, error: 'c2_fleet down' } }), 'c2_fleet down')
})

test('no plan yet reads as working it out', () => {
  assert.equal(sb({ preview: { ...okPreview, to: null, loading: true } }), WORKING_OUT)
})

test('a robot at a station must be released before a route', () => {
  const c = readyChecks({ ...base, navState: 'station' })
  assert.deepEqual([c[4].ok, c[4].text], [false, 'At a station: release it first'])
  assert.equal(readyChecks(base)[4].text, 'Not at a station')
})
