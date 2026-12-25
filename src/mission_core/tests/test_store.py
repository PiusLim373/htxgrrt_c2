"""Missions on disk."""

from mission_core.store import Store


def test_round_trip_and_drop(tmp_path):
    s = Store(tmp_path / 'new' / 'place')
    s.save({'mission_id': 'm_1', 'seq': 3})
    s.save({'mission_id': 'm_1', 'seq': 4})
    s.folder('m_1', 'shot_1').mkdir()
    assert Store(tmp_path / 'new' / 'place').load() == [{'mission_id': 'm_1', 'seq': 4}]
    s.drop('m_1')
    s.drop('m_1')
    assert s.load() == [] and list(s.root.iterdir()) == []


def test_broken_files_are_set_aside_and_the_rest_loads(tmp_path):
    s = Store(tmp_path)
    s.save({'mission_id': 'm_ok'})
    for name, text in (('m_cut', '{"mission_id": "m_'), ('m_list', '[]'), ('m_empty', '')):
        (tmp_path / name).mkdir()
        (tmp_path / name / 'state.json').write_text(text)
    (tmp_path / 'm_tmp').mkdir()
    (tmp_path / 'm_tmp' / 'state.json.tmp').write_text('{')
    assert s.load() == [{'mission_id': 'm_ok'}]
    assert (tmp_path / 'm_cut' / 'state.json.broken').exists()
    assert s.load() == [{'mission_id': 'm_ok'}]


def test_names_that_leave_the_folder_are_refused(tmp_path):
    s = Store(tmp_path)
    for bad in ('../x', '', 'a/b', '.'):
        try:
            s.folder(bad, 'k')
        except ValueError:
            continue
        raise AssertionError(bad)
