// Shows and saves the user's choice. background.js acts on it.
const $ = id => document.getElementById(id);

function show(agreed) {
  $('intro').hidden = agreed !== undefined;
  $('status').hidden = agreed === undefined;
  $('status').textContent = agreed === true
    ? 'The extension is on. Refresh any open Twitch tabs.'
    : 'The extension is off. Refresh any open Twitch tabs to stop it there too.';
  $('agree').hidden = agreed === true;
  $('decline').hidden = agreed !== undefined;
  $('turn-off').hidden = agreed !== true;
}

async function choose(agreed) {
  $('error').textContent = '';
  try {
    await chrome.storage.local.set({ agreed });
  } catch {
    $('error').textContent = 'Your choice could not be saved, so nothing has changed. Please try again.';
    return;
  }
  show(agreed);
  $('status').focus(); // the pressed button may be gone; this also makes screen readers read the new state
}

$('agree').addEventListener('click', () => choose(true));
$('decline').addEventListener('click', () => choose(false));
$('turn-off').addEventListener('click', () => choose(false));

// Keeps a second copy of this page up to date.
chrome.storage.onChanged.addListener(changes => { if (changes.agreed) show(changes.agreed.newValue); });
chrome.storage.local.get('agreed').then(({ agreed }) => show(agreed), () => {
  $('error').textContent = 'Your saved choice could not be read. Please reload this page.';
});
