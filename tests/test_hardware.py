"""The self-repair path, exercised with a stand-in GPIO library and a stand-in pip."""
import subprocess
import sys

import pytest

from tipsy import hardware

STUB = '''
BCM, OUT, LOW, HIGH = 11, 0, 0, 1
calls = []
def setwarnings(flag): pass
def setmode(mode): pass
def setup(pin, direction, initial=LOW): {setup_body}
def output(pin, level): calls.append((pin, level))
def cleanup(): pass
'''


def write_library(folder, broken=False):
    pkg = folder / 'RPi'
    pkg.mkdir(exist_ok=True)
    (pkg / '__init__.py').write_text('')
    body = "raise RuntimeError('Cannot determine SOC peripheral base address')" if broken else 'pass'
    (pkg / 'GPIO.py').write_text(STUB.format(setup_body=body))


@pytest.fixture
def pi(tmp_path, monkeypatch):
    class HideInstalled:
        """Pretend no GPIO library is installed unless the test has written one."""
        @staticmethod
        def find_spec(name, path=None, target=None):
            if name.split('.')[0] == 'RPi' and not (tmp_path / 'RPi').exists():
                raise ModuleNotFoundError(name)
            return None

    monkeypatch.syspath_prepend(str(tmp_path))
    monkeypatch.setattr(sys, 'meta_path', [HideInstalled] + sys.meta_path)
    monkeypatch.setattr(hardware, 'on_pi', lambda: True)
    monkeypatch.setattr(hardware, 'FORCED', False)
    monkeypatch.setattr(subprocess, 'run', lambda *a, **k: subprocess.CompletedProcess(a, 1, '', ''))
    yield tmp_path
    hardware._forget_modules()
    monkeypatch.setattr(hardware, 'FORCED', True)
    hardware.connect()


def fake_pip(tmp_path, works=True):
    def pip(*args):
        if args[0] == 'install' and works:
            write_library(tmp_path)
        return subprocess.CompletedProcess(args, 0 if works else 1, '', '')
    return pip


def test_missing_library_is_installed_and_pumps_go_live(pi, monkeypatch):
    assert hardware.connect() is False
    assert hardware.status() == {'simulated': True, 'on_pi': True, 'forced': False,
                                 'reason': 'The pump library is not installed.', 'fixable': True}
    monkeypatch.setattr(hardware, '_pip', fake_pip(pi))
    steps = []
    assert hardware.repair(steps.append) is True
    assert steps == ['Installing the pump library', 'Connecting the pumps']
    assert hardware.status()['simulated'] is False and hardware.status()['fixable'] is False
    hardware.forward(0, invert=False)
    assert sys.modules['RPi.GPIO'].calls[-2:] == [(17, 1), (4, 0)]     # pump 1 really driven


def test_old_library_that_fails_on_a_pi_5_is_replaced(pi, monkeypatch):
    write_library(pi, broken=True)
    assert hardware.connect() is False
    assert 'did not start' in hardware.REASON
    monkeypatch.setattr(hardware, '_pip', fake_pip(pi))
    assert hardware.repair() is True


def test_no_internet_leaves_simulation_on_with_a_clear_reason(pi, monkeypatch):
    monkeypatch.setattr(hardware, '_pip', fake_pip(pi, works=False))
    assert hardware.repair() is False
    assert hardware.SIMULATED is True and 'Wi-Fi' in hardware.REASON
    hardware.forward(0)                                              # still safe to call


def test_a_laptop_is_never_repaired(monkeypatch):
    monkeypatch.setattr(hardware, 'on_pi', lambda: False)
    monkeypatch.setattr(hardware, '_pip', lambda *a: pytest.fail('pip must not run off a Pi'))
    assert hardware.repair() is False and hardware.status()['fixable'] is False
