"""Drink artwork.

Originals are kept at full size in data/images. The UIs never load those:
they ask for a size and get a trimmed, centred, high-quality WebP that is
rendered once and cached. That is what keeps small images sharp.
"""
from __future__ import annotations

import base64
import hashlib
import io
import logging

from PIL import Image

from .store import CACHE_DIR, IMAGE_DIR

logger = logging.getLogger('tipsy.images')

SIZES = (160, 320, 640)


def original_path(drink_id: str):
    path = IMAGE_DIR / f'{drink_id}.png'
    return path if path.exists() else None


def _prepare(img: Image.Image) -> Image.Image:
    img = img.convert('RGBA')
    box = img.getchannel('A').point(lambda a: 255 if a > 12 else 0).getbbox()
    if box:
        img = img.crop(box)
    # Centre on a transparent square with a little breathing room.
    side = int(max(img.size) * 1.06)
    canvas = Image.new('RGBA', (side, side), (0, 0, 0, 0))
    canvas.paste(img, ((side - img.width) // 2, (side - img.height) // 2))
    return canvas


def rendered(drink_id: str, size: int):
    """Path to the cached WebP for this drink at this size, rendering it if needed."""
    src = original_path(drink_id)
    if src is None:
        return None
    size = min(SIZES, key=lambda s: abs(s - size))
    stamp = int(src.stat().st_mtime)
    out = CACHE_DIR / f'{drink_id}_{size}_{stamp}.webp'
    if out.exists():
        return out
    for stale in CACHE_DIR.glob(f'{drink_id}_{size}_*.webp'):
        stale.unlink(missing_ok=True)
    try:
        with Image.open(src) as img:
            square = _prepare(img)
        square = square.resize((size, size), Image.LANCZOS)
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        square.save(out, 'WEBP', quality=90, method=4)
        return out
    except Exception:
        logger.exception('Could not render image for %s', drink_id)
        return None


def warm_cache(drink_ids) -> None:
    for drink_id in drink_ids:
        for size in SIZES:
            rendered(drink_id, size)


def save_original(drink_id: str, data: bytes) -> None:
    """Store new artwork (PNG/JPEG/WebP bytes) as the drink's original."""
    with Image.open(io.BytesIO(data)) as img:
        img = img.convert('RGBA')
        IMAGE_DIR.mkdir(parents=True, exist_ok=True)
        img.save(IMAGE_DIR / f'{drink_id}.png', 'PNG')
    for stale in CACHE_DIR.glob(f'{drink_id}_*.webp'):
        stale.unlink(missing_ok=True)


def save_base64(drink_id: str, b64: str) -> None:
    save_original(drink_id, base64.b64decode(b64))


# Drinks without artwork get a drawn glass, tinted from the name, so every
# drink on the menu has a face and nothing is hidden for lack of a PNG.
_TINTS = ['#FF7A1A', '#FFB627', '#F25C54', '#7BD389', '#4CC9F0', '#C77DFF', '#FF8FA3', '#E9C46A']


def placeholder_svg(drink_id: str) -> str:
    tint = _TINTS[int(hashlib.md5(drink_id.encode()).hexdigest(), 16) % len(_TINTS)]
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 320">
<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
<stop offset="0" stop-color="{tint}" stop-opacity=".95"/><stop offset="1" stop-color="{tint}" stop-opacity=".55"/>
</linearGradient></defs>
<path d="M92 70h136l-14 176a22 22 0 0 1-22 20h-64a22 22 0 0 1-22-20z" fill="#ffffff" fill-opacity=".07" stroke="#FFF4E6" stroke-opacity=".7" stroke-width="5" stroke-linejoin="round"/>
<path d="M99 128h122l-9 116a16 16 0 0 1-16 15h-72a16 16 0 0 1-16-15z" fill="url(#g)"/>
<rect x="124" y="140" width="40" height="40" rx="8" fill="#fff" fill-opacity=".28" transform="rotate(-12 144 160)"/>
<rect x="160" y="176" width="36" height="36" rx="8" fill="#fff" fill-opacity=".2" transform="rotate(14 178 194)"/>
<path d="M186 40l-22 110" stroke="#FFF4E6" stroke-width="7" stroke-linecap="round"/>
</svg>'''
