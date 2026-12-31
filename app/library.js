// The shared track library, browsed from inside the app: the desktop app (Electron, through its own browsing
// session) and the web app (through the small relay in relay/, since browsers can't read SharePoint directly).
// The library is a SharePoint folder shared as "Anyone with the link can view". This module lists the songs
// in it and downloads one when someone presses Add. It only talks to the SharePoint site the link points to.
//
// How songs are found in the folder:
// - a ZIP file is one song;
// - a folder with audio files in it is one song (sub-folders such as "Stems" or "Click" are included);
// - a folder whose audio is all in sub-folders named like parts ("Stems", "Click", "Multitracks 48k"…) is one
//   song too; folders with no audio (charts, lyrics) don't count;
// - the top folder of the library is never a song: everything inside it is listed;
// - an audio file sitting loose in the top folder is one song with a single track, listed under "Single tracks";
// - any other folder is a category (for example "Christmas"), and the songs inside it are listed under it,
//   up to 5 folders deep. Shortcuts to folders are followed.

(function () {
const AUDIO = /\.(wav|wave|mp3|m4a|aac|flac|ogg|oga|opus|aif|aiff|caf|webm)$/i;
const ZIP = /\.zip$/i;
const LOOSE = 'Single tracks'; // the heading for loose audio files; they come last in the list
const INFO = /\.worshiptrax\.json$/i; // saved song info (markers, timing, mix) that travels with the stems
const JUNK = /^(\.|__MACOSX$)/;
// Sub-folder names that hold a song's parts rather than separate songs: "Stems", "Click", "Multitracks 48k", "WAV (24 bit)"…
const PARTS = /^(stems?|multi ?tracks?|tracks?|audio|wavs?|mp3s?|clicks?|guides?|cues?|mix(es)?|pads?|parts?)([\s_\-()]*(\d+(\.\d+)?\s?k(hz)?|\d+\s?-?bit|wav|mp3|aiff?|stems?))*[\s)]*$/i;
const SAFE_ID = /^[\w!.\-]{1,200}$/;
const MAX_BYTES = 4 * 1024 ** 3;
const PART = 3e6; // big files are fetched in several parts at once, each at least about this many bytes
const FIELDS = 'id,name,size,folder,file,parentReference,remoteItem'; // SharePoint answers several times faster when asked for only these

const isSharePoint = (link) => {
  try { const u = new URL(link); return u.protocol === 'https:' && /(^|\.)sharepoint\.com$/i.test(u.hostname); }
  catch { return false; }
};
// The sharing link, encoded the way the SharePoint API expects ("u!" + base64url).
const b64 = (text) => (typeof Buffer !== 'undefined' ? Buffer.from(text, 'utf8').toString('base64')
  : btoa(Array.from(new TextEncoder().encode(text), (c) => String.fromCharCode(c)).join('')));
const shareId = (link) => 'u!' + b64(link).replace(/=+$/, '').replace(/\//g, '_').replace(/\+/g, '-');

function limiter(n) {
  let active = 0; const queue = [];
  const next = () => { if (active >= n || !queue.length) return; active++; const { fn, res, rej } = queue.shift();
    fn().then(res, rej).finally(() => { active--; next(); }); };
  return (fn) => new Promise((res, rej) => { queue.push({ fn, res, rej }); next(); });
}

// fetch: a fetch() that keeps the library's cookies. visit(link): opens the link once, the way a browser
// would, so SharePoint grants guest access; resolves with the address it ended up on.
function createLibrary({ fetch, visit }) {
  let site = null; // { link, origin, driveId, rootId, name }
  const limit = limiter(16); // files being downloaded at the same time
  const listing = limiter(32); // folders are read 32 at a time, so a big library lists quickly

  async function getJSON(url) {
    return listing(async () => {
      const ask = () => fetch(url, { headers: { Accept: 'application/json;odata=nometadata' } });
      let r = await ask();
      if (r.status === 429 || r.status >= 500) { await new Promise((res) => setTimeout(res, 1500)); r = await ask(); } // too busy: once more
      if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
      return r.json();
    });
  }
  const sameSite = (url) => { try { return new URL(url).origin === site.origin; } catch { return false; } };

  async function children(driveId, id) {
    const out = [];
    let url = `${site.origin}/_api/v2.0/drives/${driveId}/items/${id}/children?$top=500&$select=${FIELDS}`;
    for (let page = 0; url && page < 40; page++) {
      const j = await getJSON(url);
      out.push(...(j.value || []).filter((x) => x && typeof x.name === 'string' && !JUNK.test(x.name)));
      const nextLink = j['@odata.nextLink'];
      url = nextLink && sameSite(nextLink) ? nextLink : null;
    }
    return out;
  }
  const driveOf = (item) => (item.parentReference && item.parentReference.driveId) || site.driveId;

  async function connect(link) {
    if (!isSharePoint(link)) { const e = new Error('Not a SharePoint link'); e.code = 'link'; throw e; }
    if (site && site.link === link) return;
    const origin = new URL(link).origin;
    const root = async (o) => getJSON(`${o}/_api/v2.0/shares/${shareId(link)}/driveItem`);
    let item, o = origin;
    try { item = await root(o); }
    catch (err) {
      if (err.status && err.status !== 401 && err.status !== 403 && err.status !== 404) throw err;
      const landed = await visit(link); // get guest access, then try again
      try { const l = new URL(landed); if (/(^|\.)sharepoint\.com$/i.test(l.hostname)) o = l.origin; } catch {}
      item = await root(o);
    }
    if (!item || !item.id || !item.folder) { const e = new Error('The link is not a folder'); e.code = 'folder'; throw e; }
    site = { link, origin: o, driveId: driveOf(item), rootId: item.id, name: item.name };
  }

  // A shortcut to a folder from another drive ("Add shortcut to My files") is listed as a remoteItem;
  // treat it like the folder it points to.
  const norm = (it) => {
    const r = it.remoteItem;
    if (!it.folder && !it.file && r && (r.folder || r.file) && r.id) {
      return { ...it, id: r.id, folder: r.folder, file: r.file, size: r.size || it.size, parentReference: r.parentReference || it.parentReference };
    }
    return it;
  };
  const MAX_DEPTH = 5;

  // Works out what a folder is: a song (its audio may sit in sub-folders, such as "Stems" or "Multitracks 48k"),
  // a category of songs, or nothing (no audio or ZIPs anywhere inside).
  // Returns { song: true } or { song: false, songs: [...found inside, with cat relative to this folder] }.
  // The library's top folder is never a song itself: it always lists what's inside it.
  async function classify(f, depth) {
    const top = depth === 0;
    const kids = (await children(driveOf(f), f.id)).map(norm);
    if (!top && kids.some((k) => k.file && AUDIO.test(k.name))) return { song: true };
    const songs = [];
    zips(kids, '', songs);
    if (top) loose(kids, songs);
    const subs = depth < MAX_DEPTH ? kids.filter((k) => k.folder) : [];
    const res = await Promise.all(subs.map(async (s) => ({ s, r: await classify(s, depth + 1) })));
    const full = res.filter(({ r }) => r.song || r.songs.length);
    // Only song folders below, all named like parts (Stems, Click, Multitracks 48k…): they are this song's parts,
    // not separate songs. A category with a single song in it stays a category.
    if (!top && !songs.length && full.length && full.every(({ r, s }) => r.song && PARTS.test(s.name.trim()))) return { song: true };
    for (const { s, r } of full) {
      if (r.song) songs.push({ kind: 'folder', id: s.id, driveId: driveOf(s), title: s.name, cat: '', size: s.size || 0 });
      else for (const x of r.songs) songs.push({ ...x, cat: x.cat ? `${s.name} / ${x.cat}` : s.name });
    }
    return { song: false, songs };
  }
  // Song info saved next to a ZIP or a loose audio file, named after its title.
  function infoFor(items, title) {
    const info = items.find((k) => k.file && k.name.toLowerCase() === (title + '.worshiptrax.json').toLowerCase());
    return info ? { infoId: info.id, infoDriveId: driveOf(info) } : {};
  }
  function loose(items, songs) {
    const infos = items.filter((k) => INFO.test(k.name)); // looked through once per song, so keep it short
    for (const it of items) {
      if (!it.file || !AUDIO.test(it.name)) continue;
      const title = it.name.replace(AUDIO, '').trim() || it.name;
      songs.push({ kind: 'file', ext: it.name.match(AUDIO)[1].toLowerCase(), id: it.id, driveId: driveOf(it), title, cat: LOOSE, size: it.size || 0, ...infoFor(infos, title) });
    }
  }
  function zips(items, cat, songs) {
    for (const it of items) {
      if (it.file && ZIP.test(it.name)) {
        const title = it.name.replace(ZIP, '');
        songs.push({ kind: 'zip', id: it.id, driveId: driveOf(it), title, cat, size: it.size || 0, ...infoFor(items, title) });
      }
    }
  }

  async function list(link) {
    await connect(link);
    const root = await classify({ id: site.rootId, parentReference: { driveId: site.driveId } }, 0);
    const songs = root.songs;
    // Loose files often start with an album track number ("08 All About You"); sort those by name, not number.
    const by = (x) => (x.kind === 'file' ? x.title.replace(/^\d\d (?=\S)/, '') : x.title);
    songs.sort((a, b) => (a.kind === 'file') - (b.kind === 'file') || (a.cat || '').localeCompare(b.cat || '') || by(a).localeCompare(by(b), undefined, { numeric: true }));
    return { name: site.name, songs };
  }

  async function collect(driveId, id, prefix, depth, out) {
    const subs = [];
    for (const k of (await children(driveId, id)).map(norm)) {
      if (k.file && (AUDIO.test(k.name) || INFO.test(k.name))) out.push({ id: k.id, driveId: driveOf(k), name: k.name, path: `${prefix}/${k.name}`, size: k.size || 0 });
      else if (k.folder && depth < MAX_DEPTH) subs.push(collect(driveOf(k), k.id, `${prefix}/${k.name}`, depth + 1, out));
    }
    await Promise.all(subs);
  }

  const tooLarge = () => { const e = new Error('Too large'); e.code = 'size'; return e; };
  // Reads an answer to the end, handing each piece to take().
  async function pump(r, take) {
    const reader = r.body.getReader();
    try { for (;;) { const { done, value } = await reader.read(); if (done) return; take(value); } }
    catch (e) { reader.cancel().catch(() => {}); throw e; }
  }
  // One file in a single request.
  async function whole(url, count) {
    return limit(async () => {
      const r = await fetch(url);
      if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
      const chunks = []; let n = 0;
      await pump(r, (v) => { chunks.push(v); n += v.length; count(v.length); });
      const data = new Uint8Array(n);
      let at = 0; for (const c of chunks) { data.set(c, at); at += c.length; }
      return data;
    });
  }
  // One file in several parts at once. Resolves with null when that doesn't work out (parts not supported, the file
  // changed since it was listed, a dropped connection), so the caller can fetch it whole instead.
  async function inParts(url, size, parts, count) {
    const data = new Uint8Array(size), step = Math.ceil(size / parts); let got = 0, bad = false;
    await Promise.all([...Array(parts).keys()].map((i) => limit(async () => {
      if (bad) return;
      const from = i * step, to = Math.min(size, from + step); let at = from;
      try {
        const r = await fetch(url, { headers: { Range: `bytes=${from}-${to - 1}` } });
        if (r.status !== 206 || r.headers.get('Content-Range') !== `bytes ${from}-${to - 1}/${size}`) { if (r.body) r.body.cancel().catch(() => {}); throw new Error('parts'); }
        await pump(r, (v) => { if (bad || at + v.length > to) throw new Error('parts'); data.set(v, at); at += v.length; got += v.length; count(v.length); });
        if (at !== to) throw new Error('parts');
      } catch { bad = true; }
    })));
    if (!bad) return data;
    count(-got); return null;
  }

  // Downloads one song (song.link, when given, is the library's sharing link). Returns [{ name, path, data }] with the audio files (or the ZIP) in memory.
  // The page may show a song list saved earlier, so connect first if this is the first download since the app started.
  // onFile, when given, gets each file the moment it's here, so reading it doesn't have to wait for the others.
  async function download(song, onProgress, onFile) {
    if (song && typeof song.link === 'string' && (!site || site.link !== song.link)) await connect(song.link);
    if (!site) { const e = new Error('List the library first'); e.code = 'state'; throw e; }
    if (!song || !SAFE_ID.test(song.id) || !SAFE_ID.test(song.driveId) || !['zip', 'folder', 'file'].includes(song.kind)
      || (song.kind === 'file' && !AUDIO.test('.' + song.ext))) {
      const e = new Error('Unknown song'); e.code = 'song'; throw e;
    }
    const title = String(song.title || 'Song').slice(0, 200);
    const files = [];
    if (song.kind !== 'folder') {
      const name = `${title}.${song.kind === 'zip' ? 'zip' : song.ext}`;
      files.push({ id: song.id, driveId: song.driveId, name, path: name, size: +song.size || 0 });
      if (SAFE_ID.test(song.infoId || '') && SAFE_ID.test(song.infoDriveId || '')) files.push({ id: song.infoId, driveId: song.infoDriveId, name: title + '.worshiptrax.json', path: title + '.worshiptrax.json', size: 0 });
    }
    else await collect(song.driveId, song.id, title, 0, files);
    if (!files.length) { const e = new Error('No audio in this song'); e.code = 'empty'; throw e; }
    const total = files.reduce((a, f) => a + f.size, 0);
    if (total > MAX_BYTES) throw tooLarge();
    let got = 0;
    const count = (n) => { got += n; if (got > MAX_BYTES) throw tooLarge(); if (n > 0 && onProgress) onProgress(got, total); };
    const most = Math.floor(8 / files.length); // a song with many stems already downloads many files at once
    return Promise.all(files.map(async (f) => {
      const url = `${site.origin}/_api/v2.0/drives/${f.driveId}/items/${f.id}/content`, parts = Math.min(most, Math.floor(f.size / PART));
      const data = (parts > 1 && await inParts(url, f.size, parts, count)) || await whole(url, count);
      const file = { name: f.name, path: f.path, data };
      if (onFile) onFile(file);
      return file;
    }));
  }

  return { list, download };
}

// Duplicate copies were cleared out of the library in December 2026. Setlists saved before that still ask for the
// old names, so each one leads to the copy of the same recording that was kept: [old name, name now].
// ZIPs named after the loose file inside them ("All Around.mp3.zip") need no entry; findSong handles those.
const RENAMED = [
  ['Above All - FLM', 'Above all (New) - Don moen'],
  ['Above All.mp3', 'Above all (New) - Don moen'],
  ['Ancient of Days.mp3', 'Ancient of Days (New) - FLM'],
  ['Awesome In This Place.mp3', 'Awesome in this Place (New) - FLM'],
  ['Be magnified (2nd Version) - FLM', 'Be Magnified (New) - FLM'],
  ['Be Magnified.mp3', 'Be Magnified (New) - FLM'],
  ['Calling out to you.mp3', 'Calling out to You - FLM'],
  ['Close To You - Clint Brown (F to F#).mp3', 'Close to you (F major to F-) - Clint Brown'],
  ['Come Let us worship - FLC', 'Come Let us Worship and Bow Down (New) - Clint Brown'],
  ['COME LET US WORSHIP.m4a', 'Come Let us Worship and Bow Down (New) - Clint Brown'],
  ['Eagles Wings - FLC', 'Eagles Wings - Hillsong United'],
  ['EAGLES WINGS .m4a', 'Eagles Wings - Hillsong United'],
  ['Echo Israel\'s version.mp3', 'Echo (New) - Israel Houghton'],
  ['Endless Praise - Plamnetshakers', 'Endless Praise (New Bckgs) - Planetshakers'],
  ['Endless Praise-D-with Background Vocals.m4a', 'Endless Praise (New Bckgs) - Planetshakers'],
  ['Everything (New) - FLM', 'Everything - FLC'],
  ['Everything.mstrdtrk.mp3', 'Everything - FLC'],
  ['Fall Like Rain Stems Eb 140 bpm', 'Fall Like Rain - Passion'],
  ['Falling in love with you instrumental track.m4a', 'Falling in Love (New) - Aida'],
  ['Firm Foundation (He Won\'t)-Bb-with Background Vocals.m4a', 'Firm Foundation (New BCG Vocals) - Cody Carnes'],
  ['Give me Faith (stems)', 'Give Me Faith - Elevation Worship'],
  ['God With Us.mp3', 'God with us - FLC'],
  ['Hallowed be Your name instrumental track.m4a', 'Hallowed be your name - FLC'],
  ['He turned my mourning into dancing .mp3', 'Turned my mourning A'],
  ['Here We Are.m4a', 'Here we are - FLC'],
  ['Holy Ground MTX', 'Holy Ground - Citi Harvest Church'],
  ['Holy Ground MTX 2', 'Holy Ground - Citi Harvest Church'],
  ['I Fix My Eyes on You.m4a', 'I Fix my eyes on you - FLC'],
  ['I Know Who I Am.mp3', 'I know who I am (New) - FLM'],
  ['I Will Exalt You-B-with Background Vocals.m4a', 'I will Exalt you (New BGVS) - Hillsong United'],
  ['I\'ve Found It', 'I\'ve Found it - Living Water\'s Singers'],
  ['In Jesus Name - ShemenMusic.mp3', 'God is fighting for us - Israel Houghton'],
  ['In Your Presence_He is Able.mp3', 'In your presence - FLC'],
  ['Jesus I love you - UPDATED VERSION.mp3', 'Jesus I Love You (New) - FLM'],
  ['Jesus Lover of my Soul - FLM', 'Jesus Lover of my soul - FLC'],
  ['Jesus Lover Of My Soul instrumental track.mp3', 'Jesus Lover of my soul - FLC'],
  ['Jesus your name power (New) .mp3', 'Jesus your name is power - FLC'],
  ['Let your Glory fill this house (New) - FLM', 'Let your Glory Fill this House - FLC'],
  ['Let Your Glory Fill This House Final.mp3', 'Let your Glory Fill this House - FLC'],
  ['Lift him up.mp3', 'Lift Him Up - FLC'],
  ['Like Eagles - FLM', 'Like Eagles - FLC'],
  ['Like Eagles .mp3', 'Like Eagles - FLC'],
  ['Look My Way .mp3', 'Look my way - QFC'],
  ['Lord I thrist for You.mp3', 'Lord I thirst for you (mod F to Bb) - FLC'],
  ['Love came down - FLM', 'Love came down - FLC'],
  ['Love Came Down.mp3', 'Love came down - FLC'],
  ['Never Gonna Stop.mp3', 'Never gonna stop - FLC'],
  ['O Come EWmmanuel', 'O Come Emmanuel (F Minor) - Simon Khorolsky'],
  ['Only a God like you - FLM', 'Only a God like you - FLC'],
  ['ONLY A GOD LIKE YOU.m4a', 'Only a God like you - FLC'],
  ['Our God - Chris Tomlin', 'Our God is greater (New) - Chris Tomlin'],
  ['Our God is Greater.mp3', 'Our God is greater (New) - Chris Tomlin'],
  ['Pour My Love on you stems', 'Pour my love on you (Stems) - Victory Church'],
  ['Psalm 126 - FLM (2)', 'Psalm 126 - FLM'],
  ['Psalm 126 - FLM (3)', 'Psalm 126 - FLM'],
  ['Psalm 126.mp3', 'Psalm 126 - FLM'],
  ['Righteousness, Peace and Joy.m4a', 'Righteousness, Peace, and Joy - FLM'],
  ['ShemenMUSIC - I See The Light - 01 I See The Light (Full Instrumental Track).mp3', '01 I See the Light'],
  ['Show me your way instrumental track.mp3', 'Show me your way'],
  ['Sing Out Final Version.mp3', 'Sing out - FLC'],
  ['Stay William Mcdowell', 'Stay - William McDowell'],
  ['Te Amo - FLC', 'Te Amo (New - Minor Key) - Israel Houghton'],
  ['Te_amo.mp3', 'Te Amo (New - Minor Key) - Israel Houghton'],
  ['Test - FLM', 'Reasonable service (minor) - FLM'],
  ['The Lord Thy God (Full track)', 'The Lord thy God (Solo song) - FLM'],
  ['The Lord thy God - start from verse.mp3', 'The Lord thy God (Worship) - FLM'],
  ['The more I seek you - FLM (2)', 'The more I seek you (New w-Drums) - Kari Jobe'],
  ['The more I seek you - UPDATED VERSION 2.mp3', 'The more I seek you (New w-Drums) - Kari Jobe'],
  ['The more I seek you - UPDATED VERSION.mp3', 'The more I seek you (New w-Drums) - Kari Jobe'],
  ['The More I seek you.mp3', 'The more I seek you - FLM'],
  ['The Steadfast Love As We Gather instrumental track 2.mp3', 'Steadfast Love-As we Gather - FL'],
  ['The Steadfast Love As We Gather instrumental track.m4a', 'Steadfast Love-As we Gather - FL'],
  ['The Steadfast Love As We Gather instrumental track.mp3', 'Steadfast Love-As we Gather - FL'],
  ['This is How I praise.m4a', 'How I Praise (Minor - New) - Planetshakers'],
  ['This is How I praise.mp3', 'How I Praise (Minor - New) - Planetshakers'],
  ['We are one body in Christ instrumental.mp3', 'Though We Are Many'],
  ['Worthy is the Lamb (New) - FLM', 'worthy is the lamb (major Eb) - Hillsong Worship'],
  ['Worthy Is The Lamb instrumental track_New.mp3', 'worthy is the lamb (major Eb) - Hillsong Worship'],
  ['Worthy-Eb-with Background Vocals.m4a', 'Worthy is your Name (New w- Vocals) - Elevation Worship'],
];
const plain = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); // same as normTitle in index.html
const renamed = new Map(RENAMED.map(([old, now]) => [plain(old), plain(now)]));

// Finds a song in the list by its title, or by a name it had before the library was tidied up.
function findSong(songs, title) {
  const by = (k) => k && songs.find((s) => plain(s.title) === k);
  return by(plain(title)) || by(renamed.get(plain(title))) || (AUDIO.test(title) && by(plain(title.replace(AUDIO, '')))) || null;
}

const api = { createLibrary, isSharePoint, shareId, findSong };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else window.CueLibrary = api;
})();
