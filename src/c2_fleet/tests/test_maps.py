from hashlib import sha256

from c2_fleet.maps import maps_hash

A = '11111111-1111-4111-8111-111111111111'
B = '22222222-2222-4222-8222-222222222222'


def test_hash_matches_robot_formula(tmp_path):
    (tmp_path / f'{A}.png').write_bytes(b'png')
    (tmp_path / f'{A}.yaml').write_text('y')
    line = f'{A}:{sha256(b"png").hexdigest()}:{sha256(b"y").hexdigest()}\n'
    assert maps_hash(str(tmp_path), [A]) == sha256(line.encode()).hexdigest()


def test_hash_sorts_ids(tmp_path):
    for i in (A, B):
        (tmp_path / f'{i}.png').write_bytes(i.encode())
        (tmp_path / f'{i}.yaml').write_text(i)
    assert maps_hash(str(tmp_path), [B, A]) == maps_hash(str(tmp_path), [A, B])


def test_hash_empty(tmp_path):
    assert maps_hash(str(tmp_path), []) == ''
