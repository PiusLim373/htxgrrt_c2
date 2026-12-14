"""/ws under real uvicorn (TestClient does not need a websocket library; uvicorn does)."""

import base64
import os
import socket
import threading
import time

import uvicorn

from c2_fleet.config import Settings
from c2_fleet.main import create_app
from c2_fleet.registry import RobotRegistry


def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


def test_uvicorn_accepts_websocket():
    port = free_port()
    app = create_app(Settings(mongo_url='mongodb://127.0.0.1:1/?serverSelectionTimeoutMS=300'),
                     registry=RobotRegistry())
    server = uvicorn.Server(uvicorn.Config(app, host='127.0.0.1', port=port, log_level='warning'))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    try:
        deadline = time.monotonic() + 5.0
        while not server.started and time.monotonic() < deadline:
            time.sleep(0.05)
        key = base64.b64encode(os.urandom(16)).decode()
        with socket.create_connection(('127.0.0.1', port), timeout=3.0) as sock:
            sock.sendall((f'GET /ws HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nUpgrade: websocket\r\n'
                          f'Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\n'
                          'Sec-WebSocket-Version: 13\r\n\r\n').encode())
            status_line = sock.recv(1024).split(b'\r\n', 1)[0]
        assert b'101' in status_line, status_line
    finally:
        server.should_exit = True
        thread.join(timeout=5.0)
