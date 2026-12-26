// A workflow's skills: a list of blocks { id, type, p, blocks? }. blocks is the lane of a Repeat
// (what it repeats) or of Toggle Video Analytics (what to do when an anomaly is detected).
// Nothing here changes its input. server/workflows.js checks the same shape.

export const GROUPS = [
  { id: 'flow', label: 'Flow' },
  { id: 'move', label: 'Move' },
  { id: 'visual', label: 'Visual' },
  { id: 'sound', label: 'Sound' },
]

export const SKILLS = {
  repeat: { name: 'Repeat', group: 'flow', lane: true },
  wait: { name: 'Wait', group: 'flow' },
  ask: { name: 'Wait for operator', group: 'flow' },
  notify: { name: 'Notify operator', group: 'flow' },
  goto: { name: 'Go to waypoint', group: 'move' },
  photos: { name: 'Take photos', group: 'visual' },
  va: { name: 'Toggle Video Analytics', group: 'visual', lane: true },
  sound: { name: 'Toggle Sound', group: 'sound' },
}

export const MIN_REPEAT = 2

const DEFAULTS = {
  repeat: { times: MIN_REPEAT },
  wait: { sec: 30 },
  ask: { text: '' },
  notify: { text: '' },
  goto: { pin: null, pin_name: '', mode: 'through', on_fail: 'intervene' },
  photos: { on_fail: 'skip' },
  va: { on: true, detect: ['intrusion', 'fire'], next: 'intervene' },
  sound: { on: true, clip: 'announcement', play: 'loop' },
}

export const ON_FAIL = {
  intervene: 'Request intervention',
  retry: 'Retry once, then request intervention',
  skip: 'Skip, keep going',
  fail: 'Fail the mission',
}
export const ON_FAIL_SHORT = { intervene: 'Request intervention', retry: 'Retry once', skip: 'Skip', fail: 'Fail the mission' }
// Placeholders until the robot side says what it has
export const PRIORITIES = [50, 51, 75, 100]
export const DETECT = { intrusion: 'Intrusion', fire: 'Fire' }
export const CLIPS = { siren: 'Siren', announcement: 'Patrol announcement', chime: 'Chime' }
export const PLAY = { once: 'Once', loop: 'Loop', until_resolved: 'Until resolved' }

export const MAX_LEVELS = 5
const VA_LANE = new Set(['sound', 'photos', 'notify'])

const newId = (prefix) => prefix + Math.random().toString(36).slice(2, 10) + Date.now().toString(36)
export const newWorkflowId = () => newId('w_')

export function makeBlock(type) {
  return { id: newId('b_'), type, p: structuredClone(DEFAULTS[type]), ...(SKILLS[type].lane && { blocks: [] }) }
}

export function findBlock(blocks, id) {
  for (const b of blocks) {
    const hit = b.id === id ? b : findBlock(b.blocks ?? [], id)
    if (hit) return hit
  }
  return null
}

// fn(block) for every block, lanes included
export function walk(blocks, fn) {
  for (const b of blocks) { fn(b); walk(b.blocks ?? [], fn) }
}

// Applies fn to the block with that id: a block back replaces it, null removes it
function edit(blocks, id, fn) {
  return blocks.flatMap((b) => {
    if (b.id === id) return fn(b) ?? []
    return b.blocks ? { ...b, blocks: edit(b.blocks, id, fn) } : b
  })
}

export const updateBlock = (blocks, id, patch) => edit(blocks, id, (b) => ({ ...b, p: { ...b.p, ...patch } }))
export const removeBlock = (blocks, id) => edit(blocks, id, () => null)

export function copyBlocks(blocks) {
  return blocks.map((b) => ({ ...structuredClone(b), id: newId('b_'), ...(b.blocks && { blocks: copyBlocks(b.blocks) }) }))
}

// The blocks around id, outermost first, id's own block last; null when it is not there
export function pathTo(blocks, id) {
  for (const b of blocks) {
    if (b.id === id) return [b]
    const rest = pathTo(b.blocks ?? [], id)
    if (rest) return [b, ...rest]
  }
  return null
}

// Levels a block takes up; a lane needs room for one skill even when empty
const levels = (b) => 1 + (SKILLS[b.type].lane ? Math.max(1, ...(b.blocks ?? []).map(levels)) : 0)

// Why item ({ type } new, { id } in the flow, or { block } a copy) can't go to slot ({ parent, index }), or null
export function dropProblem(blocks, item, slot) {
  const moved = item.block ?? (item.id ? findBlock(blocks, item.id) : { type: item.type })
  if (!moved) return 'This skill is gone'
  if (slot.parent === null) return null
  const path = pathTo(blocks, slot.parent)
  const parent = path?.at(-1)
  if (!parent || !SKILLS[parent.type].lane) return 'Skills can’t go here'
  if (item.id && path.some((b) => b.id === item.id)) return 'A skill can’t go inside itself'
  if (parent.type === 'va') {
    if (!parent.p.on) return 'Turn Video Analytics on to add skills here'
    if (!VA_LANE.has(moved.type)) return `${SKILLS[moved.type].name} can’t go in the anomaly lane`
  }
  return path.length + levels(moved) > MAX_LEVELS ? 'Too many skills inside each other' : null
}

// Puts item in the slot as it is shown (index counts the moved block where it was). A refused
// drop gives the same blocks back with id null.
export function placeBlock(blocks, item, slot) {
  if (dropProblem(blocks, item, slot)) return { blocks, id: null }
  let block = item.block ?? (item.id ? findBlock(blocks, item.id) : makeBlock(item.type))
  const parent = slot.parent === null ? null : findBlock(blocks, slot.parent)
  const inAnomaly = parent?.type === 'va'
  if (block.type === 'sound') {
    if (inAnomaly && item.type) block = { ...block, p: { ...block.p, clip: 'siren', play: 'until_resolved' } }
    else if (!inAnomaly && block.p.play === 'until_resolved') block = { ...block, p: { ...block.p, play: 'loop' } }
  }
  const lane = parent ? parent.blocks : blocks
  const from = lane.findIndex((b) => b.id === block.id)
  const index = from >= 0 && from < slot.index ? slot.index - 1 : slot.index
  const rest = item.id ? removeBlock(blocks, item.id) : blocks
  const put = (list) => [...list.slice(0, index), block, ...list.slice(index)]
  return {
    blocks: parent ? edit(rest, parent.id, (b) => ({ ...b, blocks: put(b.blocks) })) : put(rest),
    id: block.id,
  }
}

// Puts a copy of block right after the skill afterId, or last. Where it isn't allowed, it goes after
// the lane around that skill.
export function pasteBlock(blocks, block, afterId) {
  const item = { block: copyBlocks([block])[0] }
  const path = pathTo(blocks, afterId) ?? []
  for (let k = path.length - 1; k >= 0; k--) {
    const lane = k ? path[k - 1].blocks : blocks
    const slot = { parent: k ? path[k - 1].id : null, index: lane.indexOf(path[k]) + 1 }
    if (!dropProblem(blocks, item, slot)) return placeBlock(blocks, item, slot)
  }
  return placeBlock(blocks, item, { parent: null, index: blocks.length })
}

// Which red or amber end a block can lead to: 'fail', 'intervene' or null
export function outcomeOf(b) {
  if (b.type === 'ask') return 'intervene'
  if (b.type === 'va') return b.p.on && b.p.next === 'intervene' ? 'intervene' : null
  if (b.p.on_fail === 'fail') return 'fail'
  return b.p.on_fail === 'intervene' || b.p.on_fail === 'retry' ? 'intervene' : null
}

// What a block is set to: { value, tags, missing }. names: waypoint id -> its name now
export function settingsOf({ type, p }, names) {
  if (type === 'goto') {
    const name = names.get(p.pin)
    return {
      value: !p.pin ? 'Choose a waypoint' : name ?? `${p.pin_name || 'Waypoint'} (missing)`, missing: !name,
      tags: [p.mode === 'through' ? 'Go through links' : 'Go to'],
    }
  }
  if (type === 'repeat') return { value: `${p.times} time${p.times === 1 ? '' : 's'}`, missing: p.times < MIN_REPEAT }
  if (type === 'wait') return { value: `${p.sec} s`, missing: !p.sec }
  if (type === 'photos') return { value: 'All cameras' }
  if (type === 'ask' || type === 'notify') return { value: p.text || 'Write a message', missing: !p.text, long: true }
  if (!p.on) return null
  if (type === 'va') return { value: p.detect.map((d) => DETECT[d]).join(', ') || 'Choose what to look for', missing: !p.detect.length }
  return { value: CLIPS[p.clip], tags: [PLAY[p.play]] }
}
