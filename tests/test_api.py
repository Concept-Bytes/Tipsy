import pytest
from fastapi.testclient import TestClient

from tipsy import ai, store, wifi


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(store, 'DATA_DIR', tmp_path)
    monkeypatch.setattr(store, 'IMAGE_DIR', tmp_path / 'images')
    monkeypatch.setattr(store, 'CACHE_DIR', tmp_path / 'cache')
    monkeypatch.setattr('tipsy.images.IMAGE_DIR', tmp_path / 'images')
    monkeypatch.setattr('tipsy.images.CACHE_DIR', tmp_path / 'cache')
    monkeypatch.setenv('TIPSY_HOTSPOT_DELAY', '3600')
    monkeypatch.setattr(wifi, 'SIMULATED', True)
    from tipsy.server import app
    with TestClient(app) as c:
        store.update_settings({'seconds_per_oz': 0.5})
        yield c


def test_every_seed_drink_is_listed_with_artwork_or_a_placeholder(client):
    drinks = client.get('/api/drinks').json()
    assert len(drinks) == 9 and all(d['ready'] for d in drinks)
    with_art = [d for d in drinks if d['has_image']]
    assert {d['id'] for d in with_art} == {'whiskey_sour', 'gin_and_tonic', 'tequila_sunrise'}
    assert client.get(with_art[0]['thumb']).headers['content-type'] == 'image/webp'
    plain = next(d for d in drinks if not d['has_image'])
    assert client.get(plain['thumb']).headers['content-type'].startswith('image/svg')


def test_api_key_is_never_sent_back(client):
    client.put('/api/settings', json={'openai_api_key': 'sk-test-abcdef123456'})
    body = client.get('/api/state').text
    assert 'sk-test' not in body
    assert client.get('/api/settings').json()['api_key_hint'] == '…3456'


def test_removing_an_ingredient_marks_drinks_not_ready(client):
    client.put('/api/pumps/10', json={'ingredient': ''})
    sour = next(d for d in client.get('/api/drinks').json() if d['id'] == 'whiskey_sour')
    assert sour['ready'] is False and sour['missing'] == ['Lime Juice']
    assert client.post('/api/pour', json={'drink_id': 'whiskey_sour'}).status_code == 400


def test_pour_then_stop(client):
    store.update_settings({'seconds_per_oz': 5})
    job = client.post('/api/pour', json={'drink_id': 'vodka_sprite', 'size': 'double'}).json()
    assert job['status'] == 'running' and job['size'] == 'double'
    assert client.post('/api/pour', json={'drink_id': 'vodka_sprite'}).status_code == 409
    assert client.post('/api/stop').json()['job']['status'] == 'stopped'


def test_calibration_sets_the_pump_rate(client):
    pump = client.post('/api/pumps/3/calibrate', json={'seconds': 10, 'measured_oz': 2}).json()
    assert pump['seconds_per_oz'] == 5.0
    assert client.post('/api/pumps/3/calibrate', json={'seconds': 10, 'measured_oz': 0}).status_code == 400


def test_create_edit_delete_drink(client):
    made = client.post('/api/drinks', json={'name': 'Gin Rickey', 'ingredients': [
        {'name': 'Gin', 'oz': 2}, {'name': 'Lime Juice', 'oz': 0.5}]}).json()
    assert made['id'] == 'gin_rickey' and made['ready']
    assert client.post('/api/drinks', json={'name': '', 'ingredients': []}).status_code == 400
    edited = client.put('/api/drinks/gin_rickey', json={'favorite': True}).json()
    assert edited['favorite'] and client.get('/api/drinks').json()[0]['id'] == 'gin_rickey'
    client.delete('/api/drinks/gin_rickey')
    assert all(d['id'] != 'gin_rickey' for d in client.get('/api/drinks').json())


def test_wifi_simulation_and_qr(client):
    assert any(n['ssid'] == 'Guest' for n in client.get('/api/wifi/scan').json())
    assert client.post('/api/wifi/connect', json={'ssid': 'Guest', 'password': 'short'}).status_code == 400
    assert client.post('/api/wifi/connect', json={'ssid': 'Guest'}).json()['ssid'] == 'Guest'
    assert client.get('/api/qr.svg?kind=wifi').text.startswith('<?xml')


def test_model_picker_prefers_small_current_models():
    picked = ai.pick_models(['gpt-4o-mini', 'gpt-6-astra', 'gpt-6-mini', 'gpt-6-mini-2026-08-01',
                             'gpt-image-2.5-sunburst', 'gpt-image-2.6-flare', 'gpt-image-2.5-flare',
                             'gpt-6-realtime-mini', 'text-embedding-3-small'])
    assert picked == {'chat_model': 'gpt-6-mini', 'image_model': 'gpt-image-2.6-flare'}


def test_nmcli_line_parser_handles_escaped_colons():
    assert wifi._split(r'*:My\:Net:72:WPA2') == ['*', 'My:Net', '72', 'WPA2']
