# Privacy policy: Ad Break Skipper for Twitch

Last updated: December 28, 2026

**In short:** the developer receives no data from this extension. It has no server, no analytics and no accounts. The
only services it contacts are Twitch and the video servers Twitch uses.

## What the extension does

During an ad break in a Twitch live stream, the extension plays the channel's own in-progress recording instead of the
ad. It runs on twitch.tv pages and inside Twitch players embedded in other websites. On other websites it runs only
inside the Twitch player and cannot see the rest of the page.

## Your choice

After you install it, the extension opens a page that explains what it reads and sends. It does nothing on Twitch until
you click "Agree and turn on". To change your mind, click the extension's toolbar button, choose "Turn off", then
refresh any open Twitch tabs.

When you install it, Firefox also says that the extension collects browsing activity and website content. That is the
channel name and the ID of its recording, which are sent to Twitch as described below.

## What it reads in your browser

- **The channel you are watching and the stream's playlist** (the list of video pieces the player loads). It needs these
  to notice an ad break and find the matching recording.
- **Whether the video is playing or frozen,** to measure how long the picture stands still.

Requests made by Twitch's own player pass through the extension. They can contain a Twitch access token for your
session. The extension does not save that token or use it in its own requests.

## What it sends, and to whom

When you open a live channel, and again during ad breaks, the extension makes its own requests:

| Sent to | What is sent | Why |
|---|---|---|
| Twitch | The channel name, the ID of its recording, Twitch's public website ID (the same for everyone), and a random ID created anew for each lookup | To find the recording and get permission to play it |
| Twitch's video servers, some of which are run by hosting companies | Requests for pieces of the recording and the live stream | To play the recording and line it up with the live stream |

These requests are sent signed out, without cookies or your Twitch login. As with any web request, the receiving server
can see your IP address and browser type. Twitch handles what it receives under its own
[privacy notice](https://www.twitch.tv/p/legal/privacy-notice/).

## What it stores

The extension saves two settings on your device: whether you agreed, and whether it has already opened its consent page.
Removing the extension deletes them.

While a stream is open, the extension keeps its playlist in memory, and this is gone when you close the tab.

It also writes short status messages to the browser's developer console, such as the channel name and when an ad break
started. They stay in your browser. The developer sees them only if you choose to copy and send them.

## What it never does

- It does not sell or share your data, or use it for advertising, profiling or credit decisions.
- It does not collect your name, email address, passwords, messages, payment details or location.
- It does not record your browsing on other websites.

## Chrome Web Store user data policy

The extension's use of information complies with the
[Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq), including
the Limited Use requirements.

## Changes and contact

Changes to this policy will be posted on this page with a new date. For questions, open an issue at
<https://github.com/amritrai123/twitch-adblock-extension/issues>. Issues are public, so do not include personal
information.

Ad Break Skipper for Twitch is an independent project. It is not affiliated with or endorsed by Twitch.
