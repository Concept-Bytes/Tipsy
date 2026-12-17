"""Pump check: everything about the pumps that software can see.

`run()` returns a list of checks, each with a status (ok, warn, fail, info),
what was found, and what to do about it. The same report is available as
plain text for pasting into a message, and from a shell on the Pi:

    python -m tipsy.diagnostics

One thing no check can see is the pump power supply. If every check passes
and the signal test passes, the Pi is doing its job and the fault is power
or wiring.
"""
from __future__ import annotations

import collections
import grp
import importlib.metadata as metadata
import logging
import os
import pwd
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

from . import hardware, store

# ------------------------------------------------------------------ log capture

_recent = collections.deque(maxlen=60)


class _Capture(logging.Handler):
    def emit(self, record):
        try:
            line = f'{time.strftime("%b %d %H:%M:%S", time.localtime(record.created))} {record.getMessage()}'
            if record.exc_info and record.exc_info[1] is not None:
                line += f' ({type(record.exc_info[1]).__name__}: {record.exc_info[1]})'
            _recent.append(line)
        except Exception:
            pass


def capture_logs() -> None:
    """Keep the latest warnings and errors in memory so the pump check can show them."""
    root = logging.getLogger('tipsy')
    if not any(isinstance(h, _Capture) for h in root.handlers):
        handler = _Capture(level=logging.WARNING)
        root.addHandler(handler)


# -------------------------------------------------------------------- pin facts

# Raspberry Pi features that take over pins the Tipsy board uses for pumps.
# Each is switched on in raspi-config (Interface Options) or /boot/firmware/config.txt.
CONFLICTS = [
    ('SPI', {7, 8, 9, 10, 11}, r'^\s*dtparam=spi=on', 'Interface Options, SPI'),
    ('Serial port', {14, 15}, r'^\s*enable_uart=1', 'Interface Options, Serial Port'),
    ('1-Wire', {4}, r'^\s*dtoverlay=w1-gpio', 'Interface Options, 1-Wire'),
    ('I2S audio', {18, 19, 20, 21}, r'^\s*dtoverlay=(hifiberry|i2s|iqaudio|googlevoicehat|max98357a|audioinjector)', 'the audio overlay in config.txt'),
    ('PWM audio or fan', {12, 13, 18, 19}, r'^\s*dtoverlay=(pwm|audremap|gpio-fan|pwm-fan)', 'the pwm overlay in config.txt'),
]


def pumps_on(pins: set[int]) -> list[int]:
    return [n + 1 for n, pair in enumerate(store.PUMP_PINS) if set(pair) & pins]


def _check(name: str, status: str, detail: str, fix: str = '') -> dict:
    return {'name': name, 'status': status, 'detail': detail, 'fix': fix}


def _version(package: str) -> str:
    try:
        return metadata.version(package)
    except metadata.PackageNotFoundError:
        return ''


def _pinctrl(pins) -> dict[int, dict]:
    """Ask the Pi how each pin is set up right now: {pin: {'mode': 'op', 'level': 'hi', 'func': 'output'}}."""
    tool = shutil.which('pinctrl')
    if not tool:
        return {}
    out = subprocess.run([tool, 'get', ','.join(str(p) for p in pins)], capture_output=True, text=True, timeout=10).stdout
    result = {}
    for line in out.splitlines():
        match = re.match(r'\s*(\d+):\s+(\S+)\s.*?\|\s*(hi|lo|--)?.*?=\s*(.+)$', line)
        if match:
            result[int(match.group(1))] = {'mode': match.group(2), 'level': match.group(3) or '', 'func': match.group(4).strip()}
    return result


def _boot_config() -> tuple[str, str]:
    for folder in ('/boot/firmware', '/boot'):
        config = Path(folder) / 'config.txt'
        if config.exists():
            cmdline = Path(folder) / 'cmdline.txt'
            return config.read_text(errors='replace'), cmdline.read_text(errors='replace') if cmdline.exists() else ''
    return '', ''


def _other_programs() -> list[str]:
    """Other programs that drive the pump pins, such as the old Tipsy 1 still starting at boot."""
    found = []
    me = os.getpid()
    for entry in Path('/proc').iterdir():
        if not entry.name.isdigit() or int(entry.name) == me:
            continue
        try:
            command = (entry / 'cmdline').read_bytes().replace(b'\0', b' ').decode(errors='replace').strip()
        except OSError:
            continue
        try:
            folder = os.readlink(entry / 'cwd')
        except OSError:
            folder = ''
        about_tipsy = 'tipsy' in (command + ' ' + folder).lower()
        old_tipsy = about_tipsy and 'python' in command.lower() and \
            re.search(r'(interface|controller|main|app)\.py|streamlit', command)
        second_copy = re.search(r'-m tipsy(\s|$)', command)
        if old_tipsy or second_copy:
            found.append(f'{entry.name}: {command[:90]}')
    return found


# ----------------------------------------------------------------------- checks

def run() -> dict:
    checks: list[dict] = []
    add = lambda *args: checks.append(_check(*args))   # noqa: E731
    status = hardware.status()
    on_pi = status['on_pi']

    # 1. What is running
    try:
        model = Path('/proc/device-tree/model').read_text().strip('\0\n ')
    except OSError:
        model = 'Not a Raspberry Pi'
    try:
        from . import updater
        version = updater.status().get('current') or 'unknown'
    except Exception:
        version = 'unknown'
    add('Tipsy version', 'info', f'{version} on {model}')

    # 2. Is Tipsy driving real pins?
    if not status['simulated']:
        stuck = hardware.blocked()
        if stuck:
            add('Pump mode', 'warn', f'Real pumps, but pump {", ".join(map(str, stuck))} cannot be used: {next(iter(stuck.values()))}.',
                'Something on the Pi holds those pins. See the checks below, turn it off in raspi-config and reboot. The other pumps work.')
        else:
            add('Pump mode', 'ok', 'Real pumps. Tipsy has claimed all 24 pump pins.')
    elif on_pi:
        add('Pump mode', 'fail', f'Simulated. {status["reason"]}', 'Tap Fix pumps. It needs Wi-Fi.')
    else:
        add('Pump mode', 'info', 'Simulated, because this computer is not a Raspberry Pi.')

    # 3. The GPIO library
    lgpio_shim, classic, lgpio = _version('rpi-lgpio'), _version('RPi.GPIO'), _version('lgpio')
    where = 'its own environment' if sys.prefix != sys.base_prefix else 'the system Python'
    if lgpio_shim:
        add('Pump library', 'ok' if lgpio else 'warn', f'rpi-lgpio {lgpio_shim}' + (f', lgpio {lgpio}' if lgpio else ', but lgpio itself is missing') + f'. Tipsy runs in {where}.',
            '' if lgpio else 'Tap Fix pumps, or run: sudo apt install python3-lgpio')
    elif classic:
        pi5 = 'Pi 5' in model
        add('Pump library', 'fail' if pi5 else 'ok', f'RPi.GPIO {classic} (the classic library). Tipsy runs in {where}.',
            'The classic library cannot drive a Pi 5. Tap Fix pumps to replace it with rpi-lgpio.' if pi5 else '')
    elif on_pi:
        add('Pump library', 'fail', f'No GPIO library in {where} ({sys.executable}).',
            'Tap Fix pumps, or run scripts/install.sh. The old Tipsy may have used a different Python that had one.')
    else:
        add('Pump library', 'info', 'None installed, which is expected off a Pi.')

    if on_pi:
        # 4. Permission to use the pins
        user = pwd.getpwuid(os.getuid()).pw_name
        groups = {grp.getgrgid(g).gr_name for g in os.getgroups()}
        chips = sorted(Path('/dev').glob('gpiochip*'))
        blocked = [c.name for c in chips if not os.access(c, os.R_OK | os.W_OK)]
        if not chips:
            add('Pin access', 'fail', 'No /dev/gpiochip devices exist.', 'Update Raspberry Pi OS: sudo apt full-upgrade')
        elif blocked:
            add('Pin access', 'fail', f'User {user} cannot open {", ".join(blocked)}. Groups: {", ".join(sorted(groups))}.',
                f'Run: sudo usermod -aG gpio {user}   then reboot.')
        else:
            add('Pin access', 'ok', f'User {user} can open the GPIO devices.')

        # 5. Another program on the same pins
        others = _other_programs()
        if others:
            add('Other programs', 'fail', 'Another program that drives the pumps is running: ' + '; '.join(others),
                'Stop the old Tipsy and remove it from autostart (crontab -e, ~/.config/autostart, /etc/rc.local), then reboot.')
        else:
            add('Other programs', 'ok', 'Nothing else is using the pump pins.')

        # 6. Raspberry Pi features that take over pump pins (raspi-config)
        config, cmdline = _boot_config()
        taken = []
        for name, pins, pattern, where_off in CONFLICTS:
            if re.search(pattern, config, re.M):
                taken.append((name, pins, where_off))
        if re.search(r'console=(serial0|ttyAMA0|ttyS0)', cmdline) and not any(t[0] == 'Serial port' for t in taken):
            taken.append(('Serial console', {14, 15}, 'Interface Options, Serial Port'))
        if taken:
            for name, pins, where_off in taken:
                add(f'{name} is on', 'fail', f'{name} uses GPIO {", ".join(map(str, sorted(pins)))}, which the board needs for pump {", ".join(map(str, pumps_on(pins)))}.',
                    f'Run sudo raspi-config and turn off {where_off}. Then reboot.')
        elif config:
            add('Pi settings', 'ok', 'SPI, Serial, 1-Wire and audio overlays are off, so no pump pin is taken. Plain GPIO needs nothing switched on in raspi-config.')
        else:
            add('Pi settings', 'warn', 'Could not read the boot config.txt to look for SPI, Serial or 1-Wire.')

        # 7. How each pump pin is set up right now
        try:
            pins = _pinctrl([p for pair in store.PUMP_PINS for p in pair])
        except Exception as exc:
            pins = {}
            add('Pump pins', 'warn', f'pinctrl failed: {exc}')
        if pins:
            wrong = []
            for number, (ia, ib) in enumerate(store.PUMP_PINS, 1):
                for pin in (ia, ib):
                    info = pins.get(pin)
                    if info and info['mode'] != 'op':
                        wrong.append(f'pump {number} GPIO{pin} is {info["func"]}')
            if not wrong:
                add('Pump pins', 'ok', 'All 24 pump pins are set as outputs.')
            elif status['simulated']:
                add('Pump pins', 'info', 'Pins are not claimed because Tipsy is in simulation: ' + '; '.join(wrong[:6]) + ('…' if len(wrong) > 6 else ''))
            else:
                add('Pump pins', 'fail', 'These pins are not outputs: ' + '; '.join(wrong),
                    'Something else has taken them. See the Pi settings check, or reboot.')
        elif not shutil.which('pinctrl'):
            add('Pump pins', 'info', 'pinctrl is not installed, so pin setup cannot be read. sudo apt install raspi-utils')

    # 8. Settings that decide whether a pour does anything
    settings = store.get_settings()
    pumps = store.get_pumps()
    loaded = [p for p in pumps if p['ingredient']]
    if loaded:
        add('Pumps loaded', 'ok', f'{len(loaded)} of {len(pumps)}: ' + ', '.join(f'{p["id"]} {p["ingredient"]}' for p in loaded))
    else:
        add('Pumps loaded', 'fail', 'No pump has an ingredient, so no drink can pour.', 'Open Bar and type what is on each pump.')
    flipped = [str(p['id']) for p in pumps if p['reverse']]
    add('Direction', 'info', f'Reverse all pumps is {"on" if settings["invert_direction"] else "off"}'
        + (f'; pumps {", ".join(flipped)} are flipped individually' if flipped else '')
        + '. If pumps hum but pull air back instead of pouring, switch this.')
    add('Timing', 'info', f'{settings["seconds_per_oz"]} seconds per ounce, up to {settings["max_pumps_at_once"]} pumps at once.')

    # 9. The last job and recent errors
    from .engine import engine
    job = engine.snapshot()
    if job:
        bad = job['status'] == 'error'
        add('Last job', 'fail' if bad else 'ok' if job['status'] == 'done' else 'info',
            f'{job["title"]}: {job["status"]}, {len(job["steps"])} pump steps, {job["elapsed"]} s.',
            'See Recent errors for what went wrong.' if bad else '')
    else:
        add('Last job', 'info', 'Nothing has been poured since Tipsy started.')
    if _recent:
        add('Recent errors', 'warn', ' | '.join(list(_recent)[-8:]))
    else:
        add('Recent errors', 'ok', 'No warnings or errors since Tipsy started.')

    # 10. What software cannot see
    add('Pump power', 'info', 'Tipsy cannot sense the pump power supply. If everything above passes and the signal test passes, check that the supply is plugged into the board and switched on, that the board is fully seated on the Pi header, and the pump plugs.')

    return _summarise(checks)


def _summarise(checks: list[dict]) -> dict:
    fails = sum(c['status'] == 'fail' for c in checks)
    warns = sum(c['status'] == 'warn' for c in checks)
    if fails:
        headline = f'{fails} problem{"s" if fails != 1 else ""} found'
    elif warns:
        headline = 'No problems found, with warnings'
    else:
        headline = 'No software problems found'
    return {'headline': headline, 'fails': fails, 'warns': warns, 'checks': checks, 'text': as_text(headline, checks)}


def as_text(headline: str, checks: list[dict]) -> str:
    marks = {'ok': 'OK  ', 'fail': 'FAIL', 'warn': 'WARN', 'info': 'INFO'}
    lines = [f'Tipsy pump check, {time.strftime("%Y-%m-%d %H:%M")}: {headline}', '']
    for c in checks:
        lines.append(f'[{marks[c["status"]]}] {c["name"]}: {c["detail"]}')
        if c['fix']:
            lines.append(f'       Fix: {c["fix"]}')
    return '\n'.join(lines)


# ------------------------------------------------------------------ signal test

def signal_test(pulse: float = 0.15) -> dict:
    """Switch each pump on for a moment and read the pins back, to prove the signal
    leaves the Pi. Pumps twitch (a few drops). The caller makes sure nothing is pouring."""
    if hardware.SIMULATED:
        return _summarise([_check('Signal test', 'fail', 'Tipsy is in simulation, so there is no signal to test.',
                                  'Fix the Pump mode check first.')])
    settings = store.get_settings()
    pumps = store.get_pumps()
    checks = []
    readable = bool(shutil.which('pinctrl'))
    for index, (ia, ib) in enumerate(store.PUMP_PINS):
        pump = pumps[index]
        invert = settings['invert_direction'] != pump['reverse']
        high, low = (ib, ia) if invert else (ia, ib)
        label = f'Pump {index + 1}' + (f' ({pump["ingredient"]})' if pump['ingredient'] else '')
        try:
            hardware.forward(index, invert)
            time.sleep(pulse)
            seen = _pinctrl([ia, ib]) if readable else {}
        except Exception as exc:
            checks.append(_check(label, 'fail', f'Could not switch GPIO{ia}/GPIO{ib}: {type(exc).__name__}: {exc}'))
            continue
        finally:
            try:
                hardware.stop(index)
            except Exception:
                pass
        if not seen:
            checks.append(_check(label, 'info', f'Switched GPIO{high} on. Install raspi-utils to read it back.'))
        elif seen.get(high, {}).get('level') == 'hi' and seen.get(low, {}).get('level') == 'lo':
            checks.append(_check(label, 'ok', f'GPIO{high} went high and GPIO{low} stayed low. The Pi is sending the signal.'))
        else:
            got = ', '.join(f'GPIO{p} {seen.get(p, {}).get("level", "?")} ({seen.get(p, {}).get("func", "?")})' for p in (ia, ib))
            checks.append(_check(label, 'fail', f'Expected GPIO{high} high. Read back: {got}.',
                                 'The pin is held by something else. See the Pi settings check.'))
        time.sleep(0.05)
    result = _summarise(checks)
    if not result['fails']:
        result['headline'] = 'The Pi sent the signal to every pump'
        result['text'] = as_text(result['headline'], checks) + \
            '\n\nIf a pump did not twitch, the fault is after the Pi: pump power, the board, or that pump\'s plug.'
    return result


if __name__ == '__main__':
    # From a shell: ask the running Tipsy first, so the report reflects the real service.
    import json
    import urllib.request
    port = os.getenv('TIPSY_PORT', '8000')
    try:
        with urllib.request.urlopen(f'http://localhost:{port}/api/diagnostics', timeout=20) as response:
            print(json.load(response)['text'])
    except Exception:
        print(f'(Tipsy is not answering on port {port}; checking without it.)\n')
        store.bootstrap()
        print(run()['text'])
