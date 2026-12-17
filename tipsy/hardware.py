"""Pump driver.

Uses the RPi.GPIO API. On a Raspberry Pi 5 that API is provided by the
`rpi-lgpio` package (the original RPi.GPIO does not support the Pi 5).

When no working GPIO library is available, pumps are simulated so the app
still runs. On a Raspberry Pi that is treated as a fault Tipsy can fix
itself: `repair()` installs the right library and switches to real pumps
without a restart. Off a Pi (a laptop) simulation is simply how it runs.
"""
from __future__ import annotations

import importlib
import logging
import os
import subprocess
import sys
import threading
from pathlib import Path

from .store import PUMP_PINS

logger = logging.getLogger('tipsy.hardware')

FORCED = os.getenv('TIPSY_SIMULATE', '').lower() in ('1', 'true', 'yes')

GPIO = None
SIMULATED = True
REASON = ''                 # why pumps are simulated, in plain words
_ready = False
_lock = threading.RLock()
_state = ['off'] * len(PUMP_PINS)   # what each pump is doing, for the UI and tests


def on_pi() -> bool:
    try:
        return 'raspberry pi' in Path('/proc/device-tree/model').read_text().lower()
    except OSError:
        return False


def _forget_modules() -> None:
    """Drop any half-loaded GPIO modules so a fresh import sees what is installed now."""
    for name in [m for m in sys.modules if m == 'RPi' or m.startswith('RPi.') or m == 'lgpio']:
        del sys.modules[name]
    importlib.invalidate_caches()


def _claim_pins(gpio) -> None:
    gpio.setwarnings(False)
    gpio.setmode(gpio.BCM)
    for ia, ib in PUMP_PINS:
        gpio.setup(ia, gpio.OUT, initial=gpio.LOW)
        gpio.setup(ib, gpio.OUT, initial=gpio.LOW)


def connect() -> bool:
    """Load the GPIO library and claim every pump pin. Returns True when real pumps are live.
    Pins stay claimed and low while Tipsy runs, so the driver inputs never float."""
    global GPIO, SIMULATED, REASON, _ready
    with _lock:
        _ready = True
        if FORCED:
            GPIO, SIMULATED, REASON = None, True, 'Simulation is switched on with TIPSY_SIMULATE.'
            return False
        try:
            _forget_modules()
            gpio = importlib.import_module('RPi.GPIO')
            _claim_pins(gpio)
        except ModuleNotFoundError:
            GPIO, SIMULATED = None, True
            REASON = 'The pump library is not installed.' if on_pi() else 'This computer has no pump pins.'
        except PermissionError:
            GPIO, SIMULATED = None, True
            REASON = 'Tipsy is not allowed to use the pump pins. Run scripts/install.sh once.'
        except Exception as exc:   # e.g. the classic RPi.GPIO on a Pi 5
            GPIO, SIMULATED = None, True
            REASON = f'The pump library did not start: {exc}' if on_pi() else 'This computer has no pump pins.'
        else:
            GPIO, SIMULATED, REASON = gpio, False, ''
            logger.info('Pumps connected')
            return True
        logger.warning('Pumps are simulated. %s', REASON)
        return False


def setup() -> None:
    if not _ready:
        connect()


def status() -> dict:
    return {'simulated': SIMULATED, 'on_pi': on_pi(), 'forced': FORCED, 'reason': REASON,
            'fixable': SIMULATED and on_pi() and not FORCED}


def _pip(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, '-m', 'pip', *args], capture_output=True, text=True, timeout=600)


def repair(progress=lambda message: None) -> bool:
    """Try to get real pumps working on a Raspberry Pi, with no restart.

    The usual causes are a missing library, or the classic RPi.GPIO package,
    which loads but cannot drive a Pi 5. Both are fixed by installing rpi-lgpio
    into Tipsy's own Python environment, which needs no admin rights."""
    with _lock:
        if connect():
            return True
        if FORCED or not on_pi():
            return False
        progress('Installing the pump library')
        _pip('uninstall', '-y', 'RPi.GPIO')          # harmless if it is not there
        result = _pip('install', 'rpi-lgpio')
        if result.returncode != 0:
            # No internet, or nothing to build with: try the copy Raspberry Pi OS ships.
            progress('Trying the system package')
            subprocess.run(['sudo', '-n', 'apt-get', 'install', '-y', 'python3-rpi-lgpio'],
                           capture_output=True, text=True, timeout=600)
        progress('Connecting the pumps')
        if connect():
            return True
        if result.returncode != 0:
            globals()['REASON'] = 'The pump library could not be downloaded. Connect Tipsy to Wi-Fi and try again.'
        return False


def _drive(index: int, a: bool, b: bool, label: str) -> None:
    setup()
    ia, ib = PUMP_PINS[index]
    _state[index] = label
    if SIMULATED:
        logger.debug('pump %d %s', index + 1, label)
        return
    GPIO.output(ia, GPIO.HIGH if a else GPIO.LOW)
    GPIO.output(ib, GPIO.HIGH if b else GPIO.LOW)


def forward(index: int, invert: bool = False) -> None:
    _drive(index, invert is False, invert is True, 'forward')


def reverse(index: int, invert: bool = False) -> None:
    _drive(index, invert is True, invert is False, 'reverse')


def stop(index: int) -> None:
    _drive(index, False, False, 'off')


def stop_all() -> None:
    for index in range(len(PUMP_PINS)):
        stop(index)


def states() -> list[str]:
    return list(_state)


def shutdown() -> None:
    global _ready
    stop_all()
    with _lock:
        if not SIMULATED and _ready:
            GPIO.cleanup()
        _ready = False
