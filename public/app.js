import { toggleMusic } from './music.js';

const $ = (id) => document.getElementById(id);

const VIEWS = [
  { id: 'today', name: 'Today' },
  { id: 'all', name: 'All' },
  { id: 'unread', name: 'Unread' },
  { id: 'history', name: 'History' },
  { id: 'saved', name: 'Saved' },
];
const LAYOUTS = [
  { id: 'magazine', name: 'Magazine' },
  { id: 'cards', name: 'Cards' },
  { id: 'titles', name: 'Titles only' },
];
const POLL_MS = 60_000;
const CHARS_PER_MINUTE = 1200;
const SHORT_ARTICLE_CHARS = 700;

const ICONS = {
  today: 'M4 5.5h12v11H4zM4 9h12M7 3.5v3M13 3.5v3',
  all: 'M4 5.5h12M4 10h12M4 14.5h12',
  unread: 'M10 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12M10 9.5v1',
  history: 'M4 10a6 6 0 1 0 2-4.5M4 3.5v3h3M10 7v3.2l2.2 1.4',
  saved: 'M6 3.5h8v13l-4-3.2-4 3.2z',
  check: 'M4.5 10.5l3.5 3.5 7.5-8',
  magazine: 'M3.5 4.5h4v4h-4zM10.5 6.5h6M3.5 11.5h4v4h-4zM10.5 13.5h6',
  cards: 'M3.5 4h5.5v5H3.5zM11 4h5.5v5H11zM3.5 11h5.5v5H3.5zM11 11h5.5v5H11z',
  titles: 'M3.5 5h13M3.5 8.3h13M3.5 11.6h13M3.5 15h13',
  previous: 'M5 12l5-5 5 5',
  next: 'M5 8l5 5 5-5',
};

let state = { sources: [], totals: { total: 0, unread: 0, saved: 0, maxId: 0 }, refreshing: false };
let filter = { view: 'all', source: null, q: '' };
let articles = [];
let hasMore = false;
let current = null;
let listMaxId = 0;
let settledAt = 0;
let listRequest = 0;
let articleRequest = 0;

/* Helpers */

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
}

function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

function iconButton(name, label, onclick, props = {}) {
  const button = el('button', { type: 'button', className: 'quiet icon-button', title: label, onclick, ...props }, icon(name));
  button.setAttribute('aria-label', label);
  return button;
}

/** List preferences, kept in this browser. */
const prefs = { layout: 'magazine', scrollRead: false };
try {
  Object.assign(prefs, JSON.parse(localStorage.getItem('list')));
} catch {
  // Unreadable settings fall back to the defaults above.
}
if (!LAYOUTS.some((layout) => layout.id === prefs.layout)) prefs.layout = 'magazine';
const savePrefs = () => localStorage.setItem('list', JSON.stringify(prefs));

async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(`/api/${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new Error('The reader is not running. Start it again with npm start.');
  }
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

let toastTimer;
function toast(message, action) {
  $('toast').replaceChildren(message);
  if (action) {
    $('toast').append(el('button', {
      type: 'button',
      textContent: action.label,
      onclick: () => {
        $('toast').hidden = true;
        action.run();
      },
    }));
  }
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').hidden = true), action ? 9000 : 5000);
}

/** Runs an action and shows any failure to the person. */
const attempt = (action) => async (...args) => {
  try {
    return await action(...args);
  } catch (err) {
    toast(err.message);
  }
};

const sourceOf = (article) => state.sources.find((s) => s.id === article.sourceId);
const showPane = (pane) => (document.body.dataset.pane = pane);

function dot(source) {
  const node = el('span', { className: 'dot' });
  node.style.setProperty('--source', source?.color ?? 'gray');
  return node;
}

function dayName(time) {
  const date = new Date(time);
  const day = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const age = Math.round((day(new Date()) - day(date)) / 86_400_000);
  if (age === 0) return 'Today';
  if (age === 1) return 'Yesterday';
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString('en', { weekday: sameYear ? 'long' : undefined, day: 'numeric', month: 'long', year: sameYear ? undefined : 'numeric' });
}

/** Sources that publish only a date are stored as local midnight; show no time for those. */
function ageOf(time) {
  const date = new Date(time);
  if (date.getHours() === 0 && date.getMinutes() === 0) return '';
  const minutes = Math.round((Date.now() - time) / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h ago`;
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** History is grouped by the day of reading, so its rows show the publishing date instead. */
const whenOf = (article) => filter.view === 'history'
  ? `Published ${new Date(article.published).toLocaleDateString('en', { day: 'numeric', month: 'short' })}`
  : ageOf(article.published);

/* Sources */

function navButton({ name, count, active, source, symbol, onclick }) {
  const button = el('button', { type: 'button', onclick },
    source ? dot(source) : icon(symbol),
    el('span', { className: 'name', textContent: name }),
    source?.error ? el('span', { className: 'failed', textContent: 'Failed', title: source.error }) : null,
    count ? el('span', { className: 'count', textContent: count }) : null);
  button.setAttribute('aria-current', active);
  return el('li', {}, button);
}

function renderSources() {
  // Rebuilding would drop keyboard focus, so put it back on the same row.
  const buttons = () => [...document.querySelectorAll('.nav-list button')];
  const focused = buttons().indexOf(document.activeElement);

  const counts = { today: state.totals.today, unread: state.totals.unread, saved: state.totals.saved };
  $('views').replaceChildren(...VIEWS.map((view) => navButton({
    name: view.name,
    symbol: view.id,
    count: counts[view.id],
    active: !filter.source && filter.view === view.id,
    onclick: () => choose({ view: view.id, source: null }),
  })));
  $('sources').replaceChildren(...state.sources.map((source) => navButton({
    name: source.name,
    count: source.unread,
    source,
    active: filter.source === source.id,
    onclick: () => choose({ view: 'all', source: source.id }),
  })));
  if (focused >= 0) buttons()[focused]?.focus();

  const source = state.sources.find((s) => s.id === filter.source);
  $('list-name').textContent = source?.name ?? VIEWS.find((v) => v.id === filter.view).name;
  $('remove-source').hidden = !source;
  $('read-all').hidden = !source && filter.view === 'history';
  $('source-error').hidden = !source?.error;
  $('source-error').textContent = source?.error ? `Last refresh failed: ${source.error}` : '';
  $('refresh').disabled = state.refreshing;
  $('refresh').textContent = state.refreshing ? 'Refreshing…' : 'Refresh';
  $('fresh').hidden = state.totals.maxId <= listMaxId;
  document.title = state.totals.unread ? `(${state.totals.unread}) Reader` : 'Reader';
}

function setState(next) {
  state = next;
  renderSources();
}

function choose(change) {
  filter = { ...filter, ...change };
  closeArticle({ refocus: false });
  renderSources();
  loadArticles();
}

/* Article list */

const loadArticles = attempt(async ({ append = false } = {}) => {
  const request = ++listRequest;
  const params = new URLSearchParams({ view: filter.view, source: filter.source ?? '', q: filter.q });
  if (append) {
    params.set('before', articles.at(-1).position);
    params.set('beforeId', articles.at(-1).id);
  }
  const maxId = state.totals.maxId;
  const result = await api(`articles?${params}`);
  if (request !== listRequest) return;
  articles = append ? [...articles, ...result.articles] : result.articles;
  hasMore = result.more;
  if (!append) {
    listMaxId = maxId;
    settledAt = Date.now();
    $('articles').scrollTop = 0;
  }
  $('fresh').hidden = state.totals.maxId <= listMaxId;
  renderArticles();
});

function emptyMessage() {
  if (filter.q) return `Nothing matches “${filter.q}”.`;
  if (state.refreshing) return 'Fetching articles from your sources…';
  if (state.sources.length === 0) return 'No sources yet. Add one to start reading.';
  if (filter.view === 'today') return 'Nothing new yet today.';
  if (filter.view === 'unread') return 'You’re all caught up.';
  if (filter.view === 'history') return 'Articles you open will be listed here.';
  if (filter.view === 'saved') return 'Nothing saved yet. Press Save on an article to keep it here.';
  return 'No articles yet. Refresh to check for some.';
}

const readingTime = (article) =>
  article.length < SHORT_ARTICLE_CHARS ? '' : `${Math.max(1, Math.round(article.length / CHARS_PER_MINUTE))} min read`;

function thumbnail(article, source) {
  const fallback = () => el('span', { className: 'picture blank', textContent: source?.name ?? '' });
  if (!article.image) return fallback();
  const img = el('img', { className: 'picture', loading: 'lazy', alt: '', src: article.image });
  img.addEventListener('error', () => img.replaceWith(fallback()));
  return img;
}

function articleRow(article) {
  const source = sourceOf(article);
  const title = el('button', { type: 'button', className: 'title', textContent: article.title, onclick: () => openArticle(article) });
  if (article.id === current?.id) title.setAttribute('aria-current', 'true');

  const classes = ['item', article.read && 'read', article.saved && 'is-saved', article.id === current?.id && 'current'];
  const row = el('article', { className: classes.filter(Boolean).join(' ') },
    thumbnail(article, source),
    el('div', { className: 'words' },
      title,
      el('p', { className: 'meta' }, dot(source),
        el('span', { textContent: [source?.name, whenOf(article), readingTime(article)].filter(Boolean).join(' · ') })),
      el('p', { className: 'blurb', textContent: article.summary })),
    el('div', { className: 'quick' },
      iconButton('saved', article.saved ? 'Remove from saved' : 'Save', () => setFlags(article, { saved: !article.saved }), { className: `quiet icon-button save${article.saved ? ' on' : ''}` }),
      iconButton('check', article.read ? 'Mark unread' : 'Mark read', () => setFlags(article, { read: !article.read }))));
  row.style.setProperty('--source', source?.color ?? 'gray');
  row.dataset.id = article.id;
  return row;
}

function renderArticles() {
  const nodes = [];
  let lastDay = null;
  for (const article of articles) {
    const day = dayName(article.position);
    if (day !== lastDay) nodes.push(el('h3', { className: 'day', textContent: day }));
    lastDay = day;
    nodes.push(articleRow(article));
  }
  if (articles.length === 0) nodes.push(el('p', { className: 'message', textContent: emptyMessage() }));
  if (hasMore) {
    nodes.push(el('button', {
      type: 'button',
      className: 'quiet more',
      textContent: 'Show older articles',
      onclick: () => loadArticles({ append: true }),
    }));
  }
  $('articles').replaceChildren(...nodes);
  const more = $('articles').querySelector('.more');
  if (more) moreObserver.observe(more);
}

/** Loads older articles as the end of the list comes near. */
const moreObserver = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    moreObserver.unobserve(entry.target);
    entry.target.click();
  }
}, { root: $('articles'), rootMargin: '600px' });

function renderLayouts() {
  $('articles').dataset.layout = prefs.layout;
  $('layouts').replaceChildren(...LAYOUTS.map(({ id, name }) => {
    const button = iconButton(id, name, () => setLayout(id));
    button.setAttribute('aria-pressed', id === prefs.layout);
    return button;
  }));
}

function setLayout(id) {
  prefs.layout = id;
  savePrefs();
  renderLayouts();
  $('layouts').children[LAYOUTS.findIndex((layout) => layout.id === id)].focus();
  keepInView(current);
}

/** Keeps the reader's place when the list changes width or layout. */
function keepInView(article) {
  settledAt = Date.now();
  if (article) rowOf(article.id)?.scrollIntoView({ block: 'center' });
}

/** With the option on, unread articles count as read once they leave the top of the list. */
let scrollTimer;
$('articles').onscroll = () => {
  if (!prefs.scrollRead || Date.now() - settledAt < 500) return;
  clearTimeout(scrollTimer);
  scrollTimer = setTimeout(attempt(async () => {
    const top = $('articles').getBoundingClientRect().top;
    const passed = articles.filter((a) => !a.read && rowOf(a.id)?.getBoundingClientRect().bottom < top);
    if (passed.length === 0) return;
    const next = await api('read', { method: 'POST', body: { ids: passed.map((a) => a.id), read: true } });
    for (const article of passed) {
      article.read = 1;
      updateRow(article);
    }
    setState(next);
  }), 300);
};

const rowOf = (id) => $('articles').querySelector(`[data-id="${id}"]`);

function updateRow(article) {
  const row = rowOf(article.id);
  if (!row) return;
  const focused = [...row.querySelectorAll('button')].indexOf(document.activeElement);
  const next = articleRow(article);
  // Reuse the loaded picture so it does not flicker.
  next.querySelector('.picture').replaceWith(row.querySelector('.picture'));
  row.replaceWith(next);
  if (focused >= 0) next.querySelectorAll('button')[focused].focus();
}

/* Reading pane */

const openArticle = attempt(async (article) => {
  const request = ++articleRequest;
  const full = await api(`articles/${article.id}`);
  if (request !== articleRequest) return;
  const previous = current;
  current = article;
  if (previous) updateRow(previous);
  renderReader(full);
  updateRow(article);
  const wasOpen = 'reading' in document.body.dataset;
  document.body.dataset.reading = '';
  showPane('reader');
  if (wasOpen) rowOf(article.id)?.scrollIntoView({ block: 'nearest' });
  else keepInView(article);
  $('reader').focus({ preventScroll: true });
  setState(await api(`articles/${article.id}`, { method: 'PATCH', body: { read: true, opened: true } }));
  article.read = 1;
  updateRow(article);
  renderToolbar();
});

/** Returns to the full-width list, at the article that was open. */
function closeArticle({ refocus = true } = {}) {
  articleRequest++;
  showPane('list');
  if (!current) return;
  const closed = current;
  current = null;
  delete document.body.dataset.reading;
  $('reader').replaceChildren();
  updateRow(closed);
  keepInView(closed);
  if (refocus) rowOf(closed.id)?.querySelector('.title').focus({ preventScroll: true });
}

/** Changes read/saved on an article and mirrors it in the list and toolbar. */
const setFlags = attempt(async (article, flags) => {
  const next = await api(`articles/${article.id}`, { method: 'PATCH', body: flags });
  for (const [key, value] of Object.entries(flags)) article[key] = value ? 1 : 0;
  updateRow(article);
  if (current === article) renderToolbar();
  setState(next);
});

function renderToolbar() {
  const bar = $('reader').querySelector('.toolbar');
  if (!bar || !current) return;
  const article = current;
  const focused = [...bar.children].indexOf(document.activeElement);
  bar.replaceChildren(
    el('button', { type: 'button', className: 'quiet', textContent: 'Close', onclick: closeArticle }),
    el('button', { type: 'button', className: 'quiet', textContent: article.saved ? 'Unsave' : 'Save', onclick: () => setFlags(article, { saved: !article.saved }) }),
    el('button', { type: 'button', className: 'quiet', textContent: article.read ? 'Mark unread' : 'Mark read', onclick: () => setFlags(article, { read: !article.read }) }),
    el('button', { type: 'button', className: 'quiet', textContent: 'Aa', title: 'Text and colors', onclick: () => document.dispatchEvent(new Event('open-appearance')) }),
    el('span', { className: 'spacer' }),
    iconButton('previous', 'Previous article', () => step(-1), { className: 'quiet icon-button wide-only', disabled: !neighbor(-1) }),
    iconButton('next', 'Next article', () => step(1), { className: 'quiet icon-button wide-only', disabled: !neighbor(1) }),
    el('a', { className: 'primary', href: article.url, target: '_blank', rel: 'noopener noreferrer', textContent: 'Open original' }));
  if (focused >= 0) bar.children[focused].focus();
}

function renderReader(full) {
  const source = sourceOf(full);
  const date = new Date(full.published).toLocaleDateString('en', { day: 'numeric', month: 'long', year: 'numeric' });
  const body = el('div', { className: 'body' });
  // Sanitized on the server (server/clean.js); the page's CSP also blocks inline scripts.
  body.innerHTML = full.content;
  body.querySelectorAll('img').forEach(hideWhenBroken);

  const hero = full.image && !body.querySelector('img') ? el('img', { className: 'hero', src: full.image, alt: '' }) : null;
  if (hero) hideWhenBroken(hero);
  const short = full.length < SHORT_ARTICLE_CHARS;

  $('reader').replaceChildren(
    el('div', { className: 'toolbar' }),
    el('article', { className: 'article' },
      el('header', {},
        el('p', { className: 'from' }, dot(source), source?.name ?? ''),
        el('h1', { textContent: full.title }),
        el('p', { textContent: [full.author, date, readingTime(full)].filter(Boolean).join(' · ') })),
      hero,
      body,
      short ? el('p', { className: 'summary-only', textContent: `${source?.name ?? 'This source'} shares only a summary here. Open the original to read the full article.` }) : null,
      upNext()));
  renderToolbar();
  $('reader').scrollTop = 0;
}

function upNext() {
  const next = neighbor(1);
  return next && el('button', { type: 'button', className: 'up-next', onclick: () => step(1) },
    el('span', { textContent: `Up next from ${sourceOf(next)?.name ?? 'your feeds'}` }),
    el('strong', { textContent: next.title }));
}

function hideWhenBroken(img) {
  img.addEventListener('error', () => (img.hidden = true));
}

/* Actions */

$('refresh').onclick = attempt(async () => {
  setState({ ...state, refreshing: true });
  try {
    setState(await api('refresh', { method: 'POST' }));
  } catch (err) {
    setState({ ...state, refreshing: false });
    throw err;
  }
  await loadArticles();
  const failed = state.sources.filter((s) => s.error).map((s) => s.name);
  if (failed.length) toast(`Could not refresh ${failed.join(', ')}.`);
});

$('read-all').onclick = attempt(async () => {
  const { marked, ...next } = await api('read-all', { method: 'POST', body: { ...filter, maxId: listMaxId } });
  setState(next);
  if (marked.length === 0) return toast('Everything here is already read.');
  showRead(marked, 1);
  toast(`Marked ${marked.length} ${marked.length === 1 ? 'article' : 'articles'} read.`, {
    label: 'Undo',
    run: attempt(async () => {
      setState(await api('read', { method: 'POST', body: { ids: marked, read: false } }));
      showRead(marked, 0);
    }),
  });
});

function showRead(ids, read) {
  const changed = new Set(ids);
  for (const article of articles) {
    if (!changed.has(article.id)) continue;
    article.read = read;
    updateRow(article);
  }
  renderToolbar();
}

$('scroll-read').checked = prefs.scrollRead;
$('scroll-read').onchange = (event) => {
  prefs.scrollRead = event.target.checked;
  savePrefs();
};

const showKeys = () => $('keys-dialog').showModal();
$('open-keys').onclick = showKeys;

$('fresh').onclick = () => loadArticles();
$('open-rail').onclick = () => showPane('rail');

let searchTimer;
$('search').oninput = () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    filter.q = $('search').value.trim();
    loadArticles();
  }, 200);
};

document.querySelectorAll('[data-close]').forEach((button) => {
  button.onclick = () => button.closest('dialog').close();
});

$('add-source').onclick = () => {
  $('add-form').reset();
  $('add-error').hidden = true;
  $('add-dialog').showModal();
};

$('add-form').onsubmit = async (event) => {
  event.preventDefault();
  const submit = event.target.querySelector('[type=submit]');
  submit.disabled = true;
  submit.textContent = 'Looking for the feed…';
  $('add-error').hidden = true;
  try {
    const { added, ...next } = await api('sources', { method: 'POST', body: { url: $('add-url').value } });
    setState(next);
    $('add-dialog').close();
    $('search').value = '';
    choose({ view: 'all', source: added, q: '' });
  } catch (err) {
    $('add-error').textContent = err.message;
    $('add-error').hidden = false;
  } finally {
    submit.disabled = false;
    submit.textContent = 'Add source';
  }
};

$('remove-source').onclick = () => {
  const source = state.sources.find((s) => s.id === filter.source);
  $('remove-title').textContent = `Remove ${source.name}?`;
  $('remove-text').textContent = `This also deletes its ${source.total} stored articles, including any you saved.`;
  $('remove-dialog').showModal();
};

$('remove-form').onsubmit = attempt(async (event) => {
  event.preventDefault();
  $('remove-dialog').close();
  setState(await api(`sources/${filter.source}`, { method: 'DELETE' }));
  choose({ view: 'all', source: null });
});

function neighbor(offset) {
  const index = articles.findIndex((a) => a.id === current?.id);
  return articles[index === -1 ? 0 : index + offset];
}

function step(offset) {
  const next = neighbor(offset);
  if (next) openArticle(next);
}

document.addEventListener('keydown', (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey || document.querySelector('dialog[open]')) return;
  if (event.target.matches('select')) return;
  if (event.target.matches('input:not([type=range])')) {
    if (event.key === 'Escape') event.target.blur();
    return;
  }
  const actions = {
    j: () => step(1),
    k: () => step(-1),
    m: () => current && setFlags(current, { read: !current.read }),
    v: () => setLayout(LAYOUTS[(LAYOUTS.findIndex((l) => l.id === prefs.layout) + 1) % LAYOUTS.length].id),
    Escape: () => current && closeArticle(),
    '?': showKeys,
    s: () => current && setFlags(current, { saved: !current.saved }),
    o: () => current && window.open(current.url, '_blank', 'noopener,noreferrer'),
    p: toggleMusic,
    '/': () => {
      if (matchMedia('(max-width: 960px)').matches) closeArticle();
      $('search').focus();
    },
  };
  if (!actions[event.key]) return;
  event.preventDefault();
  actions[event.key]();
});

/* Start */

async function poll() {
  const wasRefreshing = state.refreshing;
  try {
    setState(await api('state'));
    if (wasRefreshing && !state.refreshing && articles.length === 0) await loadArticles();
  } catch {
    // The server may be restarting; the next poll or action will tell.
  }
  setTimeout(poll, state.refreshing ? 1000 : POLL_MS);
}

renderLayouts();
$('articles').replaceChildren(el('p', { className: 'message', textContent: 'Loading…' }));
await attempt(async () => setState(await api('state')))();
await loadArticles();
poll();
