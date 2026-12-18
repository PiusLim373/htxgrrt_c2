from c2_fleet.pins import display_name


def home(pid, order, label=''):
    return {'id': pid, 'type': 'home', 'order': order, 'label': label, 'x': 0, 'y': 0}


def test_lone_home_is_just_home():
    pins = [home('h1', 0)]
    assert display_name(pins[0], pins) == 'Home'


def test_several_homes_are_numbered_in_route_order():
    pins = [home('h2', 3), home('h1', 1)]
    assert [display_name(p, pins) for p in pins] == ['Home 2', 'Home 1']


def test_home_keeps_its_given_name():
    pins = [home('h1', 0, 'Charger A'), home('h2', 1)]
    assert [display_name(p, pins) for p in pins] == ['Charger A', 'Home 2']
