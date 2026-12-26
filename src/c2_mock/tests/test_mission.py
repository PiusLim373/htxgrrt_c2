"""A mission on a mock robot, over a link to C2 that comes and goes."""

import base64
import io
import json

from c2_mock.contract import C2Refused
from PIL import Image
from tests.robot_util import wp
from tests.test_link import cmd, connect, FakePost, make_link, REPLY, replies, RID

UPLOADED = {'saved': ['x.jpg']}


def b(i, btype, lane=None, **p):
    return {'id': i, 'type': btype, 'p': p, **({} if lane is None else {'blocks': lane})}


GOTO = b('g', 'goto', pin='p', pin_name='P', mode='through', on_fail='intervene')
PHOTO = b('p', 'photos', on_fail='skip')
WATCH = b('v', 'va', [b('vp', 'photos', on_fail='skip')], on=True, detect=['fire'],
          next='intervene')


def ready(*blocks, post=None, sec=1):
    robot, link, clients = make_link(post or FakePost(REPLY, UPLOADED))
    connect(link)
    robot.relocalize('A', 0.0, 0.0, 0.0)
    go(robot, link, 2)
    robot.pause(False)
    cmd(link, 'mission', 's', op='start', mission_id='m_1', label='Patrol #1',
        blocks=list(blocks))
    assert replies(clients[0])[-1]['success']
    go(robot, link, sec)
    return robot, link, clients


def go(robot, link, sec):
    for _ in range(round(sec / 0.2)):
        robot.tick(0.2)
        link.tick()


def reports(client):
    return [json.loads(p['payload']) for p in client.on(f'htxgrrt/v1/{RID}/mission')]


def route(link, i, visit, x=1.0, last=True):
    cmd(link, 'navplan', f'n{i}', navplan_id=i, waypoints=[wp(1, 'A', x, 0.0)], end_action='wait',
        mission={'mission_id': 'm_1', 'visit': visit, 'last': last})


def confirm(link, clients):
    """C2 has saved the last report."""
    last = reports(clients[0])[-1]
    cmd(link, 'mission_ack', f'a{last["seq"]}', mission_id='m_1', seq=last['seq'])


def test_start_to_completed():
    post = FakePost(REPLY, UPLOADED)
    robot, link, clients = ready(GOTO, PHOTO, post=post)
    assert post.calls[0][1]['skills'] == ['mission', 'sound', 'va']
    last = reports(clients[0])[-1]
    assert last['want'] == {'visit': 1, 'block_id': 'g'}
    route(link, 7, 1)
    go(robot, link, 10)
    last = reports(clients[0])[-1]
    assert last['state'] == 'completed' and len(last['shots']) == 1
    confirm(link, clients)
    n = len(reports(clients[0]))
    go(robot, link, 1)
    url, body = post.calls[-1]
    assert url.endswith('/api/fleet/missions/m_1/photos/shot_1')
    assert body['frames'][0]['camera'] == 'front' and round(body['pose']['x']) == 1
    assert len(reports(clients[0])) == n and link.view()['mission']['unsent'] == 0


def test_network_lost_skills_go_on_and_everything_arrives_after():
    robot, link, clients = ready(PHOTO, WATCH, {**PHOTO, 'id': 'p2'}, GOTO, sec=0)
    before = len(reports(clients[0]))
    link.network_lost()
    go(robot, link, 3)
    v = link.view()['mission']
    assert v['done'] == 3 and 'C2' in v['note'] and v['photos'] == 2
    assert link.anomaly('fire')[0] and not link.anomaly('intrusion')[0]
    go(robot, link, 1)
    assert len(reports(clients[0])) == before
    link.recover()
    go(robot, link, 1)
    confirm(link, clients)
    go(robot, link, 2)
    last = reports(clients[0])[-1]
    assert last['need']['kind'] == 'anomaly' and last['anomalies'][0]['image'] == 'incident_1'
    assert len(last['shots']) == 3 and link.view()['mission']['photos'] == 0


def test_an_old_route_is_refused():
    robot, link, clients = ready(GOTO)
    route(link, 7, 5)
    out = replies(clients[0])[-1]
    assert not out['success'] and 'no longer wants' in out['message']
    go(robot, link, 1)
    assert robot.status(0.0)['navigation_state'] == 'idle'


def test_stack_restart_asks_for_help():
    robot, link, clients = ready(GOTO)
    link.stack_restart()
    go(robot, link, 1)
    assert link.view()['mission']['state'] == 'paused'
    assert 'restarted' in link.view()['mission']['note']


def test_photos_c2_does_not_want_are_dropped():
    robot, link, clients = ready(PHOTO, post=FakePost(REPLY, C2Refused('unknown mission', 404)))
    confirm(link, clients)
    go(robot, link, 1)
    assert link.view()['mission']['photos'] == 0


def boxed(jpeg):
    """Whether the picture has the amber box around an anomaly."""
    r, g, b_ = Image.open(io.BytesIO(jpeg)).convert('RGB').getpixel((470, 276))
    return r > 200 and g > 140 and b_ < 110


def test_photos_show_what_the_live_camera_shows():
    post = FakePost(REPLY, *[UPLOADED] * 9)
    robot, link, clients = ready(PHOTO, WATCH, GOTO, post=post)
    link.anomaly('fire')
    for _ in range(6):
        go(robot, link, 0.4)
        confirm(link, clients)
    sent = {url.rsplit('/', 1)[1]: [base64.b64decode(f['data']) for f in body['frames']]
            for url, body in post.calls[1:]}
    assert [boxed(sent[k][0]) for k in ('shot_1', 'incident_1', 'shot_2')] == [False, True, True]
