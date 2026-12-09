import time

import pytest

from tipsy import hardware, store
from tipsy.engine import Busy, CannotPour, Engine


@pytest.fixture(autouse=True)
def data(tmp_path, monkeypatch):
    monkeypatch.setattr(store, 'DATA_DIR', tmp_path)
    monkeypatch.setattr(store, 'IMAGE_DIR', tmp_path / 'images')
    monkeypatch.setattr(store, 'CACHE_DIR', tmp_path / 'cache')
    store.bootstrap()
    store.update_settings({'seconds_per_oz': 0.5, 'max_pumps_at_once': 4, 'retraction_seconds': 0})
    yield


def drink(**ingredients):
    return {'id': 't', 'name': 'Test', 'fun_name': 'Test',
            'ingredients': [{'name': k.replace('_', ' '), 'oz': v} for k, v in ingredients.items()]}


def test_seed_import_keeps_every_drink_and_parses_ounces():
    drinks = store.get_drinks()
    assert len(drinks) == 9
    sour = next(d for d in drinks if d['id'] == 'whiskey_sour')
    assert {'name': 'Simple Syrup', 'oz': 0.5} in sour['ingredients']


def test_plan_sorts_by_amount_not_by_text():
    store.update_pump(11, {'ingredient': 'Cola'})
    steps = Engine().plan_pour(drink(vodka=2, Cola=10))
    assert [s['label'] for s in steps] == ['Cola', 'vodka']       # "10" used to sort before "2"


def test_ingredient_match_ignores_case_and_double_is_twice():
    steps = Engine().plan_pour(drink(VODKA=1.5), 'double')
    assert steps[0]['pump'] == 1 and steps[0]['oz'] == 3.0 and steps[0]['seconds'] == 1.5


def test_same_ingredient_on_two_pumps_splits_the_pour():
    store.update_pump(11, {'ingredient': 'Sprite'})
    steps = Engine().plan_pour(drink(Sprite=4))
    assert sorted(s['pump'] for s in steps) == [2, 11]
    assert all(s['oz'] == 2.0 and s['seconds'] == 1.0 for s in steps)


def test_calibrated_pump_uses_its_own_rate():
    store.update_pump(1, {'seconds_per_oz': 2})
    assert Engine().plan_pour(drink(vodka=1))[0]['seconds'] == 2.0


def test_missing_ingredient_refuses_to_pour():
    with pytest.raises(CannotPour, match='Absinthe'):
        Engine().plan_pour(drink(vodka=1, Absinthe=1))


def test_pour_runs_and_leaves_every_pump_off():
    e = Engine()
    e.pour(drink(vodka=0.4, Sprite=0.6))
    with pytest.raises(Busy):
        e.pour(drink(vodka=1))
    e.wait(5)
    job = e.snapshot()
    assert job['status'] == 'done' and job['progress'] == 1.0
    assert all(s['state'] == 'done' for s in job['steps'])
    assert set(hardware.states()) == {'off'}


def test_stop_halts_quickly_and_skips_what_has_not_started():
    store.update_settings({'max_pumps_at_once': 1, 'seconds_per_oz': 5})
    e = Engine()
    e.pour(drink(vodka=2, Sprite=2))
    time.sleep(0.2)
    began = time.time()
    e.stop()
    assert time.time() - began < 1
    job = e.snapshot()
    assert job['status'] == 'stopped'
    assert sorted(s['state'] for s in job['steps']) == ['skipped', 'stopped']
    assert set(hardware.states()) == {'off'}


def test_direction_combines_global_and_per_pump_settings():
    store.update_settings({'invert_direction': True})
    store.update_pump(1, {'reverse': True})
    steps = Engine().plan_pour(drink(vodka=1, Sprite=1))
    e = Engine()
    plan = {p['pump']: p for p in e.plan_pour(drink(vodka=1, Sprite=1))}
    # plan_pour hides 'invert' from snapshots but keeps it on the raw steps
    assert plan[1]['invert'] is False and plan[2]['invert'] is True


def test_clean_runs_pumps_in_reverse_one_at_a_time():
    e = Engine()
    job = e.run_pumps('clean', [1, 2], 0.5)
    assert job['estimate'] == 1.0 and all(s['direction'] == 'reverse' for s in job['steps'])
    e.wait(5)
    assert e.snapshot()['status'] == 'done'
