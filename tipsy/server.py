"""Tipsy's web server: one API used by both the round touchscreen and the phone app."""
from __future__ import annotations

import asyncio
import io
import json
import logging
import os
import socket
import subprocess
import threading
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Body, FastAPI, HTTPException
from fastapi.responses import FileResponse, RedirectResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles

from . import ai, diagnostics, hardware, images, store, updater, wifi
from .engine import Busy, CannotPour, engine

logger = logging.getLogger('tipsy.server')
WEB = Path(__file__).resolve().parent.parent / 'web'
PORT = int(os.getenv('TIPSY_PORT', '8000'))

# Bumped whenever drinks, pumps or settings change, so screens know to refresh.
_version = 0
_version_lock = threading.Lock()
# Progress of a long background task (writing a menu, drawing images).
_task: dict | None = None


def touch() -> None:
    global _version
    with _version_lock:
        _version += 1


# Bumped on every pump step, so progress reaches the screens without making them reload data.
_tick = 0


def _job_changed() -> None:
    global _tick
    _tick += 1


engine.on_change = _job_changed


@asynccontextmanager
async def lifespan(app: FastAPI):
    diagnostics.capture_logs()
    store.bootstrap()
    hardware.setup()
    if hardware.status()['fixable']:
        # On a Pi with no working pump library: try to fix it without being asked.
        threading.Thread(target=lambda: (hardware.repair(), touch()), daemon=True).start()
    threading.Thread(target=images.warm_cache, args=([d['id'] for d in store.get_drinks()],), daemon=True).start()
    fallback = asyncio.create_task(_hotspot_fallback())
    checker = asyncio.create_task(_update_checker())
    yield
    fallback.cancel()
    checker.cancel()
    engine.stop()
    hardware.shutdown()


app = FastAPI(title='Tipsy', lifespan=lifespan)


async def _hotspot_fallback():
    """If Tipsy boots with no network, open the setup hotspot so a phone can reach it."""
    await asyncio.sleep(float(os.getenv('TIPSY_HOTSPOT_DELAY', '40')))
    try:
        if store.get_settings()['hotspot_fallback'] and not wifi.SIMULATED:
            state = await asyncio.to_thread(wifi.status)
            if not state['connected'] and not state['hotspot']:
                logger.info('No network after boot: starting the setup hotspot')
                await asyncio.to_thread(wifi.start_hotspot)
                touch()
    except Exception:
        logger.exception('Hotspot fallback failed')


async def _update_checker():
    """Look for a new version shortly after boot and then every six hours."""
    await asyncio.sleep(float(os.getenv('TIPSY_UPDATE_DELAY', '60')))
    while True:
        before = updater.status()['available']
        state = await asyncio.to_thread(updater.check)
        if state['available'] != before:
            touch()
        if not state['supported']:
            return
        await asyncio.sleep(6 * 3600)


def fail(status: int, message: str):
    raise HTTPException(status_code=status, detail=message)


# -------------------------------------------------------------------- state

def app_url() -> str:
    return f'http://{wifi.status()["ip"]}:{PORT}'


def full_state() -> dict:
    return {
        'version': _version,
        'job': engine.snapshot(),
        'task': _task,
        'simulated': hardware.SIMULATED,
        'hardware': hardware.status(),
        'update': updater.status(),
    }


@app.get('/api/state')
def get_state():
    settings = store.public_settings()
    return {**full_state(), 'settings': settings, 'wifi': wifi.status(), 'url': app_url(),
            'hostname': socket.gethostname()}


@app.get('/api/events')
async def events():
    """Server-sent events: a state snapshot whenever something changes, and
    four times a second while a job is running so progress rings stay live."""
    async def stream():
        last = None
        idle = 0
        while True:
            state = full_state()
            running = bool(state['job'] and state['job']['status'] == 'running')
            key = (state['version'], _tick, json.dumps(state['task'], sort_keys=True))
            if running or key != last:
                last = key
                idle = 0
                yield f'data: {json.dumps(state)}\n\n'
            else:
                idle += 1
                if idle >= 60:      # keep-alive comment every ~15 s
                    idle = 0
                    yield ': ping\n\n'
            await asyncio.sleep(0.25)
    return StreamingResponse(stream(), media_type='text/event-stream',
                             headers={'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no'})


# ------------------------------------------------------------------- drinks

def present(drink: dict, pumps=None, labels=None) -> dict:
    if pumps is None:
        pumps = store.get_pumps()
    if labels is None:
        labels = store.spirit_labels(pumps)
    src = images.original_path(drink['id'])
    stamp = int(src.stat().st_mtime) if src else 0
    missing = engine.missing_ingredients(drink, pumps)
    return {
        **drink,
        'has_image': bool(src),
        'image': f'/img/{drink["id"]}/640?v={stamp}',
        'thumb': f'/img/{drink["id"]}/320?v={stamp}',
        'missing': missing,
        'ready': not missing,
        'total_oz': round(sum(i['oz'] for i in drink['ingredients']), 2),
        'glass_shape': store.guess_glass(drink),
        'garnish': store.guess_garnish(drink),
        'spirits': store.spirits_of(drink, labels),
    }


@app.get('/api/drinks')
def list_drinks():
    pumps = store.get_pumps()
    labels = store.spirit_labels(pumps)
    return [present(d, pumps, labels) for d in store.get_drinks()]


@app.post('/api/drinks')
def create_drink(data: dict = Body(...)):
    try:
        drink = store.upsert_drink(data)
    except ValueError as exc:
        fail(400, str(exc))
    touch()
    return present(drink)


@app.put('/api/drinks/{drink_id}')
def edit_drink(drink_id: str, data: dict = Body(...)):
    try:
        drink = store.upsert_drink(data, drink_id)
    except KeyError:
        fail(404, 'That drink no longer exists.')
    except ValueError as exc:
        fail(400, str(exc))
    touch()
    return present(drink)


@app.delete('/api/drinks/{drink_id}')
def remove_drink(drink_id: str):
    store.delete_drink(drink_id)
    touch()
    return {'ok': True}


@app.get('/img/{drink_id}/{size}')
def drink_image(drink_id: str, size: int):
    drink_id = store.slugify(drink_id)
    path = images.rendered(drink_id, size)
    if path:
        return FileResponse(path, media_type='image/webp',
                            headers={'Cache-Control': 'public, max-age=31536000, immutable'})
    return Response(images.placeholder_svg(drink_id), media_type='image/svg+xml',
                    headers={'Cache-Control': 'no-cache'})


# --------------------------------------------------------------- AI tasks

def _start_task(kind: str, message: str, target, *args) -> dict:
    global _task
    if _task and _task['status'] == 'running':
        fail(409, 'Tipsy is still working on the last request.')
    _task = {'kind': kind, 'status': 'running', 'message': message, 'done': 0, 'total': 0, 'error': ''}

    def runner():
        try:
            target(*args)
            _task['status'] = 'done'
        except Exception as exc:
            logger.exception('Background task failed')
            _task.update(status='error', error=str(exc))
        touch()

    threading.Thread(target=runner, daemon=True).start()
    touch()
    return _task


def _draw(drinks: list[dict]) -> None:
    _task.update(total=len(drinks), done=0)
    errors = []
    for drink in drinks:
        _task['message'] = f'Drawing {drink["name"]}'
        touch()
        try:
            images.save_base64(drink['id'], ai.generate_image(drink))
            images.warm_cache([drink['id']])
        except ai.AIError as exc:
            errors.append(str(exc))
        _task['done'] += 1
        touch()
    if errors and len(errors) == len(drinks):
        raise ai.AIError(errors[0])


def _write_menu(request: str, count: int, replace: bool) -> None:
    recipes = ai.generate_recipes(request, count)
    if replace:
        for drink in store.get_drinks():
            store.delete_drink(drink['id'])
    for recipe in recipes:
        store.upsert_drink(recipe)
    touch()   # each drink's glass badge is drawn by the screens, so no AI pictures are needed


@app.post('/api/menu/generate')
def generate_menu(data: dict = Body(default={})):
    return _start_task('menu', 'Writing recipes', _write_menu,
                       str(data.get('request', '')), int(data.get('count', 6)), bool(data.get('replace', False)))


@app.post('/api/drinks/{drink_id}/image')
def redraw_image(drink_id: str):
    drink = store.get_drink(drink_id) or fail(404, 'That drink no longer exists.')
    return _start_task('image', f'Drawing {drink["name"]}', _draw, [drink])


@app.post('/api/drinks/{drink_id}/instructions')
def suggest_instructions(drink_id: str):
    """Ask the bartender for this drink's before and after instructions. Nothing is saved:
    the phone page fills its boxes so the guest can change them before saving."""
    drink = store.get_drink(drink_id) or fail(404, 'That drink no longer exists.')
    try:
        return ai.suggest_instructions(drink)
    except ai.AIError as exc:
        fail(400, str(exc))


@app.post('/api/menu/draw-missing')
def draw_missing():
    todo = [d for d in store.get_drinks() if not images.original_path(d['id'])]
    if not todo:
        return {'status': 'done', 'message': 'Every drink already has artwork.'}
    return _start_task('image', 'Drawing drinks', _draw, todo)


@app.post('/api/ai/check')
def check_ai():
    try:
        return ai.check_key()
    except ai.AIError as exc:
        fail(400, str(exc))


# ------------------------------------------------------------------ pouring

@app.post('/api/pour')
def pour(data: dict = Body(...)):
    drink = store.get_drink(str(data.get('drink_id', ''))) or fail(404, 'That drink no longer exists.')
    size = 'double' if data.get('size') == 'double' else 'single'
    try:
        return engine.pour(drink, size)
    except Busy as exc:
        fail(409, str(exc))
    except CannotPour as exc:
        fail(400, str(exc))


@app.post('/api/stop')
def stop():
    return {'job': engine.stop()}


# -------------------------------------------------------------------- pumps

@app.get('/api/pumps')
def get_pumps():
    settings = store.get_settings()
    return [{**p, 'effective_seconds_per_oz': p['seconds_per_oz'] or settings['seconds_per_oz']}
            for p in store.get_pumps()]


@app.put('/api/pumps/{pump_id}')
def set_pump(pump_id: int, data: dict = Body(...)):
    if not 1 <= pump_id <= store.PUMP_COUNT:
        fail(404, 'No such pump.')
    try:
        pump = store.update_pump(pump_id, data)
    except (TypeError, ValueError):
        fail(400, 'That value is not a number.')
    touch()
    return pump


@app.post('/api/pumps/run')
def run_pumps(data: dict = Body(...)):
    """Prime (forward), clean (reverse, back into the bottles), flush (forward, longer) or test. Body: {kind, pumps: [ids] | 'loaded' | 'all', seconds}."""
    kind = data.get('kind', 'prime')
    if kind not in ('prime', 'clean', 'flush', 'test'):
        fail(400, 'Unknown pump action.')
    which = data.get('pumps', 'loaded')
    if which == 'all':
        ids = list(range(1, store.PUMP_COUNT + 1))
    elif which == 'loaded':
        ids = [p['id'] for p in store.get_pumps() if p['ingredient']]
    else:
        ids = [int(i) for i in which if 1 <= int(i) <= store.PUMP_COUNT]
    try:
        return engine.run_pumps(kind, ids, float(data.get('seconds', 5)))
    except Busy as exc:
        fail(409, str(exc))
    except CannotPour as exc:
        fail(400, str(exc))


@app.post('/api/pumps/{pump_id}/calibrate')
def calibrate(pump_id: int, data: dict = Body(...)):
    """The pump ran for `seconds` and the user measured `measured_oz` in the glass."""
    try:
        seconds, measured = float(data['seconds']), float(data['measured_oz'])
    except (KeyError, TypeError, ValueError):
        fail(400, 'Enter how many ounces came out.')
    if measured <= 0:
        fail(400, 'Enter how many ounces came out.')
    pump = store.update_pump(pump_id, {'seconds_per_oz': round(seconds / measured, 2)})
    touch()
    return pump


@app.get('/api/ingredients')
def ingredients():
    return store.ingredient_suggestions()


# ----------------------------------------------------------------- settings

@app.get('/api/settings')
def get_settings():
    return store.public_settings()


@app.put('/api/settings')
def put_settings(data: dict = Body(...)):
    try:
        store.update_settings(data)
    except (TypeError, ValueError):
        fail(400, 'One of those values is not valid.')
    touch()
    return store.public_settings()


# -------------------------------------------------------------------- wi-fi

@app.get('/api/wifi')
def wifi_status():
    return wifi.status()


@app.get('/api/wifi/scan')
def wifi_scan():
    try:
        return wifi.scan()
    except wifi.WifiError as exc:
        fail(502, str(exc))


@app.post('/api/wifi/connect')
def wifi_connect(data: dict = Body(...)):
    try:
        result = wifi.connect(str(data.get('ssid', '')), str(data.get('password', '')))
    except wifi.WifiError as exc:
        fail(400, str(exc))
    touch()
    return result


@app.post('/api/wifi/hotspot')
def wifi_hotspot(data: dict = Body(default={})):
    try:
        if data.get('on', True):
            result = wifi.start_hotspot()
        else:
            wifi.stop_hotspot()
            result = wifi.status()
    except wifi.WifiError as exc:
        fail(502, str(exc))
    touch()
    return result


@app.get('/api/qr.svg')
def qr(kind: str = 'app'):
    """QR codes for the touchscreen: 'app' opens the phone app, 'wifi' joins the setup hotspot."""
    import qrcode
    import qrcode.image.svg
    payload = wifi.wifi_qr_payload() if kind == 'wifi' else app_url()
    code = qrcode.QRCode(border=2, error_correction=qrcode.constants.ERROR_CORRECT_M)
    code.add_data(payload)
    code.make(fit=True)
    buffer = io.BytesIO()
    code.make_image(image_factory=qrcode.image.svg.SvgPathImage).save(buffer)
    return Response(buffer.getvalue(), media_type='image/svg+xml', headers={'Cache-Control': 'no-cache'})


# ----------------------------------------------------------------- hardware

def _repair_pumps() -> None:
    def progress(message):
        _task['message'] = message
        touch()
    if not hardware.repair(progress):
        raise RuntimeError(hardware.REASON or 'The pumps could not be connected.')
    _task['message'] = 'Pumps are connected'


@app.post('/api/hardware/repair')
def repair_pumps():
    if engine.busy():
        fail(409, 'Wait for the pour to finish first.')
    return _start_task('repair', 'Checking the pumps', _repair_pumps)


@app.get('/api/diagnostics')
def pump_check():
    return diagnostics.run()


@app.post('/api/diagnostics/signals')
def pump_signals():
    if engine.busy():
        fail(409, 'Wait for the pour to finish first.')
    return diagnostics.signal_test()


# ------------------------------------------------------------------ updates

@app.post('/api/update/check')
def update_check():
    state = updater.check()
    touch()
    return state


def _install_update() -> None:
    def progress(message):
        _task['message'] = message
        touch()
    updater.install(progress)
    touch()
    if hardware.SIMULATED:
        _task['message'] = 'Updated. Restart Tipsy to finish.'
        return
    _task['message'] = 'Restarting'
    touch()
    engine.stop()
    result = subprocess.run(['sudo', '-n', 'systemctl', 'reboot'], capture_output=True, text=True)
    if result.returncode != 0:
        raise updater.UpdateError('Updated, but Tipsy could not restart itself. Switch it off and on.')


@app.post('/api/update/install')
def update_install():
    if engine.busy():
        fail(409, 'Wait for the pour to finish, then update.')
    if not updater.status()['supported']:
        fail(400, 'Updates need Tipsy to be installed with git clone.')
    return _start_task('update', 'Downloading the update', _install_update)


# ------------------------------------------------------------------- system

@app.post('/api/system/{action}')
def system(action: str):
    commands = {'restart': ['sudo', '-n', 'systemctl', 'reboot'], 'shutdown': ['sudo', '-n', 'systemctl', 'poweroff']}
    if action not in commands:
        fail(404, 'Unknown action.')
    engine.stop()
    if hardware.SIMULATED:
        return {'ok': True, 'simulated': True}
    result = subprocess.run(commands[action], capture_output=True, text=True)
    if result.returncode != 0:
        fail(500, 'Tipsy is not allowed to do that. Run scripts/install.sh again.')
    return {'ok': True}


# ------------------------------------------------------------------- static

class Fresh(StaticFiles):
    """Static files that are always revalidated, so a `git pull` shows up at once."""
    async def get_response(self, path, scope):
        response = await super().get_response(path, scope)
        if not path.endswith('.woff2'):
            response.headers['Cache-Control'] = 'no-cache'
        return response


@app.get('/')
def root():
    return RedirectResponse('/app/')


app.mount('/shared', Fresh(directory=WEB / 'shared'), name='shared')
app.mount('/kiosk', Fresh(directory=WEB / 'kiosk', html=True), name='kiosk')
app.mount('/app', Fresh(directory=WEB / 'app', html=True), name='app')
