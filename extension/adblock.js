// Twitch ad blocker that fills ad breaks from the channel's own in-progress recording.
//
// Twitch splices ads into the live playlist. While most channels are live, Twitch also saves the
// broadcast as a video, usually 0-10 seconds behind live, without ads and with the same media
// timestamps as the live segments. So during a break we list recording segments instead of ad
// segments, then return to live segments at the exact point where the recording left off.
(() => {
  function createEngine({ fetch, now = Date.now, log = () => {} }) {
    const CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko'; // Twitch's public web client
    const TIMEOUT = 5000;
    const WINDOW = 15; // segments per served playlist
    const START_SEGMENTS = 2; // recording segments to start with when the first thing shown is an ad
    const RECORDING_POLL = 1500;
    const RECORDING_RETRY = 10_000;
    const GIVE_UP = 15_000; // after a break, how long to wait for a recording that has stopped growing
    const CATCH_UP = 30_000; // after a break, how long the recording may take to reach live (about one live playlist)
    const RETRY = 5000; // after a break, how long to retry a recording that failed to load
    const JUMP_SEGMENTS = 3; // live segments to continue with when the recording cannot reach them
    const MAX_LAG = 120; // seconds a recording may be behind live; more means its clock was misread
    const FORGET = 60_000; // how long to keep the playlists of a player that was reloaded
    const TOLERANCE = 0.3; // seconds
    const PTS_WRAP = 2 ** 33 / 90000; // MPEG-TS clocks restart after about 26.5 hours
    const PARAMS = 'params:{platform:"web",playerBackend:"mediaplayer",playerType:"site"}';

    const variants = new Map(); // live playlist URL -> { stream, info, live, recording }

    // ---- Parsing ----

    function parseMaster(text) {
      return [...text.matchAll(/^#EXT-X-STREAM-INF:(.*)\r?\n(https:\S+)/gm)].map(([, tags, url]) => {
        const attr = name => tags.match(new RegExp('(?:^|,)' + name + '=(?:"([^"]*)"|([^,]*))'))?.slice(1).find(Boolean) ?? '';
        return { url, codec: attr('CODECS').split('.')[0], height: Number(attr('RESOLUTION').split('x')[1]) || 0, fps: Number(attr('FRAME-RATE')) || 0 };
      });
    }

    // Never mix codecs: the player cannot change codec partway through.
    function matchVariant(list, wanted) {
      const distance = v => Math.abs(v.height - wanted.height) * 1000 + Math.abs(v.fps - wanted.fps);
      return list.filter(v => v.codec === wanted.codec && !v.height === !wanted.height).sort((a, b) => distance(a) - distance(b))[0];
    }

    function parsePlaylist(text, base) {
      const result = { header: [], segments: [], prefetch: [], sequence: 0, hasAds: false, endsLive: false, target: 0 };
      let map = '', info = null, date = NaN, adAhead = false, part = 0, cut = false;
      for (const line of text.split(/\r?\n/)) {
        if (!line) continue;
        if (line.startsWith('#EXTINF:')) {
          const [duration, title = ''] = line.slice(8).split(',');
          info = { duration: Number(duration), isLive: title.trim() === 'live' };
        } else if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) date = Date.parse(line.slice(25)) / 1000;
        else if (line.startsWith('#EXT-X-MAP:')) map = new URL(line.match(/URI="([^"]+)"/)[1], base).href;
        else if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) result.sequence = Number(line.slice(22));
        else if (line.startsWith('#EXT-X-TARGETDURATION:')) result.target = Number(line.slice(22));
        else if (line === '#EXT-X-DISCONTINUITY') { adAhead = cut = true; part++; }
        else if (line.startsWith('#EXT-X-TWITCH-PREFETCH:')) { if (!adAhead) result.prefetch.push(line.slice(23)); }
        else if (line.startsWith('#EXT-X-DATERANGE:')) {
          if (/CLASS="twitch-(stitched|ad-)/.test(line)) result.hasAds = true;
          else if (!/CLASS="twitch-(stream-source|trigger)"/.test(line)) result.header.push(line);
        } else if (!line.startsWith('#')) {
          if (!info) continue;
          result.segments.push({ url: new URL(line, base).href, map, date, part, cut, ...info });
          if (!info.isLive) result.hasAds = true;
          result.endsLive = info.isLive;
          date += info.duration;
          info = null;
          adAhead = cut = false;
        } else if (line.startsWith('#EXT-X-VERSION:')) result.header.push(line);
      }
      if (!result.endsLive) result.prefetch = [];
      return result;
    }

    // ---- Media clock: the timestamp of the first video frame in a segment ----

    function tsTime(b) {
      for (let i = 0; i + 188 <= b.length; i += 188) {
        if (b[i] !== 0x47 || !(b[i + 1] & 0x40)) continue;
        const o = i + 4 + (b[i + 3] & 0x20 ? 1 + b[i + 4] : 0);
        if (o + 14 > i + 188) continue; // padding only
        if (b[o] || b[o + 1] || b[o + 2] !== 1 || (b[o + 3] & 0xf0) !== 0xe0 || !(b[o + 7] & 0x80)) continue;
        const p = o + 9;
        return ((b[p] & 14) * 2 ** 29 + ((b[p + 1] << 22) | ((b[p + 2] & 254) << 14) | (b[p + 3] << 7) | (b[p + 4] >> 1))) / 90000;
      }
      return null;
    }

    function* boxes(b, start = 0, end = b.length) {
      const view = new DataView(b.buffer, b.byteOffset, b.length);
      while (start + 8 <= end) {
        const size = view.getUint32(start);
        if (size < 8) return;
        yield { type: String.fromCharCode(...b.subarray(start + 4, start + 8)), start: start + 8, end: Math.min(start + size, end), view };
        start += size;
      }
    }
    const child = (b, box, type) => box && [...boxes(b, box.start, box.end)].find(x => x.type === type);

    function mp4Time(init, b) {
      const moov = [...boxes(init)].find(x => x.type === 'moov');
      for (const trak of boxes(init, moov.start, moov.end)) {
        const mdia = trak.type === 'trak' && child(init, trak, 'mdia');
        const handler = mdia && child(init, mdia, 'hdlr');
        if (!handler || String.fromCharCode(...init.subarray(handler.start + 8, handler.start + 12)) !== 'vide') continue;
        const mdhd = child(init, mdia, 'mdhd'), tkhd = child(init, trak, 'tkhd');
        const scale = mdhd.view.getUint32(mdhd.start + (init[mdhd.start] ? 20 : 12));
        const id = tkhd.view.getUint32(tkhd.start + (init[tkhd.start] ? 20 : 12));
        const moof = [...boxes(b)].find(x => x.type === 'moof');
        for (const traf of moof ? boxes(b, moof.start, moof.end) : []) {
          if (traf.type !== 'traf') continue;
          const tfhd = child(b, traf, 'tfhd'), tfdt = child(b, traf, 'tfdt');
          if (tfhd.view.getUint32(tfhd.start + 4) !== id) continue;
          return (b[tfdt.start] ? Number(tfdt.view.getBigUint64(tfdt.start + 4)) : tfdt.view.getUint32(tfdt.start + 4)) / scale;
        }
      }
      return null;
    }

    async function request(url, options = {}) {
      const response = await fetch(url, { ...options, credentials: 'omit', signal: AbortSignal.timeout(TIMEOUT) });
      if (!response.ok) throw Object.assign(new Error('HTTP ' + response.status), { status: response.status });
      return response;
    }

    // Only the start of a segment is needed, so stop the download early.
    async function readStart(url, size) {
      const reader = (await request(url)).body.getReader();
      const parts = [];
      let length = 0;
      while (length < size) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
        length += value.length;
      }
      reader.cancel().catch(() => {});
      const all = new Uint8Array(length);
      let at = 0;
      for (const part of parts) { all.set(part, at); at += part.length; }
      return all;
    }

    async function mediaTime(segment) {
      const [init, start] = await Promise.all([segment.map && readStart(segment.map, 1e6), readStart(segment.url, 65536)]);
      const time = init ? mp4Time(init, start) : tsTime(start);
      if (time === null) throw new Error('No video timestamp in segment');
      return time;
    }

    // ---- The recording ----

    const randomId = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');

    // Always signed out: the viewer's Twitch login is never read or sent.
    async function gql(query, variables) {
      const response = await request('https://gql.twitch.tv/gql', {
        method: 'POST', headers: { 'Client-ID': CLIENT_ID, 'X-Device-Id': randomId() }, body: JSON.stringify({ query, variables })
      });
      return (await response.json()).data;
    }

    async function openRecording(channel) {
      const { user } = await gql('query($login:String!){user(login:$login){stream{createdAt} videos(first:1,type:ARCHIVE,sort:TIME){edges{node{id status recordedAt}}}}}', { login: channel });
      const video = user?.videos?.edges[0]?.node;
      const isCurrent = video?.status === 'RECORDING' && user.stream && Math.abs(Date.parse(video.recordedAt) - Date.parse(user.stream.createdAt)) < 180_000;
      if (!isCurrent) throw new Error('this broadcast is not being recorded');
      const { videoPlaybackAccessToken: token } = await gql('query($id:ID!){videoPlaybackAccessToken(id:$id,' + PARAMS + '){value signature}}', { id: video.id });
      const query = new URLSearchParams({ allow_source: 'true', playlist_include_framerate: 'true', p: String(Math.floor(Math.random() * 1e7)), supported_codecs: 'av1,h265,h264', sig: token.signature, token: token.value });
      const list = parseMaster(await (await request('https://usher.ttvnw.net/vod/' + video.id + '.m3u8?' + query)).text());
      if (!list.length) throw new Error('the recording has no playable versions');
      return list;
    }

    function prepareRecording(stream) {
      if (stream.recordings || stream.opening || now() < stream.retryAt) return stream.opening;
      stream.retryAt = now() + RECORDING_RETRY;
      return stream.opening = openRecording(stream.channel)
        .then(list => { stream.recordings = list; log('Recording ready for ' + stream.channel); })
        .catch(error => log('No recording for ' + stream.channel + ': ' + error.message))
        .finally(() => { stream.opening = null; });
    }

    // Recording segments with their live dates, newest last.
    async function readRecording(stream, variant, playlist) {
      await prepareRecording(stream);
      if (!stream.recordings) return [];
      const info = matchVariant(stream.recordings, variant.info);
      if (!info) throw Object.assign(new Error('it has no ' + variant.info.codec + ' version'), { isFinal: true });
      const recording = variant.recording ??= { segments: [], readAt: 0 };
      if (now() - recording.readAt >= RECORDING_POLL) {
        recording.readAt = now();
        const response = await request(info.url).catch(error => {
          if (error.status) stream.recordings = null; // the address may have expired, so look it up again
          throw error;
        });
        const { segments } = parsePlaylist(await response.text(), info.url);
        let offset = 0;
        for (const segment of segments) { segment.offset = offset; offset += segment.duration; }
        recording.segments = segments.slice(-WINDOW);
      }
      const newest = recording.segments.at(-1);
      if (!newest) return [];
      await alignRecording(stream, newest, playlist);
      // The clock jumps where the broadcast was interrupted, so earlier parts have no known dates.
      const usable = recording.segments.filter(s => s.part >= stream.shift.part);
      for (const segment of usable) segment.date = segment.offset + stream.shift.value;
      return usable;
    }

    // Works out `shift`: offset into the recording -> date in the live playlist. Measured at the start and
    // end of each break, by comparing the media timestamps of one recording segment and one live segment.
    async function alignRecording(stream, newest, playlist) {
      const { shift } = stream;
      // If the broadcast is interrupted during a break, carry on by offset: live has no segment to compare yet.
      if (stream.isMeasured && (stream.inBreak || shift.part === newest.part)) return;
      const edge = playlist.segments.at(-1);
      const lagAt = value => edge.date + edge.duration - (newest.offset + newest.duration + value);
      if (!stream.knownLive.length) {
        // Only ads so far: assume the recording is right behind live until a live segment shows up.
        if (!shift) stream.shift = { value: lagAt(0), part: newest.part };
        stream.isAdrift = true;
        return;
      }
      if (stream.isAdrift && !shift && !stream.inBreak) throw Object.assign(new Error('it was not lined up before the ad ended'), { isFinal: true });
      const recordingClock = await mediaTime(newest) - newest.offset;
      let value = recordingClock - await liveClock(stream);
      value += Math.round(lagAt(value) / PTS_WRAP) * PTS_WRAP; // the two may be on either side of a wrap
      if (Math.abs(lagAt(value)) > MAX_LAG) throw new Error('its clock does not match the live stream');
      if (stream.isAdrift && shift) for (const entry of stream.timeline) entry.date += value - shift.value;
      stream.shift = { value, part: newest.part };
      stream.isMeasured = true;
      stream.isAdrift = false;
    }

    // Date in the live playlist -> media clock, from the newest live segment that can be read.
    async function liveClock(stream) {
      let failure;
      for (const segment of [...stream.knownLive].reverse()) {
        try { return await mediaTime(segment) - segment.date; } catch (error) { failure = error; }
      }
      throw failure;
    }

    // ---- Timeline: what the player has been given, in order, by date in the live playlist ----
    // Unlike the media clock, dates need no download and survive clock wraps and broadcast restarts. But after
    // an ad Twitch dates live segments slightly differently (0.55 s in one real break). Until the recording is
    // measured against the new dates, the timeline `isAdrift` and must not be compared with live segments.
    // Entries: `key` finds a live segment, `offset` a recording segment, `shown` is the date given to the player.

    function append(stream, entry) {
      stream.timeline.push({ sequence: stream.nextSequence++, ...entry });
      if (stream.timeline.length > WINDOW * 2) stream.timeline.shift();
      stream.progressAt = now();
    }
    const keyOf = date => date.toFixed(1);
    const liveEntry = (s, jump) => ({ key: keyOf(s.date), date: s.date, shown: s.date, duration: s.duration, jump });
    const findRecorded = (variant, entry) => variant.recording?.segments.find(s => Math.abs(s.offset - entry.offset) < 0.01);

    // The newest live segments with no ad between them.
    function newestRun(segments) {
      const end = segments.findLastIndex(s => s.isLive) + 1;
      return segments.slice(segments.findLastIndex((s, i) => i < end && !s.isLive) + 1, end);
    }

    // Extend the timeline as far as live and recording segments allow.
    async function extend(stream, variant, playlist) {
      const { timeline } = stream, { segments } = playlist;
      if (!timeline.length && playlist.endsLive) {
        segments.forEach((s, i) => { if (s.isLive) append(stream, liveEntry(s, timeline.length > 0 && (s.cut || !segments[i - 1].isLive))); });
        return;
      }
      let recording = null, canRetry = false;
      const read = async () => recording ??= await readRecording(stream, variant, playlist).catch(error => {
        canRetry = !error.isFinal;
        const message = 'Could not use the recording: ' + error.message;
        if (stream.lastProblem !== message) log(stream.lastProblem = message);
        return [];
      });
      // After a quality change, this quality may not have loaded the recording segments given so far.
      if (stream.isAdrift || timeline.slice(-WINDOW).some(e => e.offset !== undefined && !findRecorded(variant, e))) await read();
      for (;;) {
        const last = timeline.at(-1), end = last && last.date + last.duration;
        const isNew = s => s.date + s.duration > end + Math.min(TOLERANCE, s.duration / 2);
        if (last && !stream.isAdrift) {
          const at = segments.findIndex(s => s.isLive && isNew(s)), next = segments[at];
          if (!next && playlist.endsLive) return; // nothing new yet
          const followsLive = segments[at - 1]?.isLive;
          if (next && Math.abs(next.date - end) < TOLERANCE) { append(stream, liveEntry(next, next.cut && followsLive)); continue; }
          // A hole in the broadcast itself, not an ad: the recording has it too.
          if (next && next.date > end && followsLive) { append(stream, liveEntry(next, true)); continue; }
        }
        await read();
        const add = (s, jump) => append(stream, { offset: s.offset, part: s.part, date: s.date, shown: stream.isMeasured ? s.date : undefined, duration: s.duration, jump });
        if (!last) {
          for (const s of recording.slice(-START_SEGMENTS)) add(s, false);
          if (recording.length) continue;
          return;
        }
        // It may start before the end. The timestamps match, so the player just overwrites the overlap.
        const next = recording.find(s => s.date <= end + TOLERANCE && isNew(s));
        if (next) { add(next, last.offset !== undefined && last.part !== next.part); continue; }
        // The recording no longer reaches back to the end, or the broadcast was interrupted there.
        if (recording[0]?.date > end) { add(recording.at(-START_SEGMENTS) ?? recording[0], true); continue; }
        // The break is over and the recording cannot bridge the gap, so skip ahead to live.
        const waited = now() - Math.max(stream.progressAt, stream.breakOverAt);
        const isStuck = recording.length ? now() - stream.progressAt > GIVE_UP || now() - stream.breakOverAt > CATCH_UP : !canRetry || waited > RETRY;
        if (playlist.endsLive && isStuck) {
          newestRun(segments).filter(s => stream.isAdrift || isNew(s)).slice(-JUMP_SEGMENTS).forEach((s, i) => append(stream, liveEntry(s, i === 0)));
          stream.isAdrift = false;
        }
        return;
      }
    }

    function render(stream, variant, playlist) {
      const run = [];
      for (const entry of [...stream.timeline].reverse()) {
        const segment = entry.key ? variant.live.get(entry.key) : findRecorded(variant, entry);
        // After a quality change, the new quality may lack the newest segments.
        if (!segment && !run.length) continue;
        // Numbering must never move back within one playlist.
        if (!segment || run.length === WINDOW || entry.sequence < variant.sequence) break;
        run.unshift({ entry, segment });
      }
      variant.sequence = run[0]?.entry.sequence ?? Math.max(variant.sequence, stream.timeline[0]?.sequence ?? stream.nextSequence);
      const target = Math.max(playlist.target, ...run.map(r => Math.ceil(r.entry.duration)));
      const lines = ['#EXTM3U', ...playlist.header, '#EXT-X-TARGETDURATION:' + target, '#EXT-X-MEDIA-SEQUENCE:' + variant.sequence];
      let map = '';
      for (const { entry, segment } of run) {
        if (entry.jump) lines.push('#EXT-X-DISCONTINUITY');
        if (segment.map !== map) lines.push('#EXT-X-MAP:URI="' + (map = segment.map) + '"');
        if (entry.shown) lines.push('#EXT-X-PROGRAM-DATE-TIME:' + new Date(entry.shown * 1000).toISOString());
        lines.push('#EXTINF:' + entry.duration.toFixed(3) + ',live', segment.url);
      }
      const newest = playlist.segments.at(-1);
      if (run.length && playlist.endsLive && run.at(-1).entry.shown === newest.date) lines.push(...playlist.prefetch.map(url => '#EXT-X-TWITCH-PREFETCH:' + url));
      return lines.join('\n') + '\n';
    }

    // ---- Entry points ----

    function onMaster(url, text) {
      const channel = new URL(url).pathname.match(/\/hls\/([^/]+)\.m3u8$/)?.[1];
      const list = parseMaster(text);
      if (!channel || !list.length) return;
      // The same addresses mean the same session, so the player's numbering carries on.
      const stream = list.map(info => variants.get(info.url)?.stream).find(Boolean) ??
        { channel, timeline: [], nextSequence: 0, touched: false, inBreak: false, isReturning: false, knownLive: [], shift: null, isMeasured: false, isAdrift: false, lastAdDate: -Infinity, recordings: null, opening: null, retryAt: 0, progressAt: now(), breakOverAt: 0, usedAt: now(), lastProblem: '', queue: Promise.resolve() };
      for (const [key, variant] of variants) if (variant.stream !== stream && variant.stream.channel === channel && now() - variant.stream.usedAt > FORGET) variants.delete(key);
      for (const info of list) if (!variants.has(info.url)) variants.set(info.url, { stream, info, live: new Map(), recording: null, sequence: 0 });
      prepareRecording(stream);
    }

    async function handle(variant, url, text) {
      const { stream } = variant;
      const playlist = parsePlaylist(text, url);
      stream.usedAt = now();
      if (!playlist.segments.length) return stream.touched ? render(stream, variant, playlist) : text;
      // Audio-only segments have no video timestamp to compare with.
      const run = newestRun(playlist.segments);
      if (run.length && variant.info.height) stream.knownLive = run.slice(-3);
      for (const s of playlist.segments) if (s.isLive) variant.live.set(keyOf(s.date), s);
      while (variant.live.size > WINDOW * 4) variant.live.delete(variant.live.keys().next().value);

      if (!stream.touched && !playlist.hasAds) {
        // Untouched so far: remember exactly what the player was given.
        stream.timeline = playlist.segments.map((s, i) => ({ sequence: playlist.sequence + i, ...liveEntry(s, i > 0 && s.cut) }));
        // The player has probably loaded these early, so they count as given.
        const last = playlist.segments.at(-1);
        playlist.prefetch.forEach((prefetchUrl, i) => {
          const date = last.date + last.duration * (i + 1);
          stream.timeline.push({ sequence: playlist.sequence + playlist.segments.length + i, ...liveEntry({ date, duration: last.duration }, false) });
          variant.live.set(keyOf(date), { url: prefetchUrl, map: last.map, date, duration: last.duration, isLive: true });
        });
        stream.nextSequence = (stream.timeline.at(-1)?.sequence ?? playlist.sequence - 1) + 1;
        return text;
      }

      const inBreak = playlist.hasAds && !playlist.endsLive, isOver = stream.inBreak && !inBreak;
      if (inBreak !== stream.inBreak) {
        stream.inBreak = inBreak;
        log(inBreak ? 'Ad break started on ' + stream.channel : 'Ad break over on ' + stream.channel);
        if (inBreak) {
          stream.isReturning = true;
          // Broadcast restarts can shift either clock, so measure again for each break.
          stream.isMeasured = false;
          if (!stream.isAdrift) stream.shift = null;
          stream.progressAt = now();
          stream.lastProblem = '';
        } else stream.breakOverAt = now();
      }
      stream.touched = true;
      // After a gap in updates, the ads may have left the playlist already: then they were before its first segment.
      const adDate = playlist.segments.findLast(s => !s.isLive)?.date ?? (isOver ? playlist.segments[0].date - 0.01 : NaN);
      if (playlist.endsLive && (isOver || adDate > stream.lastAdDate + 1)) {
        stream.lastAdDate = adDate;
        stream.isMeasured = false;
        stream.isAdrift = stream.timeline.length > 0;
      }
      // On failure, keep serving what we have: a short wait beats showing the ad.
      await extend(stream, variant, playlist).catch(error => log('Could not extend the stream: ' + error.message));
      const back = stream.isReturning && !inBreak && stream.timeline.find(e => e.key && e.date > stream.lastAdDate);
      if (back) {
        stream.isReturning = false;
        log((back.jump ? 'Skipped ahead to live on ' : 'Back to live on ') + stream.channel + ', ' + ((now() - stream.breakOverAt) / 1000).toFixed(1) + ' s after the ad ended');
      }
      return render(stream, variant, playlist);
    }

    function onPlaylist(url, text) {
      const variant = variants.get(url);
      if (!variant) return text;
      const { stream } = variant;
      return stream.queue = stream.queue.catch(() => {}).then(() => handle(variant, url, text));
    }

    return { onMaster, onPlaylist, isPlaylist: url => variants.has(url), parsePlaylist, parseMaster, matchVariant, mediaTime };
  }

  // Runs at the top of Twitch's video worker, which fetches the playlists.
  function hookWorker(createEngine) {
    const realFetch = self.fetch;
    const log = message => console.log('[Twitch Ad Block] ' + new Date().toLocaleTimeString('en-GB') + ' ' + message);
    const engine = createEngine({ fetch: (...args) => realFetch(...args), log });
    self.fetch = async (input, init) => {
      const response = await realFetch(input, init);
      const url = typeof input === 'string' ? input : input?.url ?? String(input);
      const isMaster = /^https:\/\/usher\.ttvnw\.net\/.*\/channel\/hls\/[^/]+\.m3u8/.test(url);
      if (!response.ok || (!isMaster && !engine.isPlaylist(url))) return response;
      const text = await response.clone().text(); // fails if Twitch cancels the request, as it would without us
      try {
        if (isMaster) { engine.onMaster(url, text); return response; }
        const served = await engine.onPlaylist(url, text);
        if (served !== text) return new Response(served, { headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } });
      } catch (error) {
        log('Failed, passing the playlist through: ' + (error.stack || error));
      }
      return response;
    };
  }

  function hookPage() {
    const RealWorker = window.Worker;
    const patched = url => {
      try {
        if (!String(url).startsWith('blob:')) return url;
        const request = new XMLHttpRequest();
        request.open('GET', url, false);
        request.send();
        if (!request.responseText.includes('amazon-ivs-wasmworker')) return url;
        const prelude = '(' + hookWorker + ')(' + createEngine + ');\n';
        return URL.createObjectURL(new Blob([prelude, request.responseText], { type: 'text/javascript' }));
      } catch (error) {
        console.warn('[Twitch Ad Block] Could not hook the video worker', error);
        return url;
      }
    };
    window.Worker = class Worker extends RealWorker {
      constructor(url, options) { super(patched(url), options); }
    };
  }

  // Logs how long the picture stands still when nobody paused it. Changes nothing.
  function watchPauses() {
    const log = message => console.log('[Twitch Ad Block] ' + new Date().toLocaleTimeString('en-GB') + ' ' + message + (document.hidden ? ' (tab in background)' : ''));
    const seen = new WeakMap(); // video -> { time, movedAt, isFrozen, isLong }
    setInterval(() => {
      const [video] = [...document.querySelectorAll('video')].sort((a, b) => b.offsetWidth - a.offsetWidth);
      if (!video) return;
      const now = performance.now(), last = seen.get(video), time = video.currentTime;
      if (last && time === last.time) {
        // Twitch also pauses the video when it runs out. A viewer's pause leaves video loaded ahead.
        const ahead = video.buffered.length ? video.buffered.end(video.buffered.length - 1) - time : 0;
        if (video.paused && video.readyState > 2 && ahead > 0.5 && !last.isFrozen) last.movedAt = now;
        else last.isFrozen = true;
        if (now - last.movedAt >= 30_000 && time > 0 && !last.isLong) { last.isLong = true; log('Picture has stood still for 30 s and is still waiting'); }
        return;
      }
      if (last?.time > 0) {
        // Browsers check background tabs as rarely as once a minute, so subtract what did play since the last check.
        const seconds = (now - last.movedAt) / 1000 - Math.max(0, time - last.time) / video.playbackRate;
        if (seconds >= 1) log('Picture stood still for ' + seconds.toFixed(1) + ' s');
        if (!video.readyState) log('The player stopped or loaded another stream');
      }
      seen.set(video, { time, movedAt: now, isFrozen: false, isLong: false });
    }, 250);
  }

  if (typeof module === 'object') module.exports = { createEngine, hookWorker, watchPauses };
  else { hookPage(); watchPauses(); }
})();
