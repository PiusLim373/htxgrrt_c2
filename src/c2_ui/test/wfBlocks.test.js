import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  GROUPS, SKILLS, copyBlocks, dropProblem, findBlock, makeBlock, outcomeOf, pasteBlock, placeBlock, removeBlock, updateBlock,
} from '../src/lib/wfBlocks.js'

const b = (id, type = 'wait', extra = {}) => ({ ...makeBlock(type), id, ...extra })
const ids = (blocks) => blocks.map((x) => (x.blocks ? [x.id, ids(x.blocks)] : x.id))
const flow = () => [b('b_1'), b('b_2'), b('b_3', 'repeat', { blocks: [b('b_4'), b('b_5')] }), b('b_6', 'va')]
const at = (parent, index) => ({ parent, index })

test('every skill has a known group, flow first', () => {
  assert.equal(GROUPS[0].id, 'flow')
  for (const s of Object.values(SKILLS)) assert.ok(GROUPS.some((g) => g.id === s.group))
})

test('reorder down and up lands in the shown slot', () => {
  assert.deepEqual(ids(placeBlock(flow(), { id: 'b_1' }, at(null, 2)).blocks), ['b_2', 'b_1', ['b_3', ['b_4', 'b_5']], ['b_6', []]])
  assert.deepEqual(ids(placeBlock(flow(), { id: 'b_2' }, at(null, 0)).blocks), ['b_2', 'b_1', ['b_3', ['b_4', 'b_5']], ['b_6', []]])
})

test('move into and out of a repeat', () => {
  assert.deepEqual(ids(placeBlock(flow(), { id: 'b_1' }, at('b_3', 1)).blocks), ['b_2', ['b_3', ['b_4', 'b_1', 'b_5']], ['b_6', []]])
  assert.deepEqual(ids(placeBlock(flow(), { id: 'b_5' }, at(null, 0)).blocks), ['b_5', 'b_1', 'b_2', ['b_3', ['b_4']], ['b_6', []]])
})

test('placing a new skill returns its id', () => {
  const { blocks, id } = placeBlock(flow(), { type: 'goto' }, at('b_3', 0))
  assert.equal(findBlock(blocks, id).type, 'goto')
  assert.equal(blocks[2].blocks[0].id, id)
})

test('into its own lane is refused', () => {
  const f = flow()
  assert.ok(dropProblem(f, { id: 'b_3' }, at('b_3', 0)))
  assert.deepEqual(placeBlock(f, { id: 'b_3' }, at('b_3', 0)).blocks, f)
})

test('va lane takes only sound, photos and notify', () => {
  for (const type of ['sound', 'photos', 'notify']) assert.equal(dropProblem(flow(), { type }, at('b_6', 0)), null)
  for (const type of ['goto', 'repeat', 'va', 'wait', 'ask']) assert.match(dropProblem(flow(), { type }, at('b_6', 0)), /anomaly/)
  assert.match(dropProblem(flow(), { id: 'b_1' }, at('b_6', 0)), /anomaly/)
})

test('va lane is closed when off', () => {
  const f = updateBlock(flow(), 'b_6', { on: false })
  assert.ok(dropProblem(f, { type: 'sound' }, at('b_6', 0)))
})

test('too deep is refused, counting what the moved block holds', () => {
  let f = [b('b_9', 'repeat', { blocks: [b('b_8', 'repeat')] })]
  let inner = null
  for (let i = 0; i < 4; i++) { const r = placeBlock(f, { type: 'repeat' }, at(inner, 0)); f = r.blocks; inner = r.id }
  assert.equal(dropProblem(f, { type: 'wait' }, at(inner, 0)), null)
  assert.ok(dropProblem(f, { type: 'repeat' }, at(inner, 0)))
  assert.ok(dropProblem(f, { id: 'b_9' }, at(inner, 0)))
})

test('the input is not changed', () => {
  const f = flow()
  const before = structuredClone(f)
  placeBlock(f, { id: 'b_4' }, at(null, 0)); removeBlock(f, 'b_4'); updateBlock(f, 'b_4', { sec: 5 })
  assert.deepEqual(f, before)
})

test('update and remove reach inside lanes', () => {
  assert.equal(findBlock(updateBlock(flow(), 'b_5', { sec: 7 }), 'b_5').p.sec, 7)
  assert.equal(findBlock(removeBlock(flow(), 'b_5'), 'b_5'), null)
})

test('until resolved becomes a loop outside the anomaly lane', () => {
  const inLane = placeBlock(flow(), { type: 'sound' }, at('b_6', 0))
  assert.equal(findBlock(inLane.blocks, inLane.id).p.play, 'until_resolved')
  const out = placeBlock(inLane.blocks, { id: inLane.id }, at(null, 0))
  assert.equal(findBlock(out.blocks, inLane.id).p.play, 'loop')
})

test('a copy has new ids everywhere', () => {
  const f = flow()
  const c = copyBlocks(f)
  const all = (l) => l.flatMap((x) => [x.id, ...all(x.blocks ?? [])])
  assert.equal(new Set([...all(f), ...all(c)]).size, all(f).length * 2)
})

test('where a failure leads', () => {
  const g = (on_fail) => outcomeOf(b('b_1', 'goto', { p: { on_fail } }))
  assert.deepEqual(['intervene', 'retry', 'skip', 'fail'].map(g), ['intervene', 'intervene', null, 'fail'])
  assert.equal(outcomeOf(b('b_1', 'ask')), 'intervene')
  const v = (p) => outcomeOf(b('b_1', 'va', { p }))
  assert.equal(v({ on: true, next: 'intervene' }), 'intervene')
  assert.equal(v({ on: true, next: 'report' }), null)
  assert.equal(v({ on: false, next: 'intervene' }), null)
})

test('paste goes right after the selected skill, with new ids', () => {
  const f = flow()
  const r = pasteBlock(f, findBlock(f, 'b_3'), 'b_1')
  assert.equal(r.blocks[1].id, r.id)
  assert.equal(r.blocks[1].blocks.length, 2)
  assert.notEqual(r.blocks[1].blocks[0].id, 'b_4')
  assert.deepEqual(ids(f), ids(flow()))
  const inside = pasteBlock(f, findBlock(f, 'b_1'), 'b_4')
  assert.equal(findBlock(inside.blocks, 'b_3').blocks[1].id, inside.id)
})

test('paste with nothing selected goes last', () => {
  const r = pasteBlock(flow(), b('b_x'), null)
  assert.equal(r.blocks.at(-1).id, r.id)
})

test('paste where the skill is not allowed goes after the lane instead', () => {
  const f = [b('b_6', 'va', { blocks: [b('b_7', 'sound')] }), b('b_8')]
  const r = pasteBlock(f, b('b_x', 'goto'), 'b_7')
  assert.equal(r.blocks[1].id, r.id)
})

test('a pasted sound keeps its settings, but until resolved only in the anomaly lane', () => {
  const f = [b('b_6', 'va', { blocks: [b('b_7', 'sound')] })]
  const chime = b('b_x', 'sound', { p: { on: true, clip: 'chime', play: 'once' } })
  assert.deepEqual(findBlock(...(({ blocks, id }) => [blocks, id])(pasteBlock(f, chime, 'b_7'))).p, chime.p)
  const siren = b('b_x', 'sound', { p: { on: true, clip: 'siren', play: 'until_resolved' } })
  const out = pasteBlock(f, siren, 'b_6')
  assert.equal(findBlock(out.blocks, out.id).p.play, 'loop')
})
