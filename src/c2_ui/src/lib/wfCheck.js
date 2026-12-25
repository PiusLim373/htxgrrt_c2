// What still has to be set up in a workflow before it can run, and which workflows use a waypoint.
import { displayName } from './c2Pins'
import { MIN_REPEAT, walk } from './wfBlocks'

// Where C2 can send a robot (DESTINATION_TYPES in c2_fleet planner.py)
const DESTINATIONS = new Set(['action', 'home', 'staging', 'charger'])

// The waypoints a Go to waypoint skill can use: [{ id, type, name }]
export function destinations(graph) {
  const pins = graph?.pins ?? []
  return pins.filter((p) => DESTINATIONS.has(p.type)).map((p) => ({ id: p.id, type: p.type, name: displayName(p, pins) }))
}

function pinProblem(p, graph) {
  if (!p.pin) return 'Choose a waypoint.'
  const pin = graph?.pins.find((x) => x.id === p.pin)
  const name = p.pin_name || 'The waypoint'
  if (!pin) return graph ? `${name} is no longer on ${graph.name ?? 'this graph'}. Choose another waypoint.` : `${name}: its graph is gone. Choose another graph.`
  return DESTINATIONS.has(pin.type) ? null : `Robots can’t be sent to ${displayName(pin, graph.pins)}. Choose a POI, Home, Staging or Charger.`
}

function problemsOf(b, graph, inAnomaly) {
  const { p } = b
  const atLeastOne = (v) => Number.isInteger(v) && v >= 1
  const out = []
  if (b.type === 'goto') out.push(pinProblem(p, graph))
  if ((b.type === 'ask' || b.type === 'notify') && !p.text.trim()) out.push('Write a message for the operator.')
  if (b.type === 'wait' && !atLeastOne(p.sec)) out.push('Wait at least 1 second.')
  if (b.type === 'repeat') {
    if (!(p.times >= MIN_REPEAT)) out.push(`Repeat at least ${MIN_REPEAT} times.`)
    if (!b.blocks.length) out.push('Drop a skill inside to repeat.')
  }
  if (b.type === 'va' && p.on && !p.detect.length) out.push('Choose what to look for.')
  if (b.type === 'sound' && p.on && p.play === 'until_resolved' && !inAnomaly) out.push('“Until resolved” only works in the anomaly lane.')
  return out.filter(Boolean)
}

// Block id -> what is wrong with it; only blocks with a problem. graph: null when it is gone.
export function problems(workflow, graph) {
  const out = new Map()
  const check = (blocks, inAnomaly) => {
    for (const b of blocks) {
      const list = problemsOf(b, graph, inAnomaly)
      if (list.length) out.set(b.id, list)
      if (b.blocks && !(b.type === 'va' && !b.p.on)) check(b.blocks, b.type === 'va')
    }
  }
  check(workflow.blocks, false)
  return out
}

// Worth knowing, but it can still run
export function notices(workflow) {
  if (!workflow.blocks.length) return ['This workflow has no skills yet.']
  let va = false
  let sound = false
  walk(workflow.blocks, (b) => {
    if (b.type === 'va') va = b.p.on
    if (b.type === 'sound') sound = b.p.on && b.p.play === 'loop'
  })
  return [
    va && 'Video analytics is still on when the workflow ends.',
    sound && 'A looping sound is still playing when the workflow ends.',
  ].filter(Boolean)
}

const pinsIn = (workflow) => {
  const out = []
  walk(workflow.blocks, (b) => { if (b.type === 'goto' && b.p.pin) out.push(b.p.pin) })
  return out
}

// The workflows of a graph that send a robot to any of these waypoints
export function pinUsers(workflows, graphId, pinIds) {
  const ids = new Set(pinIds)
  return workflows.filter((w) => w.graph_id === graphId && pinsIn(w).some((id) => ids.has(id)))
}

// "Patrol", "Patrol and Night loop", "Patrol, Night loop and 2 more"
export function workflowList(workflows) {
  const names = workflows.map((w) => w.name)
  if (names.length > 3) names.splice(2, names.length, `${names.length - 2} more`)
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] ?? ''
}

// How many chosen waypoints this graph can't serve
export function lostPins(workflow, graph) {
  const ok = new Set(destinations(graph).map((d) => d.id))
  return pinsIn(workflow).filter((id) => !ok.has(id)).length
}
