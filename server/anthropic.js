/**
 * Anthropic publishes no RSS feed. Its news page embeds article records in the
 * data Next.js streams to the browser, which is steadier to read than the markup.
 */
const PUSH = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/gs;

/** Returns the JSON object starting at `start`, or null if it is not valid JSON. */
function readObject(text, start) {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) {
      try {
        return JSON.parse(text.slice(start, i + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function parseAnthropicNews(html) {
  const data = [...html.matchAll(PUSH)].map((m) => JSON.parse(m[1])).join('');
  const found = new Map();

  for (const match of data.matchAll(/\{"_id":/g)) {
    const entry = readObject(data, match.index);
    const slug = entry?.slug?.current;
    // Related-article stubs share this shape but carry no summary field.
    if (entry?._type !== 'article' || entry.articleType !== 'news') continue;
    if (!slug || !entry.title || !entry.publishedOn || !('summary' in entry) || found.has(slug)) continue;
    found.set(slug, {
      guid: slug,
      url: new URL(entry.linkedUrl || `/news/${slug}`, 'https://www.anthropic.com').href,
      title: entry.title,
      author: '',
      date: entry.publishedOn,
      html: '',
      summary: entry.summary || entry.seoDescription || '',
      image: entry.cardImage?.url ?? entry.hero?.url ?? '',
    });
  }

  if (found.size === 0) {
    throw new Error('Anthropic’s news page has changed and can no longer be read. Stored articles are kept.');
  }
  return { title: 'Anthropic', siteUrl: 'https://www.anthropic.com/news', items: [...found.values()] };
}
