// Tipsy touchscreen UI for the 720 x 720 round display.
import { h, get, post, put, listen, liveProgress, icon, wifiBars, oz, list } from '/shared/ui.js';

const stage = document.getElementById('stage');
const viewEl = document.getElementById('view');
const ringFill = document.querySelector('#ring .fill');
const toastEl = document.getElementById('toast');
const RING = 2156;   // circumference of the ring, r = 343

const S = {
  drinks: [], pumps: [], settings: {}, wifi: {}, url: '', update: {}, hardware: {}, task: null,
  version: -1, job: null, jobAt: 0, seenJob: null,
  index: 0,            // which drink the carousel is on
  current: '',         // name of the screen being shown
  afterJob: null,      // where to go when the running job ends (calibration)
  rerender: null,      // redraws the current screen when data changes
};

// Scale the stage to fit when previewed on a bigger or smaller screen. On the device it is 1.
function fit() {
  stage.style.setProperty('--fit', Math.min(innerWidth, innerHeight) / 720);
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
function toast(message, bad) {
  toastEl.textContent = message;
  toastEl.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastEl.className = bad ? 'bad' : ''), 3200);
}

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
  clearTimeout(idleTimer);
  if (!['home', 'job', 'welcome', 'updating'].includes(S.current)) {
    idleTimer = setTimeout(() => { if (S.settings.setup_complete) Home(); }, 120000);
  }
}
addEventListener('pointerdown', bump, true);

async function load() {
  const [state, drinks, pumps] = await Promise.all([get('/state'), get('/drinks'), get('/pumps')]);
  Object.assign(S, { drinks, pumps, settings: state.settings, wifi: state.wifi, url: state.url, version: state.version, update: state.update || {}, hardware: state.hardware || {}, task: state.task });
  if (S.index >= drinks.length) S.index = 0;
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

  const SPACING = 330;
  let p = Math.min(S.index, n - 1);     // carousel position, fractional while moving
  let shown = -1;
  let frame = 0;

  const slides = drinks.map((d) => h('div.slide' + (d.ready ? '' : '.missing'), h('img', { alt: '', decoding: 'async' })));
  const name = h('div.name');
  const dots = h('div.count', n <= 14 ? drinks.map(() => h('i')) : null);
  const track = h('div.track', slides);

  const wrap = (off) => (n < 3 ? off : ((off + n / 2) % n + n) % n - n / 2);
  const nearest = () => ((Math.round(p) % n) + n) % n;

  function layout() {
    slides.forEach((slide, i) => {
      const off = wrap(i - p);
      const far = Math.abs(off);
      if (far > 1.6) { slide.style.display = 'none'; return; }
      const img = slide.firstChild;
      if (!img.src) img.src = drinks[i].image;
      slide.style.display = '';
      slide.style.opacity = 1 - Math.min(1, far) * 0.78;
      slide.style.zIndex = far < 0.5 ? 2 : 1;
      slide.style.transform = `translate3d(${off * SPACING}px,${Math.min(1, far) * 26}px,0) scale(${1 - Math.min(1, far) * 0.46})`;
    });
    const i = nearest();
    if (i !== shown) {
      shown = i;
      const d = drinks[i];
      name.replaceChildren(
        h('h1.title', d.fun_name),
        d.ready
          ? h('p.sub', d.fun_name === d.name ? oz(d.total_oz) : `${d.name}, ${oz(d.total_oz)}`)
          : h('p.sub.warn', 'Needs ' + list(d.missing.map((m) => m.toLowerCase()))),
      );
      name.classList.remove('swap');
      void name.offsetWidth;
      name.classList.add('swap');
      [...dots.children].forEach((dot, k) => dot.classList.toggle('on', k === i));
    }
  }

  // A light spring carries the carousel to the drink it lands on.
  function springTo(target) {
    cancelAnimationFrame(frame);
    let v = velocity;
    let last = performance.now();
    const step = (now) => {
      const dt = Math.min(0.032, (now - last) / 1000);
      last = now;
      v += ((target - p) * 190 - v * 23) * dt;
      p += v * dt;
      if (Math.abs(target - p) < 0.002 && Math.abs(v) < 0.02) {
        p = ((target % n) + n) % n;
        S.index = p;
        layout();
        return;
      }
      layout();
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  }

  let startX = 0, startP = 0, startT = 0, lastX = 0, lastT = 0, velocity = 0, dragging = false;
  track.addEventListener('pointerdown', (e) => {
    cancelAnimationFrame(frame);
    track.setPointerCapture(e.pointerId);
    dragging = true;
    startX = lastX = e.clientX; startP = p; startT = lastT = performance.now(); velocity = 0;
  });
  track.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const scale = stage.getBoundingClientRect().width / 720;
    const now = performance.now();
    p = startP - (e.clientX - startX) / scale / SPACING;
    if (n < 3) p = Math.max(-0.25, Math.min(n - 0.75, p));
    if (now > lastT) velocity = 0.6 * velocity + 0.4 * (-(e.clientX - lastX) / scale / SPACING / ((now - lastT) / 1000));
    lastX = e.clientX; lastT = now;
    layout();
  });
  const release = (e) => {
    if (!dragging) return;
    dragging = false;
    const scale = stage.getBoundingClientRect().width / 720;
    const moved = (e.clientX - startX) / scale;
    if (Math.abs(moved) < 10 && performance.now() - startT < 500) {
      // A tap: the middle picks this drink, the sides step through the menu.
      const box = stage.getBoundingClientRect();
      const x = (e.clientX - box.left) / scale - 360;
      velocity = 0;
      if (Math.abs(x) < 170) { p = Math.round(startP); S.index = nearest(); layout(); return Choose(drinks[nearest()]); }
      if (n > 1) return springTo(Math.round(startP) + Math.sign(x));
      return springTo(Math.round(startP));
    }
    if (performance.now() - lastT > 80) velocity = 0;
    let target = Math.round(p + velocity * 0.16);
    target = Math.max(Math.round(startP) - 1, Math.min(Math.round(startP) + 1, target));
    if (n < 3) target = Math.max(0, Math.min(n - 1, target));
    springTo(target);
  };
  track.addEventListener('pointerup', release);
  track.addEventListener('pointercancel', release);

  show('home', h('div.screen.home',
    h('button.gear', { onclick: Settings, 'aria-label': 'Settings' }, icon('gear', 38)),
    track, name, dots,
  ), () => { if (!dragging) Home(); });
  layout();
}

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
  HowTo('prep', drink, drink.fun_name, 'Get ready', drink.prep,
    [pill('Back', Home, 'quiet'), pill('Next', () => Choose(drink, true), 'go')]);
}

function Choose(drink, prepared) {
  if (!drink.ready) return toast(`Load ${list(drink.missing.map((m) => m.toLowerCase()))} to pour this one.`, true);
  if (drink.prep && !prepared) return Prep(drink);
  const start = (size) => attempt(() => post('/pour', { drink_id: drink.id, size }), (job) => { onJob(job); });
  show('choose', h('div.screen.choose',
    h('h1.title', drink.fun_name),
    h('ul.recipe', drink.ingredients.slice(0, 6).map((i) => h('li', h('b', oz(i.oz)), h('span', i.name)))),
    h('div.sizes',
      h('button.pill.go', { onclick: () => start('single') }, 'Single', h('small', oz(drink.total_oz))),
      h('button.pill', { onclick: () => start('double') }, 'Double', h('small', oz(drink.total_oz * 2))),
    ),
    pill('Back', drink.prep ? () => Prep(drink) : Home, 'quiet.back'),
  ));
}

// After a pour: how to finish the drink by hand. OK goes on to the Enjoy screen.
function Finish(job, drink) {
  HowTo('finish', drink, (job.size === 'double' ? 'Double ' : '') + drink.fun_name, 'Finish it', drink.finish,
    pill('OK', () => Result(job, true), 'go.wide'));
}

function Job() {
  const job = S.job;
  const drink = S.drinks.find((d) => d.id === job.drink_id);
  const steps = h('ul.steps');
  const verb = job.kind === 'pour' ? (job.size === 'double' ? 'Double ' : '') + job.title : job.title;
  show('job', h('div.screen.job',
    drink ? h('div.art', h('img', { src: drink.thumb, alt: '' })) : h('div.art.none', icon('drop', 110)),
    h('h1.title', verb),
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
    job.kind === 'pour' && h('p.sub', ok ? job.title : 'All pumps are off.'),
  ));
  setTimeout(() => {
    if (S.current !== 'result') return;
    if (ok && next) next(); else if (S.settings.setup_complete === false && !S.drinks.length) Welcome(); else Home();
  }, ok && next ? 1300 : 2600);
}

function onJob(job) {
  S.job = job;
  S.jobAt = performance.now();
  if (!job) return;
  const key = job.id + job.status;
  if (job.status === 'running') {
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
      row(() => Confirm('Prime lines', 'Put a glass under the spout. Each loaded pump runs for 6 seconds to fill its tube.', 'prime', 6), icon('drop', 30), h('span.grow', 'Prime lines')),
      row(() => Confirm('Empty lines', 'Each loaded pump runs backwards for 10 seconds, sending what is in the tubes back to the bottles.', 'clean', 10), icon('drop', 30), h('span.grow', 'Empty lines')),
      row(() => Confirm('Flush with water', 'Put every intake tube in warm water and a large glass under the spout. Each loaded pump runs for 15 seconds.', 'flush', 15), icon('drop', 30), h('span.grow', 'Flush with water')),
      row(Speed, icon('glass', 30), h('span.grow', 'Pour speed'), h('small', `${S.settings.seconds_per_oz} s per oz`)),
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
  const run = () => attempt(() => post('/pumps/run', { kind: 'test', pumps: [id], seconds: 5 }), (job) => { S.afterJob = () => Pump(id); onJob(job); });
  page('pump', `Pump ${id}`, p.seconds_per_oz ? `Calibrated: 1 oz in ${p.seconds_per_oz} seconds` : 'Not calibrated',
    [h('p.big', p.ingredient || 'Empty'),
      h('div', { style: { display: 'flex', gap: '12px', flexWrap: 'wrap', justifyContent: 'center' } },
        pill('Change', () => Pick(id)), pill('Run 5 s', run), pill('Calibrate', () => Calibrate(id)))],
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
      if (S.rerender && !quiet.includes(S.current)) S.rerender();
    }
    S.task = state.task;
    if (S.current === 'updating') Updating();
    onJob(state.job);
  });
}
boot();
