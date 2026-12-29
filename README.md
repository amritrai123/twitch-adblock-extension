# Ad Break Skipper

A browser extension that hides ads in Twitch live streams. While an ad runs, it plays the channel's own recording of the
same broadcast, then switches back to live.

This is an early version. It was called "Ad Break Skipper for Twitch" before 0.2.7 and "Twitch Ad Block" before 0.2.3. It has worked on real ads at the start of a stream and in
the middle of one, including breaks of more than 3 minutes.

## Pick your version

There are two ZIPs. They contain the same extension, but each one works only in its own family of browsers.

| Your browser | ZIP to use |
|---|---|
| Chrome, Edge, Brave, and other Chromium browsers, version 120 or newer | [ad-break-skipper-0.2.7.zip](https://github.com/amritrai123/twitch-adblock-extension/releases/download/v0.2.7/ad-break-skipper-0.2.7.zip) |
| Firefox for desktop, version 140 or newer | [ad-break-skipper-0.2.7-firefox.zip](https://github.com/amritrai123/twitch-adblock-extension/releases/download/v0.2.7/ad-break-skipper-0.2.7-firefox.zip) |

See [Compatibility](#compatibility) for other browsers.

## Chrome, Edge, and Brave version

### Install

1. **[Download ad-break-skipper-0.2.7.zip](https://github.com/amritrai123/twitch-adblock-extension/releases/download/v0.2.7/ad-break-skipper-0.2.7.zip)**.
2. Unzip it into a folder that you will keep. The browser loads the extension from that folder at every start.
3. Open `chrome://extensions`, `edge://extensions`, or `brave://extensions`.
4. Turn on **Developer mode**.
5. Click **Load unpacked** and pick the folder that contains `manifest.json`.
6. On the page that opens, read what data the extension uses and click **Agree and turn on**. It does nothing on Twitch
   until you do.
7. Turn off any other Twitch ad blocker. Two at once conflict with each other.
8. Refresh any open Twitch tabs.

### Update

The extension does not update itself.

1. Download the new ZIP.
2. Replace the files in your old folder with the new ones. If you installed 0.2.5 or older, that is the folder named `extension`.
3. Click the reload icon on the extension's card.
4. Refresh your Twitch tabs.

When you update from 0.2.4 or older, the extension stays off until you click **Agree and turn on**.

## Firefox version

Mozilla has not signed this version yet, so **Firefox removes it every time you close the browser**. Repeat the steps
below after each restart.

### Install

1. **[Download ad-break-skipper-0.2.7-firefox.zip](https://github.com/amritrai123/twitch-adblock-extension/releases/download/v0.2.7/ad-break-skipper-0.2.7-firefox.zip)**. Do not unzip it.
2. Open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on** and pick the ZIP.
4. On the page that opens, read what data the extension uses and click **Agree and turn on**. If Firefox asks for access to
   twitch.tv, allow it.
5. Turn off any other Twitch ad blocker.
6. Refresh any open Twitch tabs.

### Update

Download the new Firefox ZIP and load it the same way.

### What has been tested

The Firefox version works on live Twitch streams with simulated ad breaks. It has not been watched during a real ad break yet.

## Compatibility

The two ZIPs differ only in `manifest.json`, the file that tells the browser how to run the extension. **They are not
interchangeable:**

- **The Firefox ZIP does not work in Chrome, Edge, or Brave.** These browsers load it, but it never starts.
- **The Chrome ZIP does not work in Firefox.** Firefox refuses to install it.

| Browser | Chrome ZIP | Firefox ZIP |
|---|---|---|
| Chrome, Edge, Brave | Works, tested in version 159 | Does nothing |
| Opera, Vivaldi, and other Chromium browsers | Should work, not tested | Does not work |
| Firefox for desktop | Refused | Works, tested in version 162 |
| Browsers based on Firefox 140 or newer, such as LibreWolf, Waterfox, Zen, and Floorp | Does not work | Should work, not tested |
| Firefox for Android | Does not work | Not supported |
| Safari | Does not work | Does not work |

You can have both versions installed at the same time in different browsers. Each browser keeps its own setting.

## Turn it off

Click the extension's toolbar button, choose **Turn off**, and refresh your Twitch tabs.

## What to expect

- When an ad starts mid-stream, the picture may pause for a few seconds. In simulated breaks it paused for 4 to 11 seconds in
  total. In two real ones, no single pause was longer than 3 seconds.
- After an ad you may be 10 to 25 seconds behind live, so chat can run ahead of the video.
- Some channels do not record their streams, or only let subscribers watch the recordings. There the picture waits until
  the ad is over.
- It does not block ads that the Twitch page shows outside the video stream.

## Privacy

The extension talks only to Twitch and its video servers. Its own requests are sent signed out, and it does not read
your Twitch login. The [privacy policy](PRIVACY.md) has the details.

## Report a problem

Leave the tab open, press F12, open **Console** and type `Twitch Ad Block` in the filter box. Send a screenshot of
those lines and the channel name. If there are no lines, the extension is not running in that tab. Click its
toolbar button to check that it is on, then refresh the tab and try again.

## Tests and build

`node --test test/adblock.test.js`

`python build.py` runs the tests and builds both ZIPs from `extension/`.

---

An independent project. It is not affiliated with or endorsed by Twitch.
