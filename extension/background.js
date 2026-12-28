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

async function apply() {
  const { agreed } = await chrome.storage.local.get('agreed');
  const isRegistered = (await chrome.scripting.getRegisteredContentScripts()).length > 0;
  if (agreed === true && !isRegistered) await chrome.scripting.registerContentScripts(SCRIPTS);
  if (agreed !== true && isRegistered) await chrome.scripting.unregisterContentScripts();
  await chrome.action.setBadgeText({ text: agreed === true ? '' : 'OFF' });
}

// One at a time: two overlapping runs could both register the same scripts, which is an error.
let last = Promise.resolve();
const sync = () => (last = last.catch(() => {}).then(apply));

const openConsent = () => chrome.tabs.create({ url: 'consent.html' });

// Chrome forgets registered scripts when the extension updates, so this also turns it back on.
chrome.runtime.onInstalled.addListener(async () => {
  sync();
  const { agreed } = await chrome.storage.local.get('agreed');
  if (agreed === undefined) openConsent();
});
chrome.runtime.onStartup.addListener(sync);
chrome.storage.onChanged.addListener(sync);
chrome.action.onClicked.addListener(openConsent);
