import * as cheerio from 'cheerio';
import { parseAnthropicNews } from './anthropic.js';
import { cleanHtml, firstImage, summarize, toText } from './clean.js';

const MAX_ITEMS = 100;
const MAX_BYTES = 20_000_000;
const TIMEOUT_MS = 25_000;
const USER_AGENT = 'Mozilla/5.0 (compatible; LocalRSSReader/1.0)';
const COMMON_PATHS = ['feed', 'rss', 'rss.xml', 'feed.xml', 'atom.xml', 'index.xml'];

/** An error whose message is written for the person using the app. */
export class FeedError extends Error {}

export async function download(url, { etag, lastModified } = {}) {
  const headers = { 'User-Agent': USER_AGENT, Accept: 'application/rss+xml, application/atom+xml, application/xml, text/html;q=0.8, */*;q=0.5' };
  if (etag) headers['If-None-Match'] = etag;
  if (lastModified) headers['If-Modified-Since'] = lastModified;

  let res;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.status === 304) return { notModified: true };
    if (!res.ok) throw new FeedError(`The site answered with an error (${res.status}).`);
    const chunks = [];
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > MAX_BYTES) throw new FeedError('The feed is too large to load.');
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    const charset =
      /charset=["']?([\w-]+)/i.exec(res.headers.get('content-type') ?? '')?.[1] ??
      /<\?xml[^>]*encoding=["']([\w-]+)/i.exec(bytes.subarray(0, 200).toString('latin1'))?.[1] ??
      'utf-8';
    let decoder;
    try {
      decoder = new TextDecoder(charset);
    } catch {
      decoder = new TextDecoder();
    }
    return {
      body: decoder.decode(bytes),
      url: res.url,
      etag: res.headers.get('etag'),
      lastModified: res.headers.get('last-modified'),
    };
  } catch (err) {
    if (err instanceof FeedError) throw err;
    if (err.name === 'TimeoutError') throw new FeedError('The site took too long to answer.');
    throw new FeedError('Could not reach the site.');
  }
}

/** Dates without a time mean that calendar day, so pin them to local midnight. */
export function parseDate(value) {
  const time = Date.parse(value ?? '');
  if (Number.isNaN(time)) return null;
  if (time % 86_400_000 !== 0) return time;
  const d = new Date(time);
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()).getTime();
}

/** Parses RSS 2.0, RSS 1.0 and Atom. Returns null when the text is not a feed. */
export function parseFeed(xml, feedUrl) {
  if (!/<(rss|feed|rdf:RDF)[\s>]/.test(xml.slice(0, 3000))) return null;
  const $ = cheerio.load(xml, { xml: true });
  const root = $.root().children('rss, feed, rdf\\:RDF').first();
  if (!root.length) return null;

  const child = (node, ...names) => {
    for (const name of names) {
      const hit = node.children().filter((_, el) => el.name === name).first();
      if (hit.length) return hit;
    }
    return null;
  };
  const text = (node, ...names) => child(node, ...names)?.text().trim() ?? '';
  const link = (node) => {
    const links = node.children().filter((_, el) => el.name === 'link').toArray();
    const alternate = links.find((el) => el.attribs.href && (el.attribs.rel ?? 'alternate') === 'alternate');
    return alternate?.attribs.href ?? links.map((el) => $(el).text().trim()).find(Boolean) ?? '';
  };
  const resolve = (href, base) => {
    if (!href) return '';
    try {
      const url = new URL(href, base);
      return /^https?:$/.test(url.protocol) ? url.href : '';
    } catch {
      return '';
    }
  };
  const image = (node) => {
    const media = node.find('*').toArray().find((el) => {
      const type = el.attribs.type ?? el.attribs.medium ?? '';
      if (el.name === 'media:thumbnail') return el.attribs.url;
      if (el.name === 'media:content' || el.name === 'enclosure') return el.attribs.url && type.startsWith('image');
      return false;
    });
    return media ? media.attribs.url : '';
  };

  const channel = child(root, 'channel') ?? root;
  const siteUrl = resolve(link(channel) || '/', feedUrl) || feedUrl;
  const items = root.find('item, entry').toArray().map((el) => {
    const node = $(el);
    const body = child(node, 'content:encoded', 'content');
    const html = body ? (body.attr('type') === 'xhtml' ? body.html() : body.text()) : '';
    const guid = text(node, 'guid', 'id');
    const url = resolve(link(node) || guid, siteUrl);
    const author = child(node, 'dc:creator', 'author');
    return {
      guid: guid || url,
      url,
      title: toText(text(node, 'title')) || 'Untitled',
      author: author ? (text(author, 'name') || author.text().trim()) : '',
      date: text(node, 'pubDate', 'published', 'dc:date', 'updated'),
      html,
      summary: text(node, 'description', 'summary'),
      image: resolve(image(node), siteUrl).replace(/^http:/, 'https:'),
    };
  });
  return { title: toText(text(channel, 'title')), siteUrl, items: items.filter((i) => i.url) };
}

/** Converts parsed items into the shape the database stores, newest first. */
export function toArticles(feed) {
  return feed.items
    .map((item) => ({ ...item, published: parseDate(item.date) }))
    .sort((a, b) => (b.published ?? Infinity) - (a.published ?? Infinity) || 0)
    .slice(0, MAX_ITEMS)
    .map((item) => {
      const content = cleanHtml(item.html || item.summary, { baseUrl: item.url, feedTitle: feed.title });
      const text = toText(content);
      const ownSummary = item.html ? toText(item.summary) : '';
      return {
        guid: item.guid,
        url: item.url,
        title: item.title.replace(/\s+/g, ' ').trim(),
        author: item.author,
        published: item.published,
        content,
        text,
        summary: summarize(ownSummary || text),
        image: item.image || firstImage(content),
      };
    });
}

function parse(kind, body, url) {
  if (kind === 'anthropic') return parseAnthropicNews(body);
  const feed = parseFeed(body, url);
  if (!feed) throw new FeedError('This address no longer returns a feed.');
  return feed;
}

export async function refreshSource(db, source, fetchPage = download) {
  try {
    const page = await fetchPage(source.feedUrl, source);
    if (page.notModified) {
      db.markFetched(source.id, source);
      return;
    }
    db.saveArticles(source.id, toArticles(parse(source.kind, page.body, page.url)));
    db.markFetched(source.id, page);
  } catch (err) {
    console.error(`[${source.name}] ${err.message}`);
    db.markFetched(source.id, { error: err.message });
  }
}

export async function refreshAll(db, fetchPage = download) {
  await Promise.all(db.sources().map((source) => refreshSource(db, source, fetchPage)));
}

/** Finds the feed behind a site or feed address the person pasted. */
export async function discover(input, fetchPage = download) {
  let address;
  try {
    address = new URL(/^[a-z]+:\/\//i.test(input) ? input : `https://${input}`);
  } catch {
    throw new FeedError('That does not look like a web address.');
  }
  if (!/^https?:$/.test(address.protocol)) throw new FeedError('Only http and https addresses work.');

  if (/(^|\.)anthropic\.com$/.test(address.hostname) && /^\/(news\/?)?$/.test(address.pathname)) {
    const feedUrl = 'https://www.anthropic.com/news';
    return { kind: 'anthropic', feedUrl, feed: parseAnthropicNews((await fetchPage(feedUrl)).body) };
  }

  const page = await fetchPage(address.href);
  const direct = parseFeed(page.body, page.url);
  if (direct) return { kind: 'feed', feedUrl: page.url, feed: direct };

  const $ = cheerio.load(page.body);
  const advertised = $('link[rel~="alternate"][href]').toArray()
    .filter((el) => /(rss|atom)\+xml/i.test(el.attribs.type ?? ''))
    .map((el) => el.attribs.href);
  const folder = page.url.replace(/[?#].*$/, '').replace(/\/?$/, '/');
  const candidates = [
    ...advertised.map((href) => URL.parse(href, page.url)?.href),
    ...COMMON_PATHS.map((path) => new URL(path, folder).href),
    ...COMMON_PATHS.map((path) => new URL(`/${path}`, page.url).href),
  ];
  for (const url of new Set(candidates.filter(Boolean))) {
    try {
      const found = await fetchPage(url);
      const feed = parseFeed(found.body, found.url);
      if (feed) return { kind: 'feed', feedUrl: found.url, feed };
    } catch {
      // Not there; try the next likely address.
    }
  }
  throw new FeedError('No feed found at that address. Try pasting the feed’s own URL.');
}
