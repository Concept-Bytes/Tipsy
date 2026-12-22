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


def test_drinks_carry_before_and_after_instructions(client):
    fizz = next(d for d in client.get('/api/drinks').json() if d['id'] == 'gin_fizz')
    assert 'ice' in fizz['prep'] and 'club soda' in fizz['finish']

    edited = client.put('/api/drinks/gin_fizz', json={
        'prep': '  Use a rocks glass.\n\n  Add ice. ', 'finish': ['Top with club soda.', '', 'Lemon wedge.']}).json()
    assert edited['prep'] == 'Use a rocks glass.\nAdd ice.'
    assert edited['finish'] == 'Top with club soda.\nLemon wedge.'

    cleared = client.put('/api/drinks/gin_fizz', json={'prep': ''}).json()
    assert cleared['prep'] == '' and cleared['finish'] == 'Top with club soda.\nLemon wedge.'

    new = client.post('/api/drinks', json={'name': 'Plain', 'ingredients': [{'name': 'Gin', 'oz': 2}]}).json()
    assert new['prep'] == '' and new['finish'] == ''
    long = client.put(f'/api/drinks/{new["id"]}', json={'finish': 'x' * 900}).json()
    assert len(long['finish']) == store.INSTRUCTION_LIMIT


def test_drinks_saved_before_instructions_existed_get_starter_ones(client):
    drinks = store.get_drinks()
    for d in drinks:
        d.pop('prep'); d.pop('finish')
    drinks.append({'id': 'house_special', 'name': 'House Special', 'fun_name': 'House Special',
                   'ingredients': [{'name': 'Gin', 'oz': 2}], 'favorite': False})
    store._write(store.DATA_DIR / 'drinks.json', drinks)
    by_id = {d['id']: d for d in client.get('/api/drinks').json()}
    assert 'club soda' in by_id['gin_fizz']['finish']
    assert by_id['house_special']['prep'] == '' and by_id['house_special']['finish'] == ''


def test_suggested_instructions_are_returned_not_saved(client, monkeypatch):
    monkeypatch.setattr(ai, '_ask_json', lambda prompt: {'prep': 'Rocks glass\nIce', 'finish': ['Two dashes of bitters', 'Orange peel']})
    out = client.post('/api/drinks/whiskey_sour/instructions').json()
    assert out == {'prep': 'Rocks glass\nIce', 'finish': 'Two dashes of bitters\nOrange peel', 'glass': ''}
    assert store.get_drink('whiskey_sour')['finish'] != out['finish']

    monkeypatch.setattr(ai, '_ask_json', lambda prompt: (_ for _ in ()).throw(ai.AIError('quota')))
    response = client.post('/api/drinks/whiskey_sour/instructions')
    assert response.status_code == 400 and 'quota' in response.json()['detail']


def test_ai_menu_recipes_keep_their_instructions(client, monkeypatch):
    monkeypatch.setattr(ai, '_ask_json', lambda prompt: {'cocktails': [
        {'name': 'Gin Rickey', 'ingredients': [{'name': 'Gin', 'oz': 2}, {'name': 'Lime Juice', 'oz': 0.75}],
         'prep': 'Highball glass with ice', 'finish': 'Top with club soda\nLime wedge'}]})
    recipes = ai.generate_recipes()
    assert recipes[0]['prep'] == 'Highball glass with ice' and recipes[0]['finish'] == 'Top with club soda\nLime wedge'


def test_drinks_get_a_glass_spirits_and_garnish(client):
    by_id = {d['id']: d for d in client.get('/api/drinks').json()}
    fizz = by_id['gin_fizz']
    assert fizz['glass'] == '' and fizz['glass_shape'] == 'highball'   # from "Fill a highball glass"
    assert fizz['spirits'] == ['Gin'] and fizz['garnish'] == 'lemon'
    assert by_id['whiskey_sour']['glass_shape'] == 'rocks' and by_id['whiskey_sour']['spirits'] == ['Whisky']

    chosen = client.put('/api/drinks/gin_fizz', json={'glass': 'Copper Mug'}).json()
    assert chosen['glass'] == 'copper_mug'
    assert next(d for d in client.get('/api/drinks').json() if d['id'] == 'gin_fizz')['glass_shape'] == 'copper_mug'
    assert client.put('/api/drinks/gin_fizz', json={'glass': 'bucket'}).json()['glass'] == ''


def test_glass_guesses_from_names_and_steps():
    assert store.guess_glass({'name': 'Moscow Mule', 'ingredients': []}) == 'copper_mug'
    assert store.guess_glass({'name': 'Irish Coffee', 'ingredients': []}) == 'irish_mug'
    assert store.guess_glass({'name': 'Mint Julep', 'ingredients': []}) == 'julep_cup'
    assert store.guess_glass({'name': 'House', 'prep': 'Chill a coupe.', 'ingredients': []}) == 'coupe'
    big = {'name': 'House', 'ingredients': [{'name': 'Gin', 'oz': 2}, {'name': 'Sprite', 'oz': 4}]}
    assert store.guess_glass(big) == 'highball'
    assert store.spirits_of({'ingredients': [{'name': 'Ginger Beer', 'oz': 4}, {'name': 'Bourbon', 'oz': 2}, {'name': 'Dark Rum', 'oz': 1}]}) == ['Whisky', 'Rum']
    assert store.guess_garnish({'finish': 'Add a sprig of mint and two cherries.'}) == 'cherry'


def test_screensaver_setting(client):
    assert client.get('/api/settings').json()['screensaver_minutes'] == 5
    assert client.put('/api/settings', json={'screensaver_minutes': 999}).json()['screensaver_minutes'] == 120
    assert client.put('/api/settings', json={'screensaver_minutes': 0}).json()['screensaver_minutes'] == 0


def test_new_menus_draw_no_ai_pictures(client, monkeypatch):
    from tipsy import server
    monkeypatch.setattr(ai, 'generate_recipes', lambda request, count: [
        {'name': 'Gin Rickey', 'fun_name': 'Gin Rickey', 'ingredients': [{'name': 'Gin', 'oz': 2}], 'glass': 'highball'}])
    monkeypatch.setattr(ai, 'generate_image', lambda drink: (_ for _ in ()).throw(AssertionError('no pictures')))
    server._write_menu('', 1, False)
    rickey = next(d for d in client.get('/api/drinks').json() if d['name'] == 'Gin Rickey')
    assert rickey['glass_shape'] == 'highball'


def test_spirit_buttons_use_the_pump_spelling(client):
    client.put('/api/pumps/3', json={'ingredient': 'Whiskey'})
    by_id = {d['id']: d for d in client.get('/api/drinks').json()}
    assert by_id['whiskey_sour']['spirits'] == ['Whiskey']
    labels = store.spirit_labels([{'ingredient': 'Bourbon'}, {'ingredient': 'Rye'}, {'ingredient': 'gin'}])
    assert labels == {'Gin': 'Gin'}   # two whiskies keep the family name; typed case is tidied
    assert store.spirits_of({'ingredients': [{'name': 'Bourbon', 'oz': 2}]}, labels) == ['Whisky']


def test_sleep_setting(client):
    assert client.get('/api/settings').json()['sleep_minutes'] == 60
    assert client.put('/api/settings', json={'sleep_minutes': 5000}).json()['sleep_minutes'] == 1440
    assert client.put('/api/settings', json={'sleep_minutes': 0}).json()['sleep_minutes'] == 0
