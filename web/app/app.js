// Tipsy phone page. Opened from the QR code on the machine; nothing to install.
import { h, get, post, put, del, listen, liveProgress, icon, wifiBars, oz, list } from '/shared/ui.js';
import { glassBadge, GLASS_NAMES } from '/shared/glass.js';

const main = document.getElementById('main');
const tabsEl = document.getElementById('tabs');
const layer = document.getElementById('layer');
const toastEl = document.getElementById('toast');
const statusEl = document.getElementById('status');

const S = {
  tab: 'menu', filter: 'all',
  drinks: [], pumps: [], settings: {}, wifi: {}, ingredients: [],
  version: -1, job: null, jobAt: 0, seenJob: '', task: null, seenTask: null,
  step: 0,            // setup wizard step
  afterJob: null,     // what to do when the running pump job ends
  stale: false,       // data changed while the user was typing
};

// ------------------------------------------------------------------ helpers

let toastTimer;
// A short message above the tabs. Longer messages stay longer (up to 9 s) so there is time
// to read them; a tap closes it early. It fades out where it is rather than sliding away.
function toast(message, bad) {
  toastEl.textContent = message;
  toastEl.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toastTimer);
  const time = Math.min(9000, Math.max(bad ? 5000 : 2800, 1500 + message.length * 55));
  toastTimer = setTimeout(hideToast, time);
}
function hideToast() {
  clearTimeout(toastTimer);
  toastEl.className = toastEl.className.replace('show', '').trim();
}
toastEl.addEventListener('click', hideToast);

async function attempt(action, done) {
  try {
    const result = await action();
    if (done) await done(result);
    return result;
  } catch (error) {
    toast(error.message, true);
  }
}

const btn = (label, onclick, kind = '') => h('button.btn' + (kind ? '.' + kind : ''), { onclick, type: 'button' }, label);
const lower = (names) => list(names.map((n) => n.toLowerCase()));

async function load() {
  const [state, drinks, pumps] = await Promise.all([get('/state'), get('/drinks'), get('/pumps')]);
  Object.assign(S, { drinks, pumps, settings: state.settings, wifi: state.wifi, version: state.version, task: state.task, simulated: state.simulated, update: state.update || {}, hardware: state.hardware || {} });
  if (state.job && state.job.status === 'running') onJob(state.job);
}

function typing() {
  const el = document.activeElement;
  return el && main.contains(el) && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && el.type !== 'range';
}
main.addEventListener('focusout', () => setTimeout(() => { if (S.stale && !typing()) { S.stale = false; render(); } }, 60));

/** The neon ring around a drink's glass badge. Returns the element plus a way to set progress. */
function halo(drink) {
  const el = h('div.halo', {
    html: `<svg viewBox="0 0 220 220"><circle class="glow" cx="110" cy="110" r="100"/><circle class="tube" cx="110" cy="110" r="100"/>
      <circle class="core" cx="110" cy="110" r="100"/><circle class="fill" cx="110" cy="110" r="100" transform="rotate(-90 110 110)"/></svg>`,
  });
  el.append(drink ? glassBadge(drink, 200) : h('div.none', icon('drop', 90)));
  const fill = el.querySelector('.fill');
  el.progress = (p) => { fill.style.strokeDashoffset = 628.3 * (1 - p); };
  return el;
}

function sheet(build) {
  const shade = h('div.shade');
  const el = h('div.sheet');
  const close = () => {
    el.classList.add('leave'); shade.classList.add('leave');
    setTimeout(() => { el.remove(); shade.remove(); if (!layer.children.length) document.body.classList.remove('locked'); }, 220);
  };
  shade.onclick = close;
  el.append(h('button.x', { onclick: close, 'aria-label': 'Close' }, icon('close', 22)));
  const fill = () => { el.replaceChildren(el.firstChild, ...[build(close, fill)].flat(Infinity).filter(Boolean)); };
  fill();
  layer.append(shade, el);
  document.body.classList.add('locked');
  return close;
}

function toggle(on, onchange) {
  const el = h('button.switch' + (on ? '.on' : ''), { type: 'button', role: 'switch', 'aria-checked': String(on) });
  el.onclick = () => { on = !on; el.classList.toggle('on', on); el.setAttribute('aria-checked', String(on)); onchange(on); };
  return el;
}

// --------------------------------------------------------------------- menu

function Menu() {
  const filters = [['all', 'All'], ['ready', 'Ready to pour'], ['fav', 'Favorites']];
  const shown = S.drinks.filter((d) => S.filter === 'all' || (S.filter === 'ready' ? d.ready : d.favorite))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return [
    h('h1', 'Menu'),
    h('div.chips', filters.map(([key, label]) => h('button' + (S.filter === key ? '.on' : ''), { onclick: () => { S.filter = key; render(); } }, label))),
    shown.length
      ? h('div.grid', shown.map((d) => h('button.card' + (d.ready ? '' : '.missing'), { onclick: () => Drink(d.id) },
        d.favorite && h('span.fav', icon('star', 20)),
        glassBadge(d, 120),
        h('span.fun', d.name),
        h('span.real', d.ready ? oz(d.total_oz) : 'Needs ' + lower(d.missing)))))
      : h('div.blank',
        S.drinks.length ? h('p', S.filter === 'fav' ? 'No favorites yet. Open a drink and tap the star.' : 'Nothing is ready. Load the missing ingredients under Bar.')
          : [h('p', 'The menu is empty.'), h('div.actions', { style: { justifyContent: 'center' } }, btn('Create drinks', () => go('create'), 'go'))]),
  ];
}

function Drink(id) {
  let drink = S.drinks.find((d) => d.id === id);
  if (!drink) return;
  let recipe = drink.ingredients.map((i) => ({ ...i }));
  let dirty = false;
  // Instructions are kept here, outside the sheet, so a redraw never loses what was typed.
  const notes = { prep: drink.prep || '', finish: drink.finish || '' };
  let notesDirty = false;

  sheet((close, redraw) => {
    drink = S.drinks.find((d) => d.id === id) || drink;
    const total = recipe.reduce((sum, i) => sum + i.oz, 0);
    const change = (item, by) => { item.oz = Math.max(0.25, Math.min(8, Math.round((item.oz + by) * 4) / 4)); dirty = true; redraw(); };
    const save = () => put('/drinks/' + id, { ingredients: recipe }).then(async () => { dirty = false; await load(); render(); });
    const saveNotes = () => put('/drinks/' + id, notes).then(async () => { notesDirty = false; await load(); render(); });
    const pour = (size) => attempt(async () => {
      if (dirty) await save();
      if (notesDirty) await saveNotes();
      return post('/pour', { drink_id: id, size });
    }, (job) => { close(); onJob(job); });

    // Before and after instructions, shown on the touchscreen around the pour.
    const saveNotesBtn = h('button.btn.wide', { disabled: !notesDirty, onclick: () => attempt(saveNotes, () => { toast('Instructions saved'); redraw(); }) }, 'Save instructions');
    const box = (key, label, hint, placeholder) => {
      const input = h('textarea.in', { value: notes[key], placeholder, maxlength: 400, autocapitalize: 'sentences',
        oninput: (e) => { notes[key] = e.target.value; notesDirty = true; saveNotesBtn.disabled = false; } });
      box[key] = input;
      return h('label.f', h('span', label), input, h('small', hint));
    };
    const suggestBtn = h('button.btn.small.quiet', {
      onclick: () => {
        suggestBtn.disabled = true;
        suggestBtn.lastChild.textContent = 'Writing…';
        attempt(() => post(`/drinks/${id}/instructions`), (out) => {
          Object.assign(notes, out);
          box.prep.value = notes.prep; box.finish.value = notes.finish;
          notesDirty = true; saveNotesBtn.disabled = false;
          toast('Check the instructions, then tap Save');
        }).finally(() => { suggestBtn.disabled = false; suggestBtn.lastChild.textContent = 'Suggest'; });
      },
    }, icon('spark', 18), h('span', 'Suggest'));
    const star = () => attempt(() => put('/drinks/' + id, { favorite: !drink.favorite }), async () => { await load(); render(); redraw(); });
    const remove = (e) => {
      if (e.currentTarget.dataset.armed) return attempt(() => del('/drinks/' + id), async () => { close(); await load(); render(); toast('Drink deleted'); });
      e.currentTarget.dataset.armed = '1';
      e.currentTarget.lastChild.textContent = 'Tap again to delete';
    };

    return [
      halo(drink),
      h('h1', drink.name),
      h('ul.recipe', recipe.map((item) => h('li',
        h('span.n', item.name, drink.missing.includes(item.name) && h('small', 'Not on any pump')),
        h('button.round', { onclick: () => change(item, -0.25), 'aria-label': `Less ${item.name}` }, icon('minus', 20)),
        h('output', oz(item.oz)),
        h('button.round', { onclick: () => change(item, 0.25), 'aria-label': `More ${item.name}` }, icon('plus', 20))))),
      !drink.ready && h('p.hint.warn', { style: { marginTop: '10px' } }, `Load ${lower(drink.missing)} under Bar to pour this drink.`),
      h('div.actions',
        h('button.btn.go.wide', { disabled: !drink.ready, onclick: () => pour('single') }, `Dispense ${oz(total)}`)),
      dirty && h('div.actions', btn('Save this recipe', () => attempt(save, () => { toast('Recipe saved'); redraw(); }), 'wide')),
      h('h2', { style: { marginTop: '26px' } }, 'Glass'),
      h('div.glass-pick',
        glassBadge(drink, 64),
        h('label.f.grow', h('span', 'Shown on the touchscreen'),
          h('select.in', {
            'aria-label': 'Glass',
            onchange: (e) => attempt(() => put('/drinks/' + id, { glass: e.target.value }), async () => { await load(); render(); redraw(); toast('Glass saved'); }),
          },
          h('option', { value: '', selected: !drink.glass }, `Automatic (${GLASS_NAMES[drink.glass_shape] || 'Rocks glass'})`),
          Object.entries(GLASS_NAMES).map(([key, label]) => h('option', { value: key, selected: drink.glass === key }, label))))),
      h('div.notes-head', h('h2', 'Instructions'), S.settings.has_api_key && suggestBtn),
      h('p.hint', 'Shown on the touchscreen. One step per line.'),
      box('prep', 'Before pouring', 'For example which glass, and ice.', 'Fill a rocks glass with ice.'),
      box('finish', 'After pouring', 'Anything added by hand, and the garnish.', 'Top with club soda.\nGarnish with a lemon wedge.'),
      h('div.actions', saveNotesBtn),
      h('div.actions.split',
        h('button.btn.small.quiet', { onclick: star }, icon('star', 18), drink.favorite ? 'Remove favorite' : 'Favorite'),
        h('button.btn.small.quiet', { onclick: remove }, icon('trash', 18), h('span', 'Delete'))),
    ];
  });
}

// ------------------------------------------------------------------ pouring

let pourEl = null;
function onJob(job) {
  if (!job) return;
  S.job = job; S.jobAt = performance.now();
  const key = job.id + job.status;
  if (job.status === 'running') {
    if (!pourEl) openPour();
    pourEl.update();
  } else if (pourEl && S.seenJob !== key) {
    pourEl.finish(job);
  }
  S.seenJob = key;
}

function openPour() {
  const job = S.job;
  const drink = S.drinks.find((d) => d.id === job.drink_id);
  const ring = halo(job.kind === 'pour' ? drink : null);
  ring.classList.add('live');
  const title = h('h1', job.kind === 'pour' && drink ? drink.name : job.title);
  const steps = h('ul.steps');
  const stop = h('button.btn.stop', { onclick: () => attempt(() => post('/stop'), (r) => onJob(r.job)) }, 'Stop');
  pourEl = h('div.pour', ring, title, steps, stop);
  let frame;
  const tick = () => { ring.progress(liveProgress(S.job, S.jobAt)); frame = requestAnimationFrame(tick); };
  pourEl.update = () => {
    steps.replaceChildren(...S.job.steps.slice(0, 8).map((s) => {
      const left = Math.max(0, Math.ceil(s.seconds * (1 - s.progress)));
      return h('li.' + s.state, h('span.dot'), h('span', s.label), h('span', s.state === 'running' ? `${left} s` : s.oz ? oz(s.oz) : `pump ${s.pump}`));
    }));
  };
  pourEl.finish = (done) => {
    cancelAnimationFrame(frame);
    const ok = done.status === 'done';
    ring.progress(ok ? 1 : done.progress);
    if (ok) ring.classList.remove('live');
    steps.replaceChildren();
    stop.remove();
    const el = pourEl;
    const finishing = ok && done.kind === 'pour' && drink && drink.finish;
    if (finishing) {
      // Same as the touchscreen: how to finish the drink, then OK for Enjoy.
      title.textContent = 'Finish it';
      const howto = h('ul.howto', drink.finish.split('\n').filter(Boolean).map((line) => h('li', line)));
      const okBtn = btn('OK', () => {
        howto.remove(); okBtn.remove();
        title.textContent = 'Enjoy';
        el.append(h('p.hint', drink.name));
        setTimeout(() => el.remove(), 1800);
      }, 'go');
      el.append(howto, okBtn);
      pourEl = null;   // a new job can open its own screen while this one waits for OK
      return;
    }
    title.textContent = ok ? (done.kind === 'pour' ? 'Enjoy' : 'Done') : done.status === 'error' ? 'Pump error' : 'Stopped';
    pourEl.append(h('p.hint', ok ? (done.kind === 'pour' ? (drink ? drink.name : done.title) : '') : 'All pumps are off.'));
    setTimeout(() => {
      el.remove(); pourEl = null;
      const next = S.afterJob; S.afterJob = null;
      if (next && (ok || done.status === 'stopped')) next();
    }, S.afterJob && done.status !== 'error' ? 900 : 2200);
  };
  document.body.append(pourEl);
  tick();
}

// ---------------------------------------------------------------------- bar

function pumpRows() {
  return [
    h('datalist', { id: 'ings' }, S.ingredients.map((n) => h('option', { value: n }))),
    S.pumps.map((p) => h('div.pump' + (p.ingredient ? '' : '.none'),
      h('span.num', p.id),
      h('input.in', {
        value: p.ingredient, placeholder: 'Empty', list: 'ings', autocomplete: 'off', autocapitalize: 'words', 'aria-label': `Pump ${p.id}`,
        onchange: (e) => attempt(() => put('/pumps/' + p.id, { ingredient: e.target.value }), () => toast(e.target.value.trim() ? `Pump ${p.id} is ${e.target.value.trim()}` : `Pump ${p.id} is empty`)),
      }),
      h('button.more' + (p.seconds_per_oz ? '.cal' : ''), { onclick: () => PumpSheet(p.id) }, p.seconds_per_oz ? `${p.seconds_per_oz} s/oz` : 'Tune'))),
  ];
}

// Prime one pump: it runs for up to 20 seconds. Tap Stop as soon as liquid comes out;
// if nothing has come out yet, prime it again.
const PRIME_SECONDS = 20;
function prime(id, then) {
  return attempt(() => post('/pumps/run', { kind: 'prime', pumps: [id], seconds: PRIME_SECONDS }), (job) => { S.afterJob = then || null; onJob(job); });
}

function Bar() {
  const loaded = S.pumps.filter((p) => p.ingredient).length;
  const run = (kind, seconds) => attempt(() => post('/pumps/run', { kind, pumps: 'loaded', seconds }), onJob);
  const job = (title, text, kind, seconds) => h('div.line', h('div.grow', h('b', title), h('small', text)),
    h('button.btn.small', { disabled: !loaded, onclick: () => run(kind, seconds) }, 'Start'));
  return [
    h('h1', 'Bar'),
    pumpFault(),
    h('p.lead', 'Type what each pump’s tube is sitting in. Drinks that need something you have not loaded are greyed out on the menu.'),
    h('div.box', pumpRows()),
    h('p.hint', { style: { marginTop: '10px' } }, 'Faster pours: put the same ingredient on two pumps and Tipsy splits it between them.'),
    h('h2', 'Lines'),
    h('p.hint', { style: { marginBottom: '10px' } }, 'To fill a tube, tap Tune next to its pump and use Prime 20 s.'),
    h('div.box',
      job('Empty', 'Runs backwards so what is in the tubes returns to the bottles.', 'clean', 10),
      job('Flush with water', 'Put the tubes in warm water and a large glass under the spout.', 'flush', 15)),
  ];
}

function PumpSheet(id, measure) {
  sheet((close, redraw) => {
    const p = S.pumps[id - 1];
    const SECONDS = 10;
    const test = (seconds, then) => attempt(() => post('/pumps/run', { kind: 'test', pumps: [id], seconds }), (job) => { close(); S.afterJob = then; onJob(job); });
    if (measure) {
      const input = h('input.in', { type: 'number', step: '0.1', min: '0.1', inputmode: 'decimal', placeholder: 'For example 1.4' });
      return [
        h('h1', 'How much came out?'),
        h('p.lead', { style: { textAlign: 'center' } }, `Pump ${id} ran for ${SECONDS} seconds.`),
        h('label.f', h('span', 'Ounces in the glass'), input),
        h('div.actions', btn('Save calibration', () => attempt(() => post(`/pumps/${id}/calibrate`, { seconds: SECONDS, measured_oz: input.value }),
          async (pump) => { close(); await load(); render(); toast(`Pump ${id} pours 1 oz in ${pump.seconds_per_oz} seconds`); }), 'go.wide')),
      ];
    }
    return [
      h('h1', `Pump ${id}`),
      h('p.real', p.ingredient || 'Empty'),
      h('div.box',
        h('div.line', h('div.grow', h('b', 'Prime'), h('small', `Runs for up to ${PRIME_SECONDS} seconds. Tap Stop when liquid comes out. Nothing yet? Prime again.`)),
          btn(`Prime ${PRIME_SECONDS} s`, () => { close(); prime(id, () => PumpSheet(id)); }, 'small.go')),
        h('div.line', h('div.grow', h('b', 'Calibrate'), h('small', p.seconds_per_oz
          ? `Pours 1 oz in ${p.seconds_per_oz} seconds.`
          : `Not calibrated. Uses the default of ${S.settings.seconds_per_oz} seconds per ounce.`)),
        btn('Start', () => test(SECONDS, () => PumpSheet(id, true)), 'small')),
        p.seconds_per_oz && h('div.line', h('div.grow', 'Go back to the default speed'),
          btn('Clear', () => attempt(() => put('/pumps/' + id, { seconds_per_oz: null }), async () => { await load(); render(); redraw(); }), 'small')),
        h('div.line', h('div.grow', h('b', 'Runs backwards'), h('small', 'Turn on if this one pump pulls instead of pours.')),
          toggle(p.reverse, (on) => attempt(() => put('/pumps/' + id, { reverse: on }))))),
      h('p.hint', { style: { marginTop: '12px' } }, 'To calibrate: prime the line, put a measuring glass under the spout, tap Start, then enter how many ounces came out.'),
    ];
  });
}

// ------------------------------------------------------------------- create

function taskBox() {
  const t = S.task;
  if (!t || t.status !== 'running') return null;
  return h('div.box.task', h('b', t.message), h('div.bar' + (t.total ? '' : '.busy'), h('i', { style: { width: t.total ? `${Math.max(6, (t.done / t.total) * 100)}%` : '30%' } })),
    h('p.hint', { style: { marginTop: '8px' } }, 'Writing recipes and drawing each drink takes a few minutes. You can keep using Tipsy.'));
}

const draft = { request: '', count: 6, replace: false, name: '', amounts: {}, extras: [], extra: '', prep: '', finish: '' };

function Create() {
  const hasKey = S.settings.has_api_key;
  const busy = S.task && S.task.status === 'running';
  const loaded = [...new Set(S.pumps.filter((p) => p.ingredient).map((p) => p.ingredient))];
  const total = h('output');
  const paintTotal = () => { total.textContent = oz(Object.values(draft.amounts).reduce((a, b) => a + b, 0)); };
  paintTotal();

  const write = () => attempt(() => post('/menu/generate', { request: draft.request, count: draft.count, replace: draft.replace }), (t) => { S.task = t; render(); });
  // Build your own can use any ingredient: the loaded ones, plus extras typed in for bottles
  // that are not on a pump yet. Those drinks are saved and show "Needs ..." until loaded.
  const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
  draft.extras = draft.extras.filter((x) => !loaded.some((l) => same(l, x)));   // loaded since it was added
  const mixed = [...loaded, ...draft.extras];
  const picked = mixed.filter((name) => (draft.amounts[name] || 0) > 0);
  const addExtra = () => {
    const name = draft.extra.trim().replace(/\s+/g, ' ');
    if (!name) return;
    const known = mixed.find((m) => same(m, name));
    if (!known) draft.extras.push(name);
    draft.extra = '';
    render();
    if (known) toast(`${known} is already in the list`);
  };
  const removeExtra = (name) => { draft.extras = draft.extras.filter((x) => x !== name); delete draft.amounts[name]; render(); };
  // Names used in other recipes, so a new one is spelled the same way and matches when loaded.
  const suggestions = [...new Set(S.drinks.flatMap((d) => d.ingredients.map((i) => i.name)))]
    .filter((n) => !mixed.some((m) => same(m, n))).sort((a, b) => a.localeCompare(b));
  const slider = (name, extra) => {
    const out = h('output', oz(draft.amounts[name] || 0));
    return h('div.mix' + (extra ? '.extra' : ''),
      h('b', name, extra && h('small.tag', 'Not on a pump yet')),
      extra ? h('span.mix-end', out, h('button.round.small', { onclick: () => removeExtra(name), 'aria-label': `Remove ${name}` }, icon('close', 14))) : out,
      h('input', { type: 'range', min: 0, max: 4, step: 0.25, value: draft.amounts[name] || 0, 'aria-label': name,
        oninput: (e) => { draft.amounts[name] = +e.target.value; out.textContent = oz(+e.target.value); paintTotal(); saveBtn.disabled = !draft.name.trim() || !mixed.some((m) => (draft.amounts[m] || 0) > 0); } }));
  };
  const saveOwn = () => attempt(() => post('/drinks', {
    name: draft.name, ingredients: mixed.filter((name) => (draft.amounts[name] || 0) > 0).map((name) => ({ name, oz: draft.amounts[name] })),
    prep: draft.prep, finish: draft.finish,
  }), async (drink) => {
    draft.name = ''; draft.amounts = {}; draft.extras = []; draft.extra = ''; draft.prep = ''; draft.finish = '';
    await load(); S.tab = 'menu'; render();
    const saved = S.drinks.find((d) => d.id === drink.id);
    toast(saved && saved.missing && saved.missing.length
      ? `${drink.name} is saved. It shows “Needs ${lower(saved.missing)}” until you load ${saved.missing.length > 1 ? 'them' : 'it'}.`
      : `${drink.name} is on the menu`);
  });
  const saveBtn = h('button.btn.wide', { disabled: !draft.name.trim() || !picked.length, onclick: saveOwn }, 'Save drink');

  return [
    h('h1', 'Create'),
    taskBox(),
    h('h2', 'Ask the bartender'),
    h('p.lead', 'Tipsy invents drinks from what is on your pumps, with the glass and the steps for each one.'),
    h('div.box',
      h('label.f', h('span', 'Any requests?'),
        h('textarea.in', { placeholder: 'Something citrusy and not too sweet', value: draft.request, oninput: (e) => { draft.request = e.target.value; } })),
      h('div.line', { style: { marginTop: '12px' } }, h('div.grow', h('b', 'How many drinks')),
        h('button.round', { onclick: () => { draft.count = Math.max(1, draft.count - 1); render(); }, 'aria-label': 'Fewer' }, icon('minus', 20)),
        h('b', { style: { width: '28px', textAlign: 'center' } }, draft.count),
        h('button.round', { onclick: () => { draft.count = Math.min(12, draft.count + 1); render(); }, 'aria-label': 'More' }, icon('plus', 20))),
      h('div.line', h('div.grow', h('b', 'Replace the current menu'), h('small', 'Off adds the new drinks to what you have.')), toggle(draft.replace, (on) => { draft.replace = on; })),
      h('div.actions', h('button.btn.go.wide', { disabled: !hasKey || busy || !loaded.length, onclick: write }, icon('spark', 20), busy ? 'Working on it' : 'Write me a menu')),
      !hasKey && h('p.hint.warn', { style: { marginTop: '10px' } }, 'Add an OpenAI key under Settings to use the bartender.'),
      hasKey && !loaded.length && h('p.hint.warn', { style: { marginTop: '10px' } }, 'Load your pumps under Bar first.')),

    h('h2', 'Build your own'),
    h('div.box',
      h('label.f', h('span', 'Name'), h('input.in', { placeholder: 'Gin Rickey', value: draft.name, autocapitalize: 'words',
        oninput: (e) => { draft.name = e.target.value; saveBtn.disabled = !draft.name.trim() || !mixed.some((m) => (draft.amounts[m] || 0) > 0); } })),
      loaded.length ? h('div', { style: { marginTop: '14px' } }, loaded.map((name) => slider(name, false)))
        : h('p.hint', { style: { marginTop: '12px' } }, 'Nothing is loaded on the pumps yet. Add ingredients below, or load your pumps under Bar.'),
      draft.extras.length > 0 && h('div', draft.extras.map((name) => slider(name, true))),
      h('div.f', h('span', 'Add another ingredient'),
        h('div.add-row',
          h('input.in', { placeholder: 'For example, Cranberry Juice', value: draft.extra, list: 'ingredient-names', autocapitalize: 'words', enterkeyhint: 'done', 'aria-label': 'Add another ingredient',
            oninput: (e) => { draft.extra = e.target.value; }, onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); addExtra(); } } }),
          h('button.btn.small', { onclick: addExtra }, 'Add')),
        h('datalist', { id: 'ingredient-names' }, suggestions.map((n) => h('option', { value: n }))),
        h('small', 'For bottles that are not on a pump yet. The drink is saved and becomes ready to pour once you load it.')),
      mixed.length > 0 && h('div.line', { style: { marginTop: '6px' } }, h('div.grow', h('b', 'Total')), total),
      h('label.f', h('span', 'Before pouring'), h('textarea.in', { placeholder: 'Fill a rocks glass with ice.', value: draft.prep, maxlength: 400, oninput: (e) => { draft.prep = e.target.value; } }),
        h('small', 'Shown on the touchscreen before the pour. One step per line.')),
      h('label.f', h('span', 'After pouring'), h('textarea.in', { placeholder: 'Top with club soda.\nGarnish with a lemon wedge.', value: draft.finish, maxlength: 400, oninput: (e) => { draft.finish = e.target.value; } }),
        h('small', 'Shown after the pour: anything added by hand, and the garnish.')),
      h('div.actions', saveBtn)),

  ];
}

// ----------------------------------------------------------------- settings

function keyBox(onSaved) {
  const input = h('input.in', { type: 'password', placeholder: S.settings.has_api_key ? `Saved key ending ${S.settings.api_key_hint}` : 'sk-…', autocomplete: 'off' });
  const result = h('p.hint', { style: { marginTop: '10px' } });
  const check = () => attempt(() => post('/ai/check'), (m) => { result.textContent = `Key works. Recipes use ${m.chat_model || 'no model found'}, pictures use ${m.image_model || 'no model found'}.`; });
  return h('div.box',
    h('label.f', h('span', 'OpenAI API key'), input, h('small', 'Used to invent recipes and draw drinks. It stays on your Tipsy.')),
    h('div.actions',
      btn('Save key', () => { if (!input.value.trim()) return toast('Paste your key first.', true);
        attempt(() => put('/settings', { openai_api_key: input.value.trim() }), async (s) => { S.settings = s; input.value = ''; input.placeholder = `Saved key ending ${s.api_key_hint}`; toast('Key saved'); await check(); if (onSaved) onSaved(); }); }, 'go'),
      S.settings.has_api_key && btn('Test key', check)),
    result);
}

function Settings() {
  const s = S.settings;
  const number = (key, label, help, step, min, max) => h('div.line', h('div.grow', h('b', label), h('small', help)),
    h('input.in', { type: 'number', value: s[key], step, min, max, inputmode: 'decimal', 'aria-label': label,
      onchange: (e) => attempt(() => put('/settings', { [key]: e.target.value }), (r) => { S.settings = r; toast('Saved'); }) }));
  const text = (key, label, placeholder) => h('label.f', h('span', label), h('input.in', { value: s[key], placeholder, autocomplete: 'off', autocapitalize: 'off',
    onchange: (e) => attempt(() => put('/settings', { [key]: e.target.value }), (r) => { S.settings = r; toast('Saved'); }) }));
  const power = (label, action) => { let armed = false; const el = btn(label, () => {
    if (!armed) { armed = true; el.textContent = 'Tap again to confirm'; el.classList.add('stop'); return; }
    attempt(() => post('/system/' + action), () => toast(action === 'restart' ? 'Restarting Tipsy' : 'Shutting down'));
  }); return el; };

  return [
    h('h1', 'Settings'),
    pumpFault(),
    h('h2', 'Bartender'),
    keyBox(() => render()),
    h('details', { style: { marginTop: '10px' } }, h('summary.hint', 'Choose the AI models yourself'),
      h('div.box', h('p.hint', 'Leave these blank and Tipsy picks current models for your key.'),
        text('chat_model', 'Recipe model', 'Automatic'), text('image_model', 'Picture model', 'Automatic'))),

    h('h2', 'Pouring'),
    h('div.box',
      number('seconds_per_oz', 'Seconds per ounce', 'For pumps you have not calibrated.', 0.5, 0.5, 60),
      number('max_pumps_at_once', 'Pumps at once', 'Lower this if your power supply struggles.', 1, 1, 12),
      number('retraction_seconds', 'Pull back after pouring', 'Seconds of reverse to stop drips. 0 is off.', 0.1, 0, 5),
      h('div.line', h('div.grow', h('b', 'Reverse all pumps'), h('small', 'Turn on if every pump pulls instead of pours.')),
        toggle(s.invert_direction, (on) => attempt(() => put('/settings', { invert_direction: on }), (r) => { S.settings = r; })))),

    h('h2', 'Touchscreen'),
    h('div.box',
      number('screensaver_minutes', 'Screen saver', 'Minutes with no touches before the Tipsy logo starts bouncing. 0 is off.', 1, 0, 120),
      number('sleep_minutes', 'Sleep', 'Minutes with no touches before the screen goes black. A tap wakes it. 0 is never.', 15, 0, 1440)),

    h('h2', 'Wi-Fi'),
    h('div.box',
      h('div.line', wifiBars(S.wifi.connected ? 90 : 0), h('div.grow', h('b', S.wifi.hotspot ? 'Setup hotspot' : S.wifi.ssid || (S.wifi.connected ? 'Wired network' : 'Not connected')), h('small', S.wifi.ip)),
        btn('Change', () => WifiSheet(), 'small')),
      h('div.line', h('div.grow', h('b', 'Open a hotspot when offline'), h('small', 'If Tipsy starts with no network it broadcasts Tipsy-Setup so you can reach it.')),
        toggle(s.hotspot_fallback, (on) => attempt(() => put('/settings', { hotspot_fallback: on }), (r) => { S.settings = r; })))),

    h('h2', 'Pump check'),
    h('div.box', h('div.line', h('div.grow', h('b', 'Pumps not running?'), h('small', 'Checks the pump library, pin access, Pi settings that steal pump pins, and recent errors.')),
      btn('Run check', () => PumpCheck(), 'small.go'))),

    h('h2', 'Software'),
    updateBox(),

    h('h2', 'Machine'),
    h('div.actions',
      btn('Run setup again', () => attempt(() => put('/settings', { setup_complete: false }), (r) => { S.settings = r; S.step = 0; render(); })),
      power('Restart', 'restart'), power('Shut down', 'shutdown')),
  ];
}

/** Shown only on a Raspberry Pi whose pumps are not live. */
function pumpFault() {
  const hw = S.hardware || {};
  if (!hw.fixable) return null;
  const busy = S.task && S.task.kind === 'repair' && S.task.status === 'running';
  if (busy) return h('div.box.task', h('b', S.task.message), h('div.bar.busy', h('i')));
  return h('div.box', h('div.line', h('div.grow', h('b.warn', 'Pumps are not connected'), h('small', hw.reason)),
    btn('Fix pumps', () => attempt(() => post('/hardware/repair'), (t) => { S.task = t; render(); }), 'small.go')));
}

function copyText(text) {
  const done = () => toast('Report copied');
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text).then(done);
  // Tipsy is served over plain http, where the clipboard API is off: use a hidden text box.
  const box = h('textarea', { value: text, style: { position: 'fixed', opacity: 0 } });
  document.body.append(box);
  box.select();
  const ok = document.execCommand('copy');
  box.remove();
  if (ok) done(); else toast('Press and hold the report to copy it.', true);
}

function PumpCheck() {
  let report = null, title = 'Pump check', busy = 'Checking the pumps…';
  const load = (request, heading, redraw) => { busy = heading === 'Signal test' ? 'Pulsing each pump…' : 'Checking the pumps…'; report = null; if (redraw) redraw();
    return attempt(request).then((r) => { report = r || { headline: 'The check could not run', checks: [], text: '' }; title = heading; busy = ''; if (redraw) redraw(); }); };
  let started = false;
  sheet((close, redraw) => {
    if (!started) { started = true; load(() => get('/diagnostics'), 'Pump check', redraw); }
    if (!report) return [h('h1', title), h('div.box.task', h('b', busy), h('div.bar.busy', h('i')))];
    return [
      h('h1', title),
      h('p.real' + (report.fails ? '.warn' : ''), report.headline),
      h('div.box', report.checks.map((c) => h('div.line.check', h('span.state.' + c.status), h('div.grow', h('b', c.name), h('small', c.detail), c.fix && h('small.fix', c.fix))))),
      h('div.actions.split', btn('Copy report', () => copyText(report.text)), btn('Run again', () => load(() => get('/diagnostics'), 'Pump check', redraw))),
      h('div.box', h('div.line', h('div.grow', h('b', 'Signal test'), h('small', 'Switches each pump on for a moment and reads the pins back. Pumps twitch and may drip, so put a glass under the spout.')),
        btn('Test', () => load(() => post('/diagnostics/signals'), 'Signal test', redraw), 'small'))),
      h('textarea.in.report', { readOnly: true, value: report.text, rows: 6, 'aria-label': 'Report text' }),
    ];
  });
}

function updateBox() {
  const u = S.update || {};
  const busy = S.task && S.task.kind === 'update' && S.task.status === 'running';
  const check = () => attempt(() => post('/update/check'), (state) => { S.update = state; render(); toast(state.error || (state.available ? 'An update is ready' : 'Tipsy is up to date'), !!state.error); });
  const install = () => attempt(() => post('/update/install'), (t) => { S.task = t; render(); });
  const version = u.current ? `Installed version ${u.current}, ${u.current_date}` : 'Version unknown';
  if (u.supported === false) return h('div.box', h('p.hint', u.error || 'Updates need Tipsy to be installed with git clone.'));
  if (busy) return h('div.box.task', h('b', S.task.message), h('div.bar.busy', h('i')), h('p.hint', { style: { marginTop: '8px' } }, 'Tipsy restarts when it is done. Do not switch it off.'));
  return h('div.box',
    h('div.line', h('div.grow', h('b', u.available ? 'Update ready' : 'Tipsy is up to date'), h('small', version)),
      u.available ? btn('Update', install, 'small.go') : btn('Check', check, 'small')),
    u.available && h('div.line', h('div.grow', h('small', u.notes.join('. ') || 'A new version is available.'),
      h('small', { style: { marginTop: '6px' } }, 'Tipsy downloads it and restarts. Your drinks and settings are kept.'))));
}

function networkList(onJoined) {
  const box = h('div.box', h('p.hint', 'Looking for networks…'));
  const scan = () => attempt(() => get('/wifi/scan'), (nets) => {
    box.replaceChildren(...(nets.length ? nets.map((net) => h('button.net', { onclick: () => choose(net) },
      wifiBars(net.signal), h('span.grow', net.ssid), net.active ? h('small', 'Connected') : net.secure && icon('lock', 18))) : [h('p.hint', 'No networks in range.')]),
      h('div.actions', btn('Scan again', scan, 'small.quiet')));
  });
  const join = (ssid, password) => {
    box.replaceChildren(h('p', h('b', `Joining ${ssid}`)), h('p.hint', 'If your phone is on a different network, switch it to this one and scan the QR code on Tipsy again.'));
    attempt(() => post('/wifi/connect', { ssid, password }), async (state) => { S.wifi = state; toast(`Tipsy is on ${ssid}`); onJoined(); }).then((ok) => { if (!ok) scan(); });
  };
  const choose = (net) => {
    if (net.active) return toast(`Already on ${net.ssid}`);
    if (!net.secure) return join(net.ssid, '');
    const input = h('input.in', { type: 'text', placeholder: 'Wi-Fi password', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: false });
    box.replaceChildren(h('label.f', h('span', `Password for ${net.ssid}`), input),
      h('div.actions.split', btn('Back', scan), btn('Join', () => (input.value.length < 8 ? toast('Wi-Fi passwords have at least 8 characters.', true) : join(net.ssid, input.value)), 'go')));
    input.focus();
  };
  scan();
  return box;
}

function WifiSheet() {
  sheet((close) => [h('h1', 'Wi-Fi'), h('p.lead', { style: { textAlign: 'center' } }, 'Choose the network Tipsy should use.'), networkList(() => { close(); render(); })]);
}

// -------------------------------------------------------------------- setup

function Setup() {
  const steps = ['welcome', ...(S.wifi.hotspot ? ['wifi'] : []), 'key', 'pumps', 'prime', 'menu'];
  S.step = Math.min(S.step, steps.length - 1);
  const next = () => { S.step += 1; render(); scrollTo(0, 0); };
  const back = S.step > 0 && btn('Back', () => { S.step -= 1; render(); }, 'quiet');
  const finish = () => attempt(() => put('/settings', { setup_complete: true }), (r) => { S.settings = r; S.tab = 'menu'; render(); });
  const loaded = S.pumps.filter((p) => p.ingredient).length;
  const body = {
    welcome: () => [
      h('h1', 'Let’s stock your bar'),
      h('p.lead', 'Four short steps: tell Tipsy what is on each pump, fill the tubes, and pick a menu. It takes about five minutes.'),
      h('div.actions', btn('Start', next, 'go.wide')),
      h('div.actions', btn('Skip setup', finish, 'quiet.wide')),
    ],
    wifi: () => [
      h('h1', 'Put Tipsy on your Wi-Fi'),
      h('p.lead', 'Right now your phone is talking to Tipsy’s own setup network. Pick your home network so Tipsy can reach the bartender.'),
      networkList(next),
      h('div.actions.split', back, btn('Skip', next)),
    ],
    key: () => [
      h('h1', 'Add a bartender'),
      h('p.lead', 'With an OpenAI key, Tipsy invents drinks from your bottles and draws them. Without one you can still add recipes by hand.'),
      keyBox(() => render()),
      h('div.actions.split', back, btn(S.settings.has_api_key ? 'Next' : 'Skip for now', next, S.settings.has_api_key ? 'go' : '')),
    ],
    pumps: () => [
      h('h1', 'What is on each pump?'),
      h('p.lead', 'Type the ingredient each tube is sitting in. Leave unused pumps empty.'),
      h('div.box', pumpRows()),
      h('div.actions.split', back, h('button.btn.go', { disabled: !loaded, onclick: next }, loaded ? `Next, ${loaded} loaded` : 'Load at least one')),
    ],
    prime: () => [
      h('h1', 'Fill the tubes'),
      h('p.lead', `Put a glass under the spout and prime each pump. It runs for up to ${PRIME_SECONDS} seconds: tap Stop as soon as liquid comes out. Nothing yet? Prime it again.`),
      h('div.box', S.pumps.filter((p) => p.ingredient).map((p) => h('div.line',
        h('div.grow', h('b', `Pump ${p.id}`), h('small', p.ingredient)),
        btn(`Prime ${PRIME_SECONDS} s`, () => prime(p.id), 'small')))),
      h('div.actions.split', back, btn('Next', next)),
    ],
    menu: () => [
      h('h1', 'Pick a menu'),
      taskBox(),
      h('p.lead', S.drinks.length ? `Tipsy has ${S.drinks.length} drinks. Keep them, or have the bartender write a fresh menu for your bottles.` : 'Have the bartender write a menu for your bottles, or add your own drinks later.'),
      h('div.actions', h('button.btn.wide', { disabled: !S.settings.has_api_key || (S.task && S.task.status === 'running'),
        onclick: () => attempt(() => post('/menu/generate', { count: 6, replace: true }), (t) => { S.task = t; render(); }) }, icon('spark', 20), 'Write me a new menu')),
      !S.settings.has_api_key && h('p.hint', { style: { marginTop: '8px' } }, 'Needs an OpenAI key. You can add one later under Settings.'),
      h('div.actions', btn('Finish setup', finish, 'go.wide')),
      h('div.actions', back),
    ],
  }[steps[S.step]]();
  return h('div.setup', h('div.dots', steps.map((_, i) => h('i' + (i <= S.step ? '.on' : '')))), body);
}

// -------------------------------------------------------------------- shell

const TABS = [['menu', 'Menu', 'glass', Menu], ['bar', 'Bar', 'bottle', Bar], ['create', 'Create', 'spark', Create], ['settings', 'Settings', 'gear', Settings]];

function go(tab) { S.tab = tab; render(); scrollTo(0, 0); }

function render() {
  const setup = !S.settings.setup_complete;
  tabsEl.classList.toggle('hidden', setup);
  tabsEl.replaceChildren(...TABS.map(([key, label, glyph]) => h('button' + (S.tab === key ? '.on' : ''), { onclick: () => go(key), 'aria-current': S.tab === key ? 'page' : null }, icon(glyph, 24), label)));
  const view = setup ? Setup() : TABS.find((t) => t[0] === S.tab)[3]();
  main.replaceChildren(...[view].flat(Infinity).filter(Boolean));
}

async function boot() {
  try {
    await load();
    S.ingredients = await get('/ingredients');
  } catch {
    main.replaceChildren(h('div.blank', h('p', 'Looking for Tipsy…')));
    return setTimeout(boot, 2000);
  }
  render();
  listen(async (state) => {
    const taskKey = state.task ? state.task.kind + state.task.status + state.task.done + state.task.message : '';
    const changed = state.version !== S.version || (S.seenTask !== null && taskKey !== S.seenTask);
    if (state.task && S.seenTask !== null && taskKey !== S.seenTask) {
      if (state.task.status === 'error') toast(state.task.error, true);
      if (state.task.status === 'done') toast(state.task.kind === 'menu' ? 'Your new menu is ready' : ['update', 'repair'].includes(state.task.kind) ? state.task.message : 'Pictures are ready');
    }
    S.seenTask = taskKey;
    if (changed) {
      await load().catch(() => {});
      S.task = state.task;
      if (typing()) S.stale = true; else render();
    }
    onJob(state.job);
  }, (online) => { statusEl.textContent = online ? ((S.hardware || {}).fixable ? 'Pumps not connected' : S.simulated ? 'Connected, pumps simulated' : 'Connected') : 'Reconnecting'; statusEl.classList.toggle('off', !online); });
}
boot();
