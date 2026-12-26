"""The mock's fault page (Flask), served on the robot's ui_port so C2's Robot UI link opens it."""

from pathlib import Path
import time

from c2_mock.photos import live_jpeg
from flask import abort, Flask, jsonify, request, Response, send_file

STATIC = Path(__file__).parent / 'static'


class BadBody(ValueError):
    pass


def _arg(body, key, kind):
    v = body.get(key)
    if kind is bool and not isinstance(v, bool):
        raise BadBody(f'{key} must be true or false')
    if kind is int and (isinstance(v, bool) or not isinstance(v, (int, float))):
        raise BadBody(f'{key} must be a number')
    if kind is str and not isinstance(v, str):
        raise BadBody(f'{key} must be a string')
    return v


def _done(message):
    return True, message


def create_app(robot, link):
    app = Flask(__name__)

    actions = {
        'pause': lambda b: robot.pause(_arg(b, 'paused', bool)),
        'fall': lambda b: (robot.fall(), _done('robot fell: walking off, paused'))[1],
        'stand_up': lambda b: (robot.stand_up(), _done('robot stood up (still paused)'))[1],
        'fail_goal': lambda b: robot.fail_goal(),
        'station_release': lambda b: robot.station_release(),
        'lose_localization': lambda b: (robot.lose_localization(),
                                        _done('localization lost'))[1],
        'flag': lambda b: (robot.set_flag(_arg(b, 'name', str), _arg(b, 'on', bool)),
                           _done(f"{b['name']} {'on' if b['on'] else 'off'}"))[1],
        'battery_full': lambda b: (robot.battery_full(), _done('battery full'))[1],
        'battery_set': lambda b: (robot.battery_set(_arg(b, 'pct', int)),
                                  _done(f"battery set to {int(b['pct'])} %"))[1],
        'time_scale': lambda b: (robot.set_time_scale(_arg(b, 'scale', int)),
                                 _done(f"time scale {b['scale']}x"))[1],
        'anomaly': lambda b: link.anomaly(_arg(b, 'kind', str)),
        'network_lost': lambda b: (link.network_lost(),
                                   _done('network lost: C2 shows it offline within seconds, '
                                         'the broker drops the link after its keepalive'))[1],
        'recover': lambda b: (link.recover(), _done('reconnecting'))[1],
        'stack_restart': lambda b: (link.stack_restart(),
                                    _done('stack restarted: new handshake'))[1],
    }

    @app.get('/')
    def index():
        return send_file(STATIC / 'index.html')

    @app.get('/api/state')
    def state():
        return jsonify({'robot': robot.view(time.time()), 'link': link.view()})

    @app.get('/camera/<name>.jpg')
    def camera(name):
        """The newest frame; C2 asks for one after the other while someone watches."""
        cameras = robot.cfg.cameras
        if name not in cameras:
            return jsonify({'error': f'no camera {name}'}), 404
        if not link.online():
            return jsonify({'error': 'network lost'}), 503
        now = time.time()
        status = robot.view(now)
        if status['flags']['camera_off']:
            return jsonify({'error': f'no frames from {name}'}), 503
        i = cameras.index(name)
        return Response(live_jpeg(status, name, i, now, link.in_view() if i == 0 else None),
                        mimetype='image/jpeg', headers={'Cache-Control': 'no-store'})

    @app.post('/api/<action>')
    def act(action):
        fn = actions.get(action)
        if fn is None:
            abort(404)
        body = request.get_json(silent=True) or {}
        if not isinstance(body, dict):
            return jsonify({'ok': False, 'message': 'body must be a JSON object'}), 400
        try:
            ok, message = fn(body)
        except ValueError as exc:
            return jsonify({'ok': False, 'message': str(exc)}), 400
        return jsonify({'ok': bool(ok), 'message': message})

    return app
