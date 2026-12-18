from c2_mock.panel import create_app
from tests.robot_util import make_robot


class FakeLink:

    def __init__(self):
        self.calls = []

    def view(self):
        return {'handshake': 'ok', 'mqtt': 'connected', 'last_error': '', 'log': []}

    def network_lost(self):
        self.calls.append('network_lost')

    def recover(self):
        self.calls.append('recover')

    def stack_restart(self):
        self.calls.append('stack_restart')


def client():
    robot, link = make_robot(), FakeLink()
    return robot, link, create_app(robot, link).test_client()


def test_state():
    _, _, c = client()
    data = c.get('/api/state').get_json()
    assert data['robot']['robot_info']['robot_id'] == 'mock_01'
    assert data['link']['mqtt'] == 'connected'
    assert 'flags' in data['robot']


def test_pause_action():
    robot, _, c = client()
    r = c.post('/api/fall', json={})
    assert r.status_code == 200 and r.get_json()['ok'] is True
    r = c.post('/api/pause', json={'paused': False}).get_json()
    assert r == {'ok': False,
                 'message': "Unpause refused: the robot isn't walking (damping); WALK first"}


def test_flag_action():
    robot, _, c = client()
    assert c.post('/api/flag', json={'name': 'stuck', 'on': True}).get_json()['ok']
    assert robot.view(0.0)['flags']['stuck'] is True


def test_battery_and_time_scale():
    robot, _, c = client()
    c.post('/api/battery_set', json={'pct': 15})
    assert robot.status(0.0)['battery_percentage'] == 15
    c.post('/api/battery_full', json={})
    assert robot.status(0.0)['battery_percentage'] == 100
    assert c.post('/api/time_scale', json={'scale': 5}).get_json()['ok']
    assert robot.view(0.0)['time_scale'] == 5


def test_link_actions():
    _, link, c = client()
    for action in ('network_lost', 'recover', 'stack_restart'):
        assert c.post(f'/api/{action}', json={}).get_json()['ok']
    assert link.calls == ['network_lost', 'recover', 'stack_restart']


def test_unknown_action_404():
    _, _, c = client()
    assert c.post('/api/nope', json={}).status_code == 404


def test_bad_body_400():
    _, _, c = client()
    assert c.post('/api/flag', json={'name': 'nope', 'on': True}).status_code == 400
    assert c.post('/api/pause', json={}).status_code == 400
    assert c.post('/api/time_scale', json={'scale': 3}).status_code == 400
    assert c.post('/api/battery_set', json={'pct': 'x'}).status_code == 400


def test_index_served():
    _, _, c = client()
    r = c.get('/')
    assert r.status_code == 200 and b'mock' in r.data.lower()
