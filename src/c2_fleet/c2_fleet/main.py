"""c2_fleet entry point: uvicorn c2_fleet.main:app"""

import asyncio
import logging
import time
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pymongo import MongoClient

from c2_fleet.active import ActiveGraph
from c2_fleet.api import router
from c2_fleet.config import Settings
from c2_fleet.event_log import EventLog, StatusWatcher
from c2_fleet.gateway.mqtt import MqttGateway
from c2_fleet.graph_source import GraphSource
from c2_fleet.registry import RobotRegistry
from c2_fleet.runs import RunExecutor

log = logging.getLogger('c2_fleet')

WATCH_PERIOD_SEC = 1.0
TRAFFIC_PERIOD_SEC = 0.5


async def watch_loop(registry, watcher):
    """Online / offline and map sync changes, from the registry once a second."""
    while True:
        try:
            watcher.tick(registry.snapshot(time.time()), time.time())
        except Exception:  # noqa: BLE001  a bad tick must not stop the next
            log.exception('log watch failed')
        await asyncio.sleep(WATCH_PERIOD_SEC)


async def traffic_loop(executor):
    """Traffic decisions twice a second (also run on each part's end and each start)."""
    while True:
        try:
            executor.traffic_tick()
        except Exception:  # noqa: BLE001  a bad tick must not stop the next
            log.exception('traffic tick failed')
        await asyncio.sleep(TRAFFIC_PERIOD_SEC)


def create_app(settings, registry=None, gateway=None, active_graph=None, executor=None,
               event_log=None, map_label=None):
    client = MongoClient(settings.mongo_url, serverSelectionTimeoutMS=2000)
    if registry is None:
        registry = RobotRegistry(stale_sec=settings.stale_sec)
    if executor is not None:
        registry.set_listeners(status=executor.on_status, connection=executor.on_connection)
    watcher = None
    if event_log is not None:
        watcher = StatusWatcher(event_log, map_label=map_label, stale_sec=settings.stale_sec)
        registry.add_listeners(status=watcher.on_status, connection=watcher.on_connection)
        if executor is not None:
            executor.event_log = event_log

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
        watching = None
        trafficking = asyncio.create_task(traffic_loop(executor)) if executor else None
        if event_log is not None:
            try:
                await asyncio.to_thread(event_log.start)
            except Exception as exc:  # noqa: BLE001  log entries are written one by one then
                log.warning('event log not set up in Mongo: %s', exc)
            watching = asyncio.create_task(watch_loop(registry, watcher))
        if gateway:
            gateway.start()
        yield
        if gateway:
            gateway.stop()
        if watching:
            watching.cancel()
        if trafficking:
            trafficking.cancel()
        if event_log is not None:
            event_log.stop()
        client.close()

    app = FastAPI(title='c2_fleet', lifespan=lifespan)
    app.state.settings = settings
    app.state.mongo_ok = mongo_ok
    app.state.registry = registry
    app.state.gateway = gateway
    app.state.active_graph = active_graph
    app.state.executor = executor
    app.state.event_log = event_log
    app.state.watcher = watcher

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
    graphs = GraphSource(db, settings.maps_dir)
    executor = RunExecutor(registry, gateway, graphs, collection=db['runs'],
                           startup_grace=settings.stale_sec)
    return create_app(settings, registry=registry, gateway=gateway, active_graph=active.current,
                      executor=executor, event_log=EventLog(db['logs'], db['settings']),
                      map_label=graphs.map_label)


app = production_app(Settings.from_env())
