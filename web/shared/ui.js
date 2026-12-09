// Small helpers shared by the touchscreen and the phone app. No build step, no dependencies.

/** Create an element: h('button.primary', {onclick}, 'Pour') */
export function h(spec, attrs, ...children) {
  const [tag, ...classes] = spec.split('.');
  const el = document.createElement(tag || 'div');
  if (classes.length) el.className = classes.join(' ');
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) {
    children.unshift(attrs);
    attrs = null;
  }
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value == null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'html') el.innerHTML = value;
    else if (key === 'style' && typeof value === 'object') Object.assign(el.style, value);
    else if (key in el && key !== 'list') el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

/** Call the Tipsy API. Throws an Error carrying the server's plain-language message. */
export async function api(method, path, body) {
  let response;
  try {
    response = await fetch('/api' + path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error("Can't reach Tipsy. Check that it is switched on.");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : 'Something went wrong.');
  return data;
}
export const get = (path) => api('GET', path);
export const post = (path, body) => api('POST', path, body || {});
export const put = (path, body) => api('PUT', path, body);
export const del = (path) => api('DELETE', path);

/** Live state from the server. Reconnects by itself. */
export function listen(onState, onStatus) {
  let source;
  const open = () => {
    source = new EventSource('/api/events');
    source.onopen = () => onStatus && onStatus(true);
    source.onmessage = (event) => onState(JSON.parse(event.data));
    source.onerror = () => { onStatus && onStatus(false); source.close(); setTimeout(open, 2000); };
  };
  open();
}

/** Progress of a running job right now, interpolated between server updates. */
export function liveProgress(job, receivedAt) {
  if (!job) return 0;
  if (job.status === 'done') return 1;
  if (job.status !== 'running') return job.progress;
  const elapsed = job.elapsed + (performance.now() - receivedAt) / 1000;
  return Math.min(0.99, elapsed / Math.max(0.01, job.estimate));
}

export const oz = (n) => `${+(+n).toFixed(2)} oz`;

export function list(words) {
  if (words.length < 2) return words.join('');
  return words.slice(0, -1).join(', ') + ' and ' + words[words.length - 1];
}

const paths = {
  gear: '<circle cx="12" cy="12" r="3.2"/><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7"/>',
  back: '<path d="M14.5 5.5L8 12l6.5 6.5"/>',
  lock: '<rect x="6" y="11" width="12" height="9" rx="2"/><path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  star: '<path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.8z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  glass: '<path d="M6 4h12l-1.2 14a2 2 0 0 1-2 1.8H9.2a2 2 0 0 1-2-1.8z"/><path d="M6.6 10h10.8"/>',
  bottle: '<path d="M10 3h4v4l2 3v9a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2v-9l2-3z"/><path d="M8 14h8"/>',
  spark: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 16v4M17 18h4"/>',
  trash: '<path d="M5 7h14M10 7V4.5h4V7M7 7l1 12.5h8L17 7"/>',
  brush: '<path d="M14 4l6 6-8 8H6v-6z"/><path d="M4 20h7"/>',
  phone: '<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/>',
  power: '<path d="M12 3v8"/><path d="M6.5 6.5a7.5 7.5 0 1 0 11 0"/>',
  drop: '<path d="M12 3.5s6 6.3 6 10.5a6 6 0 0 1-12 0c0-4.2 6-10.5 6-10.5z"/>',
};

export function icon(name, size = 24) {
  const el = document.createElement('span');
  el.className = 'icon';
  el.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || ''}</svg>`;
  return el;
}

export function wifiBars(signal, size = 24) {
  const level = signal > 70 ? 3 : signal > 45 ? 2 : signal > 20 ? 1 : 0;
  const arcs = ['M9.5 16.5a3.6 3.6 0 0 1 5 0', 'M6.5 13.2a7.8 7.8 0 0 1 11 0', 'M3.5 9.9a12 12 0 0 1 17 0'];
  const el = document.createElement('span');
  el.className = 'icon';
  el.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="19.5" r="1.2" fill="currentColor" stroke="none"/>${arcs.map((d, i) => `<path d="${d}" opacity="${i < level ? 1 : 0.25}"/>`).join('')}</svg>`;
  return el;
}
