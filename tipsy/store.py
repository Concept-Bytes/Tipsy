"""Persistent state for Tipsy: settings, pumps and drinks.

Everything lives in JSON files under DATA_DIR and is written atomically, so a
power cut mid-save cannot corrupt the machine's configuration.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.getenv('TIPSY_DATA_DIR', ROOT / 'data'))
SEED_DIR = ROOT / 'seed'
IMAGE_DIR = DATA_DIR / 'images'
CACHE_DIR = DATA_DIR / 'cache'

PUMP_COUNT = 12

# BCM pin pairs (IA, IB) for each L9110S channel on the Tipsy board.
PUMP_PINS = [
    (17, 4), (22, 27), (9, 10), (5, 11), (13, 6), (26, 19),
    (20, 21), (16, 12), (7, 8), (25, 24), (23, 18), (15, 14),
]

DEFAULT_SETTINGS = {
    'name': 'Tipsy',
    'setup_complete': False,
    'openai_api_key': '',
    'chat_model': '',           # empty = pick automatically
    'image_model': '',          # empty = pick automatically
    'seconds_per_oz': 8.0,      # default for pumps that are not calibrated
    'max_pumps_at_once': 4,
    'retraction_seconds': 0.0,
    'invert_direction': True,   # matches the original Tipsy default
    'hotspot_fallback': True,
    'screensaver_minutes': 5,   # idle minutes before the bouncing logo; 0 is off
    'sleep_minutes': 60,        # idle minutes before the screen goes black; 0 is never
    'screen_zoom': 100,         # % size of the round screen layout, to meet the edge of the glass
    'screen_x': 0,              # nudge the layout right (+) or left (-), in layout pixels
    'screen_y': 0,              # nudge the layout down (+) or up (-), in layout pixels
}

_lock = threading.RLock()


def slugify(name: str) -> str:
    slug = re.sub(r'[^a-z0-9]+', '_', name.strip().lower()).strip('_')
    return slug or 'drink'


def _read(path: Path, default):
    try:
        with open(path, 'r', encoding='utf-8') as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return default


def _write(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + '.tmp')
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, indent=2)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def parse_oz(value) -> float:
    """'1.5 oz' / '2' / 1.5 -> 1.5. Unparseable values become 0."""
    if isinstance(value, (int, float)):
        return float(value)
    match = re.search(r'\d+(?:\.\d+)?', str(value))
    return float(match.group()) if match else 0.0


# ---------------------------------------------------------------- bootstrap

def _env_bool(name: str):
    raw = os.getenv(name)
    if raw is None:
        return None
    return raw.strip().lower() in ('1', 'true', 'yes', 'on')


def _legacy_env() -> dict:
    """Carry settings over from the original project's .env file."""
    env_file = ROOT / '.env'
    if env_file.exists():
        for line in env_file.read_text().splitlines():
            if '=' in line and not line.lstrip().startswith('#'):
                key, _, value = line.partition('=')
                os.environ.setdefault(key.strip(), value.strip().strip('\'"'))
    out = {}
    if os.getenv('OPENAI_API_KEY'):
        out['openai_api_key'] = os.environ['OPENAI_API_KEY']
    for env, key in (('OZ_COEFFICIENT', 'seconds_per_oz'), ('RETRACTION_TIME', 'retraction_seconds')):
        try:
            out[key] = float(os.environ[env])
        except (KeyError, ValueError):
            pass
    try:
        out['max_pumps_at_once'] = int(os.environ['PUMP_CONCURRENCY'])
    except (KeyError, ValueError):
        pass
    invert = _env_bool('INVERT_PUMP_PINS')
    if invert is not None:
        out['invert_direction'] = invert
    return out


INSTRUCTION_LIMIT = 400   # characters; keeps each instruction screen readable on the round display


def clean_instructions(value) -> str:
    """Tidy the text shown before or after a pour: one step per line, no blank lines."""
    if isinstance(value, (list, tuple)):
        value = '\n'.join(str(v) for v in value)
    lines = [line.strip() for line in str(value or '').splitlines()]
    return '\n'.join(line for line in lines if line)[:INSTRUCTION_LIMIT]


# The glasses Tipsy can draw. '' on a drink means "work it out" (guess_glass).
GLASSES = {
    'rocks': 'Rocks glass',
    'highball': 'Highball glass',
    'coupe': 'Coupe',
    'martini': 'Martini glass',
    'flute': 'Flute',
    'copper_mug': 'Copper mug',
    'irish_mug': 'Irish coffee mug',
    'julep_cup': 'Julep cup',
}

_GLASS_WORDS = [   # checked in order against the drink's name, then its before-pouring steps
    ('copper_mug', ('copper mug', 'mule')),
    ('irish_mug', ('irish coffee', 'coffee mug', 'irish mug', 'toddy')),
    ('julep_cup', ('julep',)),
    ('flute', ('flute', 'champagne', 'mimosa', 'french 75', 'bellini')),
    ('martini', ('martini glass', 'cocktail glass', 'martini', 'cosmo', 'kamikaze', 'lemon drop')),
    ('coupe', ('coupe', 'daiquiri', 'gimlet', 'sidecar', 'margarita glass')),
    ('highball', ('highball', 'collins', 'tall glass', 'pint')),
    ('rocks', ('rocks', 'old fashioned glass', 'lowball', 'tumbler', 'old fashioned')),
]

SPIRITS = {   # family shown on the touchscreen -> words that mean it
    'Vodka': ('vodka',),
    'Gin': ('gin',),
    'Rum': ('rum', 'cachaca', 'cachaça'),
    'Tequila': ('tequila',),
    'Mezcal': ('mezcal',),
    'Whisky': ('whisky', 'whiskey', 'bourbon', 'scotch', 'rye'),
    'Brandy': ('brandy', 'cognac', 'pisco'),
}

_GARNISHES = ('cherry', 'mint', 'lime', 'lemon', 'orange')


def _words(text: str) -> set:
    return set(re.findall(r'[a-zç]+', text.lower()))


def clean_glass(value) -> str:
    value = str(value or '').strip().lower().replace(' ', '_').replace('-', '_')
    return value if value in GLASSES else ''


def guess_glass(drink: dict) -> str:
    """The glass a drink is served in: the one chosen for it, or a guess from its name and steps."""
    chosen = clean_glass(drink.get('glass'))
    if chosen:
        return chosen
    for source in (drink.get('name', ''), drink.get('prep', ''), drink.get('finish', '')):
        text = source.lower()
        for glass, words in _GLASS_WORDS:
            if any(w in text for w in words):
                return glass
    total = sum(i['oz'] for i in drink.get('ingredients', []))
    return 'highball' if total > 4.5 else 'rocks'


def _families(name: str) -> list[str]:
    words = _words(name)
    return [family for family, names in SPIRITS.items() if words & set(names)]


def spirit_labels(pumps: list[dict]) -> dict:
    """Name each spirit button the way it was typed on the pumps: a pump holding
    "Whiskey" makes the button say Whiskey, not Whisky. Two different names in one
    family (Bourbon and Rye, say) keep the family name."""
    seen: dict[str, set] = {}
    for pump in pumps or []:
        name = (pump.get('ingredient') or '').strip()
        for family in _families(name):
            seen.setdefault(family, set()).add(name)
    labels = {}
    for family, names in seen.items():
        if len({n.lower() for n in names}) == 1:
            name = sorted(names)[0]
            labels[family] = name[:1].upper() + name[1:]
    return labels


def spirits_of(drink: dict, labels: dict | None = None) -> list[str]:
    """Base spirits in a drink, in recipe order, named as on the pumps ('Gin', 'Whiskey', ...)."""
    found = []
    for ingredient in drink.get('ingredients', []):
        for family in _families(ingredient['name']):
            label = (labels or {}).get(family, family)
            if label not in found:
                found.append(label)
    return found


def guess_garnish(drink: dict) -> str:
    """The garnish drawn on the glass, from the after-pouring steps."""
    words = _words(drink.get('finish', ''))
    for garnish in _GARNISHES:
        if words & {garnish, garnish + 's', garnish[:-1] + 'ies', garnish + 'es'}:
            return garnish
    return ''


def _convert_drink(raw: dict) -> dict:
    name = (raw.get('normal_name') or raw.get('name') or 'Drink').strip()
    ingredients = [
        {'name': str(k).strip(), 'oz': round(parse_oz(v), 2)}
        for k, v in (raw.get('ingredients') or {}).items()
    ]
    return {
        'id': slugify(name),
        'name': name,
        'fun_name': (raw.get('fun_name') or name).strip(),
        'ingredients': [i for i in ingredients if i['oz'] > 0],
        'favorite': bool(raw.get('favorite', False)),
        'prep': clean_instructions(raw.get('prep')),
        'finish': clean_instructions(raw.get('finish')),
        'glass': clean_glass(raw.get('glass')),
    }


def bootstrap() -> None:
    """Create the data folder on first run, importing an existing setup if there is one."""
    with _lock:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        IMAGE_DIR.mkdir(exist_ok=True)
        CACHE_DIR.mkdir(exist_ok=True)

        if not (DATA_DIR / 'settings.json').exists():
            settings = {**DEFAULT_SETTINGS, **_legacy_env()}
            _write(DATA_DIR / 'settings.json', settings)

        if not (DATA_DIR / 'pumps.json').exists():
            # A pump_config.json left in the project root (old install) wins over the seed.
            legacy = _read(ROOT / 'pump_config.json', None) or _read(SEED_DIR / 'pump_config.json', {})
            pumps = []
            for n in range(1, PUMP_COUNT + 1):
                pumps.append({
                    'id': n,
                    'ingredient': str(legacy.get(f'Pump {n}', '')).strip(),
                    'seconds_per_oz': None,
                    'reverse': False,
                })
            _write(DATA_DIR / 'pumps.json', pumps)

        if not (DATA_DIR / 'drinks.json').exists():
            legacy = _read(ROOT / 'cocktails.json', None) or _read(SEED_DIR / 'cocktails.json', {})
            drinks, seen = [], set()
            for raw in legacy.get('cocktails', []):
                drink = _convert_drink(raw)
                if drink['id'] in seen or not drink['ingredients']:
                    continue
                seen.add(drink['id'])
                drinks.append(drink)
            _write(DATA_DIR / 'drinks.json', drinks)
            for folder in (ROOT / 'drink_logos', SEED_DIR / 'images'):
                if folder.is_dir():
                    for src in folder.glob('*.png'):
                        dest = IMAGE_DIR / f'{slugify(src.stem)}.png'
                        if not dest.exists():
                            shutil.copyfile(src, dest)


# ----------------------------------------------------------------- settings

def get_settings() -> dict:
    with _lock:
        return {**DEFAULT_SETTINGS, **_read(DATA_DIR / 'settings.json', {})}


def update_settings(changes: dict) -> dict:
    with _lock:
        settings = get_settings()
        for key, value in changes.items():
            if key not in DEFAULT_SETTINGS:
                continue
            default = DEFAULT_SETTINGS[key]
            if isinstance(default, bool):
                value = bool(value)
            elif isinstance(default, float):
                value = float(value)
            elif isinstance(default, int):
                value = int(value)
            else:
                value = str(value).strip()
            settings[key] = value
        settings['seconds_per_oz'] = min(60.0, max(0.5, settings['seconds_per_oz']))
        settings['screensaver_minutes'] = min(120, max(0, settings['screensaver_minutes']))
        settings['sleep_minutes'] = min(1440, max(0, settings['sleep_minutes']))
        settings['screen_zoom'] = min(150, max(70, settings['screen_zoom']))
        settings['screen_x'] = min(120, max(-120, settings['screen_x']))
        settings['screen_y'] = min(120, max(-120, settings['screen_y']))
        settings['max_pumps_at_once'] = min(PUMP_COUNT, max(1, settings['max_pumps_at_once']))
        settings['retraction_seconds'] = min(5.0, max(0.0, settings['retraction_seconds']))
        _write(DATA_DIR / 'settings.json', settings)
        return settings


def public_settings() -> dict:
    """Settings safe to send to a browser: the API key is reduced to a hint."""
    settings = get_settings()
    key = settings.pop('openai_api_key', '')
    settings['has_api_key'] = bool(key)
    settings['api_key_hint'] = f'…{key[-4:]}' if len(key) >= 8 else ''
    return settings


# -------------------------------------------------------------------- pumps

def get_pumps() -> list[dict]:
    with _lock:
        pumps = _read(DATA_DIR / 'pumps.json', [])
        by_id = {p.get('id'): p for p in pumps}
        out = []
        for n in range(1, PUMP_COUNT + 1):
            p = by_id.get(n, {})
            out.append({
                'id': n,
                'ingredient': str(p.get('ingredient', '')).strip(),
                'seconds_per_oz': p.get('seconds_per_oz'),
                'reverse': bool(p.get('reverse', False)),
            })
        return out


def update_pump(pump_id: int, changes: dict) -> dict:
    with _lock:
        pumps = get_pumps()
        pump = pumps[pump_id - 1]
        if 'ingredient' in changes:
            pump['ingredient'] = str(changes['ingredient']).strip()
        if 'reverse' in changes:
            pump['reverse'] = bool(changes['reverse'])
        if 'seconds_per_oz' in changes:
            value = changes['seconds_per_oz']
            pump['seconds_per_oz'] = None if value in (None, '', 0) else min(60.0, max(0.5, float(value)))
        _write(DATA_DIR / 'pumps.json', pumps)
        return pump


# ------------------------------------------------------------------- drinks

def _seed_instructions() -> dict:
    """Starter instructions from the seed menu, by drink id."""
    out = {}
    for raw in _read(SEED_DIR / 'cocktails.json', {}).get('cocktails', []):
        drink = _convert_drink(raw)
        out[drink['id']] = {'prep': drink['prep'], 'finish': drink['finish']}
    return out


def get_drinks() -> list[dict]:
    with _lock:
        drinks = _read(DATA_DIR / 'drinks.json', [])
        seed = None
        for drink in drinks:
            # Drinks saved before instructions existed: borrow the seed menu's
            # instructions for a drink of the same name, otherwise leave them blank.
            if 'prep' not in drink or 'finish' not in drink:
                seed = _seed_instructions() if seed is None else seed
                found = seed.get(drink.get('id'), {})
                drink.setdefault('prep', found.get('prep', ''))
                drink.setdefault('finish', found.get('finish', ''))
            drink.setdefault('glass', '')
        return drinks


def save_drinks(drinks: list[dict]) -> None:
    with _lock:
        drinks.sort(key=lambda d: (not d.get('favorite', False)))
        _write(DATA_DIR / 'drinks.json', drinks)


def get_drink(drink_id: str) -> dict | None:
    return next((d for d in get_drinks() if d['id'] == drink_id), None)


def clean_ingredients(raw) -> list[dict]:
    """Accept [{'name','oz'}] or {'Vodka': '1.5 oz'} and return a tidy list."""
    if isinstance(raw, dict):
        raw = [{'name': k, 'oz': v} for k, v in raw.items()]
    out = []
    for item in raw or []:
        name = str(item.get('name', '')).strip()
        oz = round(min(12.0, parse_oz(item.get('oz', 0))), 2)
        if name and oz > 0:
            out.append({'name': name, 'oz': oz})
    return out


def upsert_drink(data: dict, drink_id: str | None = None) -> dict:
    with _lock:
        drinks = get_drinks()
        name = str(data.get('name', '')).strip()
        ingredients = clean_ingredients(data.get('ingredients'))
        if drink_id:
            drink = next((d for d in drinks if d['id'] == drink_id), None)
            if drink is None:
                raise KeyError(drink_id)
            if name:
                drink['name'] = name
            if 'fun_name' in data:
                drink['fun_name'] = str(data['fun_name']).strip() or drink['name']
            if 'ingredients' in data:
                if not ingredients:
                    raise ValueError('A drink needs at least one ingredient.')
                drink['ingredients'] = ingredients
            if 'favorite' in data:
                drink['favorite'] = bool(data['favorite'])
            for key in ('prep', 'finish'):
                if key in data:
                    drink[key] = clean_instructions(data[key])
            if 'glass' in data:
                drink['glass'] = clean_glass(data['glass'])
        else:
            if not name:
                raise ValueError('Give the drink a name.')
            if not ingredients:
                raise ValueError('A drink needs at least one ingredient.')
            base = slugify(name)
            new_id, n = base, 2
            taken = {d['id'] for d in drinks}
            while new_id in taken:
                new_id, n = f'{base}_{n}', n + 1
            drink = {
                'id': new_id,
                'name': name,
                'fun_name': str(data.get('fun_name', '')).strip() or name,
                'ingredients': ingredients,
                'favorite': bool(data.get('favorite', False)),
                'prep': clean_instructions(data.get('prep')),
                'finish': clean_instructions(data.get('finish')),
                'glass': clean_glass(data.get('glass')),
            }
            drinks.append(drink)
        save_drinks(drinks)
        return drink


def delete_drink(drink_id: str) -> None:
    with _lock:
        drinks = [d for d in get_drinks() if d['id'] != drink_id]
        save_drinks(drinks)
        for path in list(IMAGE_DIR.glob(f'{drink_id}.*')) + list(CACHE_DIR.glob(f'{drink_id}_*')):
            path.unlink(missing_ok=True)


def ingredient_suggestions() -> list[str]:
    options = _read(SEED_DIR / 'drink_options.json', {}).get('drinks', [])
    extra = ['Sprite', 'Cola', 'Tonic Water', 'Orange Juice', 'Bitters', 'Sweet and Sour']
    return sorted({o for o in options + extra if o}, key=str.lower)
