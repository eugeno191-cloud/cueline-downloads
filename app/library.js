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
// - any other folder is a category (for example "Christmas"), and the songs inside it are listed under it,
//   up to 5 folders deep. Shortcuts to folders are followed.

(function () {
const AUDIO = /\.(wav|wave|mp3|m4a|aac|flac|ogg|oga|opus|aif|aiff|caf|webm)$/i;
const ZIP = /\.zip$/i;
const INFO = /\.worshiptrax\.json$/i; // saved song info (markers, timing, mix) that travels with the stems
const JUNK = /^(\.|__MACOSX$)/;
// Sub-folder names that hold a song's parts rather than separate songs: "Stems", "Click", "Multitracks 48k", "WAV (24 bit)"…
const PARTS = /^(stems?|multi ?tracks?|tracks?|audio|wavs?|mp3s?|clicks?|guides?|cues?|mix(es)?|pads?|parts?)([\s_\-()]*(\d+(\.\d+)?\s?k(hz)?|\d+\s?-?bit|wav|mp3|aiff?|stems?))*[\s)]*$/i;
const SAFE_ID = /^[\w!.\-]{1,200}$/;
const MAX_BYTES = 4 * 1024 ** 3;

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
  const limit = limiter(16); // folders are read 16 at a time, so a big library lists quickly

  async function getJSON(url) {
    return limit(async () => {
      const r = await fetch(url, { headers: { Accept: 'application/json;odata=nometadata' } });
      if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
      return r.json();
    });
  }
  const sameSite = (url) => { try { return new URL(url).origin === site.origin; } catch { return false; } };

  async function children(driveId, id) {
    const out = [];
    let url = `${site.origin}/_api/v2.0/drives/${driveId}/items/${id}/children?$top=500`;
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
  function zips(items, cat, songs) {
    for (const it of items) {
      if (it.file && ZIP.test(it.name)) {
        const title = it.name.replace(ZIP, '');
        const info = items.find((k) => k.file && k.name.toLowerCase() === (title + '.worshiptrax.json').toLowerCase()); // song info saved next to the ZIP
        songs.push({ kind: 'zip', id: it.id, driveId: driveOf(it), title, cat, size: it.size || 0, ...(info ? { infoId: info.id, infoDriveId: driveOf(info) } : {}) });
      }
    }
  }

  async function list(link) {
    await connect(link);
    const root = await classify({ id: site.rootId, parentReference: { driveId: site.driveId } }, 0);
    const songs = root.songs;
    songs.sort((a, b) => (a.cat || '').localeCompare(b.cat || '') || a.title.localeCompare(b.title, undefined, { numeric: true }));
    return { name: site.name, songs };
  }

  async function collect(driveId, id, prefix, depth, out) {
    for (const k of (await children(driveId, id)).map(norm)) {
      if (k.file && (AUDIO.test(k.name) || INFO.test(k.name))) out.push({ id: k.id, driveId: driveOf(k), name: k.name, path: `${prefix}/${k.name}`, size: k.size || 0 });
      else if (k.folder && depth < MAX_DEPTH) await collect(driveOf(k), k.id, `${prefix}/${k.name}`, depth + 1, out);
    }
  }

  // Downloads one song (song.link, when given, is the library's sharing link). Returns [{ name, path, data }] with the audio files (or the ZIP) in memory.
  // The page may show a song list saved earlier, so connect first if this is the first download since the app started.
  async function download(song, onProgress) {
    if (song && typeof song.link === 'string' && (!site || site.link !== song.link)) await connect(song.link);
    if (!site) { const e = new Error('List the library first'); e.code = 'state'; throw e; }
    if (!song || !SAFE_ID.test(song.id) || !SAFE_ID.test(song.driveId) || !['zip', 'folder'].includes(song.kind)) {
      const e = new Error('Unknown song'); e.code = 'song'; throw e;
    }
    const title = String(song.title || 'Song').slice(0, 200);
    const files = [];
    if (song.kind === 'zip') {
      files.push({ id: song.id, driveId: song.driveId, name: title + '.zip', path: title + '.zip', size: +song.size || 0 });
      if (SAFE_ID.test(song.infoId || '') && SAFE_ID.test(song.infoDriveId || '')) files.push({ id: song.infoId, driveId: song.infoDriveId, name: title + '.worshiptrax.json', path: title + '.worshiptrax.json', size: 0 });
    }
    else await collect(song.driveId, song.id, title, 0, files);
    if (!files.length) { const e = new Error('No audio in this song'); e.code = 'empty'; throw e; }
    const total = files.reduce((a, f) => a + f.size, 0);
    if (total > MAX_BYTES) { const e = new Error('Too large'); e.code = 'size'; throw e; }
    let got = 0;
    const out = await Promise.all(files.map((f) => limit(async () => {
      const r = await fetch(`${site.origin}/_api/v2.0/drives/${f.driveId}/items/${f.id}/content`);
      if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
      const chunks = []; const reader = r.body.getReader();
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        chunks.push(value); got += value.length;
        if (got > MAX_BYTES) { const e = new Error('Too large'); e.code = 'size'; throw e; }
        onProgress && onProgress(got, total);
      }
      const data = new Uint8Array(chunks.reduce((a, c) => a + c.length, 0));
      let at = 0; for (const c of chunks) { data.set(c, at); at += c.length; }
      return { name: f.name, path: f.path, data };
    })));
    return out;
  }

  return { list, download };
}

if (typeof module !== 'undefined' && module.exports) module.exports = { createLibrary, isSharePoint, shareId };
else window.CueLibrary = { createLibrary, isSharePoint, shareId };
})();
