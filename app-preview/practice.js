/* Practice MP3s: one MP3 per song in the open setlist, without click and guide, for the band to rehearse with.
   Each song is mixed as this setlist plays it: its fader and pan settings, arrangement, key and tempo.
   index.html hands over what this needs from the app in window.__traxPractice. */
(() => {
  'use strict';
  const app = window.__traxPractice;
  if (!app) return;
  const { $, esc, fmtLen, safeName } = app;
  const LEFT_OUT = /click|guide|metronome|(^|[^a-z])cues?([^a-z]|$)/i;
  const JUMP_FADE = 0.012; // the same short crossfade the player uses where one section jumps to another
  const phone = () => matchMedia('(pointer:coarse)').matches;

  document.head.appendChild(Object.assign(document.createElement('style'), { textContent: `
  #pxDlg .vd-list{display:grid;gap:12px;padding-block:14px}
  #pxDlg .chk{margin:0}
  .pxrows{list-style:none;margin:0;padding:0;border:1px solid var(--line);border-radius:12px;overflow:hidden}
  .pxrows li+li{border-top:1px solid var(--line)}
  .pxrow{display:flex;align-items:center;gap:12px;padding:10px 12px;min-height:40px}
  .pxrow input{width:18px;height:18px;accent-color:var(--accent);flex:none;margin:0}
  .pxt{flex:1;min-width:0;display:grid;gap:2px}
  .pxt b{font-family:var(--f-display);font-size:15px;overflow-wrap:anywhere}
  .pxt small{color:var(--muted);font-size:12.5px}
  .pxs{font-size:12.5px;color:var(--muted);text-align:right;max-width:42%}
  .pxs span{display:block}
  .pxs.ok{color:#34d399;font-weight:600}.pxs.go{color:var(--accent);font-weight:600}.pxs.bad{color:var(--danger)}
  :root[data-theme="light"] .pxs.ok{color:#047857}
  .pxbar{height:4px;border-radius:4px;background:var(--panel2);margin-top:4px;overflow:hidden}
  .pxbar i{display:block;height:100%;width:0;background:linear-gradient(90deg,var(--accent),var(--accent-2))}
  .pxdone{display:flex;gap:12px;align-items:center;padding:12px;border:1px solid color-mix(in srgb,#34d399 45%,var(--line));border-radius:12px;background:color-mix(in srgb,#34d399 9%,var(--panel))}
  .pxdone b{display:block;font-size:15px}.pxdone svg{flex:none;color:#34d399}` }));

  const dlg = document.createElement('dialog');
  dlg.className = 'vd'; dlg.id = 'pxDlg'; dlg.setAttribute('aria-labelledby', 'pxT');
  dlg.innerHTML = `<div class="vd-in"><div class="vd-head"><h3 id="pxT">Practice MP3s</h3><p class="note" id="pxSub"></p></div>
    <div class="vd-list" id="pxBody"></div><div class="vd-foot" id="pxFoot"></div></div>`;
  document.body.appendChild(dlg);

  let rows = [], run = null, result = null, setName = '';
  const plural = (n) => `${n} MP3${n === 1 ? '' : 's'}`;
  const isLeftOut = (t) => t.route === 'cue' || LEFT_OUT.test(t.name || '');
  const picked = () => rows.filter((r) => r.on);
  const meta = (r) => `${esc(r.plan.key)} · ${r.plan.bpm} BPM · ${fmtLen(r.plan.length)}`;
  const label = (r, right, extra = '') => `<span class="pxt"><b>${r.html || esc(r.song.title)}</b><small>${meta(r)}</small>${extra}</span>${right}`;

  /* ---------- screens ---------- */
  function open() {
    const { songs, missing, name } = app.setlist();
    setName = name; result = null;
    rows = songs.map(({ song, n }) => {
      const out = song.tracks.filter(isLeftOut), parts = song.tracks.length - out.length;
      return { song, n, out, on: parts > 0, empty: !parts, plan: app.plan(song) };
    });
    $('#pxSub').textContent = 'One MP3 per song, in the key, tempo and arrangement of this setlist.';
    $('#pxBody').innerHTML = (rows.length ? `<ol class="pxrows">${rows.map((r, i) => {
      const right = r.empty ? 'Only click and guide in this song'
        : r.out.length ? `<span>Leaves out</span><span>${esc(r.out.map((t) => t.name).join(', '))}</span>`
          : '<span>No click or guide</span><span>in this song</span>';
      return `<li><label class="pxrow"><input type="checkbox" data-px="${i}" ${r.on ? 'checked' : ''} ${r.empty ? 'disabled' : ''}>${label(r, `<span class="pxs">${right}</span>`)}</label></li>`;
    }).join('')}</ol>` : '<p class="note">There are no songs in this setlist yet.</p>')
      + (rows.length ? '<label class="chk"><input type="checkbox" id="pxMuted" checked> Include stems I’ve muted, so the band hears every part</label>' : '')
      + (missing ? `<p class="note">${missing === 1 ? '1 song isn’t' : `${missing} songs aren’t`} on this device yet, so ${missing === 1 ? 'it is' : 'they are'} skipped.</p>` : '')
      + '<p class="note" id="pxMsg" role="status"></p>';
    $('#pxFoot').innerHTML = '<button class="btn" id="pxCancel">Cancel</button><button class="btn primary" id="pxGo"></button>';
    $('#pxCancel').onclick = close; $('#pxGo').onclick = start;
    $('#pxBody').onchange = (e) => { const i = e.target.dataset.px; if (i !== undefined) { rows[i].on = e.target.checked; count(); } };
    count();
    if (!dlg.open) dlg.showModal();
  }
  function count() { const n = picked().length; $('#pxGo').textContent = `Make ${plural(n)}`; $('#pxGo').disabled = !n; }
  function close() { if (run) return; result = null; rows = []; dlg.close(); }
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); }); // Escape never drops a run that is under way

  function show(r, state, text, part) {
    const li = $(`#pxBody [data-row="${rows.indexOf(r)}"]`);
    if (!li) return;
    const s = li.querySelector('.pxs'), bar = li.querySelector('.pxbar');
    s.className = 'pxs ' + state; s.textContent = text;
    bar.hidden = state !== 'go'; if (part !== undefined) bar.firstChild.style.width = `${Math.round(part * 100)}%`;
  }

  async function start() {
    if (app.playing()) { $('#pxMsg').textContent = 'Stop the song that is playing first, then try again.'; return; }
    const list = picked(), muted = $('#pxMuted').checked, me = run = { stop: false }, files = [];
    $('#pxSub').textContent = 'Keep the app open until it finishes.';
    $('#pxBody').innerHTML = `<ol class="pxrows">${list.map((r) => `<li class="pxrow" data-row="${rows.indexOf(r)}">${label(r, '<span class="pxs">Waiting</span>', '<span class="pxbar" hidden><i></i></span>')}</li>`).join('')}</ol>`;
    $('#pxFoot').innerHTML = `<span class="note" id="pxN" role="status"></span><button class="btn" id="pxStop">Stop</button>`;
    $('#pxStop').onclick = () => { me.stop = true; if (me.worker) me.worker.terminate(); if (me.fail) me.fail(new Error('stopped')); run = null; open(); };
    let awake = null, failed = 0;
    try { awake = await navigator.wakeLock.request('screen'); } catch (e) { /* not available everywhere */ }
    app.freeMemory();
    for (const [i, r] of list.entries()) {
      if (me.stop) break;
      $('#pxN').textContent = `${i} of ${list.length} done`;
      const say = (p) => { if (!me.stop) show(r, 'go', `Mixing ${Math.min(99, Math.round(p * 100))}%`, p); };
      try {
        say(0);
        const mp3 = await makeSong(r, muted, say, me);
        if (me.stop) break;
        files.push({ r, blob: mp3, name: `${String(r.n).padStart(2, '0')} ${safeName(r.song.title)} (${r.plan.key}).mp3` });
        show(r, 'ok', '✓ Done');
      } catch (err) {
        if (me.stop) break;
        console.error('Practice MP3', r.song.title, err);
        failed++; show(r, 'bad', 'Couldn’t be made');
      }
    }
    try { if (awake) await awake.release(); } catch (e) { /* already released */ }
    if (me.stop) return;
    await finish(files, failed); run = null;
  }

  async function finish(files, failed) {
    const folder = `${safeName(setName)} practice`;
    result = { files, folder };
    let title = files.length ? `${plural(files.length)} ${files.length === 1 ? 'is' : 'are'} ready` : 'No MP3s were made', text = '', action = '', act = null;
    if (files.length) {
      const desk = window.cuelineDesktop, asFiles = files.map((f) => new File([f.blob], f.name, { type: 'audio/mpeg' }));
      if (desk && desk.savePracticeMp3s) {
        const out = await saveDesktop(desk, folder, files);
        if (out) { text = `Saved in Downloads, in the folder “${out}”.`; action = 'Show in folder'; act = () => desk.showPracticeMp3s(); }
        else { title = 'The MP3s could not be saved'; text = 'Check that there is space on this computer, then try again.'; action = 'Try again'; act = () => finish(files, failed); }
      } else if (phone() && navigator.canShare && navigator.canShare({ files: asFiles })) {
        text = 'Send them by text, email or WhatsApp, or save them to Files.'; action = 'Share with the band';
        act = async () => {
          try { await navigator.share({ files: asFiles }); }
          catch (e) { if (e.name !== 'AbortError') { await saveZip(folder, files); $('#pxWhere').textContent = `They couldn’t be shared from here, so they were saved in Downloads as “${folder}.zip”.`; } }
        };
      } else {
        await saveZip(folder, files);
        text = `Saved in Downloads as “${folder}.zip”.`; action = 'Save again'; act = () => saveZip(folder, files);
      }
    }
    if (failed) text += ` ${failed === 1 ? '1 song' : `${failed} songs`} couldn’t be made. Open the song to check that it loads, then try again.`;
    const total = files.reduce((a, f) => a + f.r.plan.length, 0);
    $('#pxSub').textContent = `“${setName}”` + (files.length ? ` · ${files.length} song${files.length === 1 ? '' : 's'} · ${fmtLen(total)}` : '');
    $('#pxBody').innerHTML = `<div class="${files.length ? 'pxdone' : ''}" role="status">${files.length ? '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm-1.600 14.600L6 12.200l1.500-1.500 2.900 2.900 6.100-6.100L18 9z"/></svg>' : ''}<span><b>${title}</b><span class="note" id="pxWhere">${esc(text.trim())}</span></span></div>`
      + (files.length ? `<ol class="pxrows">${files.map((f) => `<li class="pxrow">${label({ ...f.r, html: esc(f.name) }, `<span class="pxs">${(f.blob.size / 1e6).toFixed(1)} MB</span>`)}</li>`).join('')}</ol>` : '');
    $('#pxFoot').innerHTML = `<button class="btn" id="pxClose">Close</button>${act ? `<button class="btn primary" id="pxAct">${action}</button>` : ''}`;
    $('#pxClose').onclick = close; if (act) $('#pxAct').onclick = act;
  }

  /* ---------- making one song ---------- */
  async function makeSong(r, muted, say, me) {
    const { plan, song } = r, use = song.tracks.map((t, k) => ({ t, k })).filter(({ t }) => !isLeftOut(t) && (muted || !t.mute));
    if (!use.length) throw new Error('nothing to mix');
    const src = await app.stems(song), sr = src.sampleRate, stretch = plan.semis !== 0 || plan.tempo !== 1, mixPart = stretch ? 0.35 : 0.7;
    const spans = plan.spans.map(([a, b]) => [Math.round(a * sr), Math.round(b * sr)]);
    const len = spans.reduce((a, [x, y]) => a + y - x, 0);
    let L = new Float32Array(len), R = new Float32Array(len);
    for (const [i, { t, k }] of use.entries()) { // one stem in memory at a time
      addStem(await src.get(k), t, spans, L, R, Math.round(JUMP_FADE * sr));
      if (me.stop) throw new Error('stopped');
      say((i + 1) / use.length * mixPart);
      await new Promise((ok) => setTimeout(ok));
    }
    if (stretch) [L, R] = await app.stretch(L, R, sr, plan, (p) => say(mixPart + p * (0.85 - mixPart)));
    if (me.stop) throw new Error('stopped');
    const from = stretch ? 0.85 : mixPart;
    return encode(L, R, sr, (p) => say(from + p * (1 - from)), me);
  }

  // Adds a stem at its fader level and pan (the same pan law as the player), section by section.
  function addStem(buf, t, spans, L, R, fade) {
    const a = buf.getChannelData(0), stereo = buf.numberOfChannels > 1, b = stereo ? buf.getChannelData(1) : a;
    const vol = t.vol * t.vol, pan = Math.max(-1, Math.min(1, t.pan || 0)), H = Math.PI / 2;
    let ll, rl, lr, rr; // left in to left out, right in to left out, left in to right out, right in to right out
    if (!stereo) { const x = (pan + 1) / 2 * H; ll = Math.cos(x); lr = Math.sin(x); rl = rr = 0; }
    else if (pan <= 0) { const x = (pan + 1) * H; ll = 1; rl = Math.cos(x); lr = 0; rr = Math.sin(x); }
    else { const x = pan * H; ll = Math.cos(x); rl = 0; lr = Math.sin(x); rr = 1; }
    let at = 0;
    spans.forEach(([from, to], i) => {
      const last = i === spans.length - 1, tail = last ? 0 : fade;
      const n = Math.min(to - from + tail, a.length - from, L.length - at);
      for (let j = 0; j < n; j++) {
        let g = vol;
        if (i && j < fade) g *= j / fade;
        if (j >= to - from) g *= 1 - (j - (to - from)) / fade;
        const x = a[from + j], y = b[from + j];
        L[at + j] += g * (ll * x + rl * y); R[at + j] += g * (lr * x + rr * y);
      }
      at += to - from;
    });
  }

  function encode(left, right, sampleRate, say, me) {
    return new Promise((ok, no) => {
      const w = me.worker = new Worker('mp3-worker.js');
      const end = (f, v) => { w.terminate(); me.worker = me.fail = null; f(v); };
      me.fail = (e) => end(no, e);
      w.onmessage = ({ data }) => { if (data.mp3) end(ok, data.mp3); else if (data.error) end(no, new Error(data.error)); else say(data.progress); };
      w.onerror = (e) => end(no, new Error(e.message || 'encoder'));
      w.postMessage({ left, right, sampleRate }, [left.buffer, right.buffer]);
    });
  }

  /* ---------- handing the files over ---------- */
  async function saveDesktop(desk, folder, files) {
    try {
      const out = await desk.savePracticeMp3s(folder, await Promise.all(files.map(async (f) => ({ name: f.name, data: new Uint8Array(await f.blob.arrayBuffer()) }))));
      return out && out.ok ? out.folder : null;
    } catch (e) { return null; }
  }
  async function saveZip(folder, files) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(await zip(files)); a.download = `${folder}.zip`;
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 60000);
  }
  const CRC = new Uint32Array(256).map((_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
  async function zip(files) { // stored, not compressed: MP3s don't get smaller
    const parts = [], index = []; let at = 0;
    const now = new Date(), time = now.getHours() << 11 | now.getMinutes() << 5 | now.getSeconds() >> 1;
    const date = (now.getFullYear() - 1980) << 9 | (now.getMonth() + 1) << 5 | now.getDate();
    for (const f of files) {
      const name = new TextEncoder().encode(f.name), data = new Uint8Array(await f.blob.arrayBuffer());
      let c = ~0; for (let i = 0; i < data.length; i++) c = CRC[(c ^ data[i]) & 255] ^ (c >>> 8);
      const common = new DataView(new ArrayBuffer(26));
      [[0, 20], [2, 0x800], [4, 0], [6, time], [8, date]].forEach(([o, v]) => common.setUint16(o, v, true));
      common.setUint32(10, ~c >>> 0, true); common.setUint32(14, data.length, true); common.setUint32(18, data.length, true);
      common.setUint16(22, name.length, true);
      parts.push(new Uint8Array([80, 75, 3, 4]), common.buffer, name, f.blob);
      const rest = new DataView(new ArrayBuffer(14)); rest.setUint32(10, at, true);
      index.push(new Uint8Array([80, 75, 1, 2, 20, 0]), common.buffer, rest.buffer, name);
      at += 30 + name.length + data.length;
    }
    const size = index.reduce((n, p) => n + p.byteLength, 0), end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, size, true); end.setUint32(16, at, true);
    return new Blob([...parts, ...index, end.buffer], { type: 'application/zip' });
  }

  $('#slMp3').onclick = () => { $('#slMenuBox').hidden = true; $('#slMenu').setAttribute('aria-expanded', 'false'); open(); };
})();
