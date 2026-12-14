from fastapi.testclient import TestClient

from c2_fleet.config import Settings
from c2_fleet.main import create_app


def test_health_mongo_down():
    app = create_app(Settings(mongo_url='mongodb://127.0.0.1:1/?serverSelectionTimeoutMS=300'))
    with TestClient(app) as client:
        res = client.get('/health')
    assert res.status_code == 503
    assert res.json() == {'ok': False, 'mongo': False, 'mqtt': False}


def test_settings_from_env(monkeypatch):
    monkeypatch.setenv('C2_FLEET_PORT', '4000')
    monkeypatch.setenv('C2_DB', 'other')
    s = Settings.from_env()
    assert (s.fleet_port, s.db, s.c2_port, s.mqtt_port) == (4000, 'other', 3010, 1883)
