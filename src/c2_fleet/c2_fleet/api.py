"""HTTP routes of c2_fleet (served under /api/fleet by c2_ui)."""

import asyncio
import json
import math
import time
from typing import Annotated, Literal

from fastapi import (
    APIRouter, HTTPException, Query, Request, Response, WebSocket, WebSocketDisconnect)
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, StringConstraints

from c2_fleet.commands import (
    TIMEOUTS, CommandTimeout, GatewayDown, blocker, in_active_graph)
from c2_fleet.maps import maps_hash
from c2_fleet.photos import MAX_UPLOAD_BYTES, safe_id, save_set
from c2_fleet.pins import display_name
from c2_fleet.runs import RunRefused

router = APIRouter()

WS_PERIOD_SEC = 0.2


CameraKey = Annotated[str, StringConstraints(pattern=r'^[A-Za-z0-9_]{1,32}$')]


class Handshake(BaseModel):
    robot_id: str = Field(pattern=r'^[A-Za-z0-9_]{1,64}$')
    robot_info: dict = {}
    graph_maps_hash: str = ''
    ui_port: int = Field(ge=1, le=65535)
    rosbridge_port: int = Field(ge=1, le=65535)
    cameras: list[CameraKey] = Field(default=[], max_length=16)


class Relocalize(BaseModel):
    map_id: str = Field(min_length=1, max_length=64)
    x: float
    y: float
    yaw: float


class Pause(BaseModel):
    paused: bool


PinId = Annotated[str, StringConstraints(min_length=1, max_length=128)]


class PlanBody(BaseModel):
    target_pin_id: PinId


class RunBody(BaseModel):
    target_pin_id: PinId
    mode: Literal['to', 'through']
    photos: bool = False
    expect_stops: list[PinId] = Field(max_length=1000)


class PhotosBody(BaseModel):
    graph_id: str = Field(min_length=1, max_length=128)
    pin_id: PinId


class AddRobot(BaseModel):
    ip: str = Field(min_length=1, max_length=64)


def strip_port(host):
    # host:port -> host (IPv6 literals keep their colons)
    return host.rsplit(':', 1)[0] if host and host.count(':') == 1 else host


def robot_host(request):
    fwd = request.headers.get('x-forwarded-for')
    if fwd:
        return fwd.split(',')[0].strip()
    return request.client.host if request.client else None


def c2_host(request):
    return strip_port(request.headers.get('x-forwarded-host') or request.headers.get('host', ''))


@router.get('/health')
def health(request: Request):
    state = request.app.state
    mongo = state.mongo_ok()
    mqtt = state.gateway.connected() if state.gateway else False
    ok = mongo
    return JSONResponse({'ok': ok, 'mongo': mongo, 'mqtt': mqtt}, status_code=200 if ok else 503)


@router.post('/handshake')
def handshake(body: Handshake, request: Request):
    state = request.app.state
    settings = state.settings
    ip, now = robot_host(request), time.time()
    ok, reason = state.registry.check(body.robot_id, ip, body.robot_info, body.ui_port,
                                      body.rosbridge_port, now, cameras=body.cameras)
    if not ok:
        raise HTTPException(status_code=403, detail=reason)
    try:
        graph = state.active_graph() if state.active_graph else None
    except Exception as exc:  # noqa: BLE001  Mongo down: the robot retries
        raise HTTPException(status_code=503, detail='graph store unavailable') from exc
    graph_id = graph['graph_id'] if graph else None
    graph_name = graph['name'] if graph else None
    map_ids = graph['map_ids'] if graph else []
    state.registry.handshake(body.robot_id, body.robot_info, ip, body.ui_port,
                             body.rosbridge_port, now, graph_id=graph_id, graph_name=graph_name,
                             cameras=body.cameras)
    host = c2_host(request)
    return {
        'map_ids': map_ids,
        'expected_hash': graph['expected_hash'] if graph else maps_hash(settings.maps_dir, []),
        'base_url': f'http://{host}:{settings.c2_port}/api/c2maps',
        'mqtt': {'host': host, 'port': settings.mqtt_port},
        'graph_id': graph_id,
        'graph_name': graph_name,
    }


def with_run(state, view, now):
    """A registry view plus its robot's run (active, or ended under a minute ago)."""
    ex = state.executor
    view['run'] = ex.view_for(view['robot_id'], now) if ex else None
    return view


def robot_views(state, now):
    return [with_run(state, v, now) for v in state.registry.snapshot(now)]


# Async on purpose: run views are read on the event loop, where runs change
@router.get('/robots')
async def robots(request: Request):
    return robot_views(request.app.state, time.time())


@router.get('/robots/{robot_id}')
async def robot(robot_id: str, request: Request):
    now = time.time()
    entry = request.app.state.registry.get(robot_id, now)
    if entry is None:
        raise HTTPException(status_code=404, detail='unknown robot')
    return with_run(request.app.state, entry, now)


@router.get('/pending')
def pending(request: Request, ip: str | None = None):
    return request.app.state.registry.pending(time.time(), ip=ip)


@router.post('/robots', status_code=201)
def add_robot(body: AddRobot, request: Request):
    try:
        return request.app.state.registry.add(body.ip, time.time())
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.post('/robots/{robot_id}/accept-ip')
def accept_ip(robot_id: str, request: Request):
    try:
        return request.app.state.registry.accept_ip(robot_id, time.time())
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.delete('/robots/{robot_id}', status_code=204)
def delete_robot(robot_id: str, request: Request):
    if not request.app.state.registry.remove(robot_id):
        raise HTTPException(status_code=404, detail='unknown robot')
    return Response(status_code=204)


# -- commands ---------------------------------------------------------------------

def active_graph_or_503(state):
    try:
        return state.active_graph() if state.active_graph else None
    except Exception as exc:  # noqa: BLE001  Mongo down
        raise HTTPException(status_code=503, detail='graph store unavailable') from exc


async def send_command(state, robot_id, kind, args):
    """The robot's {success, message}; 409 when C2 may not send it, 503/504 on transport."""
    reason = blocker(state.registry.get(robot_id, time.time()), kind)
    if reason:
        raise HTTPException(status_code=409, detail=reason)
    gateway = state.gateway
    if gateway is None:
        raise HTTPException(status_code=503, detail='C2 has no robot link')
    try:
        reply = await gateway.request(robot_id, kind, args, TIMEOUTS[kind])
    except GatewayDown as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except CommandTimeout as exc:
        raise HTTPException(status_code=504, detail=str(exc)) from exc
    return {'success': bool(reply.get('success')), 'message': str(reply.get('message', ''))}


@router.post('/robots/{robot_id}/relocalize')
async def relocalize(robot_id: str, body: Relocalize, request: Request):
    state = request.app.state
    if not all(math.isfinite(v) for v in (body.x, body.y, body.yaw)):
        raise HTTPException(status_code=400, detail='pose must be finite')
    reason = blocker(state.registry.get(robot_id, time.time()), 'relocalize')
    if not reason:
        reason = in_active_graph([body.map_id], active_graph_or_503(state))
    if reason:
        raise HTTPException(status_code=409, detail=reason)
    return await send_command(state, robot_id, 'relocalize', body.model_dump())


@router.post('/robots/{robot_id}/pause')
async def pause(robot_id: str, body: Pause, request: Request):
    return await send_command(request.app.state, robot_id, 'pause', {'paused': body.paused})


@router.post('/robots/{robot_id}/cancel')
async def cancel(robot_id: str, request: Request):
    ex = request.app.state.executor
    if ex is None:
        return await send_command(request.app.state, robot_id, 'cancel', {})
    try:
        return await ex.cancel(robot_id)
    except RunRefused as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except GatewayDown as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except CommandTimeout as exc:
        raise HTTPException(status_code=504, detail=str(exc)) from exc


# -- routes and runs --------------------------------------------------------------

def executor_or_503(state):
    if state.executor is None:
        raise HTTPException(status_code=503, detail='C2 has no route executor')
    return state.executor


@router.post('/robots/{robot_id}/plan')
def plan(robot_id: str, body: PlanBody, request: Request):
    # Sync: planning is CPU work, so it runs in the thread pool
    ex = executor_or_503(request.app.state)
    try:
        return ex.plan(robot_id, body.target_pin_id)
    except RunRefused as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.post('/robots/{robot_id}/runs', status_code=201)
async def start_run(robot_id: str, body: RunBody, request: Request):
    ex = executor_or_503(request.app.state)
    try:
        return await ex.start(robot_id, body.target_pin_id, body.mode, body.photos,
                              body.expect_stops)
    except RunRefused as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.get('/runs')
async def list_runs(request: Request, robot_id: str | None = None,
                    limit: int = Query(20, ge=1, le=200)):
    return executor_or_503(request.app.state).list_runs(robot_id=robot_id, limit=limit)


@router.get('/runs/{run_id}')
async def get_run(run_id: str, request: Request):
    run = executor_or_503(request.app.state).get_run(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail='unknown run')
    return run


# -- photos -------------------------------------------------------------------------

@router.post('/photos/{token}')
async def upload_photos(token: str, request: Request):
    """The robot's frames for the pin its one-time token names."""
    state = request.app.state
    ex = executor_or_503(state)
    size = request.headers.get('content-length')
    if size and size.isdigit() and int(size) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail='upload too large')
    body = bytearray()
    async for chunk in request.stream():
        body += chunk
        if len(body) > MAX_UPLOAD_BYTES:
            raise HTTPException(status_code=413, detail='upload too large')
    grant = ex.tokens.take(token, robot_host(request), time.time())
    if grant is None:
        raise HTTPException(status_code=403, detail='bad or expired photo token')
    try:
        data = json.loads(body)
        frames = data.get('frames') if isinstance(data, dict) else None
        saved = await asyncio.to_thread(save_set, state.settings.photos_dir, grant['graph_id'],
                                        grant['pin_id'], frames, time.time())
    except ValueError as exc:   # bad JSON included
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {'saved': saved}


@router.post('/robots/{robot_id}/photos')
async def take_photos(robot_id: str, body: PhotosBody, request: Request):
    """Photos at a route POI by hand, while the robot stands there."""
    state = request.app.state
    ex = executor_or_503(state)
    reason = blocker(state.registry.get(robot_id, time.time()), 'photos')
    if not reason:
        reason = await asyncio.to_thread(photo_pin_reason, state, body.graph_id, body.pin_id)
    if reason:
        raise HTTPException(status_code=409, detail=reason)
    try:
        return await ex.start_photos(robot_id, body.graph_id, body.pin_id)
    except RunRefused as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


def photo_pin_reason(state, graph_id, pin_id):
    graph = state.executor.graphs.active_graph()
    if not graph or graph['graph_id'] != graph_id or not safe_id(graph_id):
        return 'that graph is not the active graph'
    pin = next((p for p in graph['pins'] if p.get('id') == pin_id), None)
    if pin is None or not safe_id(pin_id):
        return 'no such point in the active graph'
    if pin.get('type') != 'action' or pin.get('source') == 'mapping':
        return f'{display_name(pin, graph["pins"])} is not a route Point of Interest: ' \
               'photos are taken only at those.'
    return None


@router.websocket('/ws')
async def ws(websocket: WebSocket):
    await websocket.accept()
    state = websocket.app.state
    try:
        while True:
            await websocket.send_json({'robots': robot_views(state, time.time())})
            await asyncio.sleep(WS_PERIOD_SEC)
    except (WebSocketDisconnect, RuntimeError):
        pass
