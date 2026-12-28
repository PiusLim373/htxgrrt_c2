"""HTTP routes of c2_fleet (served under /api/fleet by c2_ui)."""

import asyncio
import json
import re
import math
import time
from typing import Annotated, Literal

from fastapi import (
    APIRouter, HTTPException, Query, Request, Response, WebSocket, WebSocketDisconnect)
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, StringConstraints

from c2_fleet.cameras import parse_want
from c2_fleet.commands import (
    TIMEOUTS, CommandTimeout, GatewayDown, blocker, in_active_graph)
from c2_fleet.event_log import KINDS, MAX_RETENTION_DAYS, SEVERITIES
from c2_fleet.maps import maps_hash
from c2_fleet.missions import FINAL, MissionRefused
from c2_fleet.photos import MAX_UPLOAD_BYTES, safe_id, save_set
from c2_fleet.pins import display_name, waypoint_at
from c2_fleet.runs import RunRefused, robot_pose
from c2_fleet.schedules import BadSchedule

router = APIRouter()

WS_PERIOD_SEC = 0.2
PINS_SEC = 1.0
SHOT_RE = re.compile(r'^(shot|incident)_[0-9]{1,6}$')


CameraKey = Annotated[str, StringConstraints(pattern=r'^[A-Za-z0-9_]{1,32}$')]


class Handshake(BaseModel):
    robot_id: str = Field(pattern=r'^[A-Za-z0-9_]{1,64}$')
    robot_info: dict = {}
    graph_maps_hash: str = ''
    ui_port: int = Field(ge=1, le=65535)
    rosbridge_port: int = Field(ge=1, le=65535)
    cameras: list[CameraKey] = Field(default=[], max_length=16)
    # What only some robots have: mission (they can run missions), va, sound
    skills: list[CameraKey] = Field(default=[], max_length=16)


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
    priority: int = Field(50, ge=0, le=100)
    replace: bool = False


class PhotosBody(BaseModel):
    graph_id: str = Field(min_length=1, max_length=128)
    pin_id: PinId


BlockId = Annotated[str, StringConstraints(pattern=r'^[A-Za-z0-9_]{1,64}$')]
Priority = Annotated[int, Field(ge=0, le=100)]


class MissionPlan(BaseModel):
    workflow_id: str = Field(min_length=1, max_length=64)
    pins: dict[BlockId, PinId] = {}


class NewMission(MissionPlan):
    robot_id: str | None = None
    priority: Priority | None = None


Why = Annotated[str, Field(max_length=200)]    # an operator's reason, for the mission's log


class Resume(BaseModel):
    skip: bool = False
    why: Why = ''


class CancelMission(BaseModel):
    why: Why = ''


class When(BaseModel):
    model_config = {'populate_by_name': True}

    repeat: str
    days: list[int] = Field(default=[], max_length=31)
    first: str = Field(alias='from', max_length=10)
    until: str | None = None
    time: str
    every_min: int | None = None
    to_time: str | None = None


class ScheduleBody(MissionPlan):
    name: str = Field(max_length=80)
    robot_id: str | None = None
    priority: Priority = 50
    enabled: bool = True
    when: When


class Skip(BaseModel):
    at: float
    skip: bool = True


class AddRobot(BaseModel):
    ip: str = Field(min_length=1, max_length=64)


class Retention(BaseModel):
    days: int = Field(ge=1, le=MAX_RETENTION_DAYS)


class AutoReturnBody(BaseModel):
    enabled: bool


def note(state, robot_id, severity, kind, message, **kw):
    """A log entry, when this C2 keeps a log."""
    log = getattr(state, 'event_log', None)
    if log is not None:
        log.add(robot_id, severity, kind, message, **kw)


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
        watcher = getattr(state, 'watcher', None)
        if watcher is not None:
            watcher.refused(body.robot_id, ip, reason, now)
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
                             cameras=body.cameras, skills=body.skills)
    note(state, body.robot_id, 'info', 'connection',
         f'Handshake from {ip}: connected to C2' + (f', graph {graph_name}' if graph_name else ''),
         at=now)
    host = c2_host(request)
    return {
        'map_ids': map_ids,
        'expected_hash': graph['expected_hash'] if graph else maps_hash(settings.maps_dir, []),
        'base_url': f'http://{host}:{settings.c2_port}/api/c2maps',
        'mqtt': {'host': host, 'port': settings.mqtt_port},
        'graph_id': graph_id,
        'graph_name': graph_name,
    }


async def graph_pins(state):
    """The active graph's pins, read at most once a second and off the event loop."""
    if not state.executor:
        return []
    at, pins = getattr(state, 'pins_read', (0.0, []))
    if time.monotonic() - at > PINS_SEC:
        state.pins_read = (time.monotonic(), pins)   # others use the old ones meanwhile
        try:
            pins = (await asyncio.to_thread(state.executor.graphs.active_graph) or {}).get('pins', [])
        except Exception:  # noqa: BLE001  no Mongo: keep the last ones
            return pins
        state.pins_read = (time.monotonic(), pins)
    return pins


def with_run(state, view, now, pins):
    """A registry view plus the waypoint its robot stands at, its run (active, or ended under a
    minute ago) and mission."""
    status = view['status'] or {}
    known = view['online'] and status.get('localization_status') == 'localized'
    view['at_waypoint'] = waypoint_at(pins, robot_pose(status)) if known else None
    ex = state.executor
    view['mission'] = ex.mission_of(view['robot_id']) if ex else None
    view['run'] = ex.view_for(view['robot_id'], now) if ex else None
    view['returning'] = state.missions.returns.view(view['robot_id']) if state.missions else None
    return view


def robot_views(state, now, pins):
    return [with_run(state, v, now, pins) for v in state.registry.snapshot(now)]


# Async on purpose: run views are read on the event loop, where runs change
@router.get('/robots')
async def robots(request: Request):
    pins = await graph_pins(request.app.state)
    return robot_views(request.app.state, time.time(), pins)


@router.get('/robots/{robot_id}')
async def robot(robot_id: str, request: Request):
    pins = await graph_pins(request.app.state)
    now = time.time()
    entry = request.app.state.registry.get(robot_id, now)
    if entry is None:
        raise HTTPException(status_code=404, detail='unknown robot')
    return with_run(request.app.state, entry, now, pins)


@router.get('/pending')
def pending(request: Request, ip: str | None = None):
    return request.app.state.registry.pending(time.time(), ip=ip)


@router.post('/robots', status_code=201)
def add_robot(body: AddRobot, request: Request):
    try:
        view = request.app.state.registry.add(body.ip, time.time())
        note(request.app.state, view['robot_id'], 'info', 'fleet',
             f'Added to the fleet at {body.ip}', source='c2')
        return view
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.post('/robots/{robot_id}/accept-ip')
def accept_ip(robot_id: str, request: Request):
    try:
        view = request.app.state.registry.accept_ip(robot_id, time.time())
        note(request.app.state, robot_id, 'info', 'fleet', f'New IP accepted: {view["ip"]}',
             source='c2')
        return view
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.delete('/robots/{robot_id}', status_code=204)
def delete_robot(robot_id: str, request: Request):
    if not request.app.state.registry.remove(robot_id):
        raise HTTPException(status_code=404, detail='unknown robot')
    note(request.app.state, robot_id, 'warning', 'fleet', 'Deleted from the fleet', source='c2')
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
    reply = await logged_command(state, robot_id, 'relocalize', body.model_dump(),
                                 f'Relocalize sent: ({body.x:.2f}, {body.y:.2f}), '
                                 f'{round(math.degrees(body.yaw))}°')
    return reply


async def logged_command(state, robot_id, kind, args, text):
    """send_command, with what was sent and the robot's answer in the log."""
    data = {'command': kind}
    try:
        reply = await send_command(state, robot_id, kind, args)
    except HTTPException as exc:
        note(state, robot_id, 'warning', 'command', f'{text}; not sent: {exc.detail}',
             source='c2', data=data)
        raise
    answer = f'; the robot answered: {reply["message"]}' if reply['message'] else ''
    note(state, robot_id, 'info' if reply['success'] else 'warning', 'command',
         f'{text}{answer}', source='c2', data=data)
    return reply


@router.post('/robots/{robot_id}/pause')
async def pause(robot_id: str, body: Pause, request: Request):
    return await logged_command(request.app.state, robot_id, 'pause', {'paused': body.paused},
                                'Pause sent' if body.paused else 'Resume sent')


@router.post('/robots/{robot_id}/release')
async def release(robot_id: str, request: Request):
    """Free a robot held at a station, so C2 may route and move it again."""
    return await logged_command(request.app.state, robot_id, 'station_release', {},
                                'Station release sent')


@router.post('/robots/{robot_id}/cancel')
async def cancel(robot_id: str, request: Request):
    state = request.app.state
    ex = state.executor
    if ex is None:
        return await logged_command(state, robot_id, 'cancel', {}, 'Cancel sent')
    ex.on_operator(robot_id)
    try:
        reply = await ex.cancel(robot_id)
    except (RunRefused, GatewayDown, CommandTimeout) as exc:
        note(state, robot_id, 'warning', 'command', f'Cancel sent; not done: {exc}', source='c2',
             data={'command': 'cancel'})
        code = 409 if isinstance(exc, RunRefused) else 503 if isinstance(exc, GatewayDown) else 504
        raise HTTPException(status_code=code, detail=str(exc)) from exc
    note(state, robot_id, 'info' if reply['success'] else 'warning', 'command',
         f'Cancel sent: {reply["message"]}', source='c2', data={'command': 'cancel'})
    return reply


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
                              body.expect_stops, priority=body.priority, replace=body.replace)
    except RunRefused as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.post('/robots/{robot_id}/charge', status_code=201)
async def charge(robot_id: str, request: Request):
    ex = executor_or_503(request.app.state)
    try:
        return await ex.charge(robot_id)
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


# -- missions -------------------------------------------------------------------------

def missions_or_503(state):
    if state.missions is None:
        raise HTTPException(status_code=503, detail='C2 runs no missions')
    return state.missions


def as_http(exc):
    if isinstance(exc, LookupError):
        return HTTPException(status_code=404, detail=str(exc.args[0]))
    return HTTPException(status_code=409 if isinstance(exc, MissionRefused) else 400,
                         detail=str(exc))


# Async on purpose, like the runs: missions change on the event loop
@router.post('/missions', status_code=201)
async def new_mission(body: NewMission, request: Request):
    try:
        return missions_or_503(request.app.state).create(body.workflow_id, body.pins,
                                                         body.robot_id, body.priority)
    except MissionRefused as exc:
        raise as_http(exc) from exc


@router.post('/missions/candidates')
async def mission_candidates(body: MissionPlan, request: Request):
    """Which robots could take it now, best first, and why the others can't."""
    try:
        return await missions_or_503(request.app.state).candidates(body.workflow_id, body.pins)
    except MissionRefused as exc:
        raise as_http(exc) from exc


@router.get('/missions')
async def mission_history(request: Request,
                          robot: Annotated[list[str] | None, Query()] = None,
                          state: Annotated[list[Literal[FINAL]] | None, Query()] = None,
                          workflow: str | None = None, since: float | None = None,
                          until: float | None = None,
                          q: Annotated[str | None, Query(max_length=200)] = None,
                          before: str | None = None, limit: int = Query(50, ge=1, le=200)):
    """Ended missions, newest first: {missions, next}."""
    try:
        return missions_or_503(request.app.state).history(
            robots=robot, states=state, workflow=workflow, since=since, until=until, text=q,
            before=before, limit=limit)
    except ValueError as exc:
        raise as_http(exc) from exc


@router.get('/missions/last-workflow')
async def last_workflow(request: Request):
    """What the New mission dialog starts with."""
    return {'workflow_id': missions_or_503(request.app.state).last_workflow()}


@router.get('/missions/{mission_id}')
async def get_mission(mission_id: str, request: Request):
    m = missions_or_503(request.app.state).get(mission_id)
    if m is None:
        raise HTTPException(status_code=404, detail='unknown mission')
    return m


@router.post('/missions/{mission_id}/pause')
async def pause_mission(mission_id: str, request: Request):
    try:
        return await missions_or_503(request.app.state).pause(mission_id)
    except (MissionRefused, LookupError) as exc:
        raise as_http(exc) from exc


@router.post('/missions/{mission_id}/resume')
async def resume_mission(mission_id: str, body: Resume, request: Request):
    """The current skill again, or the next one (skip). Also resolves an intervention."""
    try:
        return await missions_or_503(request.app.state).resume(mission_id, skip=body.skip,
                                                                why=body.why)
    except (MissionRefused, LookupError) as exc:
        raise as_http(exc) from exc


@router.post('/missions/{mission_id}/cancel')
async def cancel_mission(mission_id: str, request: Request, body: CancelMission | None = None):
    try:
        return await missions_or_503(request.app.state).cancel(mission_id,
                                                                why=body.why if body else '')
    except (MissionRefused, LookupError) as exc:
        raise as_http(exc) from exc


# -- schedules ------------------------------------------------------------------------

def scheduler_or_503(state):
    if state.scheduler is None:
        raise HTTPException(status_code=503, detail='C2 runs no schedules')
    return state.scheduler


def schedule_body(body):
    return {**body.model_dump(exclude={'when'}), 'when': body.when.model_dump(by_alias=True)}


@router.get('/settings/auto-return')
async def auto_return(request: Request):
    return {'enabled': missions_or_503(request.app.state).returns.enabled}


@router.put('/settings/auto-return')
async def set_auto_return(body: AutoReturnBody, request: Request):
    returns = missions_or_503(request.app.state).returns
    returns.set_enabled(body.enabled)
    return {'enabled': returns.enabled}


@router.get('/schedules')
async def schedules(request: Request):
    return scheduler_or_503(request.app.state).list()


@router.post('/schedules', status_code=201)
async def add_schedule(body: ScheduleBody, request: Request):
    try:
        return scheduler_or_503(request.app.state).save(None, schedule_body(body))
    except BadSchedule as exc:
        raise as_http(exc) from exc


@router.get('/schedules/calendar')
async def calendar(request: Request, start: float, end: float):
    """What will start in [start, end) and the missions schedules started in it."""
    if not 0 < end - start <= 100 * 86400:
        raise HTTPException(status_code=400, detail='bad range')
    state = request.app.state
    return {'starts': scheduler_or_503(state).calendar(start, end),
            'missions': missions_or_503(state).scheduled(start, end)}


@router.put('/schedules/{schedule_id}')
async def change_schedule(schedule_id: str, body: ScheduleBody, request: Request):
    try:
        return scheduler_or_503(request.app.state).save(schedule_id, schedule_body(body))
    except (BadSchedule, LookupError) as exc:
        raise as_http(exc) from exc


@router.post('/schedules/{schedule_id}/skip')
async def skip_start(schedule_id: str, body: Skip, request: Request):
    """Leave one start out, or put it back."""
    try:
        return scheduler_or_503(request.app.state).skip(schedule_id, body.at, on=body.skip)
    except (BadSchedule, LookupError) as exc:
        raise as_http(exc) from exc


@router.delete('/schedules/{schedule_id}', status_code=204)
async def delete_schedule(schedule_id: str, request: Request):
    try:
        scheduler_or_503(request.app.state).remove(schedule_id)
    except LookupError as exc:
        raise as_http(exc) from exc
    return Response(status_code=204)


# -- photos -------------------------------------------------------------------------

async def read_upload(request):
    """The JSON object a robot sends with its photos; HTTPException when too large or not one."""
    size = request.headers.get('content-length')
    if size and size.isdigit() and int(size) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail='upload too large')
    body = bytearray()
    async for chunk in request.stream():
        body += chunk
        if len(body) > MAX_UPLOAD_BYTES:
            raise HTTPException(status_code=413, detail='upload too large')

    def parsed():
        try:
            data = json.loads(body)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        if not isinstance(data, dict):
            raise HTTPException(status_code=400, detail='not a JSON object')
        return data
    return parsed


@router.post('/photos/{token}')
async def upload_photos(token: str, request: Request):
    """The robot's frames for the pin its one-time token names."""
    state = request.app.state
    ex = executor_or_503(state)
    parsed = await read_upload(request)
    grant = ex.tokens.take(token, robot_host(request), time.time())
    if grant is None:
        raise HTTPException(status_code=403, detail='bad or expired photo token')
    data = parsed()
    try:
        saved = await asyncio.to_thread(save_set, state.settings.photos_dir, grant['graph_id'],
                                        grant['pin_id'], data.get('frames'), time.time())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {'saved': saved}


@router.post('/missions/{mission_id}/photos/{key}')
async def upload_mission_photos(mission_id: str, key: str, request: Request):
    """Photos of a mission, whenever its robot gets them through. At a POI they are its photos too,
    unless it has newer ones."""
    state = request.app.state
    missions = missions_or_503(state)
    data = (await read_upload(request))()
    now = time.time()
    if not SHOT_RE.match(key):
        raise HTTPException(status_code=400, detail='bad photo key')
    m = missions.get(mission_id)
    if m is None:
        raise HTTPException(status_code=404, detail='unknown mission')
    robot = state.registry.get(m['robot_id'], now) if m['robot_id'] else None
    if robot is None or robot['ip'] != robot_host(request):
        if robot is not None:
            state.registry.moved(m['robot_id'], robot_host(request), now)
        raise HTTPException(status_code=403, detail='not the robot of that mission')
    try:
        ago = max(0.0, float(data['sent_at']) - float(data['at']))
        at = min(now, missions.taken_at(mission_id, key) or now - ago)
        pin_id = missions.poi_at(data.get('pose'))
        folder = state.settings.photos_dir
        saved = await asyncio.to_thread(save_set, folder, mission_id, key, data.get('frames'), at)
        if pin_id:
            await asyncio.to_thread(save_set, folder, m['graph_id'], pin_id, data['frames'], at,
                                    True)
    except (KeyError, TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=f'bad upload: {exc}') from exc
    missions.uploaded(mission_id, key)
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
        result = await ex.start_photos(robot_id, body.graph_id, body.pin_id)
    except RunRefused as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    done = result['state'] == 'done'
    note(state, robot_id, 'info' if done else 'warning', 'photos',
         f'Photos {"saved" if done else "failed"}' + (f': {result["message"]}'
                                                      if result['message'] else ''),
         source='c2', data={'pin_id': body.pin_id})
    return result


# -- event log ----------------------------------------------------------------------

def event_log_or_503(state):
    log = getattr(state, 'event_log', None)
    if log is None:
        raise HTTPException(status_code=503, detail='C2 keeps no event log')
    return log


@router.get('/logs')
def logs(request: Request,
         robot: Annotated[list[str] | None, Query()] = None,
         severity: Annotated[list[Literal['info', 'warning', 'error']] | None, Query()] = None,
         kind: Annotated[list[str] | None, Query()] = None,
         since: float | None = None, until: float | None = None,
         q: Annotated[str | None, Query(max_length=200)] = None,
         run_id: str | None = None, mission_id: str | None = None,
         before: str | None = None, after: str | None = None,
         limit: int = Query(200, ge=1, le=500)):
    """Entries newest first: {entries, next}. Sync: Mongo reads run in the thread pool."""
    try:
        return event_log_or_503(request.app.state).query(
            robots=robot, since=since, until=until, severities=severity, kinds=kind, text=q,
            run_id=run_id, mission_id=mission_id, before=before, after=after, limit=limit)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get('/logs/meta')
def logs_meta(request: Request):
    log = event_log_or_503(request.app.state)
    return {'severities': list(SEVERITIES), 'kinds': list(KINDS),
            'retention_days': log.retention_days()}


@router.put('/logs/retention')
def set_retention(body: Retention, request: Request):
    log = event_log_or_503(request.app.state)
    log.set_retention(body.days)
    return {'retention_days': log.retention_days()}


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
            ex = state.executor
            pins = await graph_pins(state)
            await websocket.send_json({'robots': robot_views(state, time.time(), pins),
                                       'missions': state.missions.summaries()
                                       if state.missions else [],
                                       'traffic': ex.traffic_view() if ex else {'held': []}})
            await asyncio.sleep(WS_PERIOD_SEC)
    except (WebSocketDisconnect, RuntimeError):
        pass


@router.websocket('/cameras')
async def cameras_ws(websocket: WebSocket):
    """In: {"want": [{robot, camera, fps}]}, all the feeds on the screen. Out: frames (2 bytes
    header length, JSON header, picture) and {robot, camera, error}."""
    await websocket.accept()
    viewer = websocket.app.state.cameras.viewer()

    async def send():
        async for message in viewer.messages():
            if isinstance(message, bytes):
                await websocket.send_bytes(message)
            else:
                await websocket.send_json(message)

    async def receive():
        while True:
            text = await websocket.receive_text()
            try:
                viewer.want(parse_want(json.loads(text)))
            except ValueError:
                continue

    tasks = [asyncio.create_task(send()), asyncio.create_task(receive())]
    try:
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        viewer.close()
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
