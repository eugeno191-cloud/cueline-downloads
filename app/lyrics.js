/* Lyrics that follow the track (desktop app only, off until it's turned on in Settings > ProPresenter).
   ProPresenter keeps the words and shows them. This works out which slide belongs to the moment the band is at and asks
   ProPresenter to show it. Nothing here touches the sound: if ProPresenter is slow or gone, the music carries on.

   A song's link is saved with the song as song.pp:
     { uuid, name }            the song in ProPresenter ({ off: true } = this song has no lyrics)
     map:  { sectionId: group name, '' = no words, null = leave the screen alone }   only the choices made by hand
     cues: { sectionId: { g: group name, at: [beats from the section start, one per slide] } }   only where Tap along was used */
(() => {
'use strict';
const norm = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const split = (n) => { const m = /^(.*?)\s*(\d+)?$/.exec(norm(n)); return { base: m[1].replace(/^pre ?chorus$/, 'prechorus'), n: m[2] ? +m[2] : 0 }; };
const WORDLESS = /intro|outro|instrument|interlude|turn ?around|solo|break|ending|count|click|vamp/;

/* Which ProPresenter group goes with each section: the same name, then the closest sensible one.
   Returns group names, '' (no words) or null (not found). */
function pair(sections, groups) {
  const seen = {}, gs = groups.map((g) => ({ name: g.name, ...split(g.name) }));
  return sections.map((s) => {
    const key = norm(s.name), { base, n } = split(s.name), nth = (seen[base] = (seen[base] || 0) + 1);
    const find = (num) => gs.find((g) => g.base === base && g.n === num);
    let hit = find(n) || null; // same name and number
    if (!hit && n) hit = find(0) || null; // "Chorus 2" when ProPresenter has only "Chorus"
    if (!hit && !n) hit = find(nth) || null; // the 2nd "Verse" when ProPresenter has "Verse 1" and "Verse 2"
    if (!hit && base !== 'verse') hit = find(1) || null; // every chorus when there is only "Chorus 1"; verses differ, so never guess one
    return hit ? hit.name : WORDLESS.test(key) ? '' : null;
  });
}
/* When each slide comes up, in beats from the start of the section: spread evenly, on whole beats. */
const spread = (slides, beats) => Array.from({ length: slides }, (_, i) => Math.round(i * beats / slides));

/* The orders ProPresenter may be counting slides in: the song's own order, or one of its arrangements.
   Each is a flat list of [group, slide]. */
function orders(song) {
  const flat = (gis) => gis.flatMap((gi) => song.groups[gi].slides.map((_, si) => [gi, si]));
  const out = [{ key: '', list: flat(song.groups.map((_, i) => i)) }];
  for (const a of song.arrangements) {
    const gis = a.groups.map((u) => song.groups.findIndex((g) => g.uuid && g.uuid === u)).filter((i) => i >= 0);
    if (gis.length) out.push({ key: a.uuid || a.name, name: a.name, list: flat(gis) });
  }
  return out;
}
/* The slide number to ask for. The nth time a group is played uses its nth place in the order, if it has one. */
function indexIn(order, gi, si, nth) {
  const at = [];
  order.list.forEach(([g, s], i) => { if (g === gi && s === si) at.push(i); });
  return at.length ? at[Math.min(nth, at.length - 1)] : -1;
}
/* Where the band will be `lead` seconds from now: step number and seconds into it. Follows waiting jumps and loops. */
function aim(T, st, now, p, lead) {
  const c = st[T.step], m = T.maps[0], q = T.pending;
  if (q && now + lead >= q.t && st[q.step]) return { k: q.step, x: Math.max(0, q.target - st[q.step].start) + now + lead - q.t };
  if (!c) return null;
  if (now < m.t) return { k: T.step, x: Math.max(0, m.pos - c.start) }; // count-in: the first words are already up
  if (!q && p + lead >= c.end - 1e-3) { const nx = T.loop === T.step ? T.step : T.step + 1; if (st[nx]) return { k: nx, x: Math.max(0, p + lead - c.end) }; }
  return { k: T.step, x: p + lead - c.start };
}
/* A part of an arrangement can be shortened, or be one half of a split section. This is how far into its section it starts,
   in seconds, because slide times are counted from the start of the whole section. */
const into = (secs, x) => (secs[x.i] ? Math.max(0, x.start - secs[x.i].start) : 0);
/* The slide that is up at a beat of the section, or -1. */
const slideAt = (at, beat) => { let j = -1; at.forEach((b, i) => { if (beat >= b - 1e-3) j = i; }); return j; };
/* The slides to show from a group (g: its index, -1 = no words, null = no match). Slides turned off in ProPresenter are skipped. */
const slidesIn = (groups, g) => (g === null || g < 0 ? [] : groups[g].slides.map((q, j) => (q.on ? j : -1)).filter((j) => j >= 0));
const pure = { slidesIn, norm, pair, spread, orders, indexIn, aim, into, slideAt };
if (typeof module !== 'undefined' && module.exports) { module.exports = pure; return; }

window.CueLyrics = { start };
const NOOP = { song() {}, tick() {}, draw() {}, idle() {}, space: () => false };

function start(app) {
  const call = window.cuelineDesktop && window.cuelineDesktop.proPresenter;
  if (!call) return NOOP;
  const { $, T, steps, sections, bdur, tlLayout, persist, status, locked, esc } = app, cur = app.song;

  /* ---------- settings, chip, dialog ---------- */
  const cfg = { on: false, away: false, host: '', port: '', lead: 1, keep: false };
  try { Object.assign(cfg, JSON.parse(localStorage.getItem('cueline-propresenter') || '{}')); } catch (e) {}
  const save = () => { try { localStorage.setItem('cueline-propresenter', JSON.stringify(cfg)); } catch (e) {} };
  const css = document.createElement('style');
  css.textContent = `#lyChip{display:inline-flex;align-items:center;gap:7px}#lyChip i{width:8px;height:8px;border-radius:50%;background:var(--muted);flex:none}
#lyChip[data-st=on] i{background:#34d399}#lyChip[data-st=held] i,#lyChip[data-st=nomatch] i{background:#f59e0b}#lyChip[data-st=lost] i{background:var(--danger)}
@media (max-width:1480px){#lyChip[data-st=on] .lyw{display:none}}@media (min-width:1101px) and (max-width:1360px){#lyChip{gap:5px;padding:6px}#lyChip .lyw{display:none}.bar:has(#lyChip:not([hidden])) #cQuant{font-size:0}#qLbl{font-size:12.5px}}
@media (min-width:1101px) and (max-width:1310px){.bar:has(#lyChip:not([hidden])) .fadegrp select{display:none}}
@media (min-width:1101px) and (max-width:1190px){.bar:has(#lyChip:not([hidden])),.bar:has(#lyChip:not([hidden])) .barmain{flex-wrap:wrap!important}}
.stage .tlwrap:has(#lyRow:not([hidden])){min-height:88px}
canvas#lyRow{width:100%;height:26px;flex:none;display:block;margin-top:4px}
.lytap{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center;border:1px solid var(--accent);border-radius:12px;padding:8px 12px;background:var(--panel2);font-size:14px}.lytap p{margin:0;flex:1 1 260px}
.lym{display:grid;grid-template-columns:120px minmax(0,1fr) minmax(0,1.3fr);gap:10px;align-items:center;padding:8px 0;border-top:1px solid var(--line)}.lym:first-child{border-top:0}
.lym b{border-left:4px solid var(--sc);padding-left:9px;font-family:var(--f-display);font-weight:600;overflow-wrap:anywhere}.lym p{margin:0;font-size:12.5px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.lym.bad p{color:var(--danger);white-space:normal}
.lym select,#lySong{width:100%}`;
  document.head.append(css);
  const el = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };

  const chip = el('<button class="chip" id="lyChip" hidden><i></i><span>Lyrics<span class="lyw" style="color:inherit;font-weight:inherit">: </span><span class="lyw" id="lyState"></span></span></button>');
  $('#cQuant').after(chip);
  const row = el('<canvas id="lyRow" hidden aria-hidden="true"></canvas>'); $('.tlwrap').append(row);
  const tapBar = el('<div class="lytap" hidden><p id="lyTapT" role="status"></p><button class="btn primary" id="lyTapN">Next slide</button><button class="btn" id="lyTapD">Done</button></div>');
  $('.tlwrap').after(tapBar);
  const edit = el('<button class="btn edonly" id="lyEdit" hidden>Match the lyrics…</button>'); $('#songEdit').after(edit);
  $('#sgLights').after(el(`<details class="sgrp" id="sgPP"><summary class="sethead">ProPresenter <span class="note" id="ppSum">Off</span></summary><div class="sbody">
    <label class="chk"><input type="checkbox" id="ppOn"> Lyrics follow the track (Cue Trax changes the slides in ProPresenter)</label>
    <label class="chk"><input type="checkbox" id="ppAway"> ProPresenter is on another computer</label>
    <div class="row2"><label class="range" id="ppHostBox">Computer address<input type="text" id="ppHost" placeholder="e.g. 192.168.1.20" autocomplete="off" spellcheck="false"></label>
    <label class="range">Port<input type="text" id="ppPort" placeholder="e.g. 50001" inputmode="numeric" maxlength="5" autocomplete="off"></label></div>
    <p class="note">In ProPresenter 7, open Settings, choose Network and turn on Enable Network. The address and port are shown there. If the two apps are on different computers, both need to be on the same network.</p>
    <label class="range">Change slides<select id="ppLead"><option value="0">Right on the beat</option><option value="1">1 beat early</option><option value="2">2 beats early</option><option value="4">4 beats early</option></select></label>
    <label class="range">Parts without words<select id="ppKeep"><option value="">Clear the words</option><option value="1">Leave the last slide up</option></select></label>
    </div></details>`));
  const dlg = el(`<dialog class="vd wide" id="lyDlg" aria-labelledby="lyH"><div class="vd-in">
    <div class="vd-head"><h3 id="lyH">Match the lyrics</h3><p class="note">Cue Trax pairs parts that have the same name. Fix only the ones it gets wrong. It remembers them for this song.</p></div>
    <div class="vd-list"><label class="range" style="margin:8px 0">Song in ProPresenter<select id="lySong"></select></label><div id="lyRows"></div><p class="note" id="lyNote" style="margin:8px 0"></p></div>
    <div class="vd-foot"><span class="offrow"><button class="btn" id="lyTap">Tap along with the song</button><button class="btn" id="lyEven" hidden>Spread slides evenly again</button></span><button class="btn primary" id="lyDone">Done</button></div></div></dialog>`);
  document.body.append(dlg);

  /* ---------- connection ---------- */
  const where = () => ({ host: cfg.away ? cfg.host : '127.0.0.1', port: cfg.port });
  const ready = () => cfg.on && !!String(cfg.port).trim() && (!cfg.away || !!cfg.host.trim());
  let ok = false, peer = '', why = '', timer = 0, misses = 0, gen = 0, list = [], onNow = null;
  let held = false, want = null, busy = false, lastKey = '', shown = { k: -1, j: -1 };
  const songs = new Map(), learned = new Map(); // uuid -> the song as ProPresenter has it; uuid -> the order it counts in
  const ask = (op, args) => call(op, where(), args);

  function connect() { // start over: called when a setting changes
    gen++; clearTimeout(timer); ok = false; misses = 0; why = ''; peer = ''; onNow = null; lastKey = ''; want = null; list = []; songs.clear(); learned.clear();
    if (ready()) poll(gen); render();
  }
  async function poll(g) {
    const r = ok ? await ask('now') : await ask('version'); if (g !== gen) return;
    if (r.ok) misses = 0;
    if (r.ok && ok) onNow = r.value;
    else if (r.ok) { ok = true; why = ''; peer = r.value.app || 'ProPresenter'; lastKey = ''; songs.clear(); render(); refresh(g); }
    else if (!ok || ++misses > 1) lose(r.reason); // one slow answer isn't a lost connection
    again(3000);
  }
  const again = (ms) => { clearTimeout(timer); const g = gen; timer = setTimeout(() => poll(g), ms); };
  function lose(reason) { ok = false; why = reason; onNow = null; lastKey = ''; render(); again(500); }
  async function refresh(g = gen) { const r = await ask('list'); if (g !== gen) return; if (r.ok) list = r.value.sort((a, b) => a.name.localeCompare(b.name)); await load(cur()); }
  /* Gets the song's groups and slides from ProPresenter, finding the song by its title the first time. */
  async function load(s) {
    if (!s || !ok) return; const g = gen;
    if (!s.pp) { const same = list.filter((x) => norm(x.name) === norm(s.title)); if (same.length === 1) { s.pp = { uuid: same[0].uuid, name: same[0].name }; persist(s); } }
    if (s.pp && s.pp.uuid) { const r = await ask('song', { uuid: s.pp.uuid }); if (g !== gen) return; if (r.ok) songs.set(s.pp.uuid, r.value); else if (r.reason === 'notfound') songs.delete(s.pp.uuid); }
    lastKey = ''; render();
  }
  const detail = (s) => (s && s.pp && s.pp.uuid && songs.get(s.pp.uuid)) || null;

  /* ---------- which slides go with a section ---------- */
  let memo = null;
  function plan(s) { // section id -> { g: group index (-1 none, null leave alone), name, si: slide numbers, at: beats }
    const d = detail(s); if (!d) return null;
    const secs = sections(s), bd = bdur(s), key = JSON.stringify([secs.map((x) => [x.id, x.name, x.start, x.end]), bd, s.pp]);
    if (memo && memo.d === d && memo.key === key) return memo.out;
    const auto = pair(secs, d.groups), out = {};
    secs.forEach((x, i) => {
      const hand = s.pp.map && x.id in s.pp.map, name = hand ? s.pp.map[x.id] : auto[i];
      const g = name === null ? null : name === '' ? -1 : d.groups.findIndex((q) => q.name === name);
      const lost = (g === null && !hand) || (g === -1 && name !== '');
      const si = slidesIn(d.groups, g);
      const beats = Math.max(1, Math.round((x.end - x.start) / bd)), c = s.pp.cues && s.pp.cues[x.id];
      out[x.id] = { g: lost ? null : g, name, lost, si, beats, at: c && c.g === name && c.at.length === si.length ? c.at : spread(si.length, beats) };
    });
    memo = { d, key, out }; return out;
  }

  /* ---------- following the song ---------- */
  function tick(now, p) {
    const s = cur(); if (!cfg.on || !T.playing || !s) return;
    if (tapping) tapText();
    if (held || !ok) return;
    const pl = plan(s); if (!pl) return;
    const st = steps(s), bd = bdur(s), a = aim(T, st, now, p, cfg.lead * bd); if (!a) return;
    const q = pl[st[a.k].id]; if (!q || q.g === null) return;
    const j = slideAt(q.at, (a.x + into(sections(s), st[a.k])) / bd);
    const key = s.id + (j < 0 ? ':-' : `:${a.k}:${j}`); if (key === lastKey) return; lastKey = key;
    if (j < 0) { shown = { k: a.k, j: -1 }; if (!cfg.keep) push({ key, clear: true }); return; }
    let nth = 0; for (let i = 0; i < a.k; i++) if (pl[st[i].id].g === q.g) nth++;
    shown = { k: a.k, j }; push({ key, uuid: s.pp.uuid, gi: q.g, si: q.si[j], nth });
  }
  /* One request at a time, and only the newest: after a hiccup it goes straight to where the band is now. */
  async function push(t) {
    want = t; if (busy) return; busy = true;
    try { while (want) { const w = want; want = null; await send(w, gen); } } finally { busy = false; }
  }
  function orderFor(d, uuid) {
    const all = orders(d), here = onNow && onNow.uuid === uuid ? onNow : null;
    return all.find((o) => o.key === learned.get(uuid)) || (d.current && all.find((o) => o.key === d.current || o.name === d.current))
      || (here && here.total && all.find((o) => o.list.length === here.total)) || all[0];
  }
  async function send(w, g) {
    if (w.clear) { const r = await ask('clear'); if (g === gen && !r.ok && r.reason === 'offline') lose(r.reason); return; }
    const d = songs.get(w.uuid); if (!d) return;
    let o = orderFor(d, w.uuid), i = indexIn(o, w.gi, w.si, w.nth);
    if (i < 0) { o = orders(d).find((x) => indexIn(x, w.gi, w.si, w.nth) >= 0); if (!o) return; i = indexIn(o, w.gi, w.si, w.nth); }
    const r = await ask('show', { uuid: w.uuid, index: i }); if (g !== gen) return;
    if (!r.ok && r.reason !== 'notfound') { if (r.reason === 'offline') lose(r.reason); return; }
    if (want) return;
    // Look at what came up. ProPresenter doesn't always say which arrangement it counts in, so learn it from the words.
    await new Promise((f) => setTimeout(f, 120)); if (want || g !== gen || held || !T.playing) return;
    const n = await ask('now'); if (g !== gen || !n.ok || !n.value) return; onNow = n.value;
    const text = (x) => norm(d.groups[x[0]].slides[x[1]].text);
    if (onNow.uuid !== w.uuid || (r.ok && onNow.index !== i)) return;
    const right = r.ok && norm(onNow.text) === text([w.gi, w.si]) && (!onNow.total || onNow.total === o.list.length);
    if (right) { learned.set(w.uuid, o.key); return; }
    const alt = orders(d).find((x) => x !== o && x.key !== o.key && (!onNow.total || x.list.length === onNow.total)
      && x.list[onNow.index] && text(x.list[onNow.index]) === norm(onNow.text) && indexIn(x, w.gi, w.si, w.nth) >= 0);
    if (!alt || want) return;
    learned.set(w.uuid, alt.key); const j = indexIn(alt, w.gi, w.si, w.nth);
    if (j !== onNow.index) await ask('show', { uuid: w.uuid, index: j });
  }

  /* ---------- the row of slide numbers under the waveform ---------- */
  function draw(song) {
    const pl = cfg.on ? plan(song) : null; row.hidden = !pl; if (!pl) return;
    const dpr = window.devicePixelRatio || 1, w = row.clientWidth, h = row.clientHeight; if (!w) return;
    if (row.width !== Math.round(w * dpr) || row.height !== Math.round(h * dpr)) { row.width = Math.round(w * dpr); row.height = Math.round(h * dpr); }
    const g = row.getContext('2d'), C = app.colors(), { view, span } = tlLayout(song), X = (t) => (t - app.tlLeft()) / span * w, bd = bdur(song), st = steps(song), secs = sections(song);
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h); g.font = '600 12px Inter, system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    const segs = view ? view.segs.map((x) => ({ id: st[x.k].id, name: x.name, k: x.k, a: x.a - into(secs, st[x.k]), from: x.a, to: x.a + x.len, len: x.len + into(secs, st[x.k]) })) : secs.map((x, i) => ({ id: x.id, name: x.name, k: st.findIndex((q) => q.i === i), i, a: x.start, from: x.start, to: x.end, len: x.end - x.start }));
    const live = T.playing && !held && ok && st[shown.k];
    for (const x of segs) {
      const q = pl[x.id], col = C.sec[app.secKey(x.name)], isNow = live && (view ? x.k === shown.k : x.i === live.i), n = q.at.length;
      if (!n) { g.fillStyle = q.lost ? C.danger : C.muted; const mid = X((x.from + x.to) / 2); if (mid > 0 && mid < w) g.fillText(q.lost ? '?' : '–', mid, h / 2); continue; }
      q.at.forEach((b, j) => {
        const x0 = X(Math.max(x.from, x.a + b * bd)), x1 = X(Math.min(x.to, j + 1 < n ? x.a + q.at[j + 1] * bd : x.to)) - 2; if (x1 < 0 || x0 > w || x1 <= x0) return;
        const on = isNow && j === shown.j;
        g.fillStyle = col; g.globalAlpha = on ? 1 : .38; g.beginPath(); g.roundRect(x0, 0, x1 - x0, h, 5); g.fill(); g.globalAlpha = 1;
        if (x1 - x0 > 14) { g.fillStyle = on ? C.ink : C.on; g.fillText(String(j + 1), (Math.max(0, x0) + Math.min(w, x1)) / 2, h / 2 + .5); }
      });
    }
  }

  /* ---------- the button, Settings and the matching window ---------- */
  function state() {
    if (!ready()) return ['setup', 'Set up', 'Type the ProPresenter port in Settings.'];
    if (!ok) return ['lost', 'Reconnecting…', 'ProPresenter isn’t answering. The music isn’t affected.'];
    if (held) return ['held', 'Held', 'Run the slides by hand in ProPresenter. Tap to follow the track again.'];
    const s = cur(); if (s && s.pp && s.pp.off) return ['off', 'None', 'This song is set to have no lyrics. Tap to change it.'];
    if (s && !detail(s)) return ['nomatch', 'Not matched', 'Tap to choose this song in ProPresenter.'];
    return ['on', 'Following', 'The lyrics follow the track. Tap to run the slides by hand.'];
  }
  function render() {
    const [st, label, tip] = state(); chip.hidden = !cfg.on; chip.dataset.st = st; chip.title = tip; $('#lyState').textContent = label; chip.setAttribute('aria-pressed', st === 'on');
    edit.hidden = !cfg.on;
    $('#ppOn').checked = cfg.on; $('#ppAway').checked = cfg.away; $('#ppHostBox').hidden = !cfg.away; $('#ppLead').value = String(cfg.lead); $('#ppKeep').value = cfg.keep ? '1' : '';
    for (const [id, v] of [['#ppHost', cfg.host], ['#ppPort', cfg.port]]) if (document.activeElement !== $(id)) $(id).value = v;
    $('#ppSum').textContent = !cfg.on ? 'Off' : !ready() ? (cfg.away && !cfg.host.trim() ? 'Type the address and port' : 'Type the port') : ok ? `Connected to ${peer}` : why === 'address' ? 'Check the address and port' : why === 'answer' || why === 'http' || why === 'notfound' ? 'That port isn’t ProPresenter’s' : 'Looking for ProPresenter…';
    if (dlg.open) renderDlg();
  }
  const set = (fn) => (e) => { fn(e.target); save(); connect(); };
  $('#ppOn').onchange = set((t) => { cfg.on = t.checked; held = false; if (!cfg.on) endTap(); });
  $('#ppAway').onchange = set((t) => { cfg.away = t.checked; });
  $('#ppHost').onchange = set((t) => { const m = /^(?:https?:\/\/)?([^:/]+):(\d+)/.exec(t.value.trim()); cfg.host = m ? m[1] : t.value.trim(); if (m) cfg.port = m[2]; });
  $('#ppPort').onchange = set((t) => { cfg.port = t.value.trim(); });
  $('#ppLead').onchange = (e) => { cfg.lead = +e.target.value; save(); };
  $('#ppKeep').onchange = (e) => { cfg.keep = !!e.target.value; save(); lastKey = ''; };
  chip.onclick = () => { const st = state()[0];
    if (st === 'nomatch' || st === 'off') openDlg(); else if (st === 'setup') $('#midiOpen').click(); else { held = !held; want = null; lastKey = ''; render(); } };

  function openDlg() {
    if (!cur()) return; if (locked()) { status('Turn off Sunday mode first to match the lyrics.'); return; }
    dlg.showModal(); renderDlg(); if (ok) refresh();
  }
  function renderDlg() {
    const s = cur(); if (!s) { dlg.close(); return; }
    const d = detail(s), pl = plan(s), pp = s.pp || {}, known = list.some((x) => x.uuid === pp.uuid);
    const many = {}; for (const x of list) many[x.name] = (many[x.name] || 0) + 1;
    $('#lySong').innerHTML = `<option value="">${pp.off || !ok ? '' : 'Choose the song…'}</option>` + (pp.uuid && !known ? `<option value="${esc(pp.uuid)}">${esc(pp.name)}</option>` : '')
      + list.map((x) => `<option value="${esc(x.uuid)}">${esc(x.name)}${many[x.name] > 1 ? ` (${esc(x.library)})` : ''}</option>`).join('') + '<option value="off">This song has no lyrics</option>';
    $('#lySong').value = pp.off ? 'off' : pp.uuid || '';
    $('#lyRows').innerHTML = !pl ? '' : sections(s).map((x) => { const q = pl[x.id], v = q.lost ? '?' : q.g === null ? '*' : q.g < 0 ? '' : String(q.g);
      const opts = [...(q.lost ? [['?', 'Choose…']] : []), ['', 'No words'], ...d.groups.map((g, i) => [String(i), g.name || `Group ${i + 1}`]), ['*', 'Leave the screen alone']];
      const note = q.lost ? 'Not found in ProPresenter. The screen is left alone.' : q.g === null ? 'The screen stays as it is' : q.g < 0 ? (cfg.keep ? 'The last slide stays up' : 'The words are cleared') : q.si.map((i) => d.groups[q.g].slides[i].text.trim().split(/[\r\n]+/)[0] || '(blank)').join(' / ');
      return `<div class="lym${q.lost ? ' bad' : ''}" style="--sc:var(--sec-${app.secKey(x.name)})"><b>${esc(x.name)}</b><select data-id="${esc(x.id)}" aria-label="Slides for ${esc(x.name)}">${opts.map(([a, b]) => `<option value="${a}"${a === v ? ' selected' : ''}>${esc(b)}</option>`).join('')}</select><p>${esc(note)}</p></div>`; }).join('');
    $('#lyNote').textContent = !ok ? 'ProPresenter isn’t connected. Check Settings → ProPresenter.' : pp.uuid && !d ? 'This song wasn’t found in ProPresenter any more. Choose it again.'
      : !pl ? '' : !s.sections.length ? 'This song has no sections yet. Add markers first, then come back.' : 'Slides are spread evenly across each part. If the words come at a different moment, use Tap along once.';
    $('#lyTap').disabled = !pl || !s.ready || !Object.values(pl).some((q) => q.at.length > 1); $('#lyEven').hidden = !(pp.cues && Object.keys(pp.cues).length);
  }
  edit.onclick = openDlg; $('#lyDone').onclick = () => dlg.close();
  $('#lySong').onchange = (e) => { const s = cur(), v = e.target.value; if (!s) return; const x = list.find((q) => q.uuid === v);
    if (v === 'off') s.pp = { off: true }; else if (x) s.pp = { uuid: x.uuid, name: x.name }; else return renderDlg();
    persist(s); lastKey = ''; render(); load(s); };
  $('#lyRows').onchange = (e) => { const s = cur(), d = detail(s), id = e.target.dataset.id, v = e.target.value; if (!d || !id || v === '?') return;
    s.pp.map = { ...s.pp.map, [id]: v === '*' ? null : v === '' ? '' : d.groups[+v].name }; persist(s); lastKey = ''; renderDlg(); };
  $('#lyEven').onclick = () => { const s = cur(); delete s.pp.cues; persist(s); lastKey = ''; renderDlg(); };

  /* ---------- Tap along: play the song and tap when the band gets to each slide ---------- */
  let tapping = false, tapAt = { k: -1, j: 0, x: 0 };
  function spot() { // where the band is now (no looking ahead), restarting the slide count each time a part begins
    const s = cur(), pl = s && plan(s); if (!pl || !T.playing) return null;
    const st = steps(s), now = app.now(), a = now < T.maps[0].t ? null : { k: T.step, x: app.pos() - (st[T.step] ? st[T.step].start : 0) }; if (!a || !st[a.k]) return null;
    const x = st[a.k], q = pl[x.id], skip = into(sections(s), x), bd = bdur(s);
    if (a.k !== tapAt.k || a.x < tapAt.x - .2) tapAt = { k: a.k, j: Math.max(0, slideAt(q.at, skip / bd)) }; tapAt.x = a.x;
    return { s, x, q, beat: (a.x + skip) / bd };
  }
  function tapText() { const c = spot(), d = detail(cur()), t = $('#lyTapT'); let m;
    if (!c) m = 'Press Play, then tap when the band reaches the words of each new slide.';
    else if (c.q.at.length < 2) m = `${c.x.name}: nothing to tap here. Wait for the next part.`;
    else if (tapAt.j + 1 >= c.q.at.length) m = `${c.x.name}: all ${c.q.at.length} slides are set.`;
    else { const line = d.groups[c.q.g].slides[c.q.si[tapAt.j + 1]].text.trim().split(/[\r\n]+/)[0]; m = `${c.x.name}: tap (or press Space) when they sing slide ${tapAt.j + 2}${line ? `, “${line}”` : ''}.`; }
    if (t.textContent !== m) t.textContent = m; }
  function tap() {
    const c = spot(); if (!c || tapAt.j + 1 >= c.q.at.length) return;
    const n = c.q.at.length, j = ++tapAt.j, at = c.q.at.slice(), b = Math.min(c.q.beats - 1, Math.max(at[j - 1] + 1, Math.round(c.beat))); at[j] = b;
    for (let i = j + 1; i < n; i++) if (at[i] <= at[i - 1]) for (let e = i; e < n; e++) at[e] = b + Math.round((e - j) * (c.q.beats - b) / (n - j)); // slides after it make room
    c.s.pp.cues = { ...c.s.pp.cues, [c.x.id]: { g: c.q.name, at } }; persist(c.s); tapText();
  }
  function endTap() { tapping = false; tapBar.hidden = true; }
  $('#lyTap').onclick = () => { dlg.close(); tapping = true; tapAt = { k: -1, j: 0, x: 0 }; tapBar.hidden = false; app.fromStart(); tapText(); };
  $('#lyTapN').onclick = tap; $('#lyTapD').onclick = endTap;

  setTimeout(connect, 600);
  return {
    song() { endTap(); lastKey = ''; want = null; render(); load(cur()); },
    tick, draw,
    idle() { lastKey = ''; want = null; },
    space() { if (!tapping || !T.playing) return false; tap(); return true; },
  };
}
})();
