# Rivulet

A fast, modern download manager for Windows, in the spirit of Internet Download Manager.

## What it does

- **Faster downloads.** Splits a file over up to 32 connections. When one finishes early, it takes over half of the slowest remaining part.
- **Safe pause and resume.** Progress survives closing the app. If the file changes on the server, Rivulet says so instead of mixing two versions.
- **Cancel and delete.** Every download has its own button. Cancelling removes the unfinished part, and deleting a finished download can also delete its file.
- **Queue and schedule.** Limits how many downloads run at once, runs the queue only at chosen hours and days, or starts one download at a set time.
- **Videos from web pages.** Paste the address of a page that plays a video, choose the quality or only the sound, and download it. Works on the many sites that [yt-dlp](https://github.com/yt-dlp/yt-dlp) knows, and on others by opening the page unseen and pressing play. Continues after a pause or when the video's link expires.
- **Speed limits.** One for everything and one per download, both adjustable while downloading.
- **Expired links.** Replace the link and keep the part you already have.
- **Batches.** Paste many links, or a range such as `photo[001-120].jpg`.
- **Checksums.** Checks the finished file against MD5, SHA-1, SHA-256 or SHA-512.
- **Access options.** User name and password, extra headers, referring page, and HTTP or SOCKS5 proxies.
- **Browser extension.** Takes over downloads from Chrome and Edge, with the site's cookies. The browser keeps the download when Rivulet is closed or cannot fetch the file.
- **Everyday comforts.** Folders by file type, copied-link detection, tray icon, notifications, light and dark themes.

Copy-protected (DRM) videos and live streams that are still running cannot be downloaded. Videos behind a sign-in work only when the site accepts the user name and password under Advanced options. FTP and torrents are not supported yet.

If a video site stops working, open **Settings > Transfers** and choose **Update now** under Video support.

## Install and uninstall

Run `Rivulet-Setup-<version>.exe`. It adds Rivulet to the Start menu, the desktop and the Windows list of installed apps. Installing a newer version over an older one keeps the download list and settings. The installed and portable versions share both, so quit the portable one before moving over.

Rivulet looks for a newer version on the website a few times a day and tells you when there is one. **Update now** downloads it, checks it, installs it and opens Rivulet again. To look yourself, open **Settings > About**. To turn the automatic look off, use **Settings > General**. Versions before 0.5.0 cannot do this, so install 0.5.0 over them once.

To uninstall, open **Windows Settings > Apps > Installed apps**, find Rivulet and choose **Uninstall**. It asks whether to remove the download list and settings too. Downloaded files always stay.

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
| `video` | A small addition to yt-dlp, and `tools`, where the scripts above put yt-dlp and FFmpeg |

The extension talks to the app on `127.0.0.1:17651` and must send the pairing code. Passwords, cookies and extra headers of unfinished downloads are encrypted with the Windows account before they are saved, and are sent only to the site the download was added from.

yt-dlp and FFmpeg ship inside the installer, so videos work without any further setup. Their versions and checksums are in `scripts/fetch-video-tools.mjs`, and their licences in `video/NOTICE.txt`.

### Publish a new version

1. Raise `version` in `package.json` and describe the changes in `release-notes.txt`. Users see that text.
2. Run `npm run dist`, or take the `Rivulet-Windows` files from the Build workflow.
3. Upload `Rivulet-Setup-<version>.exe` to the website first, and then replace `update.json` next to it. Installed copies announce the version as soon as `update.json` names it.

The address of `update.json` is `UPDATE_URL` in `src/shared/app.ts`. Updates are only accepted over https, and only when the installer matches the SHA-256 checksum in `update.json`. That protects against damaged files and changes on the way, but not against someone who can change the website itself. To try an update without the website, set `RIVULET_UPDATE_URL` to another address, such as one on `http://127.0.0.1`.

The installer is not code signed, so Windows SmartScreen shows a warning the first time it runs.

Developed by Luminara Technologies. Made in Sri Lanka.
