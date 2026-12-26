import { execFile } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { openDb } from './db.js';
import { discover, FeedError, refreshAll, toArticles } from './feeds.js';
import { createMusic } from './music.js';

const ROOT = join(import.meta.dirname, '..');
const PORT = Number(process.env.PORT) || 4321;
const DATA_DIR = process.env.DATA_DIR || join(ROOT, 'data');
const REFRESH_MS = 30 * 60_000;
const URL_HERE = `http://localhost:${PORT}`;
const HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);

const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/theme.js': ['theme.js', 'text/javascript; charset=utf-8'],
  '/music.js': ['music.js', 'text/javascript; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
};
const HEADERS = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' https:; media-src https:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
};

mkdirSync(DATA_DIR, { recursive: true });
const db = openDb(join(DATA_DIR, 'reader.db'));

const listMusic = createMusic();

let refreshing = null;
function refresh() {
  refreshing ??= refreshAll(db).finally(() => {
    refreshing = null;
  });
  return refreshing;
}

const state = () => ({
  sources: db.sources().map(({ etag, lastModified, ...source }) => source),
  totals: db.totals(),
  refreshing: refreshing !== null,
});

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function readJson(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 1_000_000) throw new HttpError(413, 'Request too large.');
  }
  try {
    return JSON.parse(body || '{}') ?? {};
  } catch {
    throw new HttpError(400, 'Invalid request.');
  }
}

const filterFrom = (get) => ({ view: get('view'), source: Number(get('source')) || null, q: String(get('q') ?? '') });

async function api(req, url) {
  const [, , resource, id] = url.pathname.split('/');
  switch (`${req.method} ${resource}${id === undefined ? '' : '/:id'}`) {
    case 'GET state':
      return state();

    case 'GET music':
      return listMusic();

    case 'GET articles': {
      const get = (key) => url.searchParams.get(key);
      const cursor = get('beforeId') ? { position: Number(get('before')), id: Number(get('beforeId')) } : null;
      return db.articles({ ...filterFrom(get), cursor });
    }

    case 'GET articles/:id': {
      const article = db.article(Number(id));
      if (!article) throw new HttpError(404, 'This article is no longer stored.');
      return article;
    }

    case 'PATCH articles/:id': {
      const { read, saved, opened } = await readJson(req);
      db.setFlags(Number(id), { read, saved, opened });
      return state();
    }

    case 'POST read-all': {
      const body = await readJson(req);
      const marked = db.markAllRead({ ...filterFrom((key) => body[key]), maxId: Number(body.maxId) || 0 });
      return { ...state(), marked };
    }

    case 'POST read': {
      const { ids, read } = await readJson(req);
      if (!Array.isArray(ids) || !ids.every(Number.isInteger)) throw new HttpError(400, 'Invalid request.');
      db.setRead(ids, read);
      return state();
    }

    case 'POST refresh':
      await refresh();
      return state();

    case 'POST sources': {
      const { url: input } = await readJson(req);
      if (typeof input !== 'string' || !input.trim()) throw new HttpError(400, 'Enter a web address.');
      const { kind, feedUrl, feed } = await discover(input.trim());
      const existing = db.findSourceByFeed(feedUrl);
      if (existing) throw new HttpError(409, `You already follow ${existing.name}.`);
      const name = feed.title || new URL(feedUrl).hostname;
      const sourceId = db.addSource({ name, siteUrl: feed.siteUrl, feedUrl, kind });
      db.saveArticles(sourceId, toArticles(feed));
      db.markFetched(sourceId);
      return { ...state(), added: sourceId };
    }

    case 'DELETE sources/:id':
      if (!db.removeSource(Number(id))) throw new HttpError(404, 'That source was already removed.');
      return state();

    default:
      throw new HttpError(404, 'Not found.');
  }
}

const server = createServer(async (req, res) => {
  const send = (status, body, type = 'application/json; charset=utf-8') => {
    res.writeHead(status, { ...HEADERS, 'Content-Type': type });
    res.end(body);
  };
  try {
    // Blocks other websites (including via DNS rebinding) from using this server.
    const { host, origin } = req.headers;
    const sameOrigin = !origin || origin === `http://${host}`;
    if (!HOSTS.has(host) || !sameOrigin || req.headers['sec-fetch-site'] === 'cross-site' && req.method !== 'GET') {
      throw new HttpError(403, 'Forbidden.');
    }
    const url = new URL(req.url, URL_HERE);
    if (url.pathname.startsWith('/api/')) {
      send(200, JSON.stringify(await api(req, url)));
      return;
    }
    const file = FILES[url.pathname];
    if (!file) throw new HttpError(404, 'Not found.');
    send(200, await readFile(join(ROOT, 'public', file[0])), file[1]);
  } catch (err) {
    const status = err.status ?? (err instanceof FeedError ? 422 : 500);
    if (status === 500) console.error(err);
    send(status, JSON.stringify({ error: status === 500 ? 'Something went wrong in the reader.' : err.message }));
  }
});

const openBrowser = () => {
  if (process.argv.includes('--open') && process.platform === 'darwin') execFile('open', [URL_HERE]);
};

server.on('error', (err) => {
  if (err.code !== 'EADDRINUSE') throw err;
  console.error(`Port ${PORT} is in use. The reader may already be running at ${URL_HERE}.\nTo use another port: PORT=4400 npm start`);
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Reader running at ${URL_HERE} (Ctrl+C to stop)`);
  openBrowser();
  refresh();
  setInterval(refresh, REFRESH_MS);
});
