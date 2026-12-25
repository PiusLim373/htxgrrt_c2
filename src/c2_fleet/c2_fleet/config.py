"""Settings from the environment (app/.env)."""

import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    mongo_url: str = 'mongodb://127.0.0.1:27017'
    db: str = 'c2'
    fleet_port: int = 3002
    c2_port: int = 3010
    mqtt_host: str = '127.0.0.1'
    mqtt_port: int = 1883
    maps_dir: str = '/data/maps'
    photos_dir: str = '/data/photos'
    # A robot is offline when its last status is older than this
    stale_sec: float = 3.0
    # Schedule times are clock times here
    tz: str = 'Asia/Singapore'

    @classmethod
    def from_env(cls):
        env = os.environ.get
        d = cls()
        return cls(
            mongo_url=env('MONGO_URL', d.mongo_url),
            db=env('C2_DB', d.db),
            fleet_port=int(env('C2_FLEET_PORT', d.fleet_port)),
            c2_port=int(env('C2_PORT', d.c2_port)),
            mqtt_host=env('C2_MQTT_HOST', d.mqtt_host),
            mqtt_port=int(env('C2_MQTT_PORT', d.mqtt_port)),
            maps_dir=env('MAPS_DIR', d.maps_dir),
            photos_dir=env('PHOTOS_DIR', d.photos_dir),
            tz=env('C2_TZ') or d.tz,
        )
