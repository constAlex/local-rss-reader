# Local RSS reader

A calm feed reader that runs on your own computer and opens in your browser. No account, no tracking, no cloud:
your articles and reading history stay in one file on your machine.

![The reader with a list of articles beside an open one](docs/screenshot.jpg)

## Run it

You need [Node.js](https://nodejs.org/) 24 or newer.

```bash
git clone https://github.com/constAlex/local-rss-reader.git
cd local-rss-reader
npm install
npm start
```

On a Mac this opens http://localhost:4321 for you. On Linux or Windows, open that address yourself; so far it has only
been tested on a Mac. Keep the terminal open while you read, and press Ctrl+C to stop.

To use another port: `PORT=4400 npm start`

## Use it as a Mac app

macOS can give the reader its own window and Dock icon. You need macOS Sonoma 14 or later, and the project installed as
described above.

1. In the `local-rss-reader` folder, start the reader:

   ```bash
   npm run serve
   ```

2. Open http://localhost:4321 in Safari.
3. Choose **File > Add to Dock**, name it "Reader" and click **Add**.

Reader is now in your Dock and in the Applications folder inside your home folder.

If you prefer Chrome, open the same address there and choose **More (⋮) > Cast, save, and share > Install page as app**.

Good to know:

- The app is a window onto the reader, so the reader has to be running. Start it with `npm run serve` before you open the
  app, and keep the terminal open.
- Articles, history and saved items are the same in the app and in your browser.
- With Safari, the app keeps its own appearance, list layout and music position, so choose your theme again there.
- **To remove it:** drag Reader from the Applications folder inside your home folder to the Trash. In Chrome, open the
  app and choose **More (⋮) > Uninstall**. Your articles stay in the project's `data` folder.

## Features

- **Lists:** magazine, cards or titles only, grouped by day, with search across everything stored
- **Reading:** newsletters and articles cleaned up into readable text, with reading time and the next article at the end
- **Keeping track:** unread, saved and history (the articles you opened, most recent first)
- **Sources:** paste a site address and the reader looks for its feed
- **Appearance:** six color themes in light and dark, four text sizes, serif or sans
- **Music:** streams mixes from [Music For Programming](https://musicforprogramming.net/) while you read
- **Keyboard:** press `?` in the reader for all shortcuts

## Starter sources

It starts with JavaScript Weekly, Frontend Focus, React Status, The Pragmatic Engineer, HackerNoon, OpenAI and Anthropic.
Add or remove sources in the app, or change the starting set in `DEFAULT_SOURCES` in [server/db.js](server/db.js)
before the first run.

- Feeds refresh on start and every 30 minutes, taking the newest 100 items from each source.
- OpenAI and Anthropic provide only summaries here; use "Open original" for the full article.
- No RSS feed was found for Anthropic, so [server/anthropic.js](server/anthropic.js) reads its news page. A redesign there
  can break it; the source then shows "Failed" and keeps its stored articles.

## Your data

Everything is in `data/reader.db`, which Git ignores. Delete the `data` folder to start over.
Appearance, list layout and music position are kept in your browser.

## Security

- The reader is made for one person on one computer. It has no login and only listens on `127.0.0.1`.
  Do not put it on the internet.
- Article HTML is sanitized before it is shown, and a content security policy blocks inline scripts.
- `npm audit` reports warnings from cheerio, the library used to parse feeds and pages, with no compatible fix at the time
  of writing. They mainly concern maliciously nested documents using too much processor time or memory, so the likely worst
  case here is a hostile feed stalling the reader. Follow sources you trust.

## Development

Plain HTML, CSS and JavaScript with no build step, a small Node server, and Node's built-in SQLite.

```bash
npm test
```

## License and credits

The code is under the [MIT license](LICENSE).

This is an independent project. It is not affiliated with or endorsed by any of the sources, or by Music For Programming.
Articles and music belong to their publishers and are fetched directly from them; none are included in this repository.
