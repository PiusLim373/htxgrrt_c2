import io

from c2_mock.panel import create_app
from c2_mock.photos import live_jpeg
from PIL import Image
from tests.robot_util import make_robot


class FakeLink:

    def __init__(self):
        self.up, self.kind = True, None

    def view(self):
        return {}

    def online(self):
        return self.up

    def in_view(self):
        return self.kind


def client(**cfg):
    robot, link = make_robot(**cfg), FakeLink()
    return robot, link, create_app(robot, link).test_client()


def image(data):
    return Image.open(io.BytesIO(data)).convert('RGB')


def test_a_frame_of_a_camera():
    _, _, c = client(cameras=('front', 'rear'))
    r = c.get('/camera/rear.jpg')
    assert r.status_code == 200 and r.mimetype == 'image/jpeg'
    assert image(r.data).size == (640, 360)


def test_unknown_camera_404():
    assert client()[2].get('/camera/nope.jpg').status_code == 404


def test_no_frame_while_the_camera_is_off_or_the_network_is_lost():
    robot, link, c = client()
    robot.set_flag('camera_off', True)
    r = c.get('/camera/front.jpg')
    assert r.status_code == 503 and r.get_json()['error'] == 'no frames from front'
    robot.set_flag('camera_off', False)
    link.up = False
    assert c.get('/camera/front.jpg').status_code == 503


def test_the_picture_changes_with_time_camera_and_what_it_sees():
    status = make_robot().status(0.0)
    a = live_jpeg(status, 'front', 0, 100.0)
    assert a != live_jpeg(status, 'front', 0, 101.0)
    assert a != live_jpeg(status, 'rear', 1, 100.0)
    assert a != live_jpeg(status, 'front', 0, 100.0, 'intrusion')
    assert live_jpeg(status, 'front', 0, 100.0, 'fire') != live_jpeg(status, 'front', 0, 100.0, 'intrusion')
