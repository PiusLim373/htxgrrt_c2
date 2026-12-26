"""One mock robot: the robot state, its C2 link and its fault page. Configured from the environment."""

import logging
import signal
import sys
import threading
import time

from c2_mock.link import Link, LinkConfig
from c2_mock.panel import create_app
from c2_mock.robot import Config, Robot, TICK_HZ


def config_from_env(env):
    for key in ('ROBOT_ID', 'C2_IP'):
        if not env.get(key):
            sys.exit(f'c2_mock: {key} is required')
    cameras = tuple(c.strip() for c in env.get('MOCK_CAMERAS', 'front,rear,thermal').split(',') if c.strip())
    skills = tuple(s.strip() for s in env.get('MOCK_SKILLS', 'va,sound').split(',') if s.strip())
    cfg = Config(robot_id=env['ROBOT_ID'], cameras=cameras, skills=skills,
                 vmax=float(env.get('MOCK_VMAX', 0.5)), wmax=float(env.get('MOCK_WMAX', 1.0)))
    link = LinkConfig(c2_ip=env['C2_IP'], c2_port=int(env.get('C2_PORT', 3010)),
                      ui_port=int(env.get('UI_PORT', 3001)),
                      missions_dir=env.get('MISSIONS_DIR', LinkConfig.missions_dir))
    return cfg, link


def main():
    import os
    cfg, link_cfg = config_from_env(os.environ)
    robot = Robot(cfg)
    link = Link(robot, link_cfg)

    # The page polls twice a second: keep request lines out of the logs
    logging.getLogger('werkzeug').setLevel(logging.WARNING)
    app = create_app(robot, link)
    threading.Thread(target=lambda: app.run(host='0.0.0.0', port=link_cfg.ui_port, threaded=True),
                     daemon=True).start()

    stop = threading.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_a: stop.set())

    print(f'c2_mock {cfg.robot_id}: C2 {link_cfg.c2_ip}:{link_cfg.c2_port}, '
          f'page on :{link_cfg.ui_port}', flush=True)
    link.start()
    period = 1.0 / TICK_HZ
    prev = time.monotonic()
    while not stop.wait(max(0.0, prev + period - time.monotonic())):
        now = time.monotonic()
        robot.tick(now - prev)
        prev = now
        link.tick()
        link.publish_status()
    link.shutdown()
    print(f'c2_mock {cfg.robot_id}: stopped', flush=True)


if __name__ == '__main__':
    main()
