"""Software updates from the git repository Tipsy was installed from.

Checking only looks: it fetches the branch Tipsy is on and counts the commits
it does not have yet. Nothing changes until someone taps Update. Installing
fast-forwards to the new code, installs any new Python packages, and reboots.
Your bar (the data/ folder) is not tracked by git, so updates never touch it.
"""
from __future__ import annotations

import logging
import subprocess
import sys
import time

from .store import ROOT

logger = logging.getLogger('tipsy.updater')

_state = {'supported': True, 'available': False, 'behind': 0, 'notes': [], 'current': '',
          'current_date': '', 'checked_at': None, 'error': ''}


class UpdateError(Exception):
    pass


def _git(*args: str, timeout: int = 90) -> str:
    try:
        proc = subprocess.run(['git', '-C', str(ROOT), *args], capture_output=True, text=True, timeout=timeout)
    except FileNotFoundError as exc:
        raise UpdateError('git is not installed.') from exc
    except subprocess.TimeoutExpired as exc:
        raise UpdateError('GitHub did not answer in time. Check the Wi-Fi.') from exc
    if proc.returncode != 0:
        raise UpdateError((proc.stderr or proc.stdout).strip().splitlines()[-1] if (proc.stderr or proc.stdout).strip() else 'git failed')
    return proc.stdout.strip()


def _branch() -> str:
    branch = _git('rev-parse', '--abbrev-ref', 'HEAD')
    if branch == 'HEAD':
        raise UpdateError('Tipsy is not on a branch, so it cannot update itself.')
    return branch


def _describe() -> None:
    _state['current'] = _git('rev-parse', '--short', 'HEAD')
    _state['current_date'] = _git('log', '-1', '--format=%cs')


def status() -> dict:
    """What is known right now, without contacting GitHub."""
    if not _state['current'] and _state['supported']:
        try:
            _describe()
        except UpdateError:
            _state['supported'] = False
            _state['error'] = 'Updates need Tipsy to be installed with git clone.'
    return dict(_state)


def check() -> dict:
    """Ask GitHub whether the branch Tipsy runs has new commits."""
    try:
        _describe()
        branch = _branch()
        _git('fetch', '--quiet', 'origin', branch)
        behind = int(_git('rev-list', '--count', 'HEAD..FETCH_HEAD') or 0)
        notes = _git('log', '--format=%s', '-n', '5', 'HEAD..FETCH_HEAD').splitlines() if behind else []
        _state.update(supported=True, available=behind > 0, behind=behind, notes=notes,
                      checked_at=time.time(), error='')
    except UpdateError as exc:
        if not _state['current']:
            _state.update(supported=False, error='Updates need Tipsy to be installed with git clone.')
        else:
            _state.update(error=str(exc), checked_at=time.time())
        logger.warning('Update check failed: %s', exc)
    return dict(_state)


def install(progress=lambda message: None, packages: bool = True) -> dict:
    """Move to the newest code. Returns the new status; the caller reboots."""
    branch = _branch()
    progress('Downloading the update')
    _git('fetch', '--quiet', 'origin', branch)
    before = _git('rev-parse', 'HEAD')
    try:
        # Fast-forward only: if files were edited on the Pi, stop instead of overwriting them.
        _git('merge', '--ff-only', 'FETCH_HEAD')
    except UpdateError as exc:
        raise UpdateError('Files on this Tipsy were changed by hand, so the update was not applied. '
                          'Run "git status" on the Pi to see them.') from exc
    if packages:
        progress('Installing packages')
        proc = subprocess.run([sys.executable, '-m', 'pip', 'install', '-q', '-r', str(ROOT / 'requirements.txt')],
                              capture_output=True, text=True, timeout=900)
        if proc.returncode != 0:
            _git('reset', '--hard', before)   # go back, so Tipsy still starts
            raise UpdateError('New packages could not be installed, so the update was undone. Check the Wi-Fi and try again.')
    _describe()
    _state.update(available=False, behind=0, notes=[], checked_at=time.time(), error='')
    return dict(_state)
