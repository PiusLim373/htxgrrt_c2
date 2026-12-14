"""c2_fleet entry point: uvicorn c2_fleet.main:app"""

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pymongo import MongoClient

from c2_fleet.active import ActiveGraph
from c2_fleet.api import router
from c2_fleet.config import Settings
from c2_fleet.gateway.mqtt import MqttGateway
from c2_fleet.graph_source import GraphSource
from c2_fleet.registry import RobotRegistry
from c2_fleet.runs import RunExecutor

log = logging.getLogger('c2_fleet')


def create_app(settings, registry=None, gateway=None, active_graph=None, executor=None):
    client = MongoClient(settings.mongo_url, serverSelectionTimeoutMS=2000)
    if registry is None:
        registry = RobotRegistry(stale_sec=settings.stale_sec)
    if executor is not None:
        registry.set_listeners(status=executor.on_status, connection=executor.on_connection)

    def mongo_ok():
        try:
            client.admin.command('ping')
            return True
        except Exception:  # noqa: BLE001  any failure means unavailable
            return False

    @asynccontextmanager
    async def lifespan(_app):
        try:
            registry.load()
        except Exception as exc:  # noqa: BLE001  start without the saved robots
            log.warning('robots not loaded from Mongo: %s', exc)
        if executor:
            try:
                await executor.load()
            except Exception as exc:  # noqa: BLE001  start without the saved runs
                log.warning('runs not loaded from Mongo: %s', exc)
        if gateway:
            gateway.start()
        yield
        if gateway:
            gateway.stop()
        client.close()

    app = FastAPI(title='c2_fleet', lifespan=lifespan)
    app.state.settings = settings
    app.state.mongo_ok = mongo_ok
    app.state.registry = registry
    app.state.gateway = gateway
    app.state.active_graph = active_graph
    app.state.executor = executor

    @app.exception_handler(RequestValidationError)
    async def bad_request(_request: Request, exc: RequestValidationError):
        return JSONResponse({'error': 'bad request', 'detail': exc.errors()}, status_code=400)

    app.include_router(router)
    return app


def production_app(settings):
    logging.basicConfig(level=logging.INFO, format='%(asctime)s %(name)s %(levelname)s %(message)s')
    mongo = MongoClient(settings.mongo_url, serverSelectionTimeoutMS=2000)
    db = mongo[settings.db]
    active = ActiveGraph(db, settings.maps_dir)

    def expected_hash():
        try:
            return active.current()['expected_hash']
        except Exception as exc:  # noqa: BLE001  Mongo down: maps_ok unknown
            log.warning('active graph not read: %s', exc)
            return None

    registry = RobotRegistry(db['robots'], stale_sec=settings.stale_sec, expected_hash=expected_hash)
    gateway = MqttGateway(settings.mqtt_host, settings.mqtt_port, registry)
    executor = RunExecutor(registry, gateway, GraphSource(db, settings.maps_dir),
                           collection=db['runs'])
    return create_app(settings, registry=registry, gateway=gateway, active_graph=active.current,
                      executor=executor)


app = production_app(Settings.from_env())
