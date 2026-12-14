from c2_fleet.registry import PENDING_TTL_SEC, RobotRegistry

INFO = {'robot_id': 'go2_01', 'type': 'quadruped', 'make': 'unitree_robotics', 'model': 'go2'}


def call(r, robot_id='go2_01', ip='10.0.0.5', now=1.0):
    return r.check(robot_id, ip, INFO, 3001, 9090, now)


def registered(r, robot_id='go2_01', ip='10.0.0.5', now=1.0):
    call(r, robot_id, ip, now)
    return r.add(ip, now)


def test_unregistered_handshake_refused_and_pending():
    r = RobotRegistry()
    ok, reason = call(r)
    assert not ok and reason == 'not registered in C2'
    p = r.pending(now=1.0)
    assert len(p) == 1 and p[0]['kind'] == 'new' and p[0]['robot_id'] == 'go2_01'
    assert p[0]['ui_port'] == 3001 and p[0]['robot_info'] == INFO


def test_pending_expires():
    r = RobotRegistry()
    call(r, now=1.0)
    assert r.pending(now=1.0 + PENDING_TTL_SEC - 0.1)
    assert r.pending(now=1.0 + PENDING_TTL_SEC + 0.1) == []


def test_pending_filtered_by_ip():
    r = RobotRegistry()
    call(r, 'go2_01', '10.0.0.5')
    call(r, 'b2_01', '10.0.0.6')
    assert [p['robot_id'] for p in r.pending(now=1.0, ip='10.0.0.6')] == ['b2_01']


def test_stray_handshake_writes_nothing(mongo_collection):
    r = RobotRegistry(mongo_collection)
    call(r)
    assert mongo_collection.count_documents({}) == 0


def test_add_from_pending():
    r = RobotRegistry()
    view = registered(r)
    assert view['ip'] == '10.0.0.5' and view['robot_info'] == INFO
    assert view['ui_url'] == 'http://10.0.0.5:3001'
    assert view['rosbridge_url'] == 'ws://10.0.0.5:9090'
    assert r.pending(now=1.0) == []
    assert call(r) == (True, '')


def test_add_without_caller_raises_lookup():
    r = RobotRegistry()
    try:
        r.add('10.0.0.9', now=1.0)
    except LookupError:
        return
    raise AssertionError('expected LookupError')


def test_add_after_pending_expired_raises_lookup():
    r = RobotRegistry()
    call(r, now=1.0)
    try:
        r.add('10.0.0.5', now=1.0 + PENDING_TTL_SEC + 1)
    except LookupError:
        return
    raise AssertionError('expected LookupError')


def test_new_ip_is_ip_changed_and_accept_updates():
    r = RobotRegistry()
    registered(r)
    ok, reason = call(r, ip='10.0.0.7', now=2.0)
    assert not ok and reason == 'go2_01 is registered at 10.0.0.5, not 10.0.0.7'
    assert r.pending(now=2.0)[0]['kind'] == 'ip_changed'
    view = r.accept_ip('go2_01', now=2.0)
    assert view['ip'] == '10.0.0.7' and view['ui_url'] == 'http://10.0.0.7:3001'
    assert call(r, ip='10.0.0.7', now=2.0) == (True, '')


def test_accept_ip_without_caller_raises_lookup():
    r = RobotRegistry()
    registered(r)
    try:
        r.accept_ip('go2_01', now=2.0)
    except LookupError:
        return
    raise AssertionError('expected LookupError')


def test_ip_of_other_robot_is_id_conflict():
    r = RobotRegistry()
    registered(r)
    ok, reason = call(r, robot_id='b2_01', ip='10.0.0.5', now=2.0)
    assert not ok and reason == '10.0.0.5 belongs to go2_01'
    assert r.pending(now=2.0)[0]['kind'] == 'id_conflict'
    try:
        r.add('10.0.0.5', now=2.0)
    except LookupError:
        return
    raise AssertionError('expected LookupError')


def test_status_of_unregistered_robot_ignored():
    r = RobotRegistry()
    r.on_status('go2_01', {}, now=1.0)
    r.on_connection('go2_01', 'online')
    assert r.snapshot(now=1.0) == [] and r.get('go2_01', now=1.0) is None


def test_online_then_offline():
    r = RobotRegistry(stale_sec=3.0)
    registered(r)
    r.on_status('go2_01', {'navigation_state': 'unlocalized'}, now=100.0)
    assert r.get('go2_01', now=102.0)['online'] is True
    assert r.get('go2_01', now=103.5)['online'] is False


def test_handshake_records_graph():
    r = RobotRegistry()
    registered(r)
    r.handshake('go2_01', INFO, '10.0.0.5', 3001, 9090, now=2.0, graph_id='g_a', graph_name='site_a')
    e = r.get('go2_01', now=2.0)
    assert e['graph_id'] == 'g_a' and e['graph_name'] == 'site_a' and e['handshake_at'] == 2.0


def test_deleted_robot_is_dropped_and_refused(mongo_collection):
    r = RobotRegistry(mongo_collection)
    registered(r)
    r.on_status('go2_01', {}, now=1.0)
    assert r.remove('go2_01') is True
    assert r.snapshot(now=1.0) == []
    assert mongo_collection.count_documents({}) == 0
    assert call(r, now=2.0)[0] is False
    assert r.remove('go2_01') is False


def test_connection_state_kept():
    r = RobotRegistry()
    registered(r)
    r.on_connection('go2_01', 'offline')
    assert r.get('go2_01', now=1.0)['connection'] == 'offline'


def test_snapshot_sorted():
    r = RobotRegistry()
    registered(r, 'b2_01', '10.0.0.6')
    registered(r, 'a2_01', '10.0.0.7')
    assert [e['robot_id'] for e in r.snapshot(now=1.0)] == ['a2_01', 'b2_01']


def test_registry_reloads_from_mongo(mongo_collection):
    registered(RobotRegistry(mongo_collection))
    r2 = RobotRegistry(mongo_collection)
    r2.load()
    e = r2.get('go2_01', now=1.0)
    assert e['ui_url'] == 'http://10.0.0.5:3001' and e['robot_info'] == INFO
    assert e['added_at'] == 1.0


def test_load_ignores_docs_without_ip(mongo_collection):
    mongo_collection.insert_one({'_id': 'go2_01', 'host': '10.0.0.5', 'ui_port': 3001})
    r = RobotRegistry(mongo_collection)
    r.load()
    assert r.snapshot(now=1.0) == []


def test_maps_ok_none_without_expected_hash():
    r = RobotRegistry()
    registered(r)
    r.on_status('go2_01', {'graph_maps_hash': ''}, now=1.0)
    assert r.get('go2_01', now=1.0)['maps_ok'] is None
