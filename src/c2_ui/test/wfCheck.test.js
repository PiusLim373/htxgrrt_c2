import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lostPins, notices, pinUsers, problems, workflowList } from '../src/lib/wfCheck.js'
import { makeBlock } from '../src/lib/wfBlocks.js'

const b = (id, type, p = {}, blocks) => {
  const m = makeBlock(type)
  return { ...m, id, p: { ...m.p, ...p }, ...(blocks && { blocks }) }
}
const graph = {
  id: 'g_a',
  pins: [{ id: 'pin_1', type: 'action', label: 'Lobby' }, { id: 'pin_2', type: 'map_switch' }, { id: 'pin_3', type: 'simple' }],
}
const go = (id, pin = 'pin_1', pin_name = 'Lobby') => b(id, 'goto', { pin, pin_name })
const wf = (...blocks) => ({ id: 'w_a', name: 'A', graph_id: 'g_a', blocks })
const of = (block, g = graph) => problems(wf(block), g).get(block.id)

test('a set up skill has no problem, also after its waypoint is renamed', () => {
  assert.equal(of(go('b_1')), undefined)
  assert.equal(of(go('b_1'), { ...graph, pins: [{ id: 'pin_1', type: 'action', label: 'Foyer' }] }), undefined)
})

test('waypoint: none chosen, gone (named), wrong type', () => {
  assert.match(of(go('b_1', null, ''))[0], /Choose a waypoint/)
  assert.match(of(go('b_1', 'pin_9', 'Old gate'))[0], /Old gate/)
  for (const pin of ['pin_2', 'pin_3']) assert.equal(of(go('b_1', pin)).length, 1)
})

test('deleted graph marks every goto', () => {
  const p = problems(wf(go('b_1'), b('b_2', 'repeat', {}, [go('b_3')])), null)
  assert.deepEqual([...p.keys()], ['b_1', 'b_3'])
})

test('missing settings', () => {
  assert.ok(of(b('b_1', 'ask', { text: ' ' })))
  assert.ok(of(b('b_1', 'notify', { text: '' })))
  assert.ok(of(b('b_1', 'repeat')))
  assert.deepEqual(of(b('b_1', 'repeat', { times: 1 }, [go('b_2')])), ['Repeat at least 2 times.'])
  assert.equal(of(b('b_1', 'repeat', { times: 2 }, [go('b_2')])), undefined)
  assert.ok(of(b('b_1', 'wait', { sec: 0 })))
  assert.ok(of(b('b_1', 'va', { on: true, detect: [] })))
  assert.equal(of(b('b_1', 'va', { on: false, detect: [] })), undefined)
})

test('until resolved only in the anomaly lane', () => {
  assert.ok(of(b('b_1', 'sound', { on: true, play: 'until_resolved' })))
  const inLane = problems(wf(b('b_1', 'va', { on: true, detect: ['fire'] }, [b('b_2', 'sound', { on: true, play: 'until_resolved' })])), graph)
  assert.equal(inLane.size, 0)
})

test('the lane of an off VA is ignored', () => {
  assert.equal(problems(wf(b('b_1', 'va', { on: false }, [b('b_2', 'notify', { text: '' })])), graph).size, 0)
})

test('notices: empty, or left on at the end', () => {
  assert.equal(notices(wf()).length, 1)
  const on = b('b_1', 'va', { on: true })
  const loop = b('b_2', 'sound', { on: true, play: 'loop' })
  assert.equal(notices(wf(on, loop)).length, 2)
  assert.equal(notices(wf(on, loop, b('b_3', 'va', { on: false }), b('b_4', 'sound', { on: false }))).length, 0)
  assert.equal(notices(wf(b('b_3', 'va', { on: false }), on)).length, 1)
  assert.equal(notices(wf(b('b_2', 'sound', { on: true, play: 'once' }))).length, 0)
})

test('pinUsers looks inside lanes and only at that graph', () => {
  const a = wf(b('b_1', 'repeat', {}, [go('b_2')]))
  const other = { ...wf(go('b_1')), id: 'w_b', graph_id: 'g_b' }
  assert.deepEqual(pinUsers([a, other], 'g_a', ['pin_1']).map((w) => w.id), ['w_a'])
  assert.deepEqual(pinUsers([a], 'g_a', ['pin_2']), [])
})

test('lostPins counts chosen waypoints that are not usable on a graph', () => {
  const w = wf(go('b_1'), go('b_2', 'pin_9'), go('b_3', null))
  assert.equal(lostPins(w, graph), 1)
  assert.equal(lostPins(w, { id: 'g_b', pins: [] }), 2)
})

test('workflow names in one line', () => {
  const list = (...names) => workflowList(names.map((name) => ({ name })))
  assert.equal(list('A'), 'A')
  assert.equal(list('A', 'B', 'C'), 'A, B and C')
  assert.equal(list('A', 'B', 'C', 'D'), 'A, B and 2 more')
})
