"""OpenAI: invent recipes for what is on the pumps, and draw the drinks.

Model names change often (the original project's image model was retired),
so nothing is hard-coded: a model can be set in Settings, and when it is left
blank Tipsy asks the API which models the key can use and picks one.
"""
from __future__ import annotations

import json
import logging
import re

from . import store

logger = logging.getLogger('tipsy.ai')


class AIError(Exception):
    pass


def _client():
    key = store.get_settings()['openai_api_key']
    if not key:
        raise AIError('Add your OpenAI API key in Settings first.')
    try:
        from openai import OpenAI
    except ImportError as exc:
        raise AIError('The openai package is not installed.') from exc
    return OpenAI(api_key=key, timeout=120)


def _version(model_id: str) -> tuple:
    return tuple(float(n) for n in re.findall(r'\d+(?:\.\d+)?', model_id)[:2])


def pick_models(model_ids: list[str]) -> dict:
    """Choose a small, current chat model and a fast image model from a model list."""
    dated = re.compile(r'\d{4}-\d{2}-\d{2}')
    ids = [m for m in model_ids if not dated.search(m)]

    images = [m for m in ids if m.startswith('gpt-image')]
    fast = [m for m in images if 'flare' in m or 'mini' in m] or images
    image = max(fast, key=_version, default='')

    skip = ('image', 'audio', 'realtime', 'transcribe', 'tts', 'search', 'embedding', 'codex', 'instruct')
    chats = [m for m in ids if m.startswith('gpt-') and not any(s in m for s in skip)]
    small = [m for m in chats if 'mini' in m or 'nano' in m] or chats
    chat = max(small, key=_version, default='')
    return {'chat_model': chat, 'image_model': image}


def resolve_models(client=None) -> dict:
    settings = store.get_settings()
    chosen = {'chat_model': settings['chat_model'], 'image_model': settings['image_model']}
    if chosen['chat_model'] and chosen['image_model']:
        return chosen
    client = client or _client()
    try:
        auto = pick_models([m.id for m in client.models.list()])
    except Exception as exc:
        raise AIError(f'Could not reach OpenAI: {exc}') from exc
    for key, value in auto.items():
        chosen[key] = chosen[key] or value
    return chosen


def check_key() -> dict:
    """Confirm the saved key works and report which models Tipsy will use."""
    return resolve_models()


INSTRUCTION_GUIDE = (
    'The machine pours only the listed ingredients. Each drink also needs two short instructions '
    'for the guest, each 1 to 3 short lines separated by \\n, plain words, no numbering: '
    '"prep" is what to do before pouring (which glass, ice, salt or sugar rim), and '
    '"finish" is what to do after pouring (anything added by hand such as a soda topper, '
    'dashes of bitters or a float, stirring, and the garnish). '
    '"glass" is one of: ' + ', '.join(store.GLASSES) + '.'
)


def _ask_json(prompt: str) -> dict:
    client = _client()
    model = resolve_models(client)['chat_model']
    if not model:
        raise AIError('No chat model is available for this API key. Set one in Settings.')
    try:
        completion = client.chat.completions.create(
            model=model,
            messages=[
                {'role': 'system', 'content': 'You are a cocktail mixologist. You always answer with valid JSON.'},
                {'role': 'user', 'content': prompt},
            ],
            response_format={'type': 'json_object'},
        )
        return json.loads(completion.choices[0].message.content)
    except Exception as exc:
        logger.exception('OpenAI request failed')
        raise AIError(str(exc)) from exc


def suggest_instructions(drink: dict) -> dict:
    """Write the before and after instructions for one drink. Nothing is saved."""
    parts = ', '.join(f'{i["oz"]} oz {i["name"]}' for i in drink['ingredients'])
    prompt = (
        f'A cocktail machine pours this drink, a {drink["name"]}: {parts}.\n'
        f'{INSTRUCTION_GUIDE}\n'
        'Reply with JSON only, in this shape: {"prep":"...","finish":"...","glass":"..."}'
    )
    try:
        data = _ask_json(prompt)
    except AIError as exc:
        raise AIError(f'OpenAI could not write instructions: {exc}') from exc
    out = {'prep': store.clean_instructions(data.get('prep')), 'finish': store.clean_instructions(data.get('finish')),
           'glass': store.clean_glass(data.get('glass'))}
    if not (out['prep'] or out['finish']):
        raise AIError('OpenAI did not return any instructions. Try again.')
    return out


def generate_recipes(request: str = '', count: int = 6) -> list[dict]:
    pumps = [p['ingredient'] for p in store.get_pumps() if p['ingredient']]
    if not pumps:
        raise AIError('Tell Tipsy what is on the pumps first.')
    existing = [d['name'] for d in store.get_drinks()]
    count = min(12, max(1, int(count)))
    prompt = (
        f'These ingredients are loaded on a cocktail machine: {json.dumps(sorted(set(pumps)))}.\n'
        f'Create {count} different cocktails that use ONLY those ingredients, spelled exactly as given. '
        'Each needs a real-world style name, a short playful name, and amounts in US fluid ounces '
        '(a single serving is 3 to 7 oz in total).\n'
        f'{INSTRUCTION_GUIDE}\n'
        f'Do not repeat any of these existing drinks: {json.dumps(existing)}.\n'
    )
    if request.strip():
        prompt += f'Special request from the guest: {request.strip()}\n'
    prompt += (
        'Reply with JSON only, in this shape: '
        '{"cocktails":[{"name":"Margarita","fun_name":"Citrus Snap",'
        '"ingredients":[{"name":"Tequila","oz":2},{"name":"Lime Juice","oz":1}],'
        '"prep":"Salt the rim of a rocks glass.\\nFill it with ice.",'
        '"finish":"Stir well.\\nGarnish with a lime wheel.","glass":"rocks"}]}'
    )
    try:
        data = _ask_json(prompt)
    except AIError as exc:
        raise AIError(f'OpenAI could not write recipes: {exc}') from exc

    allowed = {p.lower(): p for p in pumps}
    recipes = []
    for raw in data.get('cocktails', []):
        ingredients = []
        for item in store.clean_ingredients(raw.get('ingredients')):
            # Keep only what the machine can pour, using the pump's own spelling.
            if item['name'].lower() in allowed:
                ingredients.append({'name': allowed[item['name'].lower()], 'oz': min(6.0, item['oz'])})
        name = str(raw.get('name') or raw.get('normal_name') or '').strip()
        if name and ingredients:
            recipes.append({'name': name, 'fun_name': str(raw.get('fun_name', '')).strip() or name,
                            'ingredients': ingredients,
                            'prep': store.clean_instructions(raw.get('prep')),
                            'finish': store.clean_instructions(raw.get('finish')),
                            'glass': store.clean_glass(raw.get('glass'))})
    if not recipes:
        raise AIError('OpenAI did not return any usable recipes. Try again.')
    return recipes


def generate_image(drink: dict) -> str:
    """Return base64 PNG artwork for a drink, on a transparent background."""
    parts = ', '.join(i['name'] for i in drink['ingredients'])
    prompt = (
        f'A single {drink["name"]} cocktail in the right glass for that drink, made with {parts}. '
        'Realistic studio illustration, soft rim lighting, rich colour, the whole glass visible and centred. '
        'Transparent background. No text, no label, no table, no shadow, no reflection, no hands.'
    )
    client = _client()
    model = resolve_models(client)['image_model']
    if not model:
        raise AIError('No image model is available for this API key. Set one in Settings.')
    try:
        result = client.images.generate(
            model=model, prompt=prompt, size='1024x1024',
            background='transparent', output_format='png', n=1,
        )
        return result.data[0].b64_json
    except Exception as exc:
        logger.exception('Image generation failed')
        raise AIError(f'OpenAI could not draw {drink["name"]}: {exc}') from exc
