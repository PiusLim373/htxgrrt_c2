"""Test photos: a plain JPEG with the robot's details drawn on it."""

import io

from PIL import Image, ImageDraw


def snapshot_jpeg(robot_id, camera, lines):
    img = Image.new('RGB', (640, 480), (40, 44, 52))
    draw = ImageDraw.Draw(img)
    draw.rectangle((8, 8, 631, 471), outline=(120, 160, 220), width=3)
    text = [f'{robot_id} / {camera}', *lines]
    for i, line in enumerate(text):
        draw.text((24, 24 + 22 * i), line, fill=(230, 230, 230))
    out = io.BytesIO()
    img.save(out, format='JPEG', quality=80)
    return out.getvalue()
