# Twitch Ad Block

A browser extension that hides ads in Twitch live streams. While an ad runs, it plays the channel's own recording of the
same broadcast, then switches back to live.

This is an early version. It has worked on real ads at the start of a stream and on simulated ads mid-stream. It has
also covered one long real ad break mid-stream, according to its log. More of those still need testing.

It should work in Chrome, Edge, Brave and other Chromium browsers, version 120 or newer. It has been tried in Chrome and Brave.

## Install

1. **[Download the ZIP](https://github.com/amritrai123/twitch-adblock-extension/archive/main.zip)** and unzip it
   somewhere permanent. The browser loads the extension from that folder at every start.
2. Open `chrome://extensions`, `edge://extensions` or `brave://extensions`.
3. Turn on **Developer mode**.
4. Click **Load unpacked** and pick the `extension` folder inside the unzipped folder.
5. Turn off any other Twitch ad blocker. Two at once conflict with each other.
6. Refresh any open Twitch tabs.

## Update

The extension does not update itself. Download the ZIP again, replace the old folder, click the reload icon on the
extension's card, and refresh your Twitch tabs.

## What to expect

- When an ad starts mid-stream, the picture may pause for a few seconds. In simulated breaks it paused for 4 to 11 seconds in total.
- After an ad you may be 10 to 25 seconds behind live, so chat can run ahead of the video.
- Some channels do not record their streams, or only let subscribers watch the recordings. There the picture waits until
  the ad is over.
- It does not block ads that the Twitch page shows outside the video stream.

## Privacy

The extension talks only to Twitch and its video servers. Its own requests are sent signed out, and it does not read
your Twitch login.

## Report a problem

Leave the tab open, press F12, open **Console** and type `Twitch Ad Block` in the filter box. Send a screenshot of
those lines and the channel name. If there are no lines, the extension is not running in that tab. Refresh it and try again.

## Tests

`node --test test/adblock.test.js`
