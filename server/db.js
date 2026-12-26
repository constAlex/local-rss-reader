import { DatabaseSync } from 'node:sqlite';

const DAY = 86_400_000;
const FIRST_IMPORT_UNREAD_DAYS = 30;

export const DEFAULT_SOURCES = [
  { name: 'JavaScript Weekly', siteUrl: 'https://javascriptweekly.com/', feedUrl: 'https://javascriptweekly.com/rss', color: '#e3c51c' },
  { name: 'Frontend Focus', siteUrl: 'https://frontendfoc.us/', feedUrl: 'https://frontendfoc.us/rss', color: '#d9485f' },
  { name: 'React Status', siteUrl: 'https://react.statuscode.com/', feedUrl: 'https://react.statuscode.com/rss', color: '#1793b8' },
  { name: 'The Pragmatic Engineer', siteUrl: 'https://newsletter.pragmaticengineer.com/', feedUrl: 'https://newsletter.pragmaticengineer.com/feed', color: '#6a5acd' },
  { name: 'HackerNoon', siteUrl: 'https://hackernoon.com/', feedUrl: 'https://hackernoon.com/feed', color: '#1f9d45' },
  { name: 'OpenAI', siteUrl: 'https://openai.com/news/', feedUrl: 'https://openai.com/news/rss.xml', color: '#5b6470' },
  { name: 'Anthropic', siteUrl: 'https://www.anthropic.com/news', feedUrl: 'https://www.anthropic.com/news', kind: 'anthropic', color: '#c8643f' },
];

const EXTRA_COLORS = ['#b0467f', '#2f7f79', '#a8681b', '#4470c4', '#7a8b2a', '#94504a'];

/** Ignores differences that still lead to the same feed: scheme, "www." and a trailing slash. */
const feedKey = (url) => url.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '');

const LIST_COLUMNS = `a.id, a.source_id AS sourceId, a.url, a.title, a.author, a.summary,
  a.image, a.published, a.read, a.saved, LENGTH(a.text) AS length`;

const startOfToday = () => new Date().setHours(0, 0, 0, 0);

export function openDb(path, seed = DEFAULT_SOURCES) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

  // user_version marks a set-up database, so removed starter sources stay removed.
  if (db.prepare('PRAGMA user_version').get().user_version === 0) {
    db.exec(`
      BEGIN;
      CREATE TABLE sources (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        site_url TEXT NOT NULL,
        feed_url TEXT NOT NULL UNIQUE,
        kind TEXT NOT NULL DEFAULT 'feed',
        color TEXT NOT NULL,
        error TEXT,
        etag TEXT,
        last_modified TEXT,
        last_fetched INTEGER
      );
      CREATE TABLE articles (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
        guid TEXT NOT NULL,
        url TEXT NOT NULL,
        title TEXT NOT NULL,
        author TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL DEFAULT '',
        text TEXT NOT NULL DEFAULT '',
        image TEXT NOT NULL DEFAULT '',
        published INTEGER NOT NULL,
        read INTEGER NOT NULL DEFAULT 0,
        saved INTEGER NOT NULL DEFAULT 0,
        UNIQUE (source_id, guid)
      );
      CREATE INDEX articles_order ON articles (published DESC, id DESC);
      PRAGMA user_version = 1;
      COMMIT;
    `);
    for (const source of seed) addSource(source);
  }
  // Version 2 takes list images from article bodies, so unchanged feeds must be read once more.
  if (db.prepare('PRAGMA user_version').get().user_version === 1) {
    db.exec('UPDATE sources SET etag = NULL, last_modified = NULL; PRAGMA user_version = 2;');
  }
  // Version 3 adds reading history. Recent articles already marked read were read by the person,
  // not by the first import, so they start the history.
  if (db.prepare('PRAGMA user_version').get().user_version === 2) {
    const now = Date.now();
    db.exec(`
      BEGIN;
      ALTER TABLE articles ADD COLUMN opened_at INTEGER;
      UPDATE articles SET opened_at = ${now} WHERE read = 1 AND published >= ${now - FIRST_IMPORT_UNREAD_DAYS * DAY};
      CREATE INDEX articles_opened ON articles (opened_at DESC, id DESC);
      PRAGMA user_version = 3;
      COMMIT;
    `);
  }

  function addSource({ name, siteUrl, feedUrl, kind = 'feed', color }) {
    const count = db.prepare('SELECT COUNT(*) AS n FROM sources').get().n;
    const { lastInsertRowid } = db
      .prepare('INSERT INTO sources (name, site_url, feed_url, kind, color) VALUES (?, ?, ?, ?, ?)')
      .run(name, siteUrl, feedUrl, kind, color ?? EXTRA_COLORS[count % EXTRA_COLORS.length]);
    return Number(lastInsertRowid);
  }

  /** Builds the WHERE clause shared by listing and "mark all read". */
  function scope({ view, source, q }) {
    const where = ['1 = 1'];
    const params = [];
    if (view === 'today') {
      where.push('a.published >= ?');
      params.push(startOfToday());
    }
    if (view === 'unread') where.push('a.read = 0');
    if (view === 'history') where.push('a.opened_at IS NOT NULL');
    if (view === 'saved') where.push('a.saved = 1');
    if (source) {
      where.push('a.source_id = ?');
      params.push(source);
    }
    for (const word of (q ?? '').trim().split(/\s+/).filter(Boolean)) {
      const like = `%${word.replace(/[\\%_]/g, '\\$&')}%`;
      where.push(`(a.title LIKE ? ESCAPE '\\' OR a.summary LIKE ? ESCAPE '\\' OR a.text LIKE ? ESCAPE '\\')`);
      params.push(like, like, like);
    }
    return { where, params };
  }

  return {
    close: () => db.close(),
    addSource,

    sources: () =>
      db.prepare(`
        SELECT s.id, s.name, s.site_url AS siteUrl, s.feed_url AS feedUrl, s.kind, s.color, s.error,
          s.etag, s.last_modified AS lastModified, s.last_fetched AS lastFetched,
          (SELECT COUNT(*) FROM articles a WHERE a.source_id = s.id AND a.read = 0) AS unread,
          (SELECT COUNT(*) FROM articles a WHERE a.source_id = s.id) AS total
        FROM sources s ORDER BY s.id`).all(),

    findSourceByFeed: (feedUrl) =>
      db.prepare('SELECT id, name, feed_url AS feedUrl FROM sources').all()
        .find((source) => feedKey(source.feedUrl) === feedKey(feedUrl)),

    removeSource: (id) => db.prepare('DELETE FROM sources WHERE id = ?').run(id).changes > 0,

    markFetched(id, { error = null, etag = null, lastModified = null } = {}) {
      if (error) {
        db.prepare('UPDATE sources SET error = ?, last_fetched = ? WHERE id = ?').run(error, Date.now(), id);
      } else {
        db.prepare('UPDATE sources SET error = NULL, etag = ?, last_modified = ?, last_fetched = ? WHERE id = ?')
          .run(etag, lastModified, Date.now(), id);
      }
    },

    /** Inserts new articles and refreshes existing ones without touching read, saved or date. */
    saveArticles(sourceId, articles) {
      const firstImport = !db.prepare('SELECT 1 FROM articles WHERE source_id = ? LIMIT 1').get(sourceId);
      const cutoff = Date.now() - FIRST_IMPORT_UNREAD_DAYS * DAY;
      const upsert = db.prepare(`
        INSERT INTO articles (source_id, guid, url, title, author, summary, content, text, image, published, read)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (source_id, guid) DO UPDATE SET
          url = excluded.url, title = excluded.title, author = excluded.author, summary = excluded.summary,
          content = excluded.content, text = excluded.text, image = excluded.image`);
      db.exec('BEGIN');
      try {
        for (const a of articles) {
          const published = a.published ?? Date.now();
          upsert.run(sourceId, a.guid, a.url, a.title, a.author, a.summary, a.content, a.text, a.image,
            published, firstImport && published < cutoff ? 1 : 0);
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },

    /** Each row's `position` is the time it is sorted by: when it was opened in history, else published. */
    articles({ cursor, limit = 80, ...filter } = {}) {
      const { where, params } = scope(filter);
      const position = filter.view === 'history' ? 'a.opened_at' : 'a.published';
      if (cursor) {
        where.push(`(${position}, a.id) < (?, ?)`);
        params.push(cursor.position, cursor.id);
      }
      const rows = db
        .prepare(`SELECT ${LIST_COLUMNS}, ${position} AS position FROM articles a WHERE ${where.join(' AND ')}
          ORDER BY ${position} DESC, a.id DESC LIMIT ?`)
        .all(...params, limit + 1);
      return { articles: rows.slice(0, limit), more: rows.length > limit };
    },

    article: (id) => db.prepare(`SELECT ${LIST_COLUMNS}, a.content FROM articles a WHERE a.id = ?`).get(id),

    setFlags(id, { read, saved, opened }) {
      if (opened) db.prepare('UPDATE articles SET opened_at = ? WHERE id = ?').run(Date.now(), id);
      if (read !== undefined) db.prepare('UPDATE articles SET read = ? WHERE id = ?').run(read ? 1 : 0, id);
      if (saved !== undefined) db.prepare('UPDATE articles SET saved = ? WHERE id = ?').run(saved ? 1 : 0, id);
    },

    setRead(ids, read) {
      const update = db.prepare('UPDATE articles SET read = ? WHERE id = ?');
      db.exec('BEGIN');
      for (const id of ids) update.run(read ? 1 : 0, id);
      db.exec('COMMIT');
    },

    /** Returns the ids it changed, so the action can be undone. maxId keeps articles that arrived after the page loaded from being marked unseen. */
    markAllRead({ maxId, ...filter }) {
      const { where, params } = scope(filter);
      where.push('a.id <= ?');
      params.push(maxId);
      return db.prepare(`UPDATE articles SET read = 1 WHERE read = 0 AND id IN
        (SELECT a.id FROM articles a WHERE ${where.join(' AND ')}) RETURNING id`).all(...params).map((row) => row.id);
    },

    totals: () =>
      db.prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(read = 0), 0) AS unread,
        COALESCE(SUM(saved), 0) AS saved, COALESCE(SUM(read = 0 AND published >= ?), 0) AS today,
        COALESCE(MAX(id), 0) AS maxId FROM articles`).get(startOfToday()),
  };
}
