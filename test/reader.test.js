import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAnthropicNews } from '../server/anthropic.js';
import { cleanHtml } from '../server/clean.js';
import { openDb } from '../server/db.js';
import { createMusic } from '../server/music.js';
import { discover, FeedError, parseDate, parseFeed, refreshAll, toArticles } from '../server/feeds.js';

const today = new Date().toUTCString();
const rss = (items) => `<?xml version="1.0"?><rss version="2.0"><channel><title>Demo &amp; Co</title>
  <link>https://demo.test/</link>${items}</channel></rss>`;
const item = (n, extra = '') => `<item><title>Post ${n}</title><link>https://demo.test/${n}</link>
  <guid>${n}</guid><pubDate>${today}</pubDate><description>About ${n}</description>${extra}</item>`;

test('parses RSS with CDATA content, author and image', () => {
  const feed = parseFeed(rss(item(1, `<dc:creator>Ana</dc:creator>
    <enclosure url="https://demo.test/a.png" type="image/png"/>
    <content:encoded><![CDATA[<p>Full <b>text</b></p>]]></content:encoded>`)), 'https://demo.test/feed');
  assert.equal(feed.title, 'Demo & Co');
  const [article] = toArticles(feed);
  assert.equal(article.content, '<p>Full <b>text</b></p>');
  assert.equal(article.summary, 'About 1');
  assert.equal(article.author, 'Ana');
  assert.equal(article.image, 'https://demo.test/a.png');
});

test('parses Atom', () => {
  const feed = parseFeed(`<feed xmlns="http://www.w3.org/2005/Atom"><title>Atom</title>
    <link rel="self" href="https://a.test/atom"/><link href="https://a.test/"/>
    <entry><title>Hi</title><id>tag:1</id><link rel="alternate" href="/hi"/><updated>2026-01-02T10:00:00Z</updated>
    <author><name>Bo</name><email>b@a.test</email></author><content type="html">&lt;p&gt;Yo&lt;/p&gt;</content></entry></feed>`, 'https://a.test/atom');
  assert.equal(feed.items[0].url, 'https://a.test/hi');
  assert.equal(feed.items[0].author, 'Bo');
  assert.equal(feed.items[0].html, '<p>Yo</p>');
  assert.equal(feed.items[0].image, '');
});

test('HTML pages are not mistaken for feeds', () => {
  assert.equal(parseFeed('<!DOCTYPE html><html><body>rss</body></html>', 'https://a.test'), null);
});

test('date-only values become local midnight', () => {
  const date = new Date(parseDate('2026-12-22'));
  assert.deepEqual([date.getDate(), date.getHours()], [22, 0]);
  assert.equal(parseDate('nonsense'), null);
});

test('keeps only the newest 100 items', () => {
  const items = Array.from({ length: 130 }, (_, n) => `<item><title>${n}</title><link>https://demo.test/${n}</link>
    <pubDate>${new Date(Date.UTC(2026, 0, 1, n, 5)).toUTCString()}</pubDate></item>`).join('');
  const articles = toArticles(parseFeed(rss(items), 'https://demo.test/feed'));
  assert.equal(articles.length, 100);
  assert.equal(articles[0].title, '129');
});

test('removes scripts, handlers and unsafe links, and resolves relative URLs', () => {
  const html = cleanHtml(`<p onclick="x()">Hi<script>x()</script></p><a href="javascript:x()">bad</a>
    <a href="/ok">ok</a><img src="/i.png" onerror="x()"><img src="https://t.test/p.gif" width="1"><style>p{}</style>`,
    { baseUrl: 'https://demo.test/post' });
  assert.doesNotMatch(html, /script|onclick|onerror|<style|p\.gif/);
  assert.match(html, /href="https:\/\/demo\.test\/ok"/);
  assert.match(html, /src="https:\/\/demo\.test\/i\.png"/);
});

test('turns newsletter layout tables into headings and text', () => {
  const html = cleanHtml(`<table cellpadding=0><tr><td><p>#\u200b12 — May 1, 2026</p></td><td><p><a href="/w">Read on the Web</a></p></td></tr></table>
    <table cellpadding=0><tr><td><div>🚀 <strong>Weekly</strong></div><table cellpadding=0><tr><td>
    <p><span style="font-weight: 600;"><a href="/x">A Tool</a></span> — It does\u00a0things.</p>
    <p>Some Co <span style="color:red">sponsor</span></p></td></tr></table></td></tr></table>`,
    { baseUrl: 'https://weekly.test/', feedTitle: 'Weekly' });
  assert.doesNotMatch(html, /<table|<td|Read on the Web|#|🚀/);
  assert.match(html, /<h3><a href="https:\/\/weekly\.test\/x"[^>]*>A Tool<\/a><\/h3><p>It does things\.<\/p>/);
  assert.match(html, /<p class="byline">Some Co <span class="sponsor">sponsor<\/span>/);
});

test('uses the first full-size picture when a feed names no image', () => {
  const body = '&lt;img src="/tiny.png" width="100"&gt;&lt;img src="/big.png"&gt;';
  const feed = parseFeed(rss(`<item><title>A</title><link>https://demo.test/a</link><description>${body}</description></item>`), 'https://demo.test/feed');
  assert.equal(toArticles(feed)[0].image, 'https://demo.test/big.png');
});

test('keeps real data tables', () => {
  assert.match(cleanHtml('<table><tr><th>A</th></tr><tr><td>1</td></tr></table>'), /<table>.*<td>1<\/td>/s);
});

test('reads Anthropic news entries split across chunks and skips stubs', () => {
  const entry = { _id: '1', _type: 'article', articleType: 'news', publishedOn: '2026-12-21', slug: { current: 'a-b' },
    title: 'Braces } and "quotes"', summary: 'Sum', cardImage: { url: 'https://img.test/a.jpg' } };
  const stub = { _id: '2', _type: 'article', articleType: 'news', publishedOn: '2026-01-01', slug: { current: 'stub' }, title: 'Stub' };
  const data = JSON.stringify({ list: [entry, entry, stub] });
  const push = (s) => `<script>self.__next_f.push([1,${JSON.stringify(s)}])</script>`;
  const { items } = parseAnthropicNews(push(data.slice(0, 60)) + push(data.slice(60)));
  assert.equal(items.length, 1);
  assert.equal(items[0].title, entry.title);
  assert.equal(items[0].url, 'https://www.anthropic.com/news/a-b');
  assert.throws(() => parseAnthropicNews('<html></html>'), /has changed/);
});

test('refresh deduplicates, keeps read/saved, and isolates failures', async () => {
  const db = openDb(':memory:', [
    { name: 'Good', siteUrl: 'https://demo.test/', feedUrl: 'https://demo.test/feed', color: '#000' },
    { name: 'Bad', siteUrl: 'https://bad.test/', feedUrl: 'https://bad.test/feed', color: '#000' },
  ]);
  let items = item(1);
  const fetchPage = async (url) => {
    if (url.includes('bad')) throw new FeedError('down');
    return { body: rss(items), url };
  };
  await refreshAll(db, fetchPage);
  const [first] = db.articles().articles;
  db.setFlags(first.id, { read: true, saved: true });

  items = item(1).replace('Post 1', 'Post 1 edited') + item(2);
  await refreshAll(db, fetchPage);
  const { articles } = db.articles();
  assert.equal(articles.length, 2);
  const again = articles.find((a) => a.id === first.id);
  assert.deepEqual([again.title, again.read, again.saved], ['Post 1 edited', 1, 1]);
  assert.deepEqual(db.sources().map((s) => s.error), [null, 'down']);
});

test('filters, searches literally, pages and marks read in scope', () => {
  const db = openDb(':memory:', [{ name: 'S', siteUrl: 'x', feedUrl: 'x', color: '#000' }]);
  const make = (n, title, age = 0) => ({ guid: `${n}`, url: 'x', title, author: '', summary: '', content: '', text: 'body', image: '', published: Date.now() - age });
  db.saveArticles(1, [make(1, '100% done'), make(2, 'React news'), make(3, 'Old', 40 * 86_400_000)]);
  assert.equal(db.articles({ view: 'unread' }).articles.length, 2, 'old items import as read');
  assert.deepEqual(db.articles({ q: '0%' }).articles.map((a) => a.title), ['100% done']);
  assert.equal(db.articles({ q: 'body react' }).articles.length, 1);

  const page = db.articles({ limit: 2 });
  assert.equal(page.more, true);
  assert.deepEqual(db.articles({ limit: 2, cursor: page.articles[1] }).articles.map((a) => a.title), ['Old']);

  assert.deepEqual(db.articles({ view: 'today' }).articles.map((a) => a.id).sort(), [1, 2]);
  assert.equal(db.totals().today, 2);

  const marked = db.markAllRead({ q: 'react', maxId: 99 });
  assert.deepEqual(marked, [2]);
  assert.equal(db.totals().unread, 1);
  db.setRead(marked, false);
  assert.equal(db.totals().unread, 2);
  assert.equal(db.removeSource(1), true);
  assert.equal(db.totals().total, 0);
});

test('discovers advertised feeds, then common paths', async () => {
  const pages = {
    'https://a.test/': '<html><link rel="alternate" type="application/rss+xml" href="/my.xml"></html>',
    'https://a.test/my.xml': rss(item(1)),
    'https://b.test/': '<html></html>',
    'https://b.test/rss': rss(item(1)),
    'https://c.test/': '<html></html>',
  };
  const fetchPage = async (url) => {
    if (!pages[url]) throw new FeedError('404');
    return { body: pages[url], url };
  };
  assert.equal((await discover('a.test', fetchPage)).feedUrl, 'https://a.test/my.xml');
  assert.equal((await discover('https://b.test', fetchPage)).feedUrl, 'https://b.test/rss');
  await assert.rejects(discover('c.test', fetchPage), /No feed found/);
  await assert.rejects(discover('ftp://c.test', fetchPage), /Only http/);
});

test('recognizes a followed feed despite a trailing slash or www', () => {
  const db = openDb(':memory:', [{ name: 'S', siteUrl: 'x', feedUrl: 'https://demo.test/rss', color: '#000' }]);
  assert.equal(db.findSourceByFeed('https://www.demo.test/rss/')?.name, 'S');
  assert.equal(db.findSourceByFeed('https://demo.test/other'), undefined);
});

test('lists streamable mixes and keeps the old list when the site is down', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  const mix = (n, url) => `<item><title>Episode ${n}: Name</title><link>http://mfp.test/${n}</link><enclosure url="${url}"/></item>`;
  let up = false;
  const list = createMusic(async () => {
    if (!up) throw new FeedError('down');
    return { body: rss(mix(2, 'https://mfp.test/2.mp3') + mix(1, 'http://mfp.test/1.mp3')) };
  });
  await assert.rejects(list(), /down/);
  up = true;
  const expected = [{ title: '2: Name', audio: 'https://mfp.test/2.mp3', page: 'https://mfp.test/2' }];
  assert.deepEqual(await list(), expected);
  up = false;
  t.mock.timers.tick(7 * 60 * 60_000);
  assert.deepEqual(await list(), expected);
});

test('history lists opened articles by when they were opened', (t) => {
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const db = openDb(':memory:', [{ name: 'S', siteUrl: 'x', feedUrl: 'x', color: '#000' }]);
  const make = (n) => ({ guid: `${n}`, url: 'x', title: `${n}`, author: '', summary: '', content: '', text: '', image: '', published: start - n });
  db.saveArticles(1, [make(1), make(2), make(3), make(4)]);
  for (const id of [1, 3, 2]) {
    t.mock.timers.tick(1000);
    db.setFlags(id, { read: true, opened: true });
  }
  db.setFlags(4, { read: true });
  db.setFlags(3, { read: false });
  const page = db.articles({ view: 'history', limit: 2 });
  assert.deepEqual(page.articles.map((a) => a.id), [2, 3]);
  assert.deepEqual(db.articles({ view: 'history', cursor: page.articles[1] }).articles.map((a) => a.id), [1]);
});
