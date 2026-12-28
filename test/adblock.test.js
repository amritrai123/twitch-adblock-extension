const assert = require('node:assert/strict');
const test = require('node:test');
const { createEngine, hookWorker, watchPauses } = require(process.env.ADBLOCK ?? '../extension/adblock.js');

const MASTER = 'https://usher.ttvnw.net/api/v2/channel/hls/someone.m3u8?token=x';
const LIVE = 'https://live.example/v1/playlist/1080.m3u8';
const LIVE_720 = 'https://live.example/v1/playlist/720.m3u8';
const PTS_WRAP = 2 ** 33 / 90000;
const START = Date.parse('2026-01-01T00:00:00Z') / 1000;
const CLOCK = 5000; // media time at live second 0
const RECORDING_START = 60 - CLOCK; // live second at which the recording starts

// One MPEG-TS packet holding a video timestamp.
function packet(seconds) {
  const b = new Uint8Array(188), t = Math.round((seconds % PTS_WRAP) * 90000), hi = Math.floor(t / 2 ** 30);
  b.set([0x47, 0x40, 0, 0x10, 0, 0, 1, 0xe0, 0, 0, 0x80, 0x80, 5, 0x21 | (hi << 1), (t >> 22) & 255, ((t >> 14) & 254) | 1, (t >> 7) & 255, ((t << 1) & 254) | 1]);
  return b;
}

// MP4 as Twitch sends it: an init segment (audio track 1, video track 2) and fragments that hold both tracks.
const box = (type, ...parts) => { const body = Buffer.concat(parts), head = Buffer.alloc(8); head.writeUInt32BE(body.length + 8); head.write(type, 4); return Buffer.concat([head, body]); };
const u32 = (...numbers) => { const b = Buffer.alloc(numbers.length * 4); numbers.forEach((n, i) => b.writeUInt32BE(n, i * 4)); return b; };
const track = (id, kind, scale) => box('trak', box('tkhd', u32(0, 0, 0, id)), box('mdia', box('mdhd', u32(0, 0, 0, scale, 0)), box('hdlr', u32(0, 0), Buffer.from(kind))));
const MP4_INIT = box('moov', track(1, 'soun', 48000), track(2, 'vide', 60000));
function fragment(seconds, { wide = false } = {}) {
  const time = t => box('tfdt', wide ? u32(1 << 24, Math.floor(t / 2 ** 32), t % 2 ** 32) : u32(0, t));
  return box('moof', box('traf', box('tfhd', u32(0, 1)), time(7)), box('traf', box('tfhd', u32(0, 2)), time(Math.round(seconds * 60000))));
}
const iso = s => new Date((START + s) * 1000).toISOString();

// Live playlist from second `from`; segments at or after `adFrom` and before `adTo` are ads.
// drift: how much later Twitch dates the live segments after the ad. cutAt: where the broadcast itself restarted.
function live(from, { adFrom = Infinity, adTo = Infinity, count = 10, prefetch = 0, runtAt, drift = 0, cutAt } = {}) {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:6', '#EXT-X-MEDIA-SEQUENCE:' + from / 2];
  let hasAd = false;
  for (let i = 0; i < count; i++) {
    const at = from + i * 2, ad = at >= adFrom && at < adTo;
    hasAd ||= ad;
    if (at === cutAt) lines.push('#EXT-X-DISCONTINUITY');
    lines.push('#EXT-X-PROGRAM-DATE-TIME:' + iso(at >= adTo ? at + drift : at), '#EXTINF:' + (at === runtAt ? '0.200' : '2.000') + ',' + (ad ? '12345' : 'live'), (ad ? 'https://ads.example/' : 'https://live.example/') + at + '.ts');
  }
  if (hasAd) lines.splice(4, 0, '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="' + iso(adFrom) + '",DURATION=30');
  for (let i = 0; i < prefetch; i++) lines.push('#EXT-X-TWITCH-PREFETCH:https://live.example/' + (from + (count + i) * 2) + '.ts');
  return lines.join('\n') + '\n';
}

const MASTER_TEXT = '#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a",FRAME-RATE=60\n' + LIVE + '\n#EXT-X-STREAM-INF:RESOLUTION=1280x720,CODECS="avc1.4D401F,mp4a",FRAME-RATE=60\n' + LIVE_720 + '\n';

function setup({ recorded = true, master = MASTER_TEXT, media = second => CLOCK + second, mp4 = false } = {}) {
  // recordedTo: live second the recording has reached. fail: URL -> HTTP status, if that request should fail.
  // gapAt: live second at which the recording has a discontinuity; its clock continues 8 s later.
  const state = { recordedTo: 0, clock: 1e6, auth: [], log: [], opened: 0, fail: () => 0, media, gapAt: Infinity };
  const fetch = async (url, options = {}) => {
    const status = state.fail(url);
    if (status) return new Response('', { status });
    assert.equal(options.credentials, 'omit');
    if (url.startsWith('https://gql')) {
      state.auth.push(options.headers.Authorization, options.credentials);
      const query = JSON.parse(options.body).query;
      return Response.json({ data: query.includes('videoPlaybackAccessToken')
        ? { videoPlaybackAccessToken: { value: 'v', signature: 's' } }
        : { user: { stream: { createdAt: iso(0) }, videos: { edges: recorded ? [{ node: { id: '1', status: 'RECORDING', recordedAt: iso(5) } }] : [] } } } });
    }
    if (url.includes('/vod/')) state.opened++;
    if (url.includes('/vod/')) return new Response('#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1280x720,CODECS="avc1.4D401F,mp4a",FRAME-RATE=60\nhttps://rec.example/720/i.m3u8\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a",FRAME-RATE=60\nhttps://rec.example/1080/i.m3u8\n');
    if (url.endsWith('/i.m3u8')) {
      const total = Math.floor((state.recordedTo - RECORDING_START) / 10);
      return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:10\n' + (mp4 ? '#EXT-X-MAP:URI="init.mp4"\n' : '') + Array.from({ length: total }, (_, i) => (RECORDING_START + i * 10 === state.gapAt ? '#EXT-X-DISCONTINUITY\n' : '') + '#EXTINF:10.000,\n' + i + '.ts\n').join(''));
    }
    if (url.endsWith('/init.mp4')) return new Response(MP4_INIT);
    const at = Number(url.match(/(\d+)\.ts$/)[1]);
    const second = url.startsWith('https://rec') ? RECORDING_START + at * 10 : at;
    return new Response((mp4 ? fragment : packet)(state.media(url.startsWith('https://rec') && second >= state.gapAt ? second + 8 : second)));
  };
  const engine = createEngine({ fetch, now: () => state.clock, log: message => state.log.push(message) });
  engine.onMaster(MASTER, master);
  const poll = async (text, recordedTo, url = LIVE) => { state.recordedTo = recordedTo; state.clock += 2000; return engine.onPlaylist(url, text); };
  return { engine, poll, state };
}

// Numbers, kinds and live seconds of what the player was given.
function served(text) {
  let sequence = Number(text.match(/MEDIA-SEQUENCE:(\d+)/)[1]);
  return [...text.matchAll(/#EXTINF:([\d.]+),.*\n(\S+)/g)].map(([, duration, url]) => {
    const at = Number(url.match(/(\d+)\.ts$/)[1]), recording = url.startsWith('https://rec');
    return { sequence: sequence++, url, recording, start: recording ? RECORDING_START + at * 10 : at, duration: Number(duration) };
  });
}
function assertContinuous(all) {
  for (let i = 1; i < all.length; i++) {
    const end = all[i - 1].start + all[i - 1].duration;
    assert.ok(all[i].start <= end + 0.01, 'gap before ' + all[i].url);
    assert.ok(all[i].start + all[i].duration > end, 'no new video in ' + all[i].url);
  }
}

test('playlists without ads pass through unchanged', async () => {
  const { poll } = setup();
  const text = live(100, { prefetch: 2 });
  assert.equal(await poll(text, 100), text);
});

test('a break is filled from the recording and returns to live without a gap or an ad', async () => {
  const { poll } = setup();
  await poll(live(100), 110);
  const given = new Map();
  for (let t = 102; t <= 200; t += 2) {
    const text = await poll(live(t, { adFrom: 120, adTo: 160 }), t + 12);
    assert.doesNotMatch(text, /ads\.example|stitched/);
    for (const s of served(text)) {
      assert.ok(!given.has(s.sequence) || given.get(s.sequence).url === s.url, 'segment number ' + s.sequence + ' was reused');
      given.set(s.sequence, s);
    }
  }
  const all = [...given.values()].sort((a, b) => a.sequence - b.sequence);
  assert.deepEqual(all.map(s => s.sequence), all.map((_, i) => all[0].sequence + i));
  assertContinuous(all);
  assert.ok(all.some(s => s.recording));
  assert.equal(all.at(-1).recording, false);
  assert.equal(all.at(-1).start, 218);
});

test('an opening ad starts from the recording at the matching quality', async () => {
  const { poll } = setup();
  const text = await poll(live(100, { adFrom: 0 }), 118);
  const all = served(text);
  assert.equal(all.length, 2);
  assert.ok(all.every(s => s.url.startsWith('https://rec.example/1080/')));
  assertContinuous(all);
});

test('a channel that is not recorded never shows the ad and recovers after it', async () => {
  const { poll } = setup({ recorded: false });
  await poll(live(100), 0);
  const during = await poll(live(110, { adFrom: 120 }), 0);
  assert.doesNotMatch(during, /ads\.example/);
  const after = await poll(live(150, { adFrom: 120, adTo: 160 }), 0);
  assert.match(after, /#EXT-X-DISCONTINUITY/);
  assert.equal(served(after).at(-1).start, 168);
});

test('requests never carry the viewer login', async () => { // setup() checks every request; this checks the login header
  const { poll, state } = setup();
  await poll(live(100, { adFrom: 0 }), 118);
  assert.deepEqual([...new Set(state.auth)], [undefined, 'omit']);
});

// Plays a whole break and returns everything the player was given, in order.
async function playBreak(poll, { from = 100, adFrom = 120, adTo = 160, to = 200, lag = 8, drift = 0 } = {}) {
  const given = new Map();
  for (let t = from; t <= to; t += 2) {
    const text = await poll(live(t, { adFrom, adTo, drift }), t + 20 - lag);
    assert.doesNotMatch(text, /ads\.example|stitched/);
    for (const s of served(text)) given.set(s.sequence, s);
  }
  return [...given.values()].sort((a, b) => a.sequence - b.sequence);
}

test('a very short live segment does not hang the worker', async () => {
  const { poll } = setup({ recorded: false });
  const text = live(100, { adFrom: 90, adTo: 100 }).replace('#EXTM3U', '#EXTM3U\n#EXT-X-DATERANGE:ID="x",CLASS="twitch-stitched-ad"');
  await poll(text, 0);
  // Second 120 holds a 0.2 s segment; the one after it starts right behind it.
  const next = live(102, { runtAt: 120, count: 11 }).replace(iso(122), iso(120.2));
  const all = served(await poll(next, 0));
  assert.deepEqual(all.slice(-2).map(s => s.url), ['https://live.example/120.ts', 'https://live.example/122.ts']);
});

test('the ad stays hidden when a timestamp cannot be read', async () => {
  for (const host of ['https://live.example/', 'https://rec.example/1080/4']) {
    const { poll, state } = setup();
    await poll(live(100), 110);
    state.fail = url => url.startsWith(host) && url.endsWith('.ts') ? 503 : 0;
    assert.doesNotMatch(await poll(live(110, { adFrom: 120 }), 120), /ads\.example/, host);
    state.fail = () => 0;
    assert.equal(served(await poll(live(112, { adFrom: 120 }), 130)).at(-1).recording, true, host);
  }
});

test('one unreadable live segment does not delay the recording', async () => {
  const { poll, state } = setup();
  await poll(live(100), 110);
  state.fail = url => url === 'https://live.example/118.ts' ? 404 : 0;
  assert.equal(served(await poll(live(110, { adFrom: 120 }), 130)).at(-1).recording, true);
});

test('a break is filled when the 26.5-hour clock wraps around it', async () => {
  for (const wrapAt of [60, 118, 125, 140]) {
    const { poll } = setup({ media: second => PTS_WRAP * 2 + second - wrapAt });
    const all = await playBreak(poll);
    assertContinuous(all);
    assert.ok(all.some(s => s.recording), 'wrap at ' + wrapAt);
    assert.equal(all.at(-1).recording, false, 'wrap at ' + wrapAt);
  }
});

test('a second break works after the broadcast clock restarts', async () => {
  const { poll, state } = setup();
  await playBreak(poll);
  state.media = second => second - 150;
  const all = await playBreak(poll, { from: 202, adFrom: 240, adTo: 280, to: 320 });
  assertContinuous(all);
  assert.ok(all.some(s => s.recording && s.start >= 230));
  assert.equal(all.at(-1).start, 338);
});

test('playback returns to live when the clock restarts during a break', async () => {
  const { poll, state } = setup();
  await poll(live(100), 110);
  await poll(live(110, { adFrom: 120, adTo: 160 }), 120);
  state.media = second => second < 130 ? CLOCK + second : second - 130;
  const all = await playBreak(poll, { from: 112 });
  assert.equal(all.at(-1).start, 218);
});

test('changing quality never empties the playlist or moves its numbering back', async () => {
  const { poll } = setup();
  await poll(live(100, { adFrom: 0 }), 120); // the recording already reaches the newest live segment
  const numbers = [];
  for (let t = 100; t <= 150; t += 2) {
    const all = served(await poll(live(t, { adFrom: 0, adTo: 118 }), Math.max(120, t + 12), LIVE_720));
    assert.ok(all.length, 'empty at ' + t);
    assertContinuous(all);
    numbers.push(all[0].sequence);
  }
  assert.deepEqual(numbers, [...numbers].sort((a, b) => a - b));
});

test('numbering does not move back while a new quality has nothing to show yet', async () => {
  const { poll, state } = setup();
  await poll(live(100, { adFrom: 0 }), 118);
  state.fail = url => url.startsWith('https://rec.example/720/') ? 503 : 0;
  const first = await poll(live(102, { adFrom: 0 }), 118, LIVE_720);
  state.fail = () => 0;
  state.clock += 10_000;
  const second = await poll(live(104, { adFrom: 0 }), 118, LIVE_720);
  assert.ok(served(second).length);
  const number = text => Number(text.match(/MEDIA-SEQUENCE:(\d+)/)[1]);
  assert.ok(number(second) >= number(first), number(first) + ' then ' + number(second));
});

test('changing quality exactly when an ad starts still plays the recording', async () => {
  const { poll } = setup();
  await poll(live(100), 110);
  await poll(live(140, { adFrom: 120 }), 118, LIVE_720);
  const all = served(await poll(live(142, { adFrom: 120 }), 138, LIVE_720));
  assert.ok(all.length && all.every(s => s.url.startsWith('https://rec.example/720/')));
});

test('reloading the player keeps its playlists covered', async () => {
  const { engine, poll } = setup();
  await poll(live(100), 110);
  const before = served(await poll(live(110, { adFrom: 120 }), 130));
  engine.onMaster(MASTER, MASTER_TEXT);
  const after = served(await poll(live(112, { adFrom: 120 }), 130));
  assert.ok(after[0].sequence >= before[0].sequence, 'same addresses: numbering continues');
  engine.onMaster(MASTER, MASTER_TEXT.replaceAll('/v1/playlist/', '/v1/playlist/new-'));
  assert.doesNotMatch(await poll(live(114, { adFrom: 120 }), 130), /ads\.example/, 'the old address is still covered');
  assert.doesNotMatch(await poll(live(114, { adFrom: 120 }), 130, LIVE.replace('1080', 'new-1080')), /ads\.example/);
});

test('audio only returns after an opening ad', async () => {
  const { poll, state } = setup({ master: '#EXTM3U\n#EXT-X-STREAM-INF:CODECS="mp4a.40.2"\n' + LIVE + '\n' });
  state.media = () => { throw new Error('audio only has no video timestamps'); };
  await poll(live(100, { adFrom: 0 }), 118);
  assert.ok(served(await poll(live(110, { adFrom: 0, adTo: 120 }), 118)).length);
});

test('an expired recording address is looked up again', async () => {
  const { poll, state } = setup();
  await poll(live(100), 110);
  await poll(live(110, { adFrom: 120 }), 120);
  let expired = true;
  state.fail = url => { if (url.includes('/vod/')) expired = false; return expired && url.endsWith('/i.m3u8') ? 410 : 0; };
  state.clock += 10_000;
  await poll(live(112, { adFrom: 120 }), 130);
  assert.equal(served(await poll(live(114, { adFrom: 120 }), 130)).at(-1).start, 120);
  assert.equal(state.opened, 2);
});

test('a recording that stays far behind does not hold playback back', async () => {
  const { poll } = setup();
  const all = await playBreak(poll, { to: 230, lag: 25 });
  assert.equal(all.at(-1).start, 248);
  assert.equal(all.at(-1).recording, false);
});

test('a hole in the live stream itself does not wait for the recording', async () => {
  const { poll } = setup();
  await playBreak(poll);
  // The segment at second 220 is missing from the broadcast.
  const text = live(204).replace(/#EXT-X-PROGRAM[^\n]*\n[^\n]*\n\S*\/220\.ts\n/, '');
  const served1 = served(await poll(text, 200));
  assert.equal(served1.at(-1).start, 222);
});

test('a recording with a discontinuity stays lined up with live', async () => {
  const { poll, state } = setup();
  state.gapAt = 80; // from here, the recording's file 80 holds live second 88, and so on
  await poll(live(102), 110);
  const text = await poll(live(112, { adFrom: 122 }), 122);
  const first = served(text).find(s => s.recording);
  assert.ok(first, 'recording used');
  assert.ok(first.start + 8 <= 122 && first.start + 8 + 10 > 122, 'starts at live second ' + (first.start + 8));
});

test('the log says why a recording cannot be used, once per break', async () => {
  const { poll, state } = setup({ master: MASTER_TEXT.replaceAll(/avc1\.\w+/g, 'av01.0') });
  await poll(live(100), 110);
  for (let t = 110; t < 120; t += 2) await poll(live(t, { adFrom: 120 }), t + 12);
  assert.equal(state.log.filter(line => /av01/.test(line)).length, 1);
});

test('low-latency lines survive a DISCONTINUITY-SEQUENCE header', () => {
  const { engine } = setup();
  const text = live(100, { prefetch: 2 }).replace(/(#EXT-X-TWITCH-PREFETCH)/, '#EXT-X-DISCONTINUITY-SEQUENCE:3\n$1');
  assert.equal(engine.parsePlaylist(text, LIVE).prefetch.length, 2);
});

test('a timestamp is never read from the wrong packet', async () => {
  const { engine, state } = setup();
  const stuffing = new Uint8Array(188).fill(255);
  stuffing.set([0x47, 0x40, 0, 0x30, 183]); // padding only, so what follows is the next packet
  const decoy = new Uint8Array(188);
  decoy.set(packet(7).subarray(4), 0); // looks like a timestamp when read as part of the first packet
  const real = createEngine({ fetch: async () => new Response(new Blob([stuffing, decoy, packet(42)])) });
  assert.equal(await real.mediaTime({ url: 'https://live.example/1.ts', map: '' }), 42);
});

test('a break returns to live when Twitch dates the live video after the ad differently', async () => {
  // One real break moved the dates by 0.554 s.
  for (const drift of [0.554, -0.554, 1.3]) {
    const { poll } = setup();
    const all = await playBreak(poll, { drift });
    assertContinuous(all);
    assert.ok(all.some(s => s.recording));
    const back = all.find((s, i) => i && !s.recording && all[i - 1].recording);
    assert.ok(back?.start <= 170, 'drift ' + drift + ': back at ' + back?.start);
    assert.equal(new Set(all.map(s => s.url)).size, all.length, 'nothing repeats');
  }
});

test('a gap in updates that outlasts the ad does not delay the return to live', async () => {
  // The computer sleeps or the connection drops during the ad. By the next update, no ad is left in the playlist.
  for (const drift of [0, 0.554, -0.554]) for (const lag of [4, 8, 14]) {
    const { poll, state } = setup(), given = new Map(), name = 'drift ' + drift + ', lag ' + lag;
    let back = Infinity, logged = Infinity;
    for (let t = 100; t <= 200; t += t === 130 ? 32 : 2) {
      if (t === 162) state.clock += 30_000;
      const text = await poll(live(t, { adFrom: 120, adTo: 160, drift }), t + 20 - lag);
      assert.doesNotMatch(text, /ads\.example|stitched/);
      for (const s of served(text)) given.set(s.sequence, s);
      if (t >= 162 && !served(text).at(-1).recording) back = Math.min(back, t);
      if (state.log.some(line => /live on/.test(line))) logged = Math.min(logged, t);
    }
    assert.ok(back <= 164, name + ': back ' + (back - 162) + ' s after the first update');
    assert.equal(logged, back, name + ': logged when it happened');
    assertContinuous([...given.values()].sort((a, b) => a.sequence - b.sequence));
  }
});

test('MP4 timestamps come from the video track, in both sizes', async () => {
  const read = (init, start) => createEngine({ fetch: async url => new Response(url.endsWith('init.mp4') ? init : start) }).mediaTime({ url: 'https://live.example/1.mp4', map: 'https://live.example/init.mp4' });
  assert.equal(await read(MP4_INIT, fragment(55096)), 55096);
  assert.equal(await read(MP4_INIT, fragment(100_000, { wide: true })), 100_000); // too large for 32 bits
  await assert.rejects(read(MP4_INIT, box('mdat')), /No video timestamp/);
});

test('a break on an MP4 channel is filled and every segment follows its own init segment', async () => {
  const { poll } = setup({ mp4: true }), given = new Map();
  for (let t = 100; t <= 200; t += 2) {
    const playlist = live(t, { adFrom: 120, adTo: 160, drift: 0.554 }).replace('#EXT-X-MEDIA-SEQUENCE', '#EXT-X-MAP:URI="https://live.example/init.mp4"\n#EXT-X-MEDIA-SEQUENCE');
    const text = await poll(playlist, t + 12);
    assert.doesNotMatch(text, /ads\.example|stitched/);
    let map = '';
    for (const line of text.split('\n')) {
      if (line.startsWith('#EXT-X-MAP')) map = line.match(/URI="([^"]+)"/)[1];
      else if (line.startsWith('https:')) assert.equal(new URL(map).host, new URL(line).host, line);
    }
    for (const s of served(text)) given.set(s.sequence, s);
  }
  const all = [...given.values()].sort((a, b) => a.sequence - b.sequence);
  assertContinuous(all);
  assert.ok(all.some(s => s.recording));
  assert.equal(all.at(-1).recording, false);
  assert.equal(all.at(-1).start, 218);
});

test('a second ad that starts before the return to live repeats nothing', async () => {
  const { poll } = setup();
  const given = new Map();
  for (let t = 100; t <= 220; t += 2) {
    // First ad 120-150, live 150-154, second ad 154-184. Each ad moves the dates by 0.554 s.
    const text = live(t, { adFrom: 120, adTo: 150, drift: 0.554 }).split('\n').map((line, i, all) => {
      const at = Number((all[i + 1] ?? '').match(/live\.example\/(\d+)\.ts/)?.[1] ?? line.match(/live\.example\/(\d+)\.ts/)?.[1]);
      return at >= 154 && at < 184 ? line.replace(',live', ',999').replace('live.example', 'ads.example') : line;
    }).join('\n');
    const out = await poll(text, t + 12);
    assert.doesNotMatch(out, /ads\.example/);
    for (const s of served(out)) given.set(s.sequence, s);
  }
  const all = [...given.values()].sort((a, b) => a.sequence - b.sequence);
  assertContinuous(all);
  assert.equal(new Set(all.map(s => s.url)).size, all.length);
  assert.equal(all.at(-1).start, 238);
});

test('the picture keeps moving when the broadcast is interrupted during a break', async () => {
  const { poll, state } = setup();
  state.gapAt = 140;
  state.media = second => second < 140 ? CLOCK + second : second - 140;
  await poll(live(100), 110);
  let newest = 0, text = '';
  for (let t = 104; t <= 160; t += 2) {
    text = await poll(live(t, { adFrom: 120, adTo: 190 }), t + 12);
    newest = served(text).at(-1).start;
  }
  assert.equal(newest, 160);
  assert.match(text, /#EXT-X-DISCONTINUITY\n(#EXT-X-PROGRAM[^\n]*\n)?#EXTINF[^\n]*\nhttps:\/\/rec\.example\/1080\/508\.ts/);
});

test('waking up inside an ad long after the last update continues from the recording', async () => {
  const { poll } = setup();
  await poll(live(100), 110);
  const text = await poll(live(400, { adFrom: 390 }), 415);
  assert.match(text, /#EXT-X-DISCONTINUITY/);
  assert.ok(served(text).at(-1).start >= 390);
});

test('switching from audio only to video during an ad plays the recording', async () => {
  const { poll, state } = setup({ master: MASTER_TEXT + '#EXT-X-STREAM-INF:CODECS="mp4a.40.2"\nhttps://live.example/v1/playlist/audio.m3u8\n' });
  await poll(live(98), 108);
  const audio = live(100, { adFrom: 120 }).replaceAll('.example/', '.example/audio-');
  state.fail = url => url.includes('audio-') ? 404 : 0;
  await poll(audio, 110, 'https://live.example/v1/playlist/audio.m3u8');
  await poll(live(120, { adFrom: 120 }), 130);
  assert.equal(served(await poll(live(122, { adFrom: 120 }), 130)).at(-1).recording, true);
});

test('returning to an earlier quality after a second break leaves nothing out', async () => {
  const { poll } = setup();
  await playBreak(poll); // 1080p, ad 120-160
  const options = { adFrom: 250, adTo: 290 };
  for (let t = 202; t <= 288; t += 2) await poll(live(t, options), t + 12, LIVE_720);
  const after = served(await poll(live(290, options), 302));
  assert.ok(after.some(s => s.recording), 'starts at ' + after[0].start);
  assertContinuous(after);
});

test('one failed request as the ad ends does not skip video', async () => {
  const { poll, state } = setup();
  const given = new Map();
  for (let t = 100; t <= 200; t += 2) {
    state.fail = url => t === 142 && url.endsWith('/i.m3u8') ? 503 : 0;
    for (const s of served(await poll(live(t, { adFrom: 120, adTo: 160 }), t + 8))) given.set(s.sequence, s);
  }
  assertContinuous([...given.values()].sort((a, b) => a.sequence - b.sequence));
});

test('a restart of the broadcast keeps its discontinuity marker', async () => {
  const { poll } = setup();
  await playBreak(poll);
  assert.match(await poll(live(204, { cutAt: 220 }), 210), /#EXT-X-DISCONTINUITY\n[^\n]*\n[^\n]*\n\S*\/220\.ts/);
});

test('opening the page just after a short ad marks where the ad was', async () => {
  const { poll } = setup();
  assert.match(await poll(live(110, { adFrom: 114, adTo: 124 }), 110), /112\.ts\n#EXT-X-DISCONTINUITY\n[^\n]*\n[^\n]*\n\S*\/124\.ts/);
});

test('the log says once per break when and how playback returned to live', async () => {
  const returns = state => state.log.filter(line => /live on/.test(line));
  const recorded = setup();
  await playBreak(recorded.poll, { drift: 0.554 });
  assert.equal(returns(recorded.state).length, 1);
  assert.match(returns(recorded.state)[0], /^Back to live on someone, \d+\.\d s after the ad ended$/);
  await playBreak(recorded.poll, { from: 202, adFrom: 240, adTo: 280, to: 320 });
  assert.equal(returns(recorded.state).length, 2);
  const unrecorded = setup({ recorded: false });
  await playBreak(unrecorded.poll);
  assert.deepEqual(returns(unrecorded.state), ['Skipped ahead to live on someone, 0.0 s after the ad ended']);
});

test('a request that Twitch cancels stays cancelled and is not logged as a failure', async t => {
  const cancelled = new ReadableStream({ start: controller => controller.error('Request cancelled') });
  const replies = { [MASTER]: () => new Response(MASTER_TEXT), [LIVE]: () => new Response(cancelled) };
  const lines = [];
  t.mock.method(console, 'log', line => lines.push(line));
  globalThis.self = { fetch: async url => replies[url]?.() ?? new Response('', { status: 404 }) };
  t.after(() => { delete globalThis.self; });
  hookWorker(createEngine);
  assert.equal(await (await self.fetch(MASTER)).text(), MASTER_TEXT);
  await assert.rejects(async () => (await self.fetch(LIVE)).text(), error => error === 'Request cancelled');
  assert.deepEqual(lines.filter(line => /Failed/.test(line)), []);
});

// Runs the pause watcher on a fake page. steps: [seconds until the next check, seconds the video moved, changes to the video].
function watch(t, steps, { hidden = false } = {}) {
  const video = { currentTime: 100, paused: false, readyState: 4, playbackRate: 1, offsetWidth: 1000, ahead: 5, buffered: { length: 1, end: () => video.currentTime + video.ahead } };
  const stopped = { currentTime: 3, paused: true, readyState: 1, playbackRate: 1, offsetWidth: 0, buffered: { length: 0 } };
  const lines = [];
  let check, clock = 0;
  t.mock.method(console, 'log', line => lines.push(line.replace(/^\[Twitch Ad Block\] (\d\d:\d\d:\d\d )?/, '')));
  t.mock.method(performance, 'now', () => clock * 1000);
  t.mock.method(globalThis, 'setInterval', callback => { check = callback; });
  globalThis.document = { hidden, querySelectorAll: () => [stopped, video] };
  t.after(() => { delete globalThis.document; });
  watchPauses();
  check();
  for (const [seconds, moved, changes] of steps) { clock += seconds; video.currentTime += moved; Object.assign(video, changes); check(); }
  return lines;
}
const steady = (count, step) => Array.from({ length: count }, () => [step, step]);

test('a background tab that plays normally logs no pauses', t => {
  assert.deepEqual(watch(t, [...steady(5, 1), ...steady(5, 60)], { hidden: true }), []);
});

test('a pause in a background tab is logged with its real length', t => {
  assert.deepEqual(watch(t, [[60, 60], [60, 53], [60, 60]], { hidden: true }), ['Picture stood still for 7.0 s (tab in background)']);
});

test('a freeze in front of the viewer is logged with its length', t => {
  const still = (count, changes) => Array.from({ length: count }, () => [0.25, 0, changes]);
  assert.deepEqual(watch(t, [...steady(8, 0.25), ...still(20, { paused: true, readyState: 2, ahead: 0 }), [0.25, 0.25, { paused: false, readyState: 4, ahead: 5 }]]), ['Picture stood still for 5.0 s']);
});

test('pausing the video yourself is not logged', t => {
  const still = Array.from({ length: 200 }, () => [0.25, 0, { paused: true }]);
  assert.deepEqual(watch(t, [...steady(8, 0.25), ...still, [0.25, 0.25, { paused: false }]]), []);
});
