import * as cheerio from 'cheerio';
import sanitizeHtml from 'sanitize-html';

const SUMMARY_LENGTH = 220;

const SANITIZE_OPTIONS = {
  allowedTags: [
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'div', 'br', 'hr', 'ul', 'ol', 'li', 'dl', 'dt', 'dd',
    'blockquote', 'pre', 'code', 'kbd', 'samp', 'a', 'strong', 'b', 'em', 'i', 'u', 's', 'del', 'ins',
    'sub', 'sup', 'mark', 'small', 'span', 'abbr', 'time', 'figure', 'figcaption', 'img', 'audio', 'video',
    'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'details', 'summary',
  ],
  allowedAttributes: {
    a: ['href', 'title', 'target', 'rel'],
    img: ['src', 'alt', 'width', 'height', 'loading', 'class'],
    audio: ['src', 'controls', 'preload'],
    video: ['src', 'controls', 'preload', 'poster'],
    td: ['colspan', 'rowspan'],
    th: ['colspan', 'rowspan'],
  },
  allowedClasses: { p: ['byline'], span: ['sponsor'], img: ['thumb'] },
  allowedSchemes: ['http', 'https', 'mailto'],
  allowedSchemesByTag: { img: ['http', 'https'], audio: ['https'], video: ['https'] },
  allowProtocolRelative: false,
  transformTags: {
    a: (tagName, attribs) => ({ tagName, attribs: { ...attribs, target: '_blank', rel: 'noopener noreferrer' } }),
    img: (tagName, attribs) => ({ tagName, attribs: { ...attribs, loading: 'lazy' } }),
    audio: (tagName, attribs) => ({ tagName, attribs: { ...attribs, controls: '', preload: 'none' } }),
    video: (tagName, attribs) => ({ tagName, attribs: { ...attribs, controls: '', preload: 'none' } }),
  },
};

const squash = (text) => text.replace(/[\s\u200b\ufeff]+/g, ' ').trim();

function absolute(value, base) {
  try {
    return new URL(value, base).href;
  } catch {
    return '';
  }
}

/** Turns HTML (or plain text) into a single line of text. */
export function toText(html) {
  if (!html) return '';
  const $ = cheerio.load(html, null, false);
  $('script, style').remove();
  // Without this, "<p>one</p><p>two</p>" would read "onetwo".
  $('p, div, li, br, h1, h2, h3, h4, h5, h6, td, blockquote, figcaption, pre').after(' ');
  return squash($.root().text());
}

export function summarize(text) {
  if (text.length <= SUMMARY_LENGTH) return text;
  const cut = text.slice(0, SUMMARY_LENGTH);
  return `${cut.slice(0, cut.lastIndexOf(' ')).replace(/[\s,;:.–—-]+$/, '')}…`;
}

/** Newsletter emails are laid out with nested tables; real data tables are left alone. */
function unwrapLayoutTables($) {
  const layout = $('table').filter((_, el) => {
    const table = $(el);
    return table.attr('cellpadding') !== undefined && table.find('th').length === 0;
  });
  if (layout.length === 0) return false;
  layout.toArray().reverse().forEach((el) => {
    const table = $(el);
    table.find('td').toArray().reverse().forEach((td) => $(td).replaceWith(`<div>${$(td).html()}</div>`));
    table.find('tr').toArray().forEach((tr) => $(tr).replaceWith($(tr).contents()));
    table.find('tbody').toArray().forEach((body) => $(body).replaceWith($(body).contents()));
    $(el).replaceWith(table.contents());
  });
  return true;
}

/** Gives newsletter entries real headings and bylines in place of inline styling. */
function restyleNewsletter($, feedTitle) {
  // Masthead lines repeat what the reader header already shows.
  $('p, div').each((_, el) => {
    const node = $(el);
    const text = squash(node.text());
    const words = text.replace(/[^\p{L}\p{N} ]/gu, '').trim();
    const masthead = /^#\W*\d+\s*[—–-][^.]{0,40}$/.test(text) || /^read (on|this on) the web$/i.test(text) || (words && words === feedTitle);
    if (masthead && node.find('img').length === 0) node.remove();
  });
  $('p').each((_, el) => {
    const p = $(el);
    const lead = p.children('span').first();
    if (!/font-weight:\s*600/.test(lead.attr('style') ?? '') || lead.find('a').length === 0) return;

    const byline = p.next('p');
    if (byline.length && byline.find('a').length === 0 && squash(byline.text()).length < 100) {
      byline.addClass('byline');
      byline.find('span').filter((_, s) => /sponsor/i.test($(s).text())).addClass('sponsor');
    }
    p.before(`<h3>${lead.html()}</h3>`);
    lead.remove();
    p.html(p.html().replace(/^\s*[—–-]\s*/, ''));
  });
}

/** The first full-size picture in cleaned HTML, used as the article's list image. */
export function firstImage(html) {
  return cheerio.load(html, null, false)('img:not(.thumb)').first().attr('src') ?? '';
}

/** Returns safe, readable HTML for the reading pane. */
export function cleanHtml(html, { baseUrl, feedTitle = '' } = {}) {
  if (!html) return '';
  const $ = cheerio.load(html, null, false);

  $('script, style, form, button, svg, .subscription-widget-wrap, .subscription-widget-wrap-editor').remove();
  if (unwrapLayoutTables($)) restyleNewsletter($, feedTitle);

  $('iframe').each((_, el) => {
    const src = absolute($(el).attr('src') ?? '', baseUrl);
    if (/^https?:/.test(src)) $(el).replaceWith($('<p></p>').append($('<a></a>').attr('href', src).text('Open embedded media')));
    else $(el).remove();
  });
  $('a[href]').each((_, el) => {
    $(el).attr('href', absolute($(el).attr('href'), baseUrl));
  });
  $('img, audio, video').each((_, el) => {
    const node = $(el);
    const src = absolute(node.attr('src') ?? '', baseUrl);
    const width = Number(node.attr('width'));
    if (!/^https?:/.test(src) || width === 1) return void node.remove();
    // The page only loads secure images, and nearly every host serves both.
    node.attr('src', src.replace(/^http:/, 'https:'));
    if (el.name === 'img' && width > 0 && width <= 200) node.addClass('thumb');
  });
  $('p, div, h1, h2, h3, h4, span, a').toArray().reverse().forEach((el) => {
    const node = $(el);
    if (!squash(node.text()) && node.find('img, audio, video, hr, br').length === 0) node.remove();
  });

  // Some feeds scatter non-breaking spaces, which leave visible gaps in the text.
  return sanitizeHtml($.html(), SANITIZE_OPTIONS).replace(/\u00a0|&nbsp;/g, ' ').trim();
}
