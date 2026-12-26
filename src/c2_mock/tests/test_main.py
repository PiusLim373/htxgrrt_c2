import pytest

from c2_mock.main import config_from_env


def test_env_defaults():
    cfg, link = config_from_env({'ROBOT_ID': 'mock_03', 'C2_IP': '172.30.0.1'})
    assert cfg.robot_id == 'mock_03' and cfg.cameras == ('front', 'rear', 'thermal')
    assert (cfg.vmax, cfg.wmax) == (0.5, 1.0)
    assert (link.c2_ip, link.c2_port, link.ui_port) == ('172.30.0.1', 3010, 3001)


def test_env_overrides():
    cfg, link = config_from_env({'ROBOT_ID': 'm', 'C2_IP': 'h', 'C2_PORT': '3999',
                                 'UI_PORT': '3005', 'MOCK_CAMERAS': 'front, rear',
                                 'MOCK_VMAX': '0.8', 'MOCK_WMAX': '1.5'})
    assert cfg.cameras == ('front', 'rear') and (cfg.vmax, cfg.wmax) == (0.8, 1.5)
    assert (link.c2_port, link.ui_port) == (3999, 3005)
    cfg, _ = config_from_env({'ROBOT_ID': 'm', 'C2_IP': 'h', 'MOCK_CAMERAS': ''})
    assert cfg.cameras == ()


@pytest.mark.parametrize('env', [{'C2_IP': 'h'}, {'ROBOT_ID': 'm'}])
def test_env_required(env):
    with pytest.raises(SystemExit):
        config_from_env(env)
