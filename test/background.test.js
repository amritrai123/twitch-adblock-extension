const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { runInNewContext } = require('node:vm');

const worker = readFileSync(join(__dirname, '../background.js'), 'utf8');
const bundled = readFileSync(join(__dirname, '../vaft.js'), 'utf8');
const script = version => '// ==UserScript==\n// @version ' + version + '\n// ==/UserScript==\n(function() {})();';
const event = () => ({ addListener(listener) { this.fire = listener; } });

function registry(initial = [], rejects) {
  const scripts = new Map(initial.map(script => [script.id, script]));
  const write = async (registrations, update) => {
    for (const script of registrations) {
      if (scripts.has(script.id) !== update || rejects?.(script, update)) {
        throw new Error('Registration rejected');
      }
    }
    for (const script of registrations) scripts.set(script.id, { ...scripts.get(script.id), ...script });
  };
  return {
    async list({ ids } = {}) { return [...scripts.values()].filter(script => !ids || ids.includes(script.id)); },
    register: registrations => write(registrations, false),
    update: registrations => write(registrations, true),
    async unregister({ ids }) {
      if (ids.some(id => !scripts.has(id))) throw new Error('Script ID does not exist');
      for (const id of ids) scripts.delete(id);
    }
  };
}

function startWorker(options) {
  const state = { allowed: true, downloads: 0, ...options };
  const alarms = new Map();
  const errors = [];
  const user = registry(state.userRegistrations, (registration, update) =>
    registration.js[0].code === state.rejected || state.rejectRegistration?.(registration, update)
  );
  const fallback = registry(state.fallbackRegistrations);
  const userScripts = {
    getScripts: user.list,
    register: user.register,
    update: user.update,
    unregister: user.unregister
  };
  const chrome = {
    get userScripts() { return state.allowed ? userScripts : undefined; },
    action: {
      onClicked: event(),
      async setBadgeText({ text }) { state.badge = text; },
      async setTitle({ title }) { state.title = title; }
    },
    alarms: {
      onAlarm: event(),
      async get(name) { return alarms.get(name); },
      async create(name, alarm) { alarms.set(name, alarm); }
    },
    runtime: { onInstalled: event(), onStartup: event(), getURL: file => file },
    scripting: {
      getRegisteredContentScripts: fallback.list,
      registerContentScripts: fallback.register,
      updateContentScripts: fallback.update,
      unregisterContentScripts: fallback.unregister
    },
    storage: {
      local: {
        async get() { return { code: state.cached }; },
        async remove() { delete state.cached; },
        async set({ code }) {
          if (state.cacheWriteFails) throw new Error('Cache write failed');
          state.cached = code;
        }
      }
    }
  };
  const load = () => runInNewContext(worker, {
    AbortSignal,
    chrome,
    console: { warn() {}, error: error => errors.push(error) },
    async fetch(url) {
      if (url === 'vaft.js') return new Response(bundled);
      state.downloads++;
      if (state.latest) return new Response(state.latest);
      return new Response(null, { status: 503 });
    }
  });
  load();
  return { state, user, fallback, alarms, errors, load, startup: chrome.runtime.onStartup, alarm: chrome.alarms.onAlarm };
}

async function assertUserScript(user, code) {
  const scripts = await user.list();
  assert.equal(scripts.length, 2);
  assert.ok(scripts.every(script => script.js[0].code === code));
}

async function assertFrameScopes(registrations) {
  const scripts = await registrations.list();
  assert.equal(scripts.length, 2);
  const main = scripts.find(script => script.id === 'vaft');
  const embeds = scripts.find(script => script.id === 'vaft-embeds');
  const embedMatches = ['*://*.twitch.tv/embed/*', '*://embed.twitch.tv/*', '*://player.twitch.tv/*'];

  assert.equal(main.allFrames, false);
  assert.deepEqual(Array.from(main.matches), ['*://*.twitch.tv/*']);
  assert.deepEqual(Array.from(main.excludeMatches).sort(), embedMatches);
  assert.equal(embeds.allFrames, true);
  assert.deepEqual(Array.from(embeds.matches).sort(), embedMatches);
  for (const script of scripts) {
    assert.equal(script.runAt, 'document_start');
    assert.equal(script.world, 'MAIN');
  }
}

test('Chrome rejecting a download leaves the current script and its cache intact', async () => {
  const cached = script('69.1.1');
  const rejected = script('69.1.2');
  const { state, user, startup, errors } = startWorker({ cached, latest: rejected, rejected });

  await startup.fire();

  await assertUserScript(user, cached);
  assert.equal(state.cached, cached);
  assert.match(state.title, /69\.1\.1.*update check failed/);
  assert.deepEqual(errors, []);
});

test('startup recovers from a cached script rejected by Chrome', async () => {
  const cached = script('69.1.2');
  const { state, user, startup, errors } = startWorker({ cached, rejected: cached });

  await startup.fire();

  await assertUserScript(user, bundled);
  assert.equal(state.cached, undefined);
  assert.deepEqual(errors, []);
});

test('startup ignores malformed cache data and saves a newer download', async () => {
  const latest = script('69.1.2');
  const { state, user, startup, errors } = startWorker({ cached: { version: '69.1.1' }, latest });

  await startup.fire();

  await assertUserScript(user, latest);
  assert.equal(state.cached, latest);
  assert.deepEqual(errors, []);
});

test('a restarted worker preserves a newer registered script after a cache write fails', async () => {
  const cached = script('69.1.9');
  const latest = script('69.1.10');
  const { state, user, load, startup, errors } = startWorker({ cached, latest, cacheWriteFails: true });

  await startup.fire();
  await assertUserScript(user, latest);
  assert.equal(state.cached, cached);
  assert.match(state.title, /69\.1\.10.*could not save/);

  state.cacheWriteFails = false;
  state.latest = undefined;
  load();
  await startup.fire();

  await assertUserScript(user, latest);
  assert.equal(state.cached, latest);
  assert.deepEqual(errors, []);
});

test('the access alarm restores the bundled script without extra downloads', async () => {
  const latest = script('69.1.2');
  const { state, user, fallback, alarms, startup, alarm, errors } = startWorker({ allowed: false, latest });
  const checkAccess = () => alarm.fire({ name: 'user-script-access' });

  await startup.fire();
  await assertFrameScopes(fallback);
  assert.equal(state.badge, '!');
  assert.equal(state.downloads, 0);
  assert.equal(alarms.get('refresh').periodInMinutes, 360);
  assert.equal(alarms.get('user-script-access').periodInMinutes, 1);

  state.allowed = true;
  await checkAccess();
  assert.deepEqual(await fallback.list(), []);
  await assertUserScript(user, latest);
  assert.equal(state.badge, '');

  await checkAccess();
  await alarm.fire({ name: 'unrelated' });
  assert.equal(state.downloads, 1);

  state.allowed = false;
  await checkAccess();
  await assertFrameScopes(fallback);
  assert.equal(state.badge, '!');
  assert.equal(state.downloads, 1);
  assert.deepEqual(errors, []);
});

test('the access alarm restores the warning badge after the browser clears it', async () => {
  const { state, startup, alarm, errors } = startWorker({ allowed: false });
  await startup.fire();

  // Disabling and re-enabling the extension resets its icon but fires no startup event.
  state.badge = '';
  state.title = 'Twitch Ad Block';
  await alarm.fire({ name: 'user-script-access' });

  assert.equal(state.badge, '!');
  assert.match(state.title, /bundled script/);
  assert.equal(state.downloads, 0);
  assert.deepEqual(errors, []);
});

test('automatic updates preserve the frame rules in both registrations', async () => {
  const { state, user, startup, alarm, errors } = startWorker({ latest: script('69.1.1') });
  await startup.fire();
  await assertFrameScopes(user);

  state.latest = script('69.1.2');
  await alarm.fire({ name: 'refresh' });

  await assertFrameScopes(user);
  await assertUserScript(user, state.latest);
  assert.equal(state.cached, state.latest);
  assert.deepEqual(errors, []);
});

test('the access alarm scopes an existing broad user script while GitHub is unavailable', async () => {
  const code = script('69.1.1');
  const { state, user, alarm, errors } = startWorker({
    userRegistrations: [{ id: 'vaft', matches: ['*://*.twitch.tv/*'], allFrames: true, js: [{ code }] }]
  });

  await alarm.fire({ name: 'user-script-access' });

  await assertFrameScopes(user);
  await assertUserScript(user, code);
  assert.equal(state.cached, code);
  assert.deepEqual(errors, []);
});

test('the access alarm scopes an existing broad bundled script', async () => {
  const { state, fallback, alarm, errors } = startWorker({
    allowed: false,
    fallbackRegistrations: [{ id: 'vaft', matches: ['*://*.twitch.tv/*'], allFrames: true, js: ['vaft.js'] }]
  });

  await alarm.fire({ name: 'user-script-access' });

  await assertFrameScopes(fallback);
  assert.ok((await fallback.list()).every(script => script.js[0] === 'vaft.js'));
  assert.equal(state.downloads, 0);
  assert.deepEqual(errors, []);
});

test('enabling updates removes a single legacy bundled registration', async () => {
  const latest = script('69.1.1');
  const { state, user, fallback, alarm, errors } = startWorker({
    latest,
    fallbackRegistrations: [{ id: 'vaft', allFrames: true, js: ['vaft.js'] }]
  });

  await alarm.fire({ name: 'user-script-access' });

  await assertFrameScopes(user);
  await assertUserScript(user, latest);
  assert.deepEqual(await fallback.list(), []);
  assert.equal(state.badge, '');
  assert.deepEqual(errors, []);
});

test('a failed migration can retry with the previously registered script', async () => {
  const active = script('69.1.1');
  const cached = script('69.1.2');
  const { state, user, startup, errors } = startWorker({
    cached,
    userRegistrations: [{ id: 'vaft', allFrames: true, js: [{ code: active }] }],
    rejectRegistration: (registration, update) => update && registration.js[0].code === cached
  });

  await startup.fire();

  await assertFrameScopes(user);
  await assertUserScript(user, active);
  assert.equal(state.cached, active);
  assert.deepEqual(errors, []);
});
