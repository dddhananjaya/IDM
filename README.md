# Rivulet

A fast, modern download manager for Windows, in the spirit of Internet Download Manager.

## What it does

- **Faster downloads.** Splits a file over up to 32 connections. When one finishes early, it takes over half of the slowest remaining part.
- **Safe pause and resume.** Progress survives closing the app. If the file changes on the server, Rivulet says so instead of mixing two versions.
- **Queue and schedule.** Limits how many downloads run at once, runs the queue only at chosen hours and days, or starts one download at a set time.
- **Speed limits.** One for everything and one per download, both adjustable while downloading.
- **Expired links.** Replace the link and keep the part you already have.
- **Batches.** Paste many links, or a range such as `photo[001-120].jpg`.
- **Checksums.** Checks the finished file against MD5, SHA-1, SHA-256 or SHA-512.
- **Access options.** User name and password, extra headers, referring page, and HTTP or SOCKS5 proxies.
- **Browser extension.** Takes over downloads from Chrome and Edge, with the site's cookies. The browser keeps the download when Rivulet is closed or cannot fetch the file.
- **Everyday comforts.** Folders by file type, copied-link detection, tray icon, notifications, light and dark themes.

It does not yet grab streaming video from pages, or support FTP and torrents.

## Connect the browser

Open **Settings > Browser** in the app and follow the three steps there.

## Development

Needs Node.js 22.19 or later.

```sh
npm install
npm run dev        # run the app with live reload
npm test           # download engine tests
npm run test:app   # tests that drive the real app
npm run dist       # build the Windows installer into dist/
```

| Folder | Contents |
| --- | --- |
| `src/main/engine` | Download engine, with no dependency on Electron |
| `src/main` | Window, tray, and the local server for the extension |
| `src/renderer` | User interface |
| `extension` | Chrome and Edge extension |

The extension talks to the app on `127.0.0.1:17651` and must send the pairing code. Passwords, cookies and extra headers of unfinished downloads are encrypted with the Windows account before they are saved, and are sent only to the site the download was added from.

The installer is not code signed, so Windows SmartScreen shows a warning the first time it runs.
