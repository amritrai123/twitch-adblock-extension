# Twitch Ad Block extension

Blocks ads in Twitch live streams and updates its own blocking script.

Works in Chrome, Edge, Brave and other Chromium browsers.
For Firefox, use [Violentmonkey](https://violentmonkey.github.io/) with the
[vaft userscript](https://github.com/ryanbr/TwitchAdSolutions/raw/master/vaft/vaft.user.js), which also updates itself.

## Set up once

1. **[Download the extension (ZIP)](https://github.com/amritrai123/twitch-adblock-extension/archive/refs/heads/main.zip)** and unzip it somewhere permanent. The browser loads the extension from that folder at every start.
2. Open `chrome://extensions`, `edge://extensions` or `brave://extensions`.
3. Turn on **Developer mode**, click **Load unpacked** and pick the unzipped folder that contains `manifest.json`.
4. On Chrome 138 and newer, open the extension's **Details** page and turn on **Allow User Scripts**. On Chrome 120–137, **Developer mode** already enables user scripts. [Chrome's user script setup guide](https://developer.chrome.com/docs/extensions/reference/api/userScripts#enable-usage-of-the-userscripts-api)
5. Wait about a minute for the extension to pick up the setting, then refresh any open Twitch tabs.

Use only one Twitch ad blocker at a time. They conflict with each other.

## How updates work

The extension checks GitHub for a new script every 6 hours, when the browser starts,
and when you enable user script access. It saves a download only after Chrome
registers it. If a download fails or Chrome rejects it, the current script stays in use.

The extension runs on top-level Twitch pages and in supported Twitch embeds.
These frame rules apply to both bundled and downloaded scripts.

With user script access off, it runs the bundled `vaft.js` and the icon shows `!`.
Hover over the icon to see its status. Refresh Twitch after changing user script access or receiving an update.

Updates run on twitch.tv without review, so you are trusting the maintainer of
[ryanbr/TwitchAdSolutions](https://github.com/ryanbr/TwitchAdSolutions).

## Credits

`vaft.js` is an unmodified copy of vaft 68.5.144 from ryanbr/TwitchAdSolutions (MIT, see `LICENSE`).
