"""Pump driver.

Uses the RPi.GPIO API. On a Raspberry Pi 5 that API is provided by the
`rpi-lgpio` package (the original RPi.GPIO does not support the Pi 5).
When no GPIO library is available, or TIPSY_SIMULATE=1, pumps are simulated
so the whole app can run on a laptop.
"""
from __future__ import annotations

import logging
import os
import threading

from .store import PUMP_PINS

logger = logging.getLogger('tipsy.hardware')

GPIO = None
if os.getenv('TIPSY_SIMULATE', '').lower() not in ('1', 'true', 'yes'):
    try:
        import RPi.GPIO as GPIO  # type: ignore
    except Exception as exc:  # ModuleNotFoundError, or RuntimeError off a Pi
        logger.warning('GPIO not available (%s). Pumps are simulated.', exc)
        GPIO = None

SIMULATED = GPIO is None
_ready = False
_lock = threading.Lock()
_state = ['off'] * len(PUMP_PINS)   # what each pump is doing, for the UI and tests


def setup() -> None:
    """Claim every pump pin once and hold it low. Pins stay claimed while Tipsy runs,
    so the driver inputs never float between pours."""
    global _ready
    with _lock:
        if _ready:
            return
        if not SIMULATED:
            GPIO.setwarnings(False)
            GPIO.setmode(GPIO.BCM)
            for ia, ib in PUMP_PINS:
                GPIO.setup(ia, GPIO.OUT, initial=GPIO.LOW)
                GPIO.setup(ib, GPIO.OUT, initial=GPIO.LOW)
        _ready = True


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
