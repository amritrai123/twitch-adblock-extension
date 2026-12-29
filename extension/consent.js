// Shows and saves the user's choice. background.js acts on it.
const $ = id => document.getElementById(id);
// Firefox lets people turn off an extension's access to a site, and then nothing runs there.
const TWITCH = { origins: chrome.runtime.getManifest().host_permissions };
// Someone may allow only the main site. The extension works there, so that counts as on.
const hasAccess = () => chrome.permissions.contains({ origins: ['https://www.twitch.tv/*'] });

async function show() {
  const { agreed } = await chrome.storage.local.get('agreed');
  const isOn = agreed === true && await hasAccess();
  $('intro').hidden = agreed !== undefined;
  $('status').hidden = agreed === undefined;
  $('status').textContent = isOn
    ? 'The extension is on. Refresh any open Twitch tabs.'
    : agreed === true
      ? 'The extension is off because your browser does not let it run on twitch.tv. Refresh any open Twitch tabs to stop it there too.'
      : 'The extension is off. Refresh any open Twitch tabs to stop it there too.';
  $('agree').hidden = isOn;
  $('decline').hidden = agreed !== undefined;
  $('turn-off').hidden = agreed !== true;
}
const update = () => show().catch(() => { $('error').textContent = 'Your saved choice could not be read. Please reload this page.'; });

async function choose(agreed) {
  $('error').textContent = '';
  try {
    // Must come first: browsers only allow this question right after a click. Without a need to ask, it is silent.
    if (agreed && !await chrome.permissions.request(TWITCH) && !await hasAccess()) {
      $('error').textContent = 'The extension needs access to twitch.tv to work, so nothing has changed.';
      return;
    }
    await chrome.storage.local.set({ agreed });
  } catch {
    $('error').textContent = 'Your choice could not be saved, so nothing has changed. Please try again.';
    return;
  }
  await update();
  $('status').focus(); // the pressed button may be gone; this also makes screen readers read the new state
}

$('agree').addEventListener('click', () => choose(true));
$('decline').addEventListener('click', () => choose(false));
$('turn-off').addEventListener('click', () => choose(false));

// Keeps this page right when the choice or the access changes elsewhere.
chrome.storage.onChanged.addListener(update);
chrome.permissions.onAdded.addListener(update);
chrome.permissions.onRemoved.addListener(update);
update();
