const SOURCE = 'https://raw.githubusercontent.com/ryanbr/TwitchAdSolutions/master/vaft/vaft.user.js';
const ID = 'vaft';
const MATCHES = ['*://*.twitch.tv/*'];
const UPDATE_MINUTES = 360;
const SETUP_RETRY_MINUTES = 0.5;

const versionOf = code => code.match(/^\/\/ @version\s+([\d.]+)\s*$/m)?.[1];

function isNewer(a, b) {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  }
  return false;
}

// Chrome only exposes userScripts once "Allow User Scripts" is on.
async function canUpdate() {
  try {
    await chrome.userScripts.getScripts();
    return true;
  } catch {
    return false;
  }
}

async function currentScript() {
  const bundled = await (await fetch(chrome.runtime.getURL('vaft.js'))).text();
  const { code } = await chrome.storage.local.get('code');
  return code && isNewer(versionOf(code), versionOf(bundled)) ? code : bundled;
}

async function download() {
  const response = await fetch(SOURCE, { cache: 'no-cache', credentials: 'omit' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const code = await response.text();
  if (!code.startsWith('// ==UserScript==') || !versionOf(code) || !code.trimEnd().endsWith('})();')) {
    throw new Error('Downloaded file is not a complete userscript');
  }
  return code;
}

async function registerBundled() {
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [ID] });
  if (existing.length) return;
  await chrome.scripting.registerContentScripts([
    { id: ID, matches: MATCHES, js: ['vaft.js'], runAt: 'document_start', world: 'MAIN', allFrames: true }
  ]);
}

async function registerUpdatable(code) {
  const script = { id: ID, matches: MATCHES, js: [{ code }], runAt: 'document_start', world: 'MAIN', allFrames: true };
  const existing = await chrome.userScripts.getScripts({ ids: [ID] });
  await (existing.length ? chrome.userScripts.update([script]) : chrome.userScripts.register([script]));
  // Two copies would conflict, so drop the bundled one.
  const bundled = await chrome.scripting.getRegisteredContentScripts({ ids: [ID] });
  if (bundled.length) await chrome.scripting.unregisterContentScripts({ ids: [ID] });
}

async function refresh() {
  const updatable = await canUpdate();
  await chrome.alarms.create('refresh', { periodInMinutes: updatable ? UPDATE_MINUTES : SETUP_RETRY_MINUTES });
  await chrome.action.setBadgeText({ text: updatable ? '' : '!' });
  if (!updatable) {
    await registerBundled();
    await chrome.action.setTitle({ title: 'Twitch Ad Block: click, then turn on "Allow User Scripts" to get updates' });
    return;
  }

  let code = await currentScript();
  await registerUpdatable(code);
  let note = '';
  try {
    const latest = await download();
    if (isNewer(versionOf(latest), versionOf(code))) {
      await chrome.storage.local.set({ code: latest });
      await registerUpdatable(latest);
      code = latest;
    }
  } catch (error) {
    console.warn('Update check failed, keeping the current script:', error);
    note = ' (last update check failed, will retry)';
  }
  await chrome.action.setTitle({ title: `Twitch Ad Block: script ${versionOf(code)}${note}` });
}

let queue = Promise.resolve();
const queueRefresh = () => (queue = queue.then(refresh).catch(console.error));

const openSettings = () => chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  await queueRefresh();
  if (reason === 'install' && !(await canUpdate())) openSettings();
});
chrome.runtime.onStartup.addListener(queueRefresh);
chrome.alarms.onAlarm.addListener(queueRefresh);
chrome.action.onClicked.addListener(openSettings);
