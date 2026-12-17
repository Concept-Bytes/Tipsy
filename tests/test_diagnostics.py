import sys
import types

import pytest

from tipsy import diagnostics, hardware, store


@pytest.fixture(autouse=True)
def data(tmp_path, monkeypatch):
    monkeypatch.setattr(store, 'DATA_DIR', tmp_path)
    monkeypatch.setattr(store, 'IMAGE_DIR', tmp_path / 'images')
    monkeypatch.setattr(store, 'CACHE_DIR', tmp_path / 'cache')
    store.bootstrap()


def by_name(report):
    return {c['name']: c for c in report['checks']}


def pretend_pi(monkeypatch, config='', cmdline='', pins=None, simulated=False, reason=''):
    monkeypatch.setattr(hardware, 'status', lambda: {'simulated': simulated, 'on_pi': True, 'forced': False,
                                                     'reason': reason, 'fixable': simulated})
    monkeypatch.setattr(diagnostics, '_boot_config', lambda: (config, cmdline))
    monkeypatch.setattr(diagnostics, '_other_programs', lambda: [])
    all_pins = [p for pair in store.PUMP_PINS for p in pair]
    default = {p: {'mode': 'op', 'level': 'lo', 'func': 'output'} for p in all_pins}
    monkeypatch.setattr(diagnostics, '_pinctrl', lambda wanted: {**default, **(pins or {})})


def test_laptop_report_has_no_failures_and_reads_as_text():
    report = diagnostics.run()
    assert report['fails'] == 0
    assert by_name(report)['Pump mode']['status'] == 'info'
    assert report['text'].startswith('Tipsy pump check') and '[OK  ] Pumps loaded: 10 of 12' in report['text']


def test_spi_and_serial_switched_on_are_reported_with_the_pumps_they_break(monkeypatch):
    pretend_pi(monkeypatch, config='# dtparam=spi=on\ndtparam=spi=on\nenable_uart=1\n')
    checks = by_name(diagnostics.run())
    assert checks['SPI is on']['status'] == 'fail' and 'pump 3, 4, 9' in checks['SPI is on']['detail']
    assert 'raspi-config' in checks['SPI is on']['fix']
    assert 'pump 12' in checks['Serial port is on']['detail']


def test_commented_out_settings_and_clean_config_pass(monkeypatch):
    pretend_pi(monkeypatch, config='#dtparam=spi=on\ndtparam=audio=on\n', cmdline='console=tty1 root=/dev/mmcblk0p2')
    checks = by_name(diagnostics.run())
    assert checks['Pi settings']['status'] == 'ok' and checks['Pump pins']['status'] == 'ok'


def test_serial_console_in_cmdline_is_caught(monkeypatch):
    pretend_pi(monkeypatch, config='dtparam=audio=on\n', cmdline='console=serial0,115200 console=tty1')
    assert 'pump 12' in by_name(diagnostics.run())['Serial console is on']['detail']


def test_a_pin_taken_by_another_function_fails_when_live(monkeypatch):
    pretend_pi(monkeypatch, config='x', pins={10: {'mode': 'a0', 'level': 'lo', 'func': 'SPI0_MOSI'}})
    pin_check = by_name(diagnostics.run())['Pump pins']
    assert pin_check['status'] == 'fail' and 'pump 3 GPIO10 is SPI0_MOSI' in pin_check['detail']


def test_simulation_on_a_pi_is_the_headline_problem(monkeypatch):
    pretend_pi(monkeypatch, config='x', simulated=True, reason='The pump library is not installed.')
    report = diagnostics.run()
    assert by_name(report)['Pump mode']['status'] == 'fail' and 'Fix pumps' in by_name(report)['Pump mode']['fix']
    assert 'problem' in report['headline']


def test_recent_errors_are_captured(monkeypatch):
    import logging
    diagnostics.capture_logs()
    diagnostics._recent.clear()
    try:
        raise RuntimeError('GPIO busy')
    except RuntimeError:
        logging.getLogger('tipsy.engine').exception('Job failed')
    recent = by_name(diagnostics.run())['Recent errors']
    assert recent['status'] == 'warn' and 'Job failed (RuntimeError: GPIO busy)' in recent['detail']
    diagnostics._recent.clear()


def test_signal_test_reads_each_pin_back(monkeypatch):
    levels = {}
    gpio = types.SimpleNamespace(HIGH=1, LOW=0, output=lambda pin, level: levels.__setitem__(pin, level))
    monkeypatch.setattr(hardware, 'GPIO', gpio)
    monkeypatch.setattr(hardware, 'SIMULATED', False)
    monkeypatch.setattr(hardware, '_ready', True)
    monkeypatch.setattr(diagnostics.shutil, 'which', lambda name: '/usr/bin/pinctrl')
    stuck = {9}       # pump 3's pin never goes high, as if SPI held it
    monkeypatch.setattr(diagnostics, '_pinctrl', lambda pins: {
        p: {'level': 'hi' if levels.get(p) and p not in stuck else 'lo', 'func': 'SPI0_MISO' if p in stuck else 'output'} for p in pins})
    store.update_settings({'invert_direction': False})
    report = diagnostics.signal_test(pulse=0)
    checks = report['checks']
    assert checks[0]['status'] == 'ok' and 'GPIO17 went high' in checks[0]['detail']
    assert checks[2]['status'] == 'fail' and 'GPIO9 lo (SPI0_MISO)' in checks[2]['detail']
    assert report['fails'] == 1 and all(level == 0 for level in levels.values())      # everything left off


def test_signal_test_refuses_in_simulation():
    assert diagnostics.signal_test()['fails'] == 1
