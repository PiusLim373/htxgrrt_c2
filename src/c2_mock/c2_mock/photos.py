"""The mock cameras' pictures, live or as photos, with the robot's details drawn on them."""

import colorsys
from datetime import datetime
import io
import math

from PIL import Image, ImageDraw, ImageFont

LIVE_SIZE = (640, 360)


def _shade(hue, light):
    return tuple(int(255 * c) for c in colorsys.hls_to_rgb(hue % 1.0, light, 0.45))


def live_jpeg(status, camera, index, now, seen=None):
    """One live frame: a fading colour, a moving bar, who, when and where. seen: an anomaly."""
    w, h = LIVE_SIZE
    robot_id = status['robot_info']['robot_id']
    hue = now / 45 + index / 3 + sum(map(ord, robot_id)) * 0.17
    glow = 0.26 + 0.07 * math.sin(now)
    img = Image.new('RGB', (2, 2))
    img.putdata([_shade(hue, glow), _shade(hue + 0.07, 0.2), _shade(hue + 0.07, 0.2),
                 _shade(hue + 0.14, 0.13)])
    img = img.resize(LIVE_SIZE, Image.BILINEAR)
    draw = ImageDraw.Draw(img)
    x = int(now * 90) % (w + 40) - 40
    draw.rectangle((x, 0, x + 24, h), fill=_shade(hue, glow + 0.12))
    if seen == 'intrusion':
        x = 420 + 40 * math.sin(now)
        draw.ellipse((x + 18, 90, x + 58, 130), fill=(12, 12, 16))
        draw.rectangle((x + 10, 134, x + 66, 270), fill=(12, 12, 16))
    elif seen == 'fire':
        x = 420
        for i in range(5):
            top = 170 + 40 * math.sin(7 * now + 2 * i)
            draw.polygon([(x + 18 * i, 270), (x + 18 * i + 13, top), (x + 18 * i + 30, 270)],
                         fill=(250, 120 + 25 * i, 30))
    if seen:
        draw.rectangle((x - 6, 78, x + 112, 278), outline=(251, 191, 36), width=4)
    p, q = status['pose']['position'], status['pose']['orientation']
    yaw = math.degrees(math.atan2(2 * q['w'] * q['z'], 1 - 2 * q['z'] ** 2)) % 360
    clock = datetime.fromtimestamp(now).strftime('%H:%M:%S.%f')[:-5]
    draw.text((22, 244), f'{robot_id} / {camera}', fill='white', font=ImageFont.load_default(26))
    draw.text((22, 280), clock, fill='white', font=ImageFont.load_default(21))
    draw.text((22, 311), f"x {p['x']:.2f}   y {p['y']:.2f}   yaw {yaw:.0f}\u00b0", fill='white',
              font=ImageFont.load_default(21))
    out = io.BytesIO()
    img.save(out, format='JPEG', quality=75)
    return out.getvalue()


def camera_jpegs(status, cameras, now, seen=None):
    """[(camera, jpeg)] of every camera now. The first one has the anomaly in view."""
    return [(cam, live_jpeg(status, cam, i, now, seen if i == 0 else None))
            for i, cam in enumerate(cameras)]
