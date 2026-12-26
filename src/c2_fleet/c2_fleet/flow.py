"""A mission's flow: its skills, and whether it can run at all. No I/O. The robot walks it
(mission_core/flow.py).

Blocks are a workflow's, as c2_ui saves them: {id, type, p, blocks?}. blocks is the lane of a
repeat, or of va (its anomaly skills).
"""

from c2_fleet.pins import display_name
from c2_fleet.planner import DESTINATION_TYPES

SKILL_NAME = {
    'repeat': 'Repeat', 'wait': 'Wait', 'ask': 'Wait for operator', 'notify': 'Notify operator',
    'goto': 'Go to waypoint', 'photos': 'Take photos', 'va': 'Toggle Video Analytics',
    'sound': 'Toggle Sound',
}


def walk(blocks):
    """Every block, lanes included."""
    for b in blocks:
        yield b
        yield from walk(b.get('blocks') or [])


def find(blocks, block_id):
    return next((b for b in walk(blocks) if b['id'] == block_id), None)


def path_to(blocks, block_id):
    """The blocks around one, outermost first, itself last; [] when it is not there."""
    for b in blocks:
        inside = [] if b['id'] == block_id else path_to(b.get('blocks') or [], block_id)
        if inside or b['id'] == block_id:
            return [b, *inside]
    return []


def count(blocks):
    """How many skills will be done, laps counted."""
    return sum(b['p']['times'] * count(b['blocks']) if b['type'] == 'repeat' else 1
               for b in blocks)


def gotos(blocks):
    return [b for b in walk(blocks) if b['type'] == 'goto']


def with_pins(blocks, pins, graph):
    """A copy with the waypoints chosen for this mission, named as the graph names them now."""
    by_id = {p['id']: p for p in graph['pins']}

    def one(b):
        out = {**b, 'p': dict(b['p'])}
        if b['type'] == 'goto':
            pid = pins.get(b['id']) or b['p'].get('pin')
            out['p']['pin'] = pid
            if pid in by_id:
                out['p']['pin_name'] = display_name(by_id[pid], graph['pins'])
        if 'blocks' in b:
            out['blocks'] = [one(c) for c in b['blocks']]
        return out
    return [one(b) for b in blocks]


def problems(blocks, graph):
    """{block id: why it can't run}. Same rules as c2_ui's lib/wfCheck.js."""
    by_id = {p['id']: p for p in graph['pins']}
    out = {}

    def check(lane, in_anomaly):
        for b in lane:
            why = _problem(b, by_id, in_anomaly)
            if why:
                out[b['id']] = why
            if 'blocks' in b and not (b['type'] == 'va' and not b['p']['on']):
                check(b['blocks'], b['type'] == 'va')
    check(blocks, False)
    return out


def _problem(b, by_id, in_anomaly):
    t, p = b['type'], b['p']
    if t == 'goto':
        pin = by_id.get(p.get('pin'))
        if pin is None:
            lost = p.get('pin') and p.get('pin_name')
            return f'{lost} is no longer on the graph' if lost else 'choose a waypoint'
        if pin.get('type') not in DESTINATION_TYPES:
            return f'robots cannot be sent to {p.get("pin_name") or "that waypoint"}'
    if t in ('ask', 'notify') and not p['text'].strip():
        return 'it needs a message for the operator'
    if t == 'wait' and p['sec'] < 1:
        return 'it must wait at least 1 second'
    if t == 'repeat' and p['times'] < 2:
        return 'it must repeat at least 2 times'
    if t == 'repeat' and not b['blocks']:
        return 'it has nothing to repeat'
    if t == 'va' and p['on'] and not p['detect']:
        return 'choose what to look for'
    if t == 'sound' and p['on'] and p['play'] == 'until_resolved' and not in_anomaly:
        return '"until resolved" only works in the anomaly lane'
    return None
