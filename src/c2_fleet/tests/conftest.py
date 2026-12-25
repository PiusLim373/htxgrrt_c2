import os
import socket

import pytest
from pymongo import MongoClient

MONGO_URL = 'mongodb://127.0.0.1:27017'
TEST_DB = os.environ.get('C2_TEST_DB', 'c2_test')


def port_open(port, host='127.0.0.1'):
    try:
        with socket.create_connection((host, port), timeout=0.5):
            return True
    except OSError:
        return False


def broker_up():
    return port_open(1883)


@pytest.fixture
def mongo_collection():
    if not port_open(27017):
        pytest.skip('c2_mongo not running')
    client = MongoClient(MONGO_URL, serverSelectionTimeoutMS=2000)
    col = client[TEST_DB]['robots']
    col.drop()
    yield col
    col.drop()
    client.close()


def register(registry, robot_id='go2_01', ip='10.0.0.5', now=1.0):
    """A robot calls (refused, pending), then the user adds it."""
    registry.check(robot_id, ip, {'robot_id': robot_id}, 3001, 9090, now)
    return registry.add(ip, now)


@pytest.fixture
def mongo_db():
    """The test db with empty graphs, settings and runs collections."""
    if not port_open(27017):
        pytest.skip('c2_mongo not running')
    client = MongoClient(MONGO_URL, serverSelectionTimeoutMS=2000)
    db = client[TEST_DB]
    for name in ('graphs', 'settings', 'runs'):
        db[name].drop()
    yield db
    for name in ('graphs', 'settings', 'runs'):
        db[name].drop()
    client.close()
