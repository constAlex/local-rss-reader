import * as cheerio from 'cheerio';
import { download } from './feeds.js';

const FEED_URL = 'https://musicforprogramming.net/rss.xml';
const MAX_AGE_MS = 6 * 60 * 60_000;

/** Returns the mixes that can be streamed, newest first as in the feed. */
export function parseEpisodes(xml) {
  const $ = cheerio.load(xml, { xml: true });
  return $('item').toArray().flatMap((el) => {
    const audio = $(el).children('enclosure').attr('url') ?? '';
    if (!audio.startsWith('https://')) return [];
    const title = $(el).children('title').text().trim().replace(/^Episode\s+/i, '');
    const page = $(el).children('link').text().trim().replace(/^http:/, 'https:');
    return [{ title, audio, page: page.startsWith('https://') ? page : 'https://musicforprogramming.net/' }];
  });
}

/** Keeps the episode list in memory, and falls back to the old list if the site is down. */
export function createMusic(fetchPage = download) {
  let episodes = null;
  let loadedAt = 0;
  return async function list() {
    if (episodes && Date.now() - loadedAt < MAX_AGE_MS) return episodes;
    try {
      const found = parseEpisodes((await fetchPage(FEED_URL)).body);
      if (found.length) {
        episodes = found;
        loadedAt = Date.now();
      }
    } catch (err) {
      if (!episodes) throw err;
    }
    return episodes ?? [];
  };
}
