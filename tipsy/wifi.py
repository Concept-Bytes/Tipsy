"""Wi-Fi through NetworkManager (nmcli), the network stack on Raspberry Pi OS.

Off a Pi (no nmcli) a small simulation stands in, so the screens can be
developed and tested on a laptop.
"""
from __future__ import annotations

import logging
import shutil
import socket
import subprocess

logger = logging.getLogger('tipsy.wifi')

HOTSPOT_SSID = 'Tipsy-Setup'
HOTSPOT_PASSWORD = 'tipsytipsy'
HOTSPOT_CONNECTION = 'tipsy-hotspot'

NMCLI = shutil.which('nmcli')
SIMULATED = NMCLI is None
_sim = {'ssid': 'Home Wi-Fi', 'hotspot': False}


class WifiError(Exception):
    pass


def _run(*args: str, timeout: int = 45) -> str:
    try:
        proc = subprocess.run([NMCLI, *args], capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired as exc:
        raise WifiError('The Wi-Fi adapter did not respond in time.') from exc
    if proc.returncode != 0:
        raise WifiError((proc.stderr or proc.stdout).strip() or 'Wi-Fi command failed.')
    return proc.stdout


def _split(line: str) -> list[str]:
    """Split one line of `nmcli -t` output, where ':' separates fields and '\\:' is a literal colon."""
    fields, current, escaped = [], '', False
    for ch in line:
        if escaped:
            current += ch
            escaped = False
        elif ch == '\\':
            escaped = True
        elif ch == ':':
            fields.append(current)
            current = ''
        else:
            current += ch
    fields.append(current)
    return fields


def local_ip() -> str:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(('10.255.255.255', 1))   # no packet is sent; this only picks a route
            return s.getsockname()[0]
    except OSError:
        return '127.0.0.1'


def status() -> dict:
    if SIMULATED:
        return {'connected': not _sim['hotspot'], 'ssid': '' if _sim['hotspot'] else _sim['ssid'],
                'hotspot': _sim['hotspot'], 'ip': local_ip(), 'simulated': True,
                'hotspot_ssid': HOTSPOT_SSID, 'hotspot_password': HOTSPOT_PASSWORD}
    ssid, hotspot, connected = '', False, False
    try:
        for line in _run('-t', '-f', 'DEVICE,TYPE,STATE,CONNECTION', 'device', 'status').splitlines():
            device, kind, state, connection = (_split(line) + ['', '', '', ''])[:4]
            if kind == 'wifi' and state.startswith('connected'):
                if connection == HOTSPOT_CONNECTION:
                    hotspot = True
                else:
                    connected, ssid = True, connection
            elif kind == 'ethernet' and state.startswith('connected'):
                connected = True
    except WifiError as exc:
        logger.warning('Wi-Fi status failed: %s', exc)
    ip = '10.42.0.1' if hotspot and not connected else local_ip()
    return {'connected': connected, 'ssid': ssid, 'hotspot': hotspot, 'ip': ip, 'simulated': False,
            'hotspot_ssid': HOTSPOT_SSID, 'hotspot_password': HOTSPOT_PASSWORD}


def scan() -> list[dict]:
    if SIMULATED:
        return [
            {'ssid': 'Home Wi-Fi', 'signal': 88, 'secure': True, 'active': not _sim['hotspot'] and _sim['ssid'] == 'Home Wi-Fi'},
            {'ssid': 'Garage Workshop', 'signal': 64, 'secure': True, 'active': _sim['ssid'] == 'Garage Workshop'},
            {'ssid': 'Guest', 'signal': 41, 'secure': False, 'active': _sim['ssid'] == 'Guest'},
            {'ssid': 'Neighbor 5G', 'signal': 22, 'secure': True, 'active': False},
        ]
    out = _run('-t', '-f', 'IN-USE,SSID,SIGNAL,SECURITY', 'device', 'wifi', 'list', '--rescan', 'yes')
    best: dict[str, dict] = {}
    for line in out.splitlines():
        in_use, ssid, signal, security = (_split(line) + ['', '', '0', ''])[:4]
        if not ssid or ssid == HOTSPOT_SSID:
            continue
        entry = {'ssid': ssid, 'signal': int(signal or 0), 'secure': bool(security and security != '--'),
                 'active': in_use.strip() == '*'}
        if ssid not in best or entry['signal'] > best[ssid]['signal'] or entry['active']:
            best[ssid] = entry
    return sorted(best.values(), key=lambda n: (not n['active'], -n['signal']))


def connect(ssid: str, password: str = '') -> dict:
    ssid = ssid.strip()
    if not ssid:
        raise WifiError('Choose a network.')
    if SIMULATED:
        if password and len(password) < 8:
            raise WifiError('That password is too short.')
        _sim.update(ssid=ssid, hotspot=False)
        return status()
    stop_hotspot()
    args = ['device', 'wifi', 'connect', ssid]
    if password:
        args += ['password', password]
    try:
        _run(*args, timeout=60)
    except WifiError as exc:
        # A failed attempt leaves a broken saved profile behind; remove it so a retry starts clean.
        subprocess.run([NMCLI, 'connection', 'delete', ssid], capture_output=True)
        message = str(exc)
        if 'Secrets were required' in message or 'password' in message.lower():
            raise WifiError('Wrong password. Check it and try again.') from exc
        if 'No network with SSID' in message:
            raise WifiError(f'{ssid} is out of range.') from exc
        raise WifiError(f'Could not join {ssid}.') from exc
    return status()


def start_hotspot() -> dict:
    """Broadcast a setup network that a phone can join to configure Tipsy."""
    if SIMULATED:
        _sim['hotspot'] = True
        return status()
    _run('device', 'wifi', 'hotspot', 'con-name', HOTSPOT_CONNECTION,
         'ssid', HOTSPOT_SSID, 'password', HOTSPOT_PASSWORD)
    return status()


def stop_hotspot() -> None:
    if SIMULATED:
        _sim['hotspot'] = False
        return
    subprocess.run([NMCLI, 'connection', 'down', HOTSPOT_CONNECTION], capture_output=True)


def wifi_qr_payload() -> str:
    """The text a phone camera understands as 'join this Wi-Fi network'."""
    return f'WIFI:T:WPA;S:{HOTSPOT_SSID};P:{HOTSPOT_PASSWORD};;'
