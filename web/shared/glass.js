// Round glass badges: the drink's glass, filled with its recipe in coloured layers.
// Drawn in code from the recipe, so every drink gets one and it follows recipe edits.

export const GLASS_NAMES = {
  rocks: 'Rocks glass',
  highball: 'Highball glass',
  coupe: 'Coupe',
  martini: 'Martini glass',
  flute: 'Flute',
  copper_mug: 'Copper mug',
  irish_mug: 'Irish coffee mug',
  julep_cup: 'Julep cup',
};

// Shapes in a 100 x 100 box. inner is the inside of the glass, filled from bottom to top.
// A metal vessel (metal) hides its drink: only the top of it shows above the body.
const GLASSES = {
  rocks: {
    outline: 'M24 30 L28 82 Q28.5 86 33 86 L67 86 Q71.5 86 72 82 L76 30 M28.3 78 L71.7 78',
    inner: 'M25.7 31 L29.3 77 L70.7 77 L74.3 31 Z', top: 44, bottom: 77, rim: [74, 31],
    ice: 'M33 52 L45 50 L47 62 L35 64 Z M50 49 L62 47.5 L64 59.5 L52 61 Z M41 63 L53 62 L54 73 L42 74 Z',
  },
  highball: {
    outline: 'M31 10 L33.5 84 Q34 88 38 88 L62 88 Q66 88 66.5 84 L69 10 M33.4 80 L66.6 80',
    inner: 'M32.6 11 L33.3 79 L66.7 79 L67.4 11 Z', top: 22, bottom: 79, rim: [67, 12],
    ice: 'M37 32 L49 31 L50 43 L38 44 Z M51 40 L63 39 L64 51 L52 52 Z M38 50 L50 49 L51 61 L39 62 Z',
  },
  coupe: {
    outline: 'M16 28 Q18 56 50 57 Q82 56 84 28 M50 57 L50 84 M36 86 Q50 82 64 86',
    inner: 'M18 29 Q20 54.5 50 55.5 Q80 54.5 82 29 Z', top: 33, bottom: 55.5, rim: [82, 29],
  },
  martini: {
    outline: 'M14 20 L50 56 L86 20 M50 56 L50 84 M36 86 Q50 82 64 86',
    inner: 'M17.5 21.5 L50 53.5 L82.5 21.5 Z', top: 27, bottom: 53.5, rim: [82, 21],
  },
  flute: {
    outline: 'M38 8 Q36 48 50 58 Q64 48 62 8 M50 58 L50 84 M38 86 Q50 82 62 86',
    inner: 'M39.6 9 Q38 46 50 55.6 Q62 46 60.4 9 Z', top: 17, bottom: 55.6, rim: [61, 10],
  },
  irish_mug: {
    outline: 'M28 14 L31 62 Q31.5 70 39 70 L59 70 Q66.5 70 67 62 L70 14 M49 70 L49 80 M35 86 Q49 79 63 86 M69.2 24 Q82 24 82 37 Q82 51 67.6 53',
    inner: 'M29.6 15 L32.6 61.5 Q33 68.4 39 68.4 L59 68.4 Q65 68.4 65.4 61.5 L68.4 15 Z', top: 21, bottom: 68.4, rim: [68, 15],
  },
  copper_mug: {
    metal: ['#e0915c', '#b4592d', '#7a3518'],
    body: 'M27 24 L29 83 Q29.5 88 34 88 L62 88 Q66.5 88 67 83 L69 24 Z',
    outline: 'M27 24 L29 83 Q29.5 88 34 88 L62 88 Q66.5 88 67 83 L69 24 M68.6 34 Q83 34 83 46 L83 58 Q83 71 67.6 71 M28 33 L68 33 M29.6 78 L66.4 78',
    inner: 'M27.2 18 L68.8 18 L68.8 25 L27.2 25 Z', top: 18, bottom: 25, rim: [67, 22],
    ice: 'M33 17 L43 15.5 L44 24 L34 25 Z M50 16 L60 15 L61 24 L51 25 Z',
  },
  julep_cup: {
    metal: ['#f1f3f5', '#b9bec6', '#7d838c'],
    body: 'M27 22 L31.5 80 L64.5 80 L69 22 Z',
    outline: 'M27 22 L31.5 80 L64.5 80 L69 22 M30.5 80 L30.5 86 L65.5 86 L65.5 80 M29 46 L67 46',
    inner: 'M27.2 15 L68.8 15 L68.8 23 L27.2 23 Z', top: 15, bottom: 23, rim: [60, 14],
    ice: 'M30 22 L37 13 L43 21 Z M41 22 L49 11 L56 21 Z M53 22 L61 12 L67 22 Z',
  },
};

// Liquid colours, matched by words in the ingredient name. First match wins.
const COLOURS = [
  [['blue'], '#2f8fe0'], [['midori', 'melon'], '#6fd15a'], [['grenadine'], '#d1233f'], [['cranberry'], '#c8263f'],
  [['campari'], '#d1263a'], [['aperol'], '#ff6a2a'], [['bitters'], '#8c1c13'], [['cola', 'coke', 'pepsi'], '#3b1d0e'],
  [['coffee', 'espresso', 'kahlua', 'kahlúa'], '#3a2114'], [['cream', 'baileys', 'milk'], '#efe3cf'],
  [['ginger'], '#e8d48a'], [['pineapple'], '#f2d24b'], [['orange', 'triple', 'cointreau', 'curacao', 'curaçao', 'grand'], '#ff9f45'],
  [['lime'], '#b5d96b'], [['lemon'], '#f4dc5a'], [['peach', 'schnapps'], '#ffb27a'], [['amaretto', 'brandy', 'cognac'], '#b5652a'],
  [['whisky', 'whiskey', 'bourbon', 'scotch', 'rye'], '#c7782a'], [['dark', 'spiced', 'rum'], '#b0642a'],
  [['tequila', 'mezcal'], '#e9c46a'], [['vermouth'], '#b04a3a'], [['gin'], '#cfe8f2'], [['vodka'], '#e3ebf0'],
  [['syrup', 'sugar', 'honey', 'agave'], '#f3e6c4'], [['sprite', '7up', 'soda', 'tonic', 'lemonade', 'water', 'seltzer'], '#dff5d8'],
];
const SPARE = ['#ffb46b', '#f7d08a', '#e98b5d', '#ffd9a0'];

export function liquidColour(name, i = 0) {
  const words = name.toLowerCase().split(/[^a-z0-9ç]+/);
  for (const [keys, colour] of COLOURS) if (keys.some((k) => words.includes(k))) return colour;
  return SPARE[i % SPARE.length];
}

const CITRUS = { lime: '#9ccc4a', lemon: '#f2d44c', orange: '#ff9a3c' };
let uid = 0;

// An <svg> badge of `size` CSS pixels for a drink from /api/drinks.
export function glassBadge(drink, size) {
  const g = GLASSES[drink.glass_shape] || GLASSES.rocks;
  const id = 'gl' + (++uid);
  const ing = drink.ingredients || [];
  const total = ing.reduce((sum, i) => sum + i.oz, 0) || 1;
  const height = g.bottom - g.top;
  let y = g.bottom;
  // In a metal cup only the top of the drink shows, so it takes the colour of the last thing poured.
  const shown = g.metal && ing.length ? [{ ...ing[ing.length - 1], oz: total }] : ing;
  const layers = shown.map((i, k) => {
    const h = Math.max(height * i.oz / total, 1.2);
    y -= h;
    return `<rect x="0" y="${y.toFixed(2)}" width="100" height="${(h + 0.4).toFixed(2)}" fill="${liquidColour(i.name, k)}"/>`;
  }).join('');
  const metal = g.metal
    ? `<defs><linearGradient id="${id}m" x1="0" x2="1"><stop offset="0" stop-color="${g.metal[2]}"/><stop offset=".32" stop-color="${g.metal[0]}"/><stop offset=".55" stop-color="${g.metal[1]}"/><stop offset="1" stop-color="${g.metal[2]}"/></linearGradient></defs>
       <path d="${g.body}" fill="url(#${id}m)"/>`
    : `<path d="${g.inner}" fill="rgba(255,241,222,.05)"/>`;
  const garnish = drink.garnish;
  let top = '';
  const [gx, gy] = g.rim;
  if (CITRUS[garnish]) {
    top = `<g transform="translate(${gx} ${gy})"><circle r="8" fill="${CITRUS[garnish]}"/><circle r="5.6" fill="none" stroke="rgba(255,255,255,.7)" stroke-width=".9"/>
      <path d="M0 -5.6 L0 5.6 M-4.85 -2.8 L4.85 2.8 M-4.85 2.8 L4.85 -2.8" stroke="rgba(255,255,255,.7)" stroke-width=".8"/></g>`;
  } else if (garnish === 'cherry') {
    top = `<g transform="translate(${gx} ${gy})"><path d="M0 -2 Q2 -10 8 -13" fill="none" stroke="#6b8f3a" stroke-width="1.4" stroke-linecap="round"/>
      <circle r="5" fill="#d7263d"/><circle cx="-1.6" cy="-1.6" r="1.3" fill="rgba(255,255,255,.6)"/></g>`;
  } else if (garnish === 'mint') {
    top = `<g transform="translate(${gx - 4} ${gy - 2})" fill="#5fbf5a" stroke="#2f7d35" stroke-width=".6">
      <path d="M0 0 Q-9 -6 -6 -15 Q2 -10 0 0 Z"/><path d="M0 0 Q8 -5 9 -14 Q0 -11 0 0 Z"/><path d="M0 0 Q-2 -10 2 -19 Q6 -10 0 0 Z"/></g>`;
  }
  const label = `${drink.name} in a ${(GLASS_NAMES[drink.glass_shape] || 'glass').toLowerCase()}`;
  const wrap = document.createElement('div');
  wrap.className = 'badge';
  wrap.setAttribute('role', 'img');
  wrap.setAttribute('aria-label', label);
  wrap.style.width = wrap.style.height = size + 'px';
  wrap.innerHTML = `<svg viewBox="0 0 100 100" aria-hidden="true">
    <defs><clipPath id="${id}"><path d="${g.inner}"/></clipPath></defs>
    ${metal}
    <g clip-path="url(#${id})">${layers}
      <rect x="0" y="${(Math.min(y, g.top) - 0.2).toFixed(2)}" width="100" height=".9" fill="rgba(255,255,255,.55)"/>
      ${g.ice ? `<path d="${g.ice}" fill="rgba(255,255,255,.12)" stroke="rgba(255,255,255,.5)" stroke-width="1.1" stroke-linejoin="round"/>` : ''}
    </g>
    <path d="${g.outline}" fill="none" stroke="#fff1de" stroke-width="${size < 80 ? 3 : 2.3}" stroke-linecap="round" stroke-linejoin="round"/>
    ${top}
  </svg>`;
  return wrap;
}
