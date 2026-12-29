// Runs adblock.js on Twitch only while the user has agreed on consent.html (chrome.storage.local, key "agreed").
const SCRIPTS = [
  {
    id: 'twitch',
    matches: ['*://*.twitch.tv/*'],
    excludeMatches: ['*://player.twitch.tv/*', '*://embed.twitch.tv/*'],
    js: ['adblock.js'],
    runAt: 'document_start',
    world: 'MAIN',
  },
  {
    id: 'embedded-player',
    matches: ['*://player.twitch.tv/*', '*://embed.twitch.tv/*'],
    js: ['adblock.js'],
    runAt: 'document_start',
    world: 'MAIN',
    allFrames: true,
  },
];

// People can block the extension on twitch.tv in the browser itself, and then registered scripts do nothing.
const hasAccess = () => chrome.permissions.contains({ origins: ['https://www.twitch.tv/*'] });

async function apply() {
  const { agreed } = await chrome.storage.local.get('agreed');
  const isRegistered = (await chrome.scripting.getRegisteredContentScripts()).length > 0;
  if (agreed === true && !isRegistered) await chrome.scripting.registerContentScripts(SCRIPTS);
  if (agreed !== true && isRegistered) await chrome.scripting.unregisterContentScripts();
  await chrome.action.setBadgeText({ text: agreed === true && await hasAccess() ? '' : 'OFF' });
}

// One at a time: two overlapping runs could both register the same scripts, which is an error.
let last = Promise.resolve();
const sync = () => (last = last.catch(() => {}).then(apply));

const openConsent = () => chrome.tabs.create({ url: 'consent.html' });

// Opens the consent page once. Firefox refuses while only private windows are open, so the next start tries again.
async function ask() {
  const { agreed, asked } = await chrome.storage.local.get(['agreed', 'asked']);
  if (agreed !== undefined || asked) return;
  await openConsent();
  await chrome.storage.local.set({ asked: true });
}

// Browsers forget registered scripts and the badge at different times: after an update, a downgrade, or being turned
// off and on. No event covers them all, so check at every start. The events below wake this script when needed.
sync();
ask().catch(() => {});
chrome.runtime.onInstalled.addListener(sync);
chrome.runtime.onStartup.addListener(sync);
chrome.storage.onChanged.addListener(sync);
chrome.permissions.onAdded.addListener(sync);
chrome.permissions.onRemoved.addListener(sync);
chrome.action.onClicked.addListener(openConsent);
