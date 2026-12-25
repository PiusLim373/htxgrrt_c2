import pytest

from fake_robot import Rig


@pytest.fixture
def rig(tmp_path):
    return Rig(tmp_path / 'missions')
