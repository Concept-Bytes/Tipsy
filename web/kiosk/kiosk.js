// Tipsy touchscreen UI for the 720 x 720 round display.
import { h, get, post, put, listen, liveProgress, icon, wifiBars, oz, list } from '/shared/ui.js';
import { glassBadge, liquidColour, GLASS_NAMES } from '/shared/glass.js';

const stage = document.getElementById('stage');
const viewEl = document.getElementById('view');
const ringFill = document.querySelector('#ring .fill');
const toastEl = document.getElementById('toast');
const saverEl = document.getElementById('saver');
const RING = 2156;   // circumference of the ring, r = 343

const S = {
  drinks: [], pumps: [], settings: {}, wifi: {}, url: '', update: {}, hardware: {}, task: null,
  version: -1, job: null, jobAt: 0, seenJob: null,
  homeId: null,        // the drink in the middle of the A to Z wheel
  spirit: '',          // spirit button chosen on the wheel ('' is All)
  current: '',         // name of the screen being shown
  afterJob: null,      // where to go when the running job ends (calibration)
  rerender: null,      // redraws the current screen when data changes
};

// Scale the stage to fit the window, then apply Screen fit (Settings): a size and a nudge
// so the ring meets the edge of the glass on displays whose lit area differs from the window.
function fit() {
  const st = S.settings || {};
  const zoom = (st.screen_zoom || 100) / 100;
  stage.style.setProperty('--fit', Math.min(innerWidth, innerHeight) / 720 * zoom);
  stage.style.setProperty('--nudge-x', `${(st.screen_x || 0) * Math.min(innerWidth, innerHeight) / 720}px`);
  stage.style.setProperty('--nudge-y', `${(st.screen_y || 0) * Math.min(innerWidth, innerHeight) / 720}px`);
}
addEventListener('resize', fit);
fit();

// ------------------------------------------------------------------ plumbing

function show(name, el, rerender) {
  const old = viewEl.lastElementChild;
  if (old) {
    old.classList.remove('enter');
    old.classList.add('leave');
    setTimeout(() => old.remove(), 200);
  }
  el.classList.add('enter');
  viewEl.append(el);
  S.current = name;
  S.rerender = rerender || null;
  stage.classList.toggle('pouring', name === 'job');
  bump();
}

let toastTimer;
// A message near the top. Longer messages stay longer (up to 9 s); a tap closes it early.
// Hidden messages fade out completely, so a tall one can never peek in at the top.
function toast(message, bad) {
  toastEl.textContent = message;
  toastEl.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, Math.min(9000, Math.max(3200, 1500 + message.length * 55)));
}
function hideToast() {
  clearTimeout(toastTimer);
  toastEl.className = toastEl.className.replace('show', '').trim();
}
toastEl.addEventListener('pointerdown', (e) => { if (toastEl.classList.contains('show')) { e.stopPropagation(); hideToast(); } });

async function attempt(action, done) {
  try {
    const result = await action();
    if (done) done(result);
    return result;
  } catch (error) {
    toast(error.message, true);
  }
}

// Settings screens drift back to the menu when nobody is touching them.
let idleTimer;
function bump() {
  armSaver();
  clearTimeout(idleTimer);
  if (!['home', 'job', 'welcome', 'updating'].includes(S.current)) {
    idleTimer = setTimeout(() => { if (S.settings.setup_complete) Home(); }, 120000);
  }
}
addEventListener('pointerdown', bump, true);

// Drag to scroll. Many round touchscreens report themselves as a mouse, and a browser does
// not scroll when a mouse drags, so lists follow the finger here, whatever kind of touch it is.
const SCROLLERS = '.rows, .howto-steps, .note.small, .chips, [data-scroll]';
let drag = null;
addEventListener('pointerdown', (e) => {
  const el = e.target.closest(SCROLLERS);
  if (!el) return;
  const across = el.scrollWidth > el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1;
  if (!across && el.scrollHeight <= el.clientHeight + 1) return;   // nothing to scroll
  cancelAnimationFrame(el._fling || 0);
  drag = { el, across, id: e.pointerId, start: across ? e.clientX : e.clientY, from: across ? el.scrollLeft : el.scrollTop,
    last: across ? e.clientX : e.clientY, at: performance.now(), v: 0, moving: false };
}, true);
addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const pos = drag.across ? e.clientX : e.clientY;
  const scale = stage.getBoundingClientRect().width / 720;
  if (!drag.moving) {
    if (Math.abs(pos - drag.start) < 8 * scale) return;
    drag.moving = true;
    drag.el.setPointerCapture(e.pointerId);   // the row under the finger is not tapped
  }
  const now = performance.now();
  const moved = (pos - drag.start) / scale;
  if (drag.across) drag.el.scrollLeft = drag.from - moved; else drag.el.scrollTop = drag.from - moved;
  if (now > drag.at) drag.v = 0.7 * drag.v + 0.3 * (-(pos - drag.last) / scale / (now - drag.at));
  drag.last = pos; drag.at = now;
}, true);
const endDrag = (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const { el, across, moving } = drag;
  let v = performance.now() - drag.at > 80 ? 0 : drag.v;   // px per ms
  drag = null;
  if (!moving) return;
  // Swallow the click that ends a drag, then let the list coast to a stop.
  const swallow = (c) => { c.stopPropagation(); c.preventDefault(); };
  addEventListener('click', swallow, { capture: true, once: true });
  setTimeout(() => removeEventListener('click', swallow, { capture: true }), 60);   // never eats a later tap
  let last = performance.now();
  const coast = (now) => {
    const dt = now - last;
    last = now;
    if (across) el.scrollLeft += v * dt; else el.scrollTop += v * dt;
    v *= Math.pow(0.995, dt);
    if (Math.abs(v) > 0.02) el._fling = requestAnimationFrame(coast);
  };
  el._fling = requestAnimationFrame(coast);
};
addEventListener('pointerup', endDrag, true);
addEventListener('pointercancel', endDrag, true);

// ---------------------------------------------------------------- screen saver and sleep
// After the chosen minutes with no touches, the Tipsy logo bounces around the circle.
// Later (Sleep, 1 hour by default) the screen goes completely black. Either way a touch
// wakes it to the start of the drink list. Neither starts during a pour or an update.

const SAVER_COLOURS = ['#ff7a1a', '#ffc857', '#8ce99a', '#5ec8ff', '#ff6fae'];
const BUSY = ['job', 'updating', 'welcome', 'hotspot', 'joining', 'measure', 'check', 'fix'];
let saverTimer = 0, sleepTimer = 0, saverFrame = 0;
const busy = () => BUSY.includes(S.current) || (S.job && S.job.status === 'running');

function armSaver() {
  if (S.saving) return;   // already showing: the sleep timer set at the last touch keeps running
  clearTimeout(saverTimer);
  clearTimeout(sleepTimer);
  const minutes = S.settings.screensaver_minutes, sleep = S.settings.sleep_minutes;
  if (minutes) saverTimer = setTimeout(startSaver, minutes * 60000);
  if (sleep) sleepTimer = setTimeout(startSleep, sleep * 60000);
}

function startSleep() {
  if (busy()) { sleepTimer = setTimeout(startSleep, 60000); return; }   // try again in a minute
  if (!S.saving) startSaver();
  if (!S.saving) return;
  S.sleeping = true;
  cancelAnimationFrame(saverFrame);   // nothing moves while asleep
  stage.classList.add('sleeping');
}

function startSaver() {
  if (busy()) { clearTimeout(saverTimer); saverTimer = setTimeout(startSaver, 60000); return; }
  S.saving = true;
  stage.classList.add('saving');
  saverEl.hidden = false;
  const logo = saverEl.firstElementChild;
  const radius = Math.max(logo.offsetWidth, logo.offsetHeight) / 2;
  const edge = 322 - radius;                 // how far the logo's middle may go from the centre
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const heading = Math.random() * Math.PI * 2;
  let x = 0, y = 0, vx = Math.cos(heading) * 75, vy = Math.sin(heading) * 75, colour = 0, last = performance.now();
  logo.style.setProperty('--saver', SAVER_COLOURS[0]);
  const step = (now) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!still) {
      x += vx * dt; y += vy * dt;
      const d = Math.hypot(x, y);
      if (d > edge) {
        // Bounce off the round edge like a ball, and change colour on each hit.
        const nx = x / d, ny = y / d, dot = vx * nx + vy * ny;
        vx -= 2 * dot * nx; vy -= 2 * dot * ny;
        x = nx * edge; y = ny * edge;
        colour = (colour + 1) % SAVER_COLOURS.length;
        logo.style.setProperty('--saver', SAVER_COLOURS[colour]);
      }
    }
    logo.style.transform = `translate(${x}px, ${y}px)`;
    saverFrame = requestAnimationFrame(step);
  };
  saverFrame = requestAnimationFrame(step);
}

function stopSaver(goHome = true) {
  if (!S.saving) return;
  S.saving = false;
  S.sleeping = false;
  cancelAnimationFrame(saverFrame);
  saverEl.hidden = true;
  stage.classList.remove('saving', 'sleeping');
  if (goHome && S.settings.setup_complete) { S.spirit = ''; S.homeId = null; Home(); }
  armSaver();
}

saverEl.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); stopSaver(); });

async function load() {
  const [state, drinks, pumps] = await Promise.all([get('/state'), get('/drinks'), get('/pumps')]);
  Object.assign(S, { drinks, pumps, settings: state.settings, wifi: state.wifi, url: state.url, version: state.version, update: state.update || {}, hardware: state.hardware || {}, task: state.task });
  fit();   // apply the saved Screen fit
}

function page(name, title, sub, body, foot, rerender) {
  show(name, h('div.screen.page',
    h('h1.title', title),
    sub && h('p.sub', sub),
    h('div.body', body),
    h('div.foot', foot),
  ), rerender);
}
const pill = (label, onclick, kind = '') => h('button.pill' + (kind ? '.' + kind : ''), { onclick }, label);
const row = (onclick, ...children) => h('button.row', { onclick }, children);

// ---------------------------------------------------------------------- home

function Home() {
  const drinks = S.drinks;
  const n = drinks.length;
  if (!n) {
    return show('home', h('div.screen.empty',
      h('h1.title', 'No drinks yet'),
      h('p.sub', 'Open the phone app to tell Tipsy what is on the pumps and build a menu.'),
      pill('Show phone app', () => PhoneQR(), 'go'),
      pill('Settings', Settings, 'quiet'),
    ), Home);
  }

  // The A to Z wheel. Drinks sorted by name spin past a highlighted card in the middle;
  // spirit buttons on top narrow the list; letters along the right edge jump through it.
  const spirits = [...new Set(S.drinks.flatMap((d) => d.spirits || []))].sort();
  if (S.spirit && !spirits.includes(S.spirit)) S.spirit = '';
  const list = drinks.filter((d) => !S.spirit || (d.spirits || []).includes(S.spirit))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  const count = list.length;
  const CENTER = 374, STEP = 113, OUTER = 54;          // px from the middle to the next rows
  const at = list.findIndex((d) => d.id === S.homeId);
  let p = at < 0 ? 0 : at;                             // wheel position, fractional while moving
  let shown = -1, frame = 0;
  const nearest = () => Math.max(0, Math.min(count - 1, Math.round(p)));

  const initial = (name) => { const c = name.trim().charAt(0).toUpperCase(); return c >= 'A' && c <= 'Z' ? c : '#'; };
  const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  const used = new Set(list.map((d) => initial(d.name)));
  const letterEls = LETTERS.map((k, i) => {
    const a = (-46 + i * (92 / 25)) * Math.PI / 180;
    return h('span.letter' + (used.has(k) ? '.has' : ''), { style: { left: `${360 + 322 * Math.cos(a) - 11}px`, top: `${360 + 322 * Math.sin(a) - 11}px` } }, k);
  });

  const rows = list.map((d) => h('div.wrow' + (d.ready ? '' : '.missing'), glassBadge(d, 56), h('span', d.name)));
  const card = h('button.wcard');
  const chips = h('div.chips',
    ['', ...spirits].map((sp) => h('button.chip' + (sp === S.spirit ? '.on' : ''), {
      onclick: () => { if (sp === S.spirit) return; S.spirit = sp; S.homeId = null; Home(); },
    }, sp || 'All')));

  // Distance from the middle for a row `a` steps away: wide near the card, closer further out.
  const away = (a) => (a <= 1 ? STEP * a : STEP + OUTER * (a - 1));
  const stepsAt = (px) => (px <= STEP ? px / STEP : 1 + (px - STEP) / OUTER);

  function layout() {
    rows.forEach((row, i) => {
      const off = i - p, a = Math.abs(off);
      if (a < 0.5 || a > 2.4) { row.style.display = 'none'; return; }
      row.style.display = '';
      const scale = a <= 1 ? 1 : 1 - 0.2 * Math.min(1, a - 1);
      const fade = a < 1 ? (a - 0.5) * 1.2 : a <= 2 ? 0.6 - 0.3 * (a - 1) : 0.3 * (2.4 - a) / 0.4;
      row.style.opacity = Math.max(0, fade);
      row.style.transform = `translate3d(0, ${CENTER + Math.sign(off) * away(a) - 28}px, 0) scale(${scale})`;
    });
    const i = nearest();
    if (i === shown) return;
    shown = i;
    const d = list[i];
    S.homeId = d.id;
    card.classList.toggle('missing', !d.ready);
    card.replaceChildren(glassBadge(d, 128), h('span.info',
      h('span.name' + (d.name.length > 16 ? '.long' : ''), d.name),
      h('span.ings', d.ingredients.map((x) => x.name).join(' · ')),
      d.ready ? h('span.oz', `${oz(d.total_oz)} · tap to pour`) : h('span.oz.warn', 'Needs ' + list_(d.missing)),
    ));
    const letter = initial(d.name);
    letterEls.forEach((el, k) => el.classList.toggle('on', LETTERS[k] === letter));
  }

  // A light spring carries the wheel to the drink it lands on.
  let velocity = 0;
  function springTo(target) {
    cancelAnimationFrame(frame);
    target = Math.max(0, Math.min(count - 1, target));
    let v = velocity, last = performance.now();
    const step = (now) => {
      const dt = Math.min(0.032, (now - last) / 1000);
      last = now;
      v += ((target - p) * 170 - v * 24) * dt;
      p += v * dt;
      if (Math.abs(target - p) < 0.002 && Math.abs(v) < 0.02) { p = target; layout(); return; }
      layout();
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  }

  function jumpToLetter(x, y) {
    const angle = Math.atan2(y - 360, x - 360) * 180 / Math.PI;
    const k = Math.max(0, Math.min(25, Math.round((angle + 46) / (92 / 25))));
    let i = list.findIndex((d) => initial(d.name) >= LETTERS[k] && initial(d.name) !== '#');
    if (i < 0) i = count - 1;
    if (Math.round(p) !== i) { cancelAnimationFrame(frame); velocity = 0; p = i; layout(); }
  }

  const screen = h('div.screen.wheel',
    h('h1.title', 'Pick a drink'),
    chips,
    h('div.wrows', rows),
    card,
    letterEls,
    h('button.gear', { onclick: Settings, 'aria-label': 'Settings' }, icon('gear', 30)),
  );

  let mode = '', startY = 0, startP = 0, startT = 0, lastY = 0, lastT = 0, moved = 0;
  const local = (e) => {
    const box = stage.getBoundingClientRect(), scale = box.width / 720;
    return [(e.clientX - box.left) / scale, (e.clientY - box.top) / scale];
  };
  screen.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button') && !e.target.closest('.wcard')) return;   // spirit buttons, settings
    const [x, y] = local(e);
    cancelAnimationFrame(frame);
    screen.setPointerCapture(e.pointerId);
    mode = Math.hypot(x - 360, y - 360) > 286 && x > 470 ? 'letters' : 'list';
    if (mode === 'letters') return jumpToLetter(x, y);
    startY = lastY = y; startP = p; startT = lastT = performance.now(); velocity = 0; moved = 0;
  });
  screen.addEventListener('pointermove', (e) => {
    if (!mode) return;
    const [x, y] = local(e);
    if (mode === 'letters') return jumpToLetter(x, y);
    const now = performance.now();
    moved = Math.max(moved, Math.abs(y - startY));
    p = startP - (y - startY) / STEP;
    if (p < 0) p *= 0.35; else if (p > count - 1) p = count - 1 + (p - count + 1) * 0.35;   // stretchy ends
    if (now > lastT) velocity = 0.6 * velocity + 0.4 * (-(y - lastY) / STEP / ((now - lastT) / 1000));
    lastY = y; lastT = now;
    layout();
  });
  const release = (e) => {
    if (!mode) return;
    const was = mode;
    mode = '';
    if (was === 'letters') { velocity = 0; return springTo(Math.round(p)); }
    const [x, y] = local(e);
    if (moved < 10 && performance.now() - startT < 500) {
      velocity = 0;
      if (y > 298 && y < 450 && x > 98 && x < 598) return Choose(list[nearest()]);
      const dy = y - CENTER;
      return springTo(Math.round(p + Math.sign(dy) * stepsAt(Math.abs(dy))));
    }
    if (performance.now() - lastT > 80) velocity = 0;
    springTo(Math.round(p + velocity * 0.28));
  };
  screen.addEventListener('pointerup', release);
  screen.addEventListener('pointercancel', release);

  show('home', screen, () => { if (!mode) Home(); });
  layout();
}

const list_ = (items) => list(items.map((m) => m.toLowerCase()));

// ---------------------------------------------------------------- pour a drink

// Before and after instructions: one step per line, shown on their own screen.
function HowTo(name, drink, eyebrow, title, text, foot) {
  const lines = text.split('\n').filter(Boolean);
  show(name, h('div.screen.howto' + (text.length > 150 ? '.long' : ''),
    h('p.sub', eyebrow),
    h('h1.title', title),
    h('ul.howto-steps', lines.map((line) => h('li', h('span.dot'), h('span', line)))),
    h('div.foot', foot),
  ));
}

function Prep(drink) {
  HowTo('prep', drink, drink.name, 'Get ready', drink.prep,
    [pill('Back', Home, 'quiet'), pill('Next', () => Choose(drink, true), 'go')]);
}

// The drink card: its glass on top, the name in the middle, the recipe, then Dispense.
function Choose(drink, prepared) {
  if (!drink.ready) return toast(`Load ${list_(drink.missing)} to pour this one.`, true);
  if (drink.prep && !prepared) return Prep(drink);
  const start = (size) => attempt(() => post('/pour', { drink_id: drink.id, size }), (job) => { onJob(job); });
  const ings = drink.ingredients.slice(0, 6);
  const long = drink.name.length > 18;
  const roomy = ings.length <= 4 && !long;
  show('choose', h('div.screen.card' + (roomy ? '' : '.tight'),
    h('button.back', { onclick: drink.prep ? () => Prep(drink) : Home, 'aria-label': 'Back' }, icon('back', 34)),
    glassBadge(drink, roomy ? 260 : 210),
    h('h1.title' + (long ? '.long' : ''), drink.name),
    h('p.sub', GLASS_NAMES[drink.glass_shape] || ''),
    h('ul.ings', ings.map((i, k) => h('li',
      h('span.dot', { style: { background: liquidColour(i.name, k), boxShadow: `0 0 8px ${liquidColour(i.name, k)}88` } }),
      h('b', oz(i.oz)), h('span', i.name)))),
    h('div.sizes',
      h('button.pill.go', { onclick: () => start('single') }, 'Dispense', h('small', oz(drink.total_oz))),
    ),
  ));
}

// After a pour: how to finish the drink by hand. OK goes on to the Enjoy screen.
function Finish(job, drink) {
  HowTo('finish', drink, (job.size === 'double' ? 'Double ' : '') + drink.name, 'Finish it', drink.finish,
    pill('OK', () => Result(job, true), 'go.wide'));
}

function Job() {
  const job = S.job;
  const drink = S.drinks.find((d) => d.id === job.drink_id);
  const steps = h('ul.steps');
  // A pour shows the drink's glass badge and real name; other pump jobs show a drop.
  const name = job.kind === 'pour' && drink ? drink.name : job.title;
  const long = name.length > 18;
  show('job', h('div.screen.job' + (long ? '.long' : ''),
    drink ? h('div.art', glassBadge(drink, long ? 150 : 180)) : h('div.art.none', icon('drop', 110)),
    h('h1.title', name),
    steps,
    h('button.pill.stop', { onclick: () => attempt(() => post('/stop'), (r) => onJob(r.job)) }, 'Stop'),
  ), null);

  const draw = () => {
    if (S.current !== 'job' || !S.job) return;
    let rows = S.job.steps;
    if (rows.length > 5) {
      const open = rows.filter((s) => s.state !== 'done');
      rows = open.concat(rows.filter((s) => s.state === 'done')).slice(0, 5);
    }
    steps.replaceChildren(...rows.map((s) => {
      const left = Math.max(0, Math.ceil(s.seconds * (1 - s.progress)));
      const tail = s.state === 'running' ? `${left} s` : s.oz ? oz(s.oz) : `pump ${s.pump}`;
      return h('li.' + s.state, h('span.dot'), h('span', s.label), h('em', tail));
    }));
  };
  draw();
  Job.draw = draw;
}

function Result(job, finished) {
  const ok = job.status === 'done';
  if (!finished) {
    // The ring flashes the moment the pumps finish.
    stage.classList.remove('flash');
    if (ok) { void stage.offsetWidth; stage.classList.add('flash'); }
  }
  if (ok && job.kind === 'pour' && !finished) {
    const drink = S.drinks.find((d) => d.id === job.drink_id);
    if (drink && drink.finish) return Finish(job, drink);
  }
  const next = S.afterJob;
  S.afterJob = null;
  const word = ok ? (job.kind === 'pour' ? 'Enjoy' : 'Done') : job.status === 'error' ? 'Pump error' : 'Stopped';
  show('result', h('div.screen.result' + (ok ? '' : '.stopped'),
    h('div', { html: `<svg class="mark" viewBox="0 0 124 124"><path d="${ok ? 'M30 62l22 22 44-48' : 'M38 38l48 48M86 38l-48 48'}"/></svg>` }),
    h('h1.title', word),
    job.kind === 'pour' && h('p.sub', ok ? (S.drinks.find((d) => d.id === job.drink_id) || job).name || job.title : 'All pumps are off.'),
  ));
  setTimeout(() => {
    if (S.current !== 'result') return;
    // After Stop on a pump job (priming), go straight back to that pump too.
    const back = next && (ok || (job.status === 'stopped' && job.kind !== 'pour'));
    if (back) next(); else if (S.settings.setup_complete === false && !S.drinks.length) Welcome(); else Home();
  }, next && job.status !== 'error' && (ok || job.kind !== 'pour') ? 1100 : 2600);
}

function onJob(job) {
  S.job = job;
  S.jobAt = performance.now();
  if (!job) return;
  const key = job.id + job.status;
  if (job.status === 'running') {
    stopSaver(false);   // a pour started from the phone wakes the screen
    if (S.current !== 'job') Job(); else if (Job.draw) Job.draw();
    startRing();
  } else if (S.seenJob !== key && S.current === 'job') {
    Result(job);
  }
  S.seenJob = key;
}

let ringFrame = 0;
function startRing() {
  cancelAnimationFrame(ringFrame);
  const tick = () => {
    const running = S.job && S.job.status === 'running';
    ringFill.style.strokeDashoffset = RING * (1 - liveProgress(S.job, S.jobAt));
    if (running) ringFrame = requestAnimationFrame(tick);
  };
  tick();
}

// ------------------------------------------------------------------ settings

function Settings() {
  const wifi = S.wifi;
  page('settings', 'Settings', null,
    h('div.rows',
      S.hardware.fixable && h('button.row.on', { onclick: FixPumps }, icon('bottle', 30), h('span.grow', 'Fix pumps'), h('small.new', 'Offline')),
      row(() => Wifi(), wifiBars(wifi.connected ? 90 : 0, 30), h('span.grow', 'Wi-Fi'), h('small', wifi.hotspot ? 'Setup hotspot' : wifi.ssid || (wifi.connected ? 'Wired' : 'Not connected'))),
      row(() => PhoneQR(), icon('phone', 30), h('span.grow', 'Phone app')),
      row(Pumps, icon('bottle', 30), h('span.grow', 'Pumps'), h('small', `${S.pumps.filter((p) => p.ingredient).length} loaded`)),
      row(() => Confirm('Empty lines', 'Each loaded pump runs backwards for 10 seconds, sending what is in the tubes back to the bottles.', 'clean', 10), icon('drop', 30), h('span.grow', 'Empty lines')),
      row(() => Confirm('Flush with water', 'Put every intake tube in warm water and a large glass under the spout. Each loaded pump runs for 15 seconds.', 'flush', 15), icon('drop', 30), h('span.grow', 'Flush with water')),
      row(Speed, icon('glass', 30), h('span.grow', 'Pour speed'), h('small', `${S.settings.seconds_per_oz} s per oz`)),
      row(ScreenFit, icon('phone', 30), h('span.grow', 'Screen fit'), h('small', `${S.settings.screen_zoom || 100}%`)),
      row(SaverTime, icon('spark', 30), h('span.grow', 'Screen saver'), h('small', S.settings.screensaver_minutes ? `${S.settings.screensaver_minutes} min` : 'Off')),
      row(SleepTime, icon('power', 30), h('span.grow', 'Sleep'), h('small', sleepShort(S.settings.sleep_minutes))),
      row(() => PumpCheck(), icon('check', 30), h('span.grow', 'Pump check')),
      row(() => Update(), icon('spark', 30), h('span.grow', 'Update'), h('small' + (S.update.available ? '.new' : ''), S.update.available ? 'Available' : '')),
      row(Power, icon('power', 30), h('span.grow', 'Power')),
    ),
    pill('Done', S.drinks.length || S.settings.setup_complete ? Home : Welcome, 'go'),
    Settings);
}

function Confirm(title, note, kind, seconds) {
  const loaded = S.pumps.filter((p) => p.ingredient).length;
  page('confirm', title, null,
    [h('p.note', loaded ? note : 'No pumps are loaded yet. Assign ingredients under Pumps first.')],
    [pill('Back', Settings), h('button.pill.go', { disabled: !loaded, onclick: () => attempt(() => post('/pumps/run', { kind, pumps: 'loaded', seconds }), (job) => { S.afterJob = Settings; onJob(job); }) }, 'Start')]);
}

function Speed() {
  let value = S.settings.seconds_per_oz;
  const out = h('output');
  const paint = () => out.replaceChildren(value.toFixed(1), h('small', 'seconds per ounce'));
  let timer;
  const change = (by) => {
    value = Math.max(1, Math.min(30, Math.round((value + by) * 2) / 2));
    paint();
    clearTimeout(timer);
    timer = setTimeout(() => attempt(() => put('/settings', { seconds_per_oz: value }), (s) => (S.settings = s)), 400);
  };
  const flip = h('button.row', { onclick: () => attempt(() => put('/settings', { invert_direction: !S.settings.invert_direction }), (s) => { S.settings = s; Speed(); }) },
    h('span.grow', 'Reverse all pumps'), h('small', S.settings.invert_direction ? 'On' : 'Off'));
  paint();
  page('speed', 'Pour speed', 'For pumps that are not calibrated',
    [h('div.stepper', h('button', { onclick: () => change(-0.5), 'aria-label': 'Less' }, icon('minus', 40)), out, h('button', { onclick: () => change(0.5), 'aria-label': 'More' }, icon('plus', 40))), flip],
    pill('Back', Settings));
}

// Screen fit: grow or shrink the whole layout, and nudge it, until the orange ring
// sits right at the edge of the glass. Changes show straight away and are saved.
function ScreenFit() {
  const now = { zoom: S.settings.screen_zoom || 100, x: S.settings.screen_x || 0, y: S.settings.screen_y || 0 };
  const out = h('output');
  let timer;
  const apply = () => {
    S.settings = { ...S.settings, screen_zoom: now.zoom, screen_x: now.x, screen_y: now.y };
    fit();
    out.replaceChildren(`${now.zoom}%`, h('small', 'size'));
    clearTimeout(timer);
    timer = setTimeout(() => attempt(() => put('/settings', { screen_zoom: now.zoom, screen_x: now.x, screen_y: now.y }), (s) => { S.settings = s; }), 500);
  };
  const size = (by) => { now.zoom = Math.max(70, Math.min(150, now.zoom + by)); apply(); };
  const move = (dx, dy) => { now.x = Math.max(-120, Math.min(120, now.x + dx)); now.y = Math.max(-120, Math.min(120, now.y + dy)); apply(); };
  const arrow = (label, dx, dy, rot) => h('button.nudge', { onclick: () => move(dx, dy), 'aria-label': label },
    h('span', { style: { transform: `rotate(${rot}deg)` } }, icon('back', 26)));
  apply();
  page('screen-fit', 'Screen fit', 'Make the orange ring meet the edge of the glass',
    [h('div.stepper', h('button', { onclick: () => size(-1), 'aria-label': 'Smaller' }, icon('minus', 40)), out, h('button', { onclick: () => size(1), 'aria-label': 'Bigger' }, icon('plus', 40))),
      h('div.nudges', arrow('Move up', 0, -2, 90), h('div', arrow('Move left', -2, 0, 0), arrow('Move right', 2, 0, 180)), arrow('Move down', 0, 2, 270)),
      h('p.note.small', `Screen reported by the Pi: ${innerWidth} × ${innerHeight}. `,
        h('button.linkish', { onclick: () => { now.zoom = 100; now.x = 0; now.y = 0; apply(); } }, 'Reset'))],
    pill('Done', Settings));
}

// A page that picks a number of minutes from a short list, for the screen saver and sleep.
function MinutesPage(name, title, sub, key, choices, word, tryIt) {
  // A value set on the phone that is not in the list is added, so the page shows it as it is.
  if (!choices.includes(S.settings[key])) choices = [...choices, S.settings[key]].sort((a, b) => a - b);
  let at = choices.indexOf(S.settings[key]);
  const out = h('output');
  const paint = () => { const [big, small] = word(choices[at]); out.replaceChildren(big, h('small', small)); };
  let timer;
  const change = (by) => {
    at = Math.max(0, Math.min(choices.length - 1, at + by));
    paint();
    clearTimeout(timer);
    timer = setTimeout(() => attempt(() => put('/settings', { [key]: choices[at] }), (s) => { S.settings = s; armSaver(); }), 400);
  };
  paint();
  page(name, title, sub,
    [h('div.stepper', h('button', { onclick: () => change(-1), 'aria-label': 'Sooner' }, icon('minus', 40)), out, h('button', { onclick: () => change(1), 'aria-label': 'Later' }, icon('plus', 40))),
      h('button.row', { onclick: tryIt }, h('span.grow', 'Try it now'))],
    pill('Back', Settings));
}

const minutesWord = (m) => (m ? [String(m), m === 1 ? 'minute' : 'minutes'] : ['Off', 'never starts']);
const sleepWord = (m) => {
  if (!m) return ['Never', 'the screen stays on'];
  if (m < 60) return [String(m), 'minutes'];
  const hours = m / 60;
  return [String(hours), hours === 1 ? 'hour' : 'hours'];
};
const sleepShort = (m) => (!m ? 'Never' : m < 60 ? `${m} min` : `${m / 60} h`);

function SaverTime() {
  MinutesPage('saver-time', 'Screen saver', 'Starts after this long with no touches',
    'screensaver_minutes', [0, 1, 2, 3, 5, 10, 15, 20, 30, 45, 60], minutesWord, () => startSaver());
}

function SleepTime() {
  MinutesPage('sleep-time', 'Sleep', 'The screen goes black after this long with no touches. A tap wakes it.',
    'sleep_minutes', [0, 15, 30, 45, 60, 90, 120, 180, 240, 360, 480], sleepWord, () => startSleep());
}

async function Update(checkNow) {
  if (checkNow) {
    page('update', 'Update', 'Checking GitHub', [h('div.spinner')], []);
    S.update = await attempt(() => post('/update/check')) || S.update;
    if (S.current !== 'update') return;
  }
  const u = S.update;
  const version = u.current ? `Installed version ${u.current}, ${u.current_date}` : null;
  if (u.available) {
    return page('update', 'Update ready', version,
      [h('p.note', u.notes.slice(0, 3).join('. ') || 'A new version of Tipsy is available.'),
        h('p.note', 'Tipsy downloads it and restarts. Your drinks and settings are kept.')],
      [pill('Later', Settings), pill('Update', () => attempt(() => post('/update/install'), (t) => { S.task = t; Updating(); }), 'go')]);
  }
  page('update', 'Update', version,
    [h('p.big', u.supported === false ? 'Not available' : u.error ? 'Could not check' : 'Up to date'),
      (u.error || u.supported === false) && h('p.note', u.error || 'Updates need Tipsy to be installed with git clone.')],
    [pill('Back', Settings), h('button.pill.go', { disabled: u.supported === false, onclick: () => Update(true) }, 'Check now')]);
}

async function PumpCheck(signals) {
  page('check', signals ? 'Signal test' : 'Pump check', signals ? 'Pulsing each pump' : 'Checking', [h('div.spinner')], []);
  const report = await attempt(() => (signals ? post('/diagnostics/signals') : get('/diagnostics')));
  if (S.current !== 'check') return;
  if (!report) return Settings();
  const words = { ok: 'OK', fail: 'Problem', warn: 'Warning', info: '' };
  const order = ['fail', 'warn', 'ok', 'info'];   // problems first
  const list = () => page('check', signals ? 'Signal test' : 'Pump check', report.headline,
    h('div.rows', [...report.checks].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status)).map((c) => h('button.row' + (c.status === 'fail' ? '.on' : ''), { onclick: () => detail(c) },
      h('span.grow', c.name), h('small.s-' + c.status, words[c.status])))),
    [pill('Back', Settings), signals ? pill('Again', () => PumpCheck(true)) : pill('Test signals', () => Confirm2())]);
  const detail = (c) => page('check', c.name.length > 16 ? 'Detail' : c.name, null,
    [h('p.note.small', c.detail), c.fix && h('p.note.small.fix', c.fix)], pill('Back', list));
  const Confirm2 = () => page('check', 'Signal test', null,
    [h('p.note', 'Each pump switches on for a moment while Tipsy reads the pins back. Pumps twitch and may drip. Put a glass under the spout.')],
    [pill('Back', list), pill('Start', () => PumpCheck(true), 'go')]);
  list();
}

function FixPumps() {
  page('fix', 'Fix pumps', null,
    [h('p.note', S.hardware.reason || 'The pumps are not connected.'), h('p.note', 'Tipsy can install what is missing. It needs Wi-Fi.')],
    [pill('Back', Settings), pill('Fix', () => attempt(() => post('/hardware/repair'), (t) => { S.task = t; Updating(); }), 'go')]);
}

function Updating() {
  const t = S.task || {};
  const fixing = t.kind === 'repair';
  if (t.status === 'error') { toast(t.error, true); return fixing ? FixPumps() : Update(); }
  const key = t.status + t.message;
  if (S.current === 'updating' && Updating.key === key) return;
  Updating.key = key;
  page('updating', fixing ? 'Fix pumps' : t.status === 'done' ? 'Updated' : 'Updating', t.status === 'done' || fixing ? null : 'Do not switch Tipsy off', [t.status !== 'done' && h('div.spinner'), h('p.note', t.message || 'Starting')],
    t.status === 'done' ? pill('Done', Settings) : []);
}

function Power() {
  const armed = {};
  const button = (label, action) => {
    const el = pill(label, () => {
      if (!armed[action]) { armed[action] = true; el.textContent = 'Tap again to confirm'; el.classList.add('stop'); return; }
      attempt(() => post('/system/' + action), () => toast(action === 'restart' ? 'Restarting' : 'Shutting down'));
    });
    el.style.width = '330px';
    return el;
  };
  page('power', 'Power', null, [button('Restart', 'restart'), button('Shut down', 'shutdown')], pill('Back', Settings));
}

function PhoneQR(setup) {
  const img = h('img', { src: '/api/qr.svg?kind=app&t=' + Date.now(), alt: 'QR code' });
  page('qr', setup ? 'Finish on phone' : 'Phone app',
    'Scan with your phone camera. Your phone must be on the same Wi-Fi.',
    [h('div.qr', { style: { width: '236px', height: '236px' } }, img), h('p.url', S.url.replace('http://', ''))],
    setup
      ? pill('Skip setup', () => attempt(() => put('/settings', { setup_complete: true }), (s) => { S.settings = s; Home(); }), 'quiet')
      : pill('Done', S.settings.setup_complete || S.drinks.length ? Settings : Welcome),
    () => { if (setup && S.settings.setup_complete) Home(); });
}

// --------------------------------------------------------------------- pumps

function Pumps() {
  page('pumps', 'Pumps', null,
    h('div.rows', S.pumps.map((p) => h('button.row' + (p.ingredient ? '' : '.empty-slot'), { onclick: () => Pump(p.id) },
      h('span.num', p.id), h('span.grow', p.ingredient || 'Empty'),
      p.seconds_per_oz && h('small', `${p.seconds_per_oz} s per oz`)))),
    pill('Back', Settings), Pumps);
}

function Pump(id) {
  const p = S.pumps[id - 1];
  // Prime: runs for up to 20 seconds. Tap Stop once liquid comes out; nothing yet? Prime again.
  const prime = () => attempt(() => post('/pumps/run', { kind: 'prime', pumps: [id], seconds: 20 }), (job) => { S.afterJob = () => Pump(id); onJob(job); });
  page('pump', `Pump ${id}`, p.seconds_per_oz ? `Calibrated: 1 oz in ${p.seconds_per_oz} seconds` : 'Not calibrated',
    [h('p.big', p.ingredient || 'Empty'),
      h('div', { style: { display: 'flex', gap: '12px', flexWrap: 'wrap', justifyContent: 'center' } },
        pill('Change', () => Pick(id)), pill('Prime 20 s', prime, 'go'), pill('Calibrate', () => Calibrate(id)))],
    pill('Back', Pumps), () => Pump(id));
}

async function Pick(id) {
  const current = S.pumps[id - 1].ingredient.toLowerCase();
  const names = await attempt(() => get('/ingredients')) || [];
  const choose = (name) => attempt(() => put('/pumps/' + id, { ingredient: name }), async () => { await load(); Pump(id); });
  page('pick', `Pump ${id}`, 'Type a custom name in the phone app',
    h('div.rows',
      h('button.row' + (current ? '' : '.on'), { onclick: () => choose('') }, h('span.grow', 'Empty')),
      names.map((n) => h('button.row' + (n.toLowerCase() === current ? '.on' : ''), { onclick: () => choose(n) }, h('span.grow', n)))),
    pill('Back', () => Pump(id)));
  const on = viewEl.lastElementChild.querySelector('.row.on');
  if (on) on.scrollIntoView({ block: 'center' });
}

function Calibrate(id) {
  const SECONDS = 10;
  const start = () => attempt(() => post('/pumps/run', { kind: 'test', pumps: [id], seconds: SECONDS }), (job) => { S.afterJob = () => Measure(id, SECONDS); onJob(job); });
  page('calibrate', 'Calibrate', `Pump ${id}`,
    [h('p.note', `Prime the line first. Then put a measuring glass under the spout. Pump ${id} runs for ${SECONDS} seconds and you tell Tipsy how much came out.`)],
    [pill('Back', () => Pump(id)), pill('Start', start, 'go')]);
}

function Measure(id, seconds) {
  const p = S.pumps[id - 1];
  let value = Math.round((seconds / p.effective_seconds_per_oz) * 10) / 10;
  const out = h('output');
  const paint = () => out.replaceChildren(value.toFixed(1), h('small', 'ounces in the glass'));
  const change = (by) => { value = Math.max(0.1, Math.min(20, Math.round((value + by) * 10) / 10)); paint(); };
  const hold = (by) => {
    let timer;
    const stop = () => clearInterval(timer);
    return { onpointerdown: () => { change(by); timer = setInterval(() => change(by), 110); }, onpointerup: stop, onpointerleave: stop, onpointercancel: stop };
  };
  paint();
  page('measure', 'How much came out?', null,
    [h('div.stepper', h('button', { ...hold(-0.1), 'aria-label': 'Less' }, icon('minus', 40)), out, h('button', { ...hold(0.1), 'aria-label': 'More' }, icon('plus', 40)))],
    [pill('Cancel', () => Pump(id)), pill('Save', () => attempt(() => post(`/pumps/${id}/calibrate`, { seconds, measured_oz: value }), async (pump) => {
      await load(); toast(`Pump ${id} pours 1 oz in ${pump.seconds_per_oz} s`); Pump(id);
    }), 'go')]);
}

// --------------------------------------------------------------------- wi-fi

async function Wifi(setup) {
  const back = setup ? Welcome : Settings;
  page('wifi', 'Wi-Fi', 'Looking for networks', [h('div.spinner')], pill('Back', back));
  const networks = await attempt(() => get('/wifi/scan'));
  if (S.current !== 'wifi') return;
  if (!networks) return page('wifi', 'Wi-Fi', null, [h('p.note', 'Tipsy could not scan for networks.')], [pill('Back', back), pill('Try again', () => Wifi(setup), 'go')]);
  const pick = (net) => {
    if (net.active) return toast(`Already on ${net.ssid}`);
    if (net.secure) return Keys(net.ssid, setup);
    Join(net.ssid, '', setup);
  };
  page('wifi', 'Wi-Fi', networks.length ? null : 'No networks in range',
    h('div.rows', networks.map((net) => h('button.row' + (net.active ? '.on' : ''), { onclick: () => pick(net) },
      wifiBars(net.signal, 30), h('span.grow', net.ssid), net.active ? h('small', 'Connected') : net.secure && icon('lock', 24)))),
    [pill('Back', back), pill('Use phone', () => Hotspot(setup))]);
}

async function Join(ssid, password, setup) {
  page('joining', 'Joining', ssid, [h('div.spinner')], []);
  try {
    S.wifi = await post('/wifi/connect', { ssid, password });
    await load();
    toast(`Connected to ${ssid}`);
    if (setup) PhoneQR(true); else Settings();
  } catch (error) {
    toast(error.message, true);
    if (password) Keys(ssid, setup, password); else Wifi(setup);
  }
}

const LAYERS = {
  abc: ['qwertyuiop', 'asdfghjkl', '⇧zxcvbnm⌫'],
  ABC: ['QWERTYUIOP', 'ASDFGHJKL', '⇧ZXCVBNM⌫'],
  '123': ['1234567890', '-/:;()$&@', '↹.,?!\'"#⌫'],
  '#+=': ['[]{}%^*+=_', '\\|~<>`€£¥', '↹.,?!\'"#⌫'],
};

function Keys(ssid, setup, initial = '') {
  let text = initial, layer = 'abc', visible = true;
  const shown = h('bdi');
  const keys = h('div.keys');
  const peek = h('button.peek', { onclick: () => { visible = !visible; paint(); } });
  const paint = () => {
    shown.textContent = visible ? text : '•'.repeat(text.length);
    peek.textContent = visible ? 'Hide' : 'Show';
  };
  const press = (k) => {
    if (k === '⌫') text = text.slice(0, -1);
    else if (k === '⇧') { layer = layer === 'abc' ? 'ABC' : 'abc'; build(); }
    else if (k === '↹') { layer = layer === '123' ? '#+=' : '123'; build(); }
    else if (k === 'mode') { layer = layer === 'abc' || layer === 'ABC' ? '123' : 'abc'; build(); }
    else if (k === 'join') { if (text.length < 8) return toast('Wi-Fi passwords have at least 8 characters.', true); return Join(ssid, text, setup); }
    else { text += k; if (layer === 'ABC') { layer = 'abc'; build(); } }
    paint();
  };
  // Keys act on touch-down, which feels far quicker than waiting for a click.
  const key = (k, label, cls = '') => h('button.key' + cls, { onpointerdown: (e) => { e.preventDefault(); press(k); } }, label || k);
  const build = () => {
    const rows = LAYERS[layer].map((r) => h('div.kr', [...r].map((c) =>
      c === '⇧' ? key('⇧', '⇧', '.wide' + (layer === 'ABC' ? '.on' : '')) :
      c === '⌫' ? key('⌫', '⌫', '.wide') :
      c === '↹' ? key('↹', layer === '123' ? '#+=' : '123', '.wide') : key(c))));
    rows.push(h('div.kr', key('mode', layer === 'abc' || layer === 'ABC' ? '123' : 'abc', '.wide'), key(' ', 'space', '.space'), key('join', 'Join', '.join')));
    keys.replaceChildren(...rows);
  };
  build(); paint();
  show('keys', h('div.screen.keys-screen',
    h('p.sub', `Password for ${ssid}`),
    h('div.field', h('div.text', shown), peek),
    keys,
    pill('Cancel', () => Wifi(setup), 'quiet.cancel'),
  ));
}

async function Hotspot(setup) {
  page('hotspot', 'Set up by phone', 'Starting the setup network', [h('div.spinner')], []);
  const state = await attempt(() => post('/wifi/hotspot', { on: true }));
  if (!state) return Wifi(setup);
  S.wifi = state;
  const off = () => attempt(() => post('/wifi/hotspot', { on: false }), async () => { await load(); Wifi(setup); });
  const second = async () => {
    await load();
    page('hotspot', 'Step 2 of 2', 'Now scan this to open Tipsy and choose your Wi-Fi',
      [h('div.qr', { style: { width: '236px', height: '236px' } }, h('img', { src: '/api/qr.svg?kind=app&t=' + Date.now(), alt: 'QR code' })), h('p.url', S.url.replace('http://', ''))],
      [pill('Back', first), pill('Turn off', off)]);
  };
  const first = () => page('hotspot', 'Step 1 of 2', `Scan to join ${state.hotspot_ssid}`,
    [h('div.qr', { style: { width: '236px', height: '236px' } }, h('img', { src: '/api/qr.svg?kind=wifi', alt: 'QR code' })), h('p.url', `Password: ${state.hotspot_password}`)],
    [pill('Turn off', off), pill('Next', second, 'go')]);
  first();
}

// ------------------------------------------------------------------- welcome

function Welcome() {
  const online = S.wifi.connected;
  show('welcome', h('div.screen.welcome',
    h('h1.title', 'Tipsy'),
    h('p.sub', online ? 'Let’s stock your bar.' : 'Let’s get you connected.'),
    online ? pill('Set up on my phone', () => PhoneQR(true), 'go') : pill('Connect Wi-Fi', () => Wifi(true), 'go'),
    pill('Skip setup', () => attempt(() => put('/settings', { setup_complete: true }), (s) => { S.settings = s; Home(); }), 'quiet'),
  ), () => { if (S.settings.setup_complete) Home(); });
}

// ---------------------------------------------------------------------- boot

async function boot() {
  try {
    await load();
  } catch {
    show('offline', h('div.screen.empty', h('div.spinner'), h('p.sub', 'Starting Tipsy')));
    return setTimeout(boot, 1500);
  }
  if (S.settings.setup_complete) Home(); else Welcome();
  listen(async (state) => {
    if (state.version !== S.version) {
      const quiet = ['keys', 'joining', 'measure', 'hotspot', 'job', 'result', 'update', 'updating', 'fix', 'check'];
      await load().catch(() => {});
      if (!S.saving) armSaver();   // the screen saver time may have changed on the phone
      if (S.rerender && !quiet.includes(S.current) && !S.saving) S.rerender();
    }
    S.task = state.task;
    if (S.current === 'updating') Updating();
    onJob(state.job);
  });
}
boot();
