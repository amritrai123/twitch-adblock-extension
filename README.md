# Twitch Ad Block extension

Blocks ads in Twitch live streams and updates its own blocking script.

Works in Chrome, Edge, Brave and other Chromium browsers (version 120 or newer).
For Firefox, use [Violentmonkey](https://violentmonkey.github.io/) with the
[vaft userscript](https://github.com/ryanbr/TwitchAdSolutions/raw/master/vaft/vaft.user.js), which also updates itself.

## Set up once

1. Put this folder somewhere permanent. The browser loads the extension from it at every start.
2. Open `chrome://extensions`, `edge://extensions` or `brave://extensions`.
3. Turn on **Developer mode**, click **Load unpacked** and pick this folder.
4. On the extension's **Details** page, turn on **Allow User Scripts**.
5. Wait about a minute, then refresh Twitch.

Use only one Twitch ad blocker at a time. They conflict with each other.

## How updates work

The extension checks GitHub for a new script every 6 hours and when the browser starts.
If a check fails, it keeps the script it already has.

Without **Allow User Scripts**, it runs the bundled `vaft.js` and cannot update. The icon shows `!`.
Hover over the icon to see the script version in use.

Updates run on twitch.tv without review, so you are trusting the maintainer of
[ryanbr/TwitchAdSolutions](https://github.com/ryanbr/TwitchAdSolutions).

## Credits

`vaft.js` is an unmodified copy of vaft 68.5.144 from ryanbr/TwitchAdSolutions (MIT, see `LICENSE`).
