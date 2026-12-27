const SOURCE = 'https://raw.githubusercontent.com/ryanbr/TwitchAdSolutions/master/vaft/vaft.user.js';
const EMBED_MATCHES = ['*://player.twitch.tv/*', '*://embed.twitch.tv/*', '*://*.twitch.tv/embed/*'];
// The embed rule also matches top-level player pages. Exclude those from the first rule.
const FRAME_SCOPES = [
  { id: 'vaft', matches: ['*://*.twitch.tv/*'], excludeMatches: EMBED_MATCHES, allFrames: false },
  { id: 'vaft-embeds', matches: EMBED_MATCHES, allFrames: true }
];
const FILTER = scriptFilter(FRAME_SCOPES);
const UPDATE_ALARM = 'refresh';
const ACCESS_ALARM = 'user-script-access';
const UPDATE_MINUTES = 360;
const ACCESS_MINUTES = 1;
const DOWNLOAD_TIMEOUT_MS = 20_000;

function readScript(code) {
  if (typeof code !== 'string' || !code.startsWith('// ==UserScript==') || !code.trimEnd().endsWith('})();')) return;
  const metadataEnd = code.indexOf('\n// ==/UserScript==');
  if (metadataEnd === -1) return;
  const version = code.slice(0, metadataEnd).match(/^\/\/[ \t]+@version[ \t]+(\d+(?:\.\d+)*)[ \t]*\r?$/m)?.[1];
  if (version) return { code, version };
}

function compareVersions(a, b) {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const difference = (x[i] ?? 0) - (y[i] ?? 0);
    if (difference) return difference;
  }
  return 0;
}

async function registeredUserScripts() {
  try {
    return await chrome.userScripts.getScripts(FILTER);
  } catch {
    return null;
  }
}

async function readBundledScript() {
  const response = await fetch(chrome.runtime.getURL('vaft.js'));
  const script = response.ok && readScript(await response.text());
  if (!script) throw new Error('Could not read the bundled vaft.js');
  return script;
}

async function download() {
  const response = await fetch(SOURCE, {
    cache: 'no-cache',
    credentials: 'omit',
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)
  });
  if (!response.ok) throw new Error('GitHub returned HTTP ' + response.status);
  const script = readScript(await response.text());
  if (!script) throw new Error('Downloaded file has invalid userscript metadata or an incomplete ending');
  return script;
}

async function setStatus(title, text = '') {
  await chrome.action.setTitle({ title });
  await chrome.action.setBadgeText({ text });
}

function samePatterns(actual = [], expected = []) {
  return actual.length === expected.length && expected.every(pattern => actual.includes(pattern));
}

function hasFrameScopes(registered) {
  return FRAME_SCOPES.every(scope => {
    const script = registered.find(script => script.id === scope.id);
    return script && Boolean(script.allFrames) === scope.allFrames
      && samePatterns(script.matches, scope.matches)
      && samePatterns(script.excludeMatches, scope.excludeMatches);
  });
}

function frameScripts(js) {
  return FRAME_SCOPES.map(scope => ({ ...scope, js, runAt: 'document_start', world: 'MAIN' }));
}

function scriptFilter(scripts) {
  return { ids: scripts.map(script => script.id) };
}

async function setFrameScripts(api, registered, js) {
  const ids = new Set(registered.map(script => script.id));
  const scripts = frameScripts(js);
  const missing = scripts.filter(script => !ids.has(script.id));
  const existing = scripts.filter(script => ids.has(script.id));

  if (missing.length) await api.register(missing);
  if (!existing.length) return;
  try {
    await api.update(existing);
  } catch (error) {
    if (missing.length) {
      try {
        await api.unregister(scriptFilter(missing));
      } catch (cleanupError) {
        console.warn('Could not roll back the new vaft registration', cleanupError);
      }
    }
    throw error;
  }
}

async function useBundled(registered, reason) {
  if (!hasFrameScopes(registered)) {
    await setFrameScripts({
      register: scripts => chrome.scripting.registerContentScripts(scripts),
      update: scripts => chrome.scripting.updateContentScripts(scripts),
      unregister: filter => chrome.scripting.unregisterContentScripts(filter)
    }, registered, ['vaft.js']);
  }
  await setStatus('Twitch Ad Block (bundled script). ' + reason, '!');
}

async function restoreUserScript(registered, bundled, cached) {
  const activeCodes = new Set(registered.map(script => script.js?.[0]?.code));
  const active = [...activeCodes].map(readScript);
  const candidates = [...active, bundled, cached].filter(Boolean);
  candidates.sort((a, b) => compareVersions(b.version, a.version));
  const hasScopes = hasFrameScopes(registered);

  for (const script of candidates) {
    if (hasScopes && activeCodes.size === 1 && activeCodes.has(script.code)) return script;
    try {
      await setFrameScripts(chrome.userScripts, registered, [{ code: script.code }]);
      return script;
    } catch (error) {
      console.warn('Could not register vaft ' + script.version, error);
    }
  }
}

async function refresh(checkForUpdate) {
  const [userScripts, fallbackScripts] = await Promise.all([
    registeredUserScripts(),
    chrome.scripting.getRegisteredContentScripts(FILTER)
  ]);
  const hasFallback = fallbackScripts.length > 0;
  if (!userScripts) {
    await useBundled(fallbackScripts, 'Enable user scripts in Extensions to get updates.');
    return;
  }

  if (!checkForUpdate && !hasFallback && hasFrameScopes(userScripts)) return;

  const [bundled, { code: storedCode }] = await Promise.all([
    readBundledScript(),
    chrome.storage.local.get('code').catch(error => {
      console.warn('Could not read the vaft update cache', error);
      return {};
    })
  ]);
  let current = await restoreUserScript(userScripts, bundled, readScript(storedCode));
  if (!current) {
    if (userScripts.length) await chrome.userScripts.unregister(scriptFilter(userScripts)).catch(console.warn);
    await useBundled(fallbackScripts, 'Could not register the user script. Retrying automatically.');
    return;
  }
  if (hasFallback) await chrome.scripting.unregisterContentScripts(scriptFilter(fallbackScripts));

  let note = '';
  try {
    const latest = await download();
    if (compareVersions(latest.version, current.version) > 0) {
      await chrome.userScripts.update(frameScripts([{ code: latest.code }]));
      current = latest;
    }
  } catch (error) {
    console.warn('Update check failed, keeping the current script', error);
    note = ' (update check failed)';
  }

  try {
    const codeToCache = current.code === bundled.code ? undefined : current.code;
    if (codeToCache !== storedCode) {
      if (codeToCache === undefined) await chrome.storage.local.remove('code');
      else await chrome.storage.local.set({ code: codeToCache });
    }
  } catch (error) {
    console.warn('Could not save the active vaft script', error);
    note ||= ' (could not save the update)';
  }
  await setStatus('Twitch Ad Block (vaft ' + current.version + ')' + note);
}

async function ensureAlarm(name, periodInMinutes) {
  const alarm = await chrome.alarms.get(name);
  if (alarm?.periodInMinutes !== periodInMinutes) await chrome.alarms.create(name, { periodInMinutes });
}

let queue = Promise.all([
  ensureAlarm(UPDATE_ALARM, UPDATE_MINUTES),
  ensureAlarm(ACCESS_ALARM, ACCESS_MINUTES)
]).catch(console.error);
const queueRefresh = checkForUpdate => (queue = queue.then(() => refresh(checkForUpdate)).catch(console.error));

const openSettings = () => chrome.tabs.create({ url: 'chrome://extensions/?id=' + chrome.runtime.id }).catch(console.error);

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  await queueRefresh(true);
  if (reason === 'install' && !(await registeredUserScripts())) await openSettings();
});
chrome.runtime.onStartup.addListener(() => queueRefresh(true));
chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === UPDATE_ALARM || name === ACCESS_ALARM) return queueRefresh(name === UPDATE_ALARM);
});
chrome.action.onClicked.addListener(openSettings);
