/* Cue Trax team sign-in: logins, church branches, roles and sign-in activity.
   Talks to the church's own Supabase project (free plan) through its public REST API. Only small data goes
   there (names, roles, setlists); stems stay in the SharePoint library.

   Roles: super_admin (gene, every branch), pastor (branch admin), leader (edits setlists and arrangements),
   member (plays the shared setlists; their own changes stay on their device). The database checks every action;
   this file only shows what's allowed. Volunteers need no login: they pick their church, a leader approves them, and
   that device follows the branch's shared setlists. A join link (or its code) does the same without the wait.

   Where the server is set: "team" in library.json of the public downloads repository ({url, key, required}),
   or Settings > Team server on this computer (for testing). With neither, the app works as before.
   While "required" is false, people can press "Not now" and use the app without signing in. */
(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const K = { sess: 'cueline-team-session', me: 'cueline-team-me', cfg: 'cueline-team-cfg', skip: 'cueline-team-skip', backup: 'cueline-team-backup', home: 'cueline-team-home', follow: 'cueline-team-follow', joined: 'cueline-team-joined', ask: 'cueline-team-ask' };
  const load = (k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } };
  const save = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
  const DESK = window.cuelineDesktop || null;
  const VERSION = new URLSearchParams(location.search).get('v') || 'web';
  const DEVICE = (() => {
    const ua = navigator.userAgent || '';
    const os = /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Android/.test(ua) ? 'Android' : /Linux/.test(ua) ? 'Linux' : 'Computer';
    return (location.protocol === 'app:' ? 'Desktop app' : 'Browser') + ' on ' + os;
  })();
  const ROLE = { super_admin: 'Super admin', pastor: 'Pastor', leader: 'Worship leader', member: 'Team member' };
  const EVENT = {
    sign_in: 'Signed in', sign_in_code: 'Signed in with an email code', app_open: 'Opened the app', sign_out: 'Signed out',
    sign_in_failed: 'Wrong password', password_changed: 'Changed password', password_reset: 'Reset password with a code',
    reset_code_made: 'Reset code made', joined: 'Joined', invited: 'Invited', role_changed: 'Role changed', moved: 'Moved branch',
    account_disabled: 'Account turned off', account_enabled: 'Account turned on', removed: 'Removed from team',
    branch_code_reset: 'New join link made', volunteer_approved: 'Volunteer approved', volunteer_declined: 'Volunteer declined', volunteer_removed: 'Volunteer removed',
    login_approved: 'Login approved', login_declined: 'Login declined',
  };

  const T = { cfg: null, sess: load(K.sess), me: load(K.me), online: true, view: 'signin', busy: false, tab: 'account', branch: '', data: {}, follow: load(K.follow), stamp: null,
    ask: load(K.ask), askAt: Date.now(), login: null, waiting: 0 }; // ask: this device's request to join, {key, branch_id, branch, name}. login: a login's request

  /* ---------- Server settings ---------- */
  // The AMC team server (Supabase project "Cue Tracks", free plan). The key is the public one; the database rules
  // protect the data. library.json's "team" entry, when present, takes over (for example to set "required").
  const BUILT_IN = { url: 'https://rivqoorvnbmxdqcdsgbu.supabase.co', key: 'sb_publishable_PEgr4Ikkkk_nPHdaIEGjqQ_YXMDOnFY', required: false };
  const OK_URL = /^(https:\/\/[\w.-]+|http:\/\/(localhost|127\.0\.0\.1))(:\d+)?\/?$/; // http only for a test server on this computer
  function pickCfg() {
    const manual = load(K.cfg);
    const lib = load('cueline-lib');
    const c = manual && manual.url ? manual : lib && lib.team && lib.team.url ? lib.team : BUILT_IN;
    if (!c || !OK_URL.test(c.url) || !c.key) return null;
    return { url: c.url.replace(/\/$/, ''), key: String(c.key), required: !!c.required, manual: c === manual };
  }

  /* ---------- Supabase REST ---------- */
  class ApiError extends Error { constructor(msg, status, code) { super(msg); this.status = status; this.code = code; } }
  async function call(path, { method = 'POST', body, auth = true, retry = true, headers } = {}) {
    if (!T.cfg) throw new ApiError('Team sign-in isn’t set up on this computer.', 0, 'config');
    if (auth && T.sess) await freshen();
    const h = { apikey: T.cfg.key, 'Content-Type': 'application/json', ...(headers || {}) };
    if (auth && T.sess) h.Authorization = 'Bearer ' + T.sess.access_token;
    let r;
    const ac = new AbortController(), timer = setTimeout(() => ac.abort(), 12000);
    try { r = await fetch(T.cfg.url + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), signal: ac.signal }); }
    catch (e) { setOnline(false); throw new ApiError('Can’t reach the team server. Check the internet connection.', 0, 'network'); }
    finally { clearTimeout(timer); }
    setOnline(true);
    const text = await r.text();
    let j = null; try { j = text ? JSON.parse(text) : null; } catch (e) {}
    if (r.status === 401 && auth && T.sess && retry && !path.startsWith('/auth/v1/token')) {
      T.sess.expires_at = 0; return call(path, { method, body, auth, retry: false, headers });
    }
    if (!r.ok) {
      const code = j && (j.error_code || j.code || j.error) || '';
      const msg = j && (j.msg || j.message || j.error_description || j.error) || 'HTTP ' + r.status;
      throw new ApiError(String(msg), r.status, String(code));
    }
    return j;
  }
  const rpc = (fn, args = {}, auth = true) => call('/rest/v1/rpc/' + fn, { body: args, auth });

  function keep(s) {
    if (!s || !s.access_token) return;
    T.sess = { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at || Math.floor(Date.now() / 1000) + (s.expires_in || 3600), email: s.user && s.user.email || T.sess && T.sess.email };
    save(K.sess, T.sess);
  }
  let refreshing = null;
  async function freshen() {
    if (!T.sess || T.sess.expires_at - 90 > Date.now() / 1000) return;
    if (!refreshing) refreshing = (async () => {
      try { keep(await call('/auth/v1/token?grant_type=refresh_token', { body: { refresh_token: T.sess.refresh_token }, auth: false })); }
      catch (e) { if (e.status >= 400 && e.status < 500) forget(); throw e; }
      finally { refreshing = null; }
    })();
    return refreshing;
  }
  function forget() { T.sess = null; T.me = null; T.login = null; T.waiting = 0; save(K.sess, null); save(K.me, null); applyRole(); }

  /* ---------- Messages people understand ---------- */
  function say(e) {
    const c = (e && e.code || '').toLowerCase(), m = String(e && e.message || e || '');
    if (c === 'pgrst202' || c === 'pgrst205' || c === '42p01') return 'This part of the team server isn’t switched on yet. Ask gene to update it.';
    if (c === 'invalid_credentials' || /invalid login credentials/i.test(m)) return 'That email and password don’t match.';
    if (c === 'user_banned' || /banned/i.test(m)) return 'This account is turned off. Ask your pastor.';
    if (c === 'email_not_confirmed') return 'Please confirm your email first (check your inbox), then sign in.';
    if (c === 'user_already_exists' || /already registered/i.test(m)) return 'This email already has a login. Sign in with it, then choose your church.';
    if (c === 'otp_expired' || /token has expired|invalid/i.test(m) && /otp|token/i.test(m)) return 'That code isn’t right or has expired.';
    if (c === 'over_email_send_rate_limit' || /rate limit/i.test(m)) return 'Too many emails were sent. Wait a few minutes and try again.';
    if (c === 'weak_password' || /password should be/i.test(m)) return 'Choose a longer password (at least 8 characters).';
    if (c === 'email_provider_disabled' || /signups not allowed|email.*disabled/i.test(m)) return 'New logins are turned off on the team server. Ask gene.';
    if (/smtp|sending.*email|error sending/i.test(m)) return 'The team server can’t send emails yet. Ask your pastor or gene for a reset code instead.';
    return m.replace(/^ERROR:\s*/, '');
  }

  /* ---------- Who's signed in ---------- */
  async function whoami() {
    const me = await rpc('tracks_whoami');
    T.me = me; save(K.me, me); applyRole(); return me;
  }
  async function afterSignIn(how) {
    save(K.skip, null);
    const me = await whoami();
    rpc('tracks_log', { p_event: how, p_device: DEVICE, p_version: VERSION }).catch(() => {});
    if (!me) { await noTeam(); return; }
    if (me.disabled) { show('disabled'); return; }
    closeGate(); greet();
  }
  function greet() { if (T.me && window.__traxTeam) window.__traxTeam.status(`Signed in as ${T.me.full_name || T.me.email} · ${T.me.branch || 'All branches'}`); }

  // Tells the setlist panel when the person, their role or the branch they follow changes.
  function applyRole() {
    const key = (T.me && T.sess ? T.me.user_id + '|' + T.me.role + '|' + T.me.disabled : '') + '|' + sharedBranch();
    if (key !== T.lastKey) { T.lastKey = key; T.stamp = null; setTimeout(() => window.dispatchEvent(new Event('trax-team')), 0); }
    settingsStatus();
  }
  function setOnline(on) {
    if (T.online === on) return;
    T.online = on; applyRole();
    if (gate.open && !T.busy) { if (!on && (T.view === 'signin' || T.view === 'church')) show('offline'); else render(); }
  }

  /* ---------- UI: styles, sign-in and team dialogs (opened from the account button at the top) ---------- */
  const css = document.createElement('style');
  css.textContent = `
  #tmGate .vd-list,#tmDlg .vd-list{padding:14px 18px;display:grid;gap:10px}
  #tmGate form{display:grid;gap:10px;margin:0}
  #tmGate .tmlinks{display:flex;flex-wrap:wrap;gap:6px 14px}
  .tmerr{color:var(--danger,#f87171);font-size:13px;min-height:0;margin:0}
  .tmerr:empty{display:none}
  .tmok{color:#4ade80;font-size:13px;margin:0}
  .tmok:empty{display:none}
  .tmcode{font-family:var(--f-mono,monospace);font-size:20px;letter-spacing:.08em;padding:8px 12px;border:1px dashed var(--line);border-radius:8px;user-select:all;display:inline-block}
  .tmtabs{display:flex;gap:6px;flex-wrap:wrap}
  .tmtabs button[aria-selected="true"]{background:color-mix(in srgb,var(--accent) 14%,var(--panel2));border-color:color-mix(in srgb,var(--accent) 55%,var(--line));color:var(--fg)}
  .tmtable{width:100%;border-collapse:collapse;font-size:13px}
  .tmtable th{text-align:left;color:var(--muted);font-weight:600;padding:6px 6px;border-bottom:1px solid var(--line);position:sticky;top:0;background:var(--panel)}
  .tmtable td{padding:7px 6px;border-bottom:1px solid var(--line);vertical-align:top}
  .tmtable td small{display:block;color:var(--muted)}
  .tmtable tr.dis td{opacity:.55}
  .tmtable select{max-width:150px}
  /* phones: each table row becomes a card, with the column name in front of the details that need one */
  body.ph :is(#tmBody,.tmfilters,.tmgrid)>*{min-width:0}
  body.ph .tmgrid{grid-template-columns:repeat(2,minmax(0,1fr))}
  body.ph .tmgrid>div{overflow-wrap:anywhere}
  body.ph .tmfilters label{flex:1 1 100%;display:grid;gap:4px}
  body.ph :is(.tmtable,.tmtable tbody){display:block;width:auto}
  body.ph .tmtable tr{display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center;padding:12px 0;border-bottom:1px solid var(--line)}
  body.ph .tmtable tr:has(>th){display:none}
  body.ph .tmtable td{padding:0;border:0;min-width:0;overflow-wrap:anywhere}
  body.ph .tmtable td:is(:first-child,.tmact){flex:1 1 100%}
  body.ph .tmtable td:first-child{font-size:15px}
  body.ph .tmtable td:has(>select){flex:1 1 40%}
  body.ph .tmtable select{max-width:none}
  body.ph .tmtable td[data-l]::before{content:attr(data-l) ' ';color:var(--muted)}
  body.ph .tmtable td[data-l] small{display:inline}
  body.ph .tmact{gap:8px}body.ph .tmact .btn{padding:6px 12px;font-size:14px}
  .tmact{display:flex;gap:4px;flex-wrap:wrap}
  .tmact .btn{padding:3px 8px;font-size:12px}
  .tmwarn{color:#fbbf24}
  .tmgrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:8px}
  .tmgrid label{display:grid;gap:4px;font-size:13px;color:var(--muted)}
  .tmgrid input,.tmgrid select,#tmGate input{width:100%;box-sizing:border-box}
  .tmregion{margin:10px 0 4px;font-size:13px;color:var(--muted);text-transform:uppercase;letter-spacing:.05em}
  .tmrow{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
  .tmfilters{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
  dialog#tmDlg{width:min(980px,calc(100vw - 32px))}
  :is(#tmGate,#tmDlg,#tmSet) :is(input[type=email],input[type=password],input[type=url]){background:var(--panel2);color:var(--fg);border:1px solid var(--line);border-radius:10px;padding:7px 8px;min-width:0;width:100%;box-sizing:border-box;font:inherit}
  `;
  document.head.appendChild(css);

  function el(html) { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; }


  // Sign-in dialog ("gate").
  const gate = el(`<dialog class="vd small" id="tmGate" aria-labelledby="tmGateT"><div class="vd-in">
    <div class="vd-head"><h3 id="tmGateT">Sign in</h3><p class="note" id="tmGateSub" style="margin:0"></p></div>
    <div class="vd-list" id="tmGateBody"></div>
    <div class="vd-foot"><span class="note" id="tmGateFoot"></span><span class="offrow"><button class="btn" id="tmSkip" type="button">Not now</button></span></div>
  </div></dialog>`);
  document.body.appendChild(gate);
  gate.addEventListener('cancel', (e) => { if (mustSignIn()) e.preventDefault(); });
  $('#tmSkip', gate).onclick = () => {
    if (!T.online && mustSignIn()) { closeGate(); return; } // offline: never block Sunday
    save(K.skip, Date.now()); closeGate();
  };
  const mustSignIn = () => !!(T.cfg && T.cfg.required && T.online && !following());
  function openGate(auto) {
    if (!T.cfg) return;
    T.view = T.sess && !T.me ? (T.login ? 'loginwait' : 'asklogin') : auto && auto !== 'signin' ? 'church' : 'signin'; T.extra = {};
    render(); try { gate.showModal(); } catch (e) { gate.setAttribute('open', ''); }
    T.auto = auto;
  }
  function closeGate() { try { gate.close(); } catch (e) { gate.removeAttribute('open'); } }
  function show(view, extra) { T.view = view; T.extra = extra || {}; render(); if (!gate.open) try { gate.showModal(); } catch (e) {} }

  const V = {}; // views of the sign-in dialog
  V.signin = () => ({
    title: 'Sign in to your church team',
    sub: 'For worship leaders and pastors, and anyone who made a login.',
    html: `<form id="tmF"><label class="range" style="margin:0">Email<input type="email" id="tmEmail" autocomplete="username" required></label>
      <label class="range" style="margin:0">Password<input type="password" id="tmPw" autocomplete="current-password" required></label>
      <p class="tmerr" id="tmErr"></p><button class="btn primary" id="tmGo">Sign in</button></form>
      <div class="tmlinks"><button class="linkbtn" data-v="newlogin">Make a login</button><button class="linkbtn" data-v="forgot">Forgot password?</button><button class="linkbtn" data-v="emailcode">Email me a sign-in code</button><button class="linkbtn" data-v="church">Just want the setlists? No sign-in needed</button></div>`,
    submit: async () => {
      const email = $('#tmEmail').value.trim(), password = $('#tmPw').value;
      try { keep(await call('/auth/v1/token?grant_type=password', { body: { email, password }, auth: false })); }
      catch (e) {
        if (e.code === 'invalid_credentials' || /invalid login/i.test(e.message)) rpc('tracks_log_failed', { p_email: email, p_device: DEVICE }, false).catch(() => {});
        throw e;
      }
      await afterSignIn('sign_in');
    },
  });
  // Volunteers: pick your church, type your name, wait for one tap from a leader.
  const churchField = (sel) => `<label class="range" style="margin:0">Your church<select id="tmChurch" required><option value="">${T.data.churches ? 'Choose your church…' : 'Loading…'}</option>${T.data.churches ? grouped(T.data.churches, sel) : ''}</select></label>`;
  async function fillChurches() { // the list arrives after the window opens
    if (T.data.churches || T.churching) return;
    T.churching = true;
    try { T.data.churches = await rpc('tracks_churches', {}, false); const c = $('#tmChurch'); if (c) c.innerHTML = `<option value="">Choose your church…</option>${grouped(T.data.churches, T.extra.church)}`; }
    catch (e) { if ($('#tmChurch') && $('#tmErr')) { $('#tmChurch').innerHTML = '<option value="">Couldn’t load the list</option>'; $('#tmErr').textContent = say(e); } }
    finally { T.churching = false; }
  }
  const churchPick = () => { const c = $('#tmChurch'); if (!c.value) throw new Error('Choose your church.'); return { id: c.value, name: c.selectedOptions[0].textContent }; };
  V.church = () => ({
    title: 'Which church are you with?',
    sub: 'You get your church’s setlists on this device. No email, password or code.',
    html: `<form id="tmF">${churchField(T.extra.church)}
      <label class="range" style="margin:0">Your name<input type="text" id="tmName" autocomplete="name" maxlength="60" required value="${esc(T.ask && T.ask.name || '')}" placeholder="So your leader knows it’s you"></label>
      <p class="tmerr" id="tmErr"></p><button class="btn primary" id="tmGo">Ask to join</button></form>
      <div class="tmlinks"><button class="linkbtn" data-v="signin">I’m a worship leader or pastor</button><button class="linkbtn" data-v="branchcode">I have a branch code</button></div>`,
    submit: async () => {
      const c = churchPick(), name = $('#tmName').value.trim();
      const key = [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, '0')).join('');
      await rpc('tracks_ask_join', { p_branch: c.id, p_name: name, p_key: key, p_device: DEVICE }, false);
      if (T.ask) leaveKey(T.ask.key);
      setAsk({ key, branch_id: c.id, branch: c.name, name }); save(K.skip, Date.now()); show('askwait');
    },
  });
  V.mychurch = () => ({ // the button at the top, for someone who joined without a login
    title: T.follow.branch,
    sub: 'This device gets your church’s setlists. They’re under Shared in the Setlist panel.',
    html: `<button class="btn primary" id="tmSee">See the setlists</button><button class="btn" data-v="church">Change church</button><button class="btn" data-v="signin">Sign in as a worship leader or pastor</button><button class="btn danger" id="tmLeave">Leave ${esc(T.follow.branch)}</button><p class="tmerr" id="tmErr"></p>`,
  });
  V.askwait = () => ({
    title: 'Waiting for your leader',
    sub: `A worship leader or pastor at <b>${esc(T.ask && T.ask.branch)}</b> gets your request in Cue Trax and approves it with one tap. The setlists then show here by themselves.`,
    html: '<p class="note" style="margin:0">You can close this and use Cue Trax in the meantime. If it takes a while, tell your leader you’ve asked.</p><div class="tmlinks"><button class="linkbtn" id="tmAskNo">Cancel my request</button></div>',
  });
  // Worship leaders and pastors: make a login for a church, then the pastor (or gene) approves it.
  const roleField = () => `<label class="range" style="margin:0">What you do<select id="tmRole">${[['leader', 'Worship leader'], ['pastor', 'Pastor'], ['member', 'Team member']].map(([v, l]) => `<option value="${v}" ${v === T.extra.role ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`;
  V.newlogin = () => ({
    title: 'Make a login',
    sub: 'For worship leaders and pastors. Your pastor approves it with one tap; gene approves pastors.',
    html: `<form id="tmF">${churchField(T.extra.church)}${roleField()}
      <label class="range" style="margin:0">Your name<input type="text" id="tmName" autocomplete="name" maxlength="60" required></label>
      <label class="range" style="margin:0">Email<input type="email" id="tmEmail" autocomplete="username" required value="${esc(T.extra.email || '')}"></label>
      <label class="range" style="margin:0">Choose a password<input type="password" id="tmPw" autocomplete="new-password" minlength="8" required placeholder="At least 8 characters"></label>
      <p class="tmerr" id="tmErr"></p><button class="btn primary" id="tmGo">Make my login</button></form>
      <div class="tmlinks"><button class="linkbtn" data-v="signin">I already have a login</button><button class="linkbtn" data-v="join">I have an invite code</button></div>`,
    submit: async () => {
      const c = churchPick(), role = $('#tmRole').value, name = $('#tmName').value.trim(), email = $('#tmEmail').value.trim(), password = $('#tmPw').value;
      const r = await call('/auth/v1/signup', { body: { email, password, data: { full_name: name } }, auth: false });
      if (!r || !r.access_token) { show('signin'); $('#tmEmail').value = email; $('#tmErr').textContent = 'Check your email and confirm it, then sign in here to finish.'; return; }
      keep(r); await askLogin(c.id, name, role);
    },
  });
  V.asklogin = () => ({
    title: 'Which church are you with?',
    sub: `${T.extra.declined ? 'Your last request wasn’t approved. Check with your pastor before you ask again. ' : ''}You’re signed in as ${esc(T.sess && T.sess.email || '')}, but not on a church team yet.`,
    html: `<form id="tmF">${churchField(T.extra.church)}${roleField()}
      <label class="range" style="margin:0">Your name<input type="text" id="tmName" autocomplete="name" maxlength="60" required value="${esc(T.extra.name || '')}"></label>
      <p class="tmerr" id="tmErr"></p><button class="btn primary" id="tmGo">Ask to join</button></form>
      <div class="tmlinks"><button class="linkbtn" data-v="joincode">I have an invite code</button><button class="linkbtn" id="tmOut">Sign out</button></div>`,
    submit: async () => { const c = churchPick(); await askLogin(c.id, $('#tmName').value.trim(), $('#tmRole').value); },
  });
  V.loginwait = () => ({
    title: 'Your login is waiting for approval',
    sub: `${T.login.role === 'pastor' ? 'gene approves pastors.' : `The pastor at <b>${esc(T.login.branch)}</b> approves it, or gene if there isn’t one yet.`} You asked to join <b>${esc(T.login.branch)}</b> as <b>${esc(ROLE[T.login.role])}</b>.`,
    html: '<p class="note" style="margin:0">You can close this and use Cue Trax in the meantime. This device picks it up by itself once you’re approved.</p><div class="tmlinks"><button class="linkbtn" data-v="asklogin">Change my request</button><button class="linkbtn" id="tmOut">Sign out</button></div>',
  });
  async function askLogin(branch, name, role) {
    await rpc('tracks_ask_login', { p_branch: branch, p_name: name, p_role: role }); save(K.skip, Date.now()); await noTeam();
  }
  // Signed in, but on no team yet: waiting for approval, or still to ask. quiet: at start-up, don't bring the window up again for someone who's waiting.
  async function noTeam(quiet) {
    let q = null; try { q = await rpc('tracks_my_login_request'); } catch (e) { if (e.code === 'network') return; show('joincode'); return; } // a team server without join requests: invite codes only
    T.login = q && q.status === 'waiting' ? q : null; T.askAt = Date.now(); settingsStatus();
    if (T.login) { if (!quiet) show('loginwait'); }
    else show('asklogin', q ? { church: q.branch_id, role: q.role, name: q.name, declined: true } : {});
  }
  V.branchcode = () => ({
    title: 'Enter your branch code',
    sub: 'You get your church’s shared setlists on this device. No email, password or account.',
    html: `<form id="tmF"><label class="range" style="margin:0">Branch code<input type="text" id="tmCode" required autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="e.g. OKLA-7KQ2M9XD"></label>
      <p class="tmerr" id="tmErr"></p><button class="btn primary" id="tmGo">Get the setlists</button></form>
      <div class="tmlinks"><button class="linkbtn" data-v="church">No code? Pick your church</button></div>`,
    submit: async () => { await followCode($('#tmCode').value); closeGate(); },
  });
  // From a join link (#join=CODE).
  V.joined = () => {
    const phone = window.__traxInstall && window.__traxInstall.phone, ios = phone && window.__traxInstall.ios;
    return {
      title: `You’re in: ${T.follow.branch}`,
      sub: 'Your church’s setlists are in the Setlist panel, under Shared. They stay up to date by themselves.',
      html: `${ios ? `<p class="note" style="margin:0"><b>Add Cue Trax to your Home Screen before you add songs.</b> The new icon remembers your church. If it ever asks which church you’re with, pick it from the list and a leader approves you.</p>` : ''}
        ${phone ? '<button class="btn primary" id="tmHomeScr">Add to Home Screen</button>' : ''}<button class="btn ${phone ? '' : 'primary'}" id="tmSee">See the setlists</button>`,
    };
  };
  V.switchto = () => ({
    title: `Switch to ${T.extra.branch}?`,
    sub: `This device gets the ${esc(T.follow.branch)} setlists now. If you switch, they’re replaced. Any you changed are kept in My setlists.`,
    html: `<button class="btn primary" id="tmSwitch">Switch to ${esc(T.extra.branch)}</button>`,
  });
  V.joinfail = () => ({
    title: 'Can’t reach the team server',
    sub: 'Check the internet connection, then try the link again.',
    html: '<button class="btn primary" id="tmJoinAgain">Try again</button>',
  });
  V.emailcode = () => {
    const sent = T.extra.sent;
    return {
      title: 'Sign in with an email code',
      sub: sent ? `We emailed a code to ${esc(T.extra.email)}. It works once, for one hour.` : 'We’ll email you a one-time code. No password needed.',
      html: `<form id="tmF"><label class="range" style="margin:0">Email<input type="email" id="tmEmail" autocomplete="username" required value="${esc(T.extra.email || '')}" ${sent ? 'readonly' : ''}></label>
        ${sent ? `<label class="range" style="margin:0">Code from the email<input type="text" id="tmCode" inputmode="numeric" autocomplete="one-time-code" required></label>` : ''}
        <p class="tmerr" id="tmErr"></p><button class="btn primary" id="tmGo">${sent ? 'Sign in' : 'Email me a code'}</button></form>
        <div class="tmlinks"><button class="linkbtn" data-v="signin">Back to sign in</button>${sent ? '<button class="linkbtn" data-v="emailcode">Use a different email</button>' : ''}</div>`,
      submit: async () => {
        const email = $('#tmEmail').value.trim();
        if (!sent) { await call('/auth/v1/otp', { body: { email, create_user: false }, auth: false }); show('emailcode', { sent: true, email }); return; }
        keep(await call('/auth/v1/verify', { body: { type: 'email', email, token: $('#tmCode').value.trim() }, auth: false }));
        await afterSignIn('sign_in_code');
      },
    };
  };
  V.forgot = () => ({
    title: 'Forgot your password?',
    sub: 'Ask your pastor (or gene) for a reset code, then set a new password here.',
    html: `<form id="tmF"><label class="range" style="margin:0">Email<input type="email" id="tmEmail" autocomplete="username" required value="${esc(T.extra.email || '')}"></label>
      <label class="range" style="margin:0">Reset code<input type="text" id="tmCode" autocomplete="one-time-code" required placeholder="RESET-…" value="${esc(T.extra.code || '')}"></label>
      <label class="range" style="margin:0">New password<input type="password" id="tmPw" autocomplete="new-password" minlength="8" required></label>
      <p class="tmerr" id="tmErr"></p><button class="btn primary" id="tmGo">Set new password and sign in</button></form>
      <div class="tmlinks"><button class="linkbtn" data-v="signin">Back to sign in</button><button class="linkbtn" data-v="emailreset">Email me a reset code instead</button></div>`,
    submit: async () => {
      const email = $('#tmEmail').value.trim(), code = $('#tmCode').value.trim(), password = $('#tmPw').value;
      const r = await rpc('tracks_reset_with_code', { p_email: email, p_code: code, p_password: password }, false);
      const why = { wrong_code: 'That code isn’t right.', no_code: 'There’s no reset code waiting for this email, or it has expired. Ask for a new one.', too_many: 'Too many tries. Ask for a new code.', short_password: 'Use at least 8 characters for the password.' };
      if (r !== 'ok') throw new Error(why[r] || 'Couldn’t reset the password.');
      keep(await call('/auth/v1/token?grant_type=password', { body: { email, password }, auth: false }));
      await afterSignIn('sign_in');
    },
  });
  V.emailreset = () => {
    const sent = T.extra.sent;
    return {
      title: 'Reset by email',
      sub: sent ? `If ${esc(T.extra.email)} has a login, a code is on its way.` : 'We’ll email you a code to set a new password.',
      html: `<form id="tmF"><label class="range" style="margin:0">Email<input type="email" id="tmEmail" required value="${esc(T.extra.email || '')}" ${sent ? 'readonly' : ''}></label>
        ${sent ? `<label class="range" style="margin:0">Code from the email<input type="text" id="tmCode" inputmode="numeric" autocomplete="one-time-code" required></label>
        <label class="range" style="margin:0">New password<input type="password" id="tmPw" autocomplete="new-password" minlength="8" required></label>` : ''}
        <p class="tmerr" id="tmErr"></p><button class="btn primary" id="tmGo">${sent ? 'Set new password and sign in' : 'Email me a code'}</button></form>
        <div class="tmlinks"><button class="linkbtn" data-v="forgot">I have a code from my pastor</button><button class="linkbtn" data-v="signin">Back to sign in</button></div>`,
      submit: async () => {
        const email = $('#tmEmail').value.trim();
        if (!sent) { await call('/auth/v1/recover', { body: { email }, auth: false }); show('emailreset', { sent: true, email }); return; }
        keep(await call('/auth/v1/verify', { body: { type: 'recovery', email, token: $('#tmCode').value.trim() }, auth: false }));
        await call('/auth/v1/user', { method: 'PUT', body: { password: $('#tmPw').value } });
        rpc('tracks_log', { p_event: 'password_changed', p_device: DEVICE, p_version: VERSION }).catch(() => {});
        await afterSignIn('sign_in');
      },
    };
  };
  V.join = () => {
    const ok = T.extra.info;
    return {
      title: 'Join with an invite code',
      sub: ok ? `Joining <b>${esc(ok.branch)}</b> as <b>${esc(ROLE[ok.role] || ok.role)}</b>. Now make your login.` : 'Your pastor sends you an invite code. Enter it with the email it was sent for.',
      html: `<form id="tmF"><label class="range" style="margin:0">Email<input type="email" id="tmEmail" autocomplete="username" required value="${esc(T.extra.email || '')}" ${ok ? 'readonly' : ''}></label>
        <label class="range" style="margin:0">Invite code<input type="text" id="tmCode" required placeholder="e.g. OKLA-7KQ2M9XD" value="${esc(T.extra.code || '')}" ${ok ? 'readonly' : ''}></label>
        ${ok ? `<label class="range" style="margin:0">Your name<input type="text" id="tmName" autocomplete="name" required value="${esc(ok.full_name || '')}"></label>
        <label class="range" style="margin:0">Choose a password<input type="password" id="tmPw" autocomplete="new-password" minlength="8" required placeholder="At least 8 characters"></label>` : ''}
        <p class="tmerr" id="tmErr"></p><button class="btn primary" id="tmGo">${ok ? 'Create my login' : 'Check the code'}</button></form>
        <div class="tmlinks"><button class="linkbtn" data-v="signin">I already have a login</button></div>`,
      submit: async () => {
        const email = $('#tmEmail').value.trim(), code = $('#tmCode').value.trim();
        if (!ok) {
          const info = await rpc('tracks_invite_info', { p_email: email, p_code: code }, false);
          if (!info) throw new Error('That code isn’t right for this email, or it was already used. Check both with your pastor.');
          show('join', { info, email, code }); return;
        }
        const name = $('#tmName').value.trim(), password = $('#tmPw').value;
        const r = await call('/auth/v1/signup', { body: { email, password, data: { full_name: name } }, auth: false });
        if (!r || !r.access_token) {
          T.pendingCode = { code, name };
          show('signin'); $('#tmEmail').value = email;
          $('#tmErr').textContent = 'Check your email and confirm it, then sign in here to finish joining.'; return;
        }
        keep(r);
        await rpc('tracks_redeem_invite', { p_code: code, p_name: name });
        await afterSignIn('sign_in');
      },
    };
  };
  V.joincode = () => ({
    title: 'Enter your invite code',
    sub: `You’re signed in as ${esc(T.sess && T.sess.email || '')}, but not on a church team yet.`,
    html: `<form id="tmF"><label class="range" style="margin:0">Invite code<input type="text" id="tmCode" required value="${esc(T.pendingCode && T.pendingCode.code || '')}"></label>
      <p class="tmerr" id="tmErr"></p><button class="btn primary" id="tmGo">Join</button></form>
      <div class="tmlinks"><button class="linkbtn" data-v="asklogin">No code? Pick your church</button><button class="linkbtn" id="tmOut">Sign out</button></div>`,
    submit: async () => {
      await rpc('tracks_redeem_invite', { p_code: $('#tmCode').value.trim(), p_name: T.pendingCode && T.pendingCode.name || null });
      T.pendingCode = null; await afterSignIn('sign_in');
    },
  });
  V.disabled = () => ({
    title: 'Account turned off',
    sub: 'Your pastor or gene has turned this account off. Ask them to turn it back on.',
    html: `<div class="tmlinks"><button class="btn" id="tmOut">Sign out</button></div>`,
  });
  V.offline = () => ({
    title: 'Can’t reach the team server',
    sub: 'Check the internet connection. You can keep using Cue Trax offline; your songs and setlists on this computer all work.',
    html: `<div class="tmlinks"><button class="btn primary" id="tmRetry">Try again</button></div>`,
  });

  function render() {
    const v = (V[T.view] || V.signin)();
    $('#tmGateT').textContent = v.title;
    $('#tmGateSub').innerHTML = v.sub || '';
    const body = $('#tmGateBody'); body.innerHTML = v.html;
    const skip = $('#tmSkip');
    skip.hidden = T.view === 'disabled' ? false : (mustSignIn() && T.online);
    skip.textContent = /^(joined|askwait|loginwait|mychurch)$/.test(T.view) ? 'Close' : !T.online ? 'Use offline' : T.view === 'disabled' ? 'Close' : 'Not now';
    $('#tmGateFoot').textContent = T.cfg && !T.cfg.required && T.view === 'signin' ? 'Signing in is optional for now.' : '';
    body.querySelectorAll('[data-v]').forEach((b) => b.onclick = () => {
      const email = ($('#tmEmail') && $('#tmEmail').value.trim()) || (T.extra && T.extra.email) || '';
      show(b.dataset.v, { email });
    });
    const out = $('#tmOut', body); if (out) out.onclick = () => signOut().then(() => show('signin'));
    const retry = $('#tmRetry', body); if (retry) retry.onclick = async () => { retry.disabled = true; const up = await rpc('tracks_ping', {}, false).then(() => true, () => false); retry.disabled = false; if (up) { if (T.sess) start(true); else show('signin'); } };
    const on = (id, fn) => { const b = $(id, body); if (b) b.onclick = fn; };
    if ($('#tmChurch', body)) fillChurches();
    on('#tmLeave', () => {
      const b = $('#tmLeave'), err = $('#tmErr');
      if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = 'Tap again to leave'; err.textContent = 'The shared setlists come off this device. Any you changed are kept in My setlists.'; setTimeout(() => { delete b.dataset.armed; if (b.isConnected) { b.textContent = `Leave ${T.follow ? T.follow.branch : ''}`; err.textContent = ''; } }, 4000); return; }
      if (window.__traxTeam && !window.__traxTeam.leave()) { err.textContent = 'Stop the music first.'; return; }
      if (T.follow.key) leaveKey(T.follow.key); setFollow(null); closeGate();
    });
    on('#tmAskNo', () => { leaveKey(T.ask && T.ask.key); setAsk(null); closeGate(); });
    on('#tmSee', () => { closeGate(); if (window.__traxTeam) window.__traxTeam.showShared(); });
    on('#tmHomeScr', () => { closeGate(); window.__traxInstall.open(); });
    on('#tmSwitch', () => joined(T.extra.code, T.extra));
    on('#tmJoinAgain', () => { closeGate(); start(false); });
    const f = $('#tmF', body);
    if (f) {
      f.onsubmit = async (e) => {
        e.preventDefault(); if (T.busy) return;
        const go = $('#tmGo'), err = $('#tmErr'); T.busy = true; go.disabled = true; err.textContent = '';
        try { await v.submit(); } catch (x) { if ($('#tmErr')) $('#tmErr').textContent = say(x); }
        finally { T.busy = false; if ($('#tmGo')) $('#tmGo').disabled = false; }
      };
      const first = !$('#tmChurch', f) && f.querySelector('input:not([readonly])'); // the church comes first, and a menu can't be opened for them if (first) setTimeout(() => first.focus(), 30);
    }
  }

  async function signOut() {
    if (T.sess) {
      await rpc('tracks_log', { p_event: 'sign_out', p_device: DEVICE, p_version: VERSION }).catch(() => {});
      await call('/auth/v1/logout', {}).catch(() => {});
    }
    forget();
  }

  /* ---------- Team dialog: account, people, activity, branches, backup ---------- */
  const dlg = el(`<dialog class="vd" id="tmDlg" aria-labelledby="tmDlgT"><div class="vd-in">
    <div class="vd-head"><h3 id="tmDlgT">Team</h3><div class="tmtabs" id="tmTabs" role="tablist"></div></div>
    <div class="vd-list" id="tmBody"></div>
    <div class="vd-foot"><span class="note" id="tmFoot"></span><button class="btn" id="tmClose">Close</button></div>
  </div></dialog>`);
  document.body.appendChild(dlg);
  $('#tmClose', dlg).onclick = () => { try { dlg.close(); } catch (e) { dlg.removeAttribute('open'); } };

  const isSuper = () => T.me && T.me.role === 'super_admin';
  const canShare = () => T.me && T.me.role !== 'member';
  const isAdmin = () => T.me && (T.me.role === 'super_admin' || T.me.role === 'pastor');
  function tabs() {
    const t = [['account', 'My account']];
    if (canShare()) t.push(['join', T.waiting ? `Requests (${T.waiting})` : 'Requests']);
    if (isAdmin()) t.push(['people', isSuper() ? 'People' : 'My team'], ['activity', 'Sign-in activity']);
    if (isSuper()) t.push(['branches', 'Branches'], ['backup', 'Backup']);
    return t;
  }
  function openTeam(tab) {
    if (tab) T.tab = tab;
    if (!tabs().some((x) => x[0] === T.tab)) T.tab = 'account';
    $('#tmDlgT').textContent = isSuper() ? 'Team · all branches' : `Team · ${T.me.branch || ''}`;
    renderTabs(); showTab();
    try { dlg.showModal(); } catch (e) { dlg.setAttribute('open', ''); }
    whoami().then(() => { applyRole(); }).catch(() => {});
  }
  function renderTabs() {
    $('#tmTabs').innerHTML = tabs().map(([k, l]) => `<button class="chip" role="tab" data-t="${k}" aria-selected="${k === T.tab}">${l}</button>`).join('');
    $('#tmTabs').querySelectorAll('button').forEach((b) => b.onclick = () => { T.tab = b.dataset.t; renderTabs(); showTab(); });
  }
  const when = (iso) => {
    if (!iso) return 'never';
    const d = new Date(iso), s = (Date.now() - d) / 1000;
    if (s < 90) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    if (s < 86400 * 7) return Math.round(s / 86400) + ' days ago';
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  };
  const stamp = (iso) => new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  function foot(msg, ok) { const f = $('#tmFoot'); f.textContent = msg || ''; f.className = ok ? 'tmok' : 'note'; }
  async function guarded(fn, okMsg) {
    try { foot('Working…'); await fn(); if (okMsg) foot(okMsg, true); else if ($('#tmFoot').textContent === 'Working…') foot(''); }
    catch (e) { foot(say(e)); }
  }
  function body(html) { const b = $('#tmBody'); b.innerHTML = html; return b; }

  async function showTab() {
    foot('');
    const t = T.tab;
    if (t === 'account') return tabAccount();
    body('<p class="note">Loading…</p>');
    try {
      if (t === 'join') return await tabJoin();
      if (t === 'people') return await tabPeople();
      if (t === 'activity') return await tabActivity();
      if (t === 'branches') return await tabBranches();
      if (t === 'backup') return tabBackup();
    } catch (e) { body(`<p class="tmerr">${esc(say(e))}</p>`); }
  }

  function tabAccount() {
    const m = T.me;
    const b = body(`<div class="tmgrid">
        <div><small class="note">Name</small><div><b>${esc(m.full_name || '–')}</b></div></div>
        <div><small class="note">Email</small><div>${esc(m.email)}</div></div>
        <div><small class="note">Role</small><div>${esc(ROLE[m.role])}</div></div>
        <div><small class="note">Branch</small><div>${esc(m.branch || 'All branches')}</div></div>
      </div>
      <p class="note">${m.role === 'member' ? 'You get your branch’s shared setlists. Changes you make to them stay on this device. Your own setlists are backed up to this account and show on your other devices.' : m.role === 'leader' ? 'Worship leaders share setlists with the branch and edit them.' : m.role === 'pastor' ? 'As pastor you approve worship leaders and team members, and can reset their passwords.' : 'As super admin you see every branch, everyone’s sign-in activity, and can reset or turn off any account.'}</p>
      ${m.role === 'super_admin' ? `<h4 class="sub">Your church’s setlists</h4>
      <p class="note" style="margin:0">Team setlists in the Setlist panel come from this branch only. Other branches’ setlists never show there.</p>
      <div class="tmrow"><select id="tmHome" style="flex:1;min-width:180px"><option value="">Loading…</option></select></div>` : ''}
      ${m.role !== 'member' ? `<h4 class="sub">Getting your team in</h4>
      <p class="note" style="margin:0">People open Cue Trax, pick your church and type their name. You approve them under <b>Requests</b>. They need no login and can’t change what you shared.</p>
      <p class="note" style="margin:0">In a hurry? Anyone who opens the <b>join link</b> is in straight away, so only send it to your own team.</p>
      <div class="tmrow" id="tmCodeRow"><span class="note">Loading…</span></div>` : ''}
      <h4 class="sub">Your name</h4>
      <div class="tmrow"><input type="text" id="tmMyName" value="${esc(m.full_name || '')}" style="flex:1;min-width:180px"><button class="btn" id="tmSaveName">Save</button></div>
      <h4 class="sub">Change password</h4>
      <div class="tmrow"><input type="password" id="tmNewPw" autocomplete="new-password" placeholder="New password (8+ characters)" style="flex:1;min-width:180px"><button class="btn" id="tmSavePw">Change password</button></div>
      <h4 class="sub">This computer</h4>
      <div class="tmrow"><button class="btn danger" id="tmSignOut">Sign out</button></div>`);
    $('#tmSaveName', b).onclick = () => guarded(async () => {
      await call('/auth/v1/user', { method: 'PUT', body: { data: { full_name: $('#tmMyName').value.trim() } } });
      await rpc('tracks_set_my_name', { p_name: $('#tmMyName').value.trim() }); await whoami();
    }, 'Name saved.');
    $('#tmSavePw', b).onclick = () => guarded(async () => {
      const pw = $('#tmNewPw').value; if (pw.length < 8) throw new Error('Use at least 8 characters.');
      await call('/auth/v1/user', { method: 'PUT', body: { password: pw } });
      await rpc('tracks_log', { p_event: 'password_changed', p_device: DEVICE, p_version: VERSION });
      $('#tmNewPw').value = '';
    }, 'Password changed.');
    const home = $('#tmHome', b);
    if (home) {
      branchOptions(setlistBranch()).then((h) => { home.innerHTML = '<option value="">Choose your branch…</option>' + h; home.value = setlistBranch() || ''; }).catch((e) => foot(say(e)));
      home.onchange = () => { save(K.home, home.value || null); save(K.home + '-name', home.value ? home.selectedOptions[0].textContent : null); applyRole(); drawCode(); foot(home.value ? 'Team setlists now come from ' + home.selectedOptions[0].textContent + '.' : '', true); };
    }
    drawCode();
    $('#tmSignOut', b).onclick = async () => { await signOut(); $('#tmClose').click(); if (T.cfg && T.cfg.required) openGate(false); };
  }

  const JOIN = 'https://eugeno191-cloud.github.io/cueline-downloads/app/#join=';
  // My account: messages for the team: how to join, or the join link (the branch's code), which pastors and gene can replace.
  async function drawCode() {
    const row = $('#tmCodeRow'); if (!row) return;
    const branch = setlistBranch(), name = setlistsApi.branchName();
    if (!branch) { row.innerHTML = '<span class="note">Choose your branch above first.</span>'; return; }
    const paint = (code) => {
      const link = JOIN + encodeURIComponent(code);
      row.innerHTML = `<button class="btn primary" id="tmBrAsk">Copy how to join</button><button class="btn" id="tmBrLink">Copy join link</button>${isAdmin() ? '<button class="btn" id="tmBrNew">New join link</button>' : ''}`;
      const copy = async (text) => { try { await navigator.clipboard.writeText(text); foot('Message copied. Paste it into your team’s chat.', true); } catch (e) { foot('Couldn’t copy. The link is ' + link); } };
      $('#tmBrAsk', row).onclick = () => copy(`Get the ${name} setlists on Cue Trax:\n1. Open ${JOIN.split('#')[0]}\n2. Choose ${name}, type your name and tap Ask to join.\nI’ll approve you, and the setlists show up. No sign-in needed.`);
      $('#tmBrLink', row).onclick = () => copy(`Get the ${name} setlists on Cue Trax. Tap this link, no sign-in needed:\n${link}`);
      const nw = $('#tmBrNew', row); if (nw) nw.onclick = () => {
        if (!confirmInline(nw, 'Make a new join link? The old one stops working, and people who joined with it stop getting updates. People you approved stay joined.')) return;
        guarded(async () => { paint(await rpc('tracks_reset_branch_code', { p_branch: branch })); }, 'New join link made.');
      };
    };
    try { const code = await rpc('tracks_branch_code', { p_branch: branch }); if (row.isConnected && branch === setlistBranch()) paint(code); }
    catch (e) { row.innerHTML = `<span class="note">${esc(say(e))}</span>`; }
  }

  async function branchOptions(sel, withAll) {
    if (!T.data.branches) T.data.branches = await rpc('tracks_branch_list');
    return branchOptionsNow(sel, withAll);
  }
  function branchOptionsNow(sel, withAll) { return (withAll ? '<option value="">All branches</option>' : '') + grouped(T.data.branches, sel); }
  function grouped(list, sel) { // branches as menu options, by region
    let h = '', reg = null;
    for (const b of list) {
      if (b.region !== reg) { if (reg !== null) h += '</optgroup>'; reg = b.region; h += `<optgroup label="${esc(reg || 'Other')}">`; }
      h += `<option value="${b.id}" ${b.id === sel ? 'selected' : ''}>${esc(b.name)}</option>`;
    }
    return h + (reg !== null ? '</optgroup>' : '');
  }

  // Who's waiting to join, and the volunteers' devices that are in.
  async function tabJoin() {
    const sup = isSuper(), l = await rpc('tracks_join_list', { p_branch: sup ? T.branch || null : null });
    const wait = l.devices.filter((d) => d.status === 'waiting'), inn = l.devices.filter((d) => d.status === 'approved').sort((a, b) => a.name.localeCompare(b.name));
    const brOpts = sup ? await branchOptions(T.branch, true) : '';
    if (T.tab !== 'join') return;
    const where = (x) => (sup ? `<small>${esc(x.branch)}</small>` : '');
    const btns = '<td class="tmact"><button class="btn primary" data-yes>Approve</button><button class="btn" data-no>Decline</button></td>';
    const b = body(`${sup ? `<div class="tmfilters"><label class="note">Branch <select id="tmBr">${brOpts}</select></label></div>` : ''}
      <h4 class="sub">Waiting for you</h4>
      ${wait.length + l.logins.length ? `<p class="note" style="margin:0">Only approve people you know.</p><table class="tmtable">
        ${l.logins.map((x) => `<tr data-login="${x.id}" data-role="${esc(x.role)}"><td><b>${esc(x.name)}</b><small>${esc(x.email)}</small>${where(x)}</td><td>Wants a login as <b>${esc(ROLE[x.role])}</b></td><td><small>asked ${esc(when(x.at))}</small></td>${btns}</tr>`).join('')}
        ${wait.map((x) => `<tr data-dev="${x.id}"><td><b>${esc(x.name)}</b>${where(x)}</td><td>Volunteer, setlists only<small>${esc(x.device || '')}</small></td><td><small>asked ${esc(when(x.at))}</small></td>${btns}</tr>`).join('')}</table>` : '<p class="note" style="margin:0">Nobody is waiting.</p>'}
      <h4 class="sub">Volunteers who are in</h4>
      ${inn.length ? `<table class="tmtable">${inn.map((x) => `<tr data-dev="${x.id}"><td><b>${esc(x.name)}</b>${where(x)}</td><td><small>${esc(x.device || '')}</small></td><td><small>${x.last_seen ? 'last here ' + esc(when(x.last_seen)) : 'not opened yet'}</small></td><td class="tmact"><button class="btn danger" data-out>Remove</button></td></tr>`).join('')}</table>
      <p class="note">Each phone or computer is listed on its own. People who joined with a link or code aren’t listed.</p>` : '<p class="note" style="margin:0">None yet. People who joined with a link or code aren’t listed here.</p>'}`);
    const act = (row, btn, fn, msg) => guarded(async () => {
      row.querySelectorAll('button').forEach((x) => { x.disabled = true; });
      try { await fn(); } finally { await joinCount(); await tabJoin(); }
    }, msg);
    if (sup) $('#tmBr', b).onchange = (e) => { T.branch = e.target.value; tabJoin().catch((x) => foot(say(x))); };
    b.querySelectorAll('tr[data-login],tr[data-dev]').forEach((row) => {
      const name = row.querySelector('b').textContent, dev = row.dataset.dev, log = row.dataset.login;
      const set = (ok) => () => (dev ? rpc('tracks_join_device', { p_id: dev, p_status: ok ? 'approved' : 'declined' }) : rpc('tracks_join_login', { p_user: log, p_role: row.dataset.role, p_ok: ok }));
      const y = row.querySelector('[data-yes]'), n = row.querySelector('[data-no]'), o = row.querySelector('[data-out]');
      if (y) y.onclick = () => act(row, y, set(true), `${name} is in.`);
      if (n) n.onclick = () => act(row, n, set(false), `${name} was declined.`);
      if (o) o.onclick = () => { if (confirmInline(o, `Remove ${name}? That device stops getting updates.`)) act(row, o, () => rpc('tracks_join_device', { p_id: dev, p_status: 'removed' }), `${name} was removed.`); };
    });
  }

  async function tabPeople() {
    const sup = isSuper(), br = sup ? T.branch || null : null;
    const [people, invites] = await Promise.all([rpc('tracks_people', { p_branch: br }), rpc('tracks_pending_invites', { p_branch: br })]);
    if (sup) await branchOptions(null, false);
    const roleOpts = (cur) => (sup ? ['pastor', 'leader', 'member'] : ['leader', 'member']).map((r) => `<option value="${r}" ${r === cur ? 'selected' : ''}>${ROLE[r]}</option>`).join('');
    const b = body(`
      ${sup ? `<div class="tmfilters"><label class="note">Branch <select id="tmBr">${await branchOptions(T.branch, true)}</select></label><span class="note">${people.length} people</span></div>` : ''}
      <p class="note" style="margin:0">New people make their own login in Cue Trax and show up under <b>Requests</b>.</p>
      <details><summary class="note">Invite by email with a code instead</summary>
      <div class="tmgrid" style="margin-top:8px">
        <label>Name<input type="text" id="tmInName" placeholder="Their name"></label>
        <label>Email<input type="email" id="tmInEmail" placeholder="name@example.com"></label>
        <label>Role<select id="tmInRole">${sup ? '<option value="pastor">Pastor</option>' : ''}<option value="leader" selected>Worship leader</option><option value="member">Team member</option></select></label>
        ${sup ? `<label>Branch<select id="tmInBr">${await branchOptions(T.branch, false)}</select></label>` : ''}
      </div>
      <div class="tmrow" style="margin-top:6px"><button class="btn primary" id="tmInvite">Make invite code</button><span id="tmInvOut"></span></div></details>
      ${invites.length ? `<h4 class="sub">Waiting to join</h4><table class="tmtable"><tr><th>Name</th><th>Role</th>${sup ? '<th>Branch</th>' : ''}<th>Code</th><th></th></tr>
        ${invites.map((i) => `<tr><td>${esc(i.name || i.email)}<small>${esc(i.email)}</small></td><td>${esc(ROLE[i.role])}</td>${sup ? `<td>${esc(i.branch)}</td>` : ''}<td><span class="tmcode" style="font-size:13px;padding:2px 6px">${esc(i.code)}</span><small>until ${new Date(i.expires_at).toLocaleDateString()}</small></td>
          <td class="tmact"><button class="btn" data-copy="${esc(i.code)}" data-email="${esc(i.email)}" data-role="${esc(i.role)}" data-branch="${esc(i.branch)}">Copy message</button><button class="btn danger" data-cancel="${i.id}">Cancel</button></td></tr>`).join('')}</table>` : ''}
      <h4 class="sub">People</h4>
      <table class="tmtable"><tr><th>Name</th><th>Role</th>${sup ? '<th>Branch</th>' : ''}<th>Last signed in</th><th>Password</th><th></th></tr>
      ${people.map((p) => `<tr class="${p.disabled ? 'dis' : ''}" data-u="${p.user_id}">
        <td><b>${esc(p.name)}</b><small>${esc(p.email)}</small>${p.disabled ? '<small class="tmwarn">Turned off</small>' : ''}</td>
        <td>${p.can_manage && p.role !== 'super_admin' ? `<select data-role>${roleOpts(p.role)}</select>` : esc(ROLE[p.role])}</td>
        ${sup ? `<td>${p.can_manage && p.role !== 'super_admin' ? `<select data-branch>${branchOptionsNow(p.branch_id, false)}</select>` : esc(p.branch)}</td>` : ''}
        <td data-l="Last signed in">${esc(when(p.last_seen || p.last_sign_in))}${p.failed_24h ? `<small class="tmwarn">${p.failed_24h} wrong password${p.failed_24h > 1 ? 's' : ''} today</small>` : ''}</td>
        <td data-l="Password"><small>${p.password_changed_at ? 'changed ' + esc(when(p.password_changed_at)) : 'set when they joined'}</small></td>
        <td class="tmact">${p.can_manage ? `<button class="btn" data-reset>Reset code</button><button class="btn" data-off="${p.disabled ? 0 : 1}">${p.disabled ? 'Turn on' : 'Turn off'}</button><button class="btn danger" data-remove>Remove</button>` : ''}</td>
      </tr>`).join('')}
      </table>
      <p class="note">Passwords are never shown to anyone, including you. If someone forgets theirs, press <b>Reset code</b> and give them the code; they set a new password on the sign-in screen.</p>`);
    const reload = () => tabPeople().catch((e) => foot(say(e)));
    if (sup) $('#tmBr', b).onchange = (e) => { T.branch = e.target.value; reload(); };
    $('#tmInvite', b).onclick = () => guarded(async () => {
      const email = $('#tmInEmail').value.trim(), name = $('#tmInName').value.trim(), role = $('#tmInRole').value;
      const branch = sup ? $('#tmInBr').value : null;
      const code = await rpc('tracks_invite', { p_email: email, p_name: name, p_role: role, p_branch: branch });
      const bname = sup ? $('#tmInBr').selectedOptions[0].textContent : T.me.branch;
      await copyInvite(code, email, role, bname);
      await reload();
      foot(`Invite code ${code} copied with a message. Send it to ${email} by text or email.`, true);
    });
    b.querySelectorAll('[data-copy]').forEach((x) => x.onclick = () => copyInvite(x.dataset.copy, x.dataset.email, x.dataset.role, x.dataset.branch).then(() => foot('Message copied. Paste it into a text or email.', true)));
    b.querySelectorAll('[data-cancel]').forEach((x) => x.onclick = () => guarded(async () => { await rpc('tracks_cancel_invite', { p_id: x.dataset.cancel }); await reload(); }, 'Invite cancelled.'));
    b.querySelectorAll('tr[data-u]').forEach((row) => {
      const u = row.dataset.u, name = row.querySelector('b').textContent;
      const r = row.querySelector('[data-role]'); if (r) r.onchange = () => guarded(() => rpc('tracks_set_role', { p_user: u, p_role: r.value }), `${name} is now ${ROLE[r.value]}.`);
      const br2 = row.querySelector('[data-branch]'); if (br2) br2.onchange = () => guarded(async () => { await rpc('tracks_set_branch', { p_user: u, p_branch: br2.value }); }, `${name} moved to ${br2.selectedOptions[0].textContent}.`);
      const rs = row.querySelector('[data-reset]'); if (rs) rs.onclick = () => guarded(async () => {
        const code = await rpc('tracks_make_reset_code', { p_user: u });
        const msg = `Your Cue Trax password reset code is ${code}\nOn the sign-in screen choose "Forgot password?", then enter your email, this code and a new password. The code works once, for 2 days.`;
        try { await navigator.clipboard.writeText(msg); } catch (e) {}
        rs.closest('td').insertAdjacentHTML('beforeend', `<span class="tmcode" style="font-size:13px;padding:2px 6px">${esc(code)}</span>`);
      }, `Reset code for ${name} copied. Give it to them; it works once, for 2 days.`);
      const off = row.querySelector('[data-off]'); if (off) off.onclick = () => {
        const turnOff = off.dataset.off === '1';
        if (turnOff && !confirmInline(off, `Turn off ${name}? They’re signed out everywhere.`)) return;
        guarded(async () => { await rpc('tracks_set_disabled', { p_user: u, p_off: turnOff }); await reload(); }, turnOff ? `${name} is turned off.` : `${name} is turned on.`);
      };
      const rm = row.querySelector('[data-remove]'); if (rm) rm.onclick = () => {
        if (!confirmInline(rm, `Remove ${name} from the team?`)) return;
        guarded(async () => { await rpc('tracks_remove_member', { p_user: u }); await reload(); }, `${name} was removed.`);
      };
    });
  }
  // Two-tap confirm (no browser pop-ups, which would freeze audio): first tap arms, second tap within 4 s acts.
  function confirmInline(btn, msg) {
    if (btn.dataset.armed) return true;
    btn.dataset.armed = '1'; const old = btn.textContent; btn.textContent = 'Tap again to confirm'; foot(msg);
    setTimeout(() => { delete btn.dataset.armed; btn.textContent = old; }, 4000);
    return false;
  }
  async function copyInvite(code, email, role, branch) {
    const msg = `You're invited to the ${branch} worship team on Cue Trax as ${ROLE[role] || role}.\n` +
      `1. Get the app: https://eugeno191-cloud.github.io/cueline-downloads/\n` +
      `2. Open it and choose "I’m a worship leader or pastor", "Make a login", then "I have an invite code".\n` +
      `3. Enter this email (${email}) and the code ${code}, then choose your password.\nThe code works once, for 30 days.`;
    try { await navigator.clipboard.writeText(msg); } catch (e) {}
  }

  async function tabActivity() {
    const sup = isSuper();
    const list = await rpc('tracks_activity_list', { p_branch: sup ? T.branch || null : null, p_limit: 300 });
    const failed = list.filter((a) => a.event === 'sign_in_failed' && Date.now() - new Date(a.at) < 864e5).length;
    const b = body(`
      <div class="tmfilters">${sup ? `<label class="note">Branch <select id="tmBr">${await branchOptions(T.branch, true)}</select></label>` : ''}
        <label class="note">Show <select id="tmEv"><option value="">Everything</option><option value="signin">Sign-ins only</option><option value="failed">Wrong passwords</option><option value="changes">Account changes</option></select></label>
        ${failed ? `<span class="tmwarn">${failed} wrong password${failed > 1 ? 's' : ''} in the last 24 hours</span>` : ''}</div>
      <table class="tmtable" id="tmAct"></table>`);
    const draw = () => {
      const f = $('#tmEv').value;
      const rows = list.filter((a) => !f || (f === 'signin' ? /^(sign_in|sign_in_code|app_open|sign_out)$/.test(a.event) : f === 'failed' ? a.event === 'sign_in_failed' : !/^(sign_in|sign_in_code|app_open|sign_out|sign_in_failed)$/.test(a.event)));
      $('#tmAct').innerHTML = `<tr><th>When</th><th>Who</th>${sup ? '<th>Branch</th>' : ''}<th>What</th><th>Where</th></tr>` + (rows.length ? rows.map((a) => `<tr>
        <td>${esc(stamp(a.at))}</td><td>${esc(a.name || a.email || '')}<small>${a.name && a.email && a.name !== a.email ? esc(a.email) : ''}</small></td>${sup ? `<td>${esc(a.branch || '')}</td>` : ''}
        <td class="${a.event === 'sign_in_failed' || a.event === 'account_disabled' ? 'tmwarn' : ''}">${esc(EVENT[a.event] || a.event)}${a.detail ? ` <small>${esc(a.detail)}</small>` : ''}${a.by ? `<small>by ${esc(a.by)}</small>` : ''}</td>
        <td><small>${esc(a.device || '')}${a.app_version && a.app_version !== 'web' ? ' · v' + esc(a.app_version) : ''}</small></td></tr>`).join('') : `<tr><td colspan="5" class="note">Nothing yet.</td></tr>`);
    };
    $('#tmEv', b).onchange = draw; draw();
    if (sup) $('#tmBr', b).onchange = (e) => { T.branch = e.target.value; tabActivity().catch((x) => foot(say(x))); };
  }

  async function tabBranches() {
    T.data.branches = await rpc('tracks_branch_list');
    const groups = {};
    for (const br of T.data.branches) (groups[br.region || 'Other'] = groups[br.region || 'Other'] || []).push(br);
    const b = body(`<p class="note">${T.data.branches.length} branches. Only you can add, rename or remove them. Each branch is its own team: nobody sees another branch’s setlists.</p>
      ${Object.entries(groups).map(([reg, list]) => `<div class="tmregion">${esc(reg)}</div><table class="tmtable"><tr><th style="width:32%">Branch</th><th>Pastor</th><th>People</th><th>Last active</th><th></th></tr>
        ${list.map((br) => `<tr data-b="${br.id}"><td><b>${esc(br.name)}</b></td><td>${br.pastors.length ? esc(br.pastors.join(', ')) : '<span class="note">No pastor yet</span>'}</td><td data-l="People:">${br.people}</td><td data-l="Last active">${esc(when(br.last_seen))}</td>
          <td class="tmact"><button class="btn" data-see>People</button><button class="btn" data-ren>Rename</button>${br.people ? '' : '<button class="btn danger" data-del>Remove</button>'}</td></tr>`).join('')}</table>`).join('')}
      <h4 class="sub">Add a branch</h4>
      <div class="tmrow"><input type="text" id="tmBrName" placeholder="Branch name"><input type="text" id="tmBrReg" placeholder="Region, e.g. TX/OK" list="tmRegs"><datalist id="tmRegs">${Object.keys(groups).map((r) => `<option value="${esc(r)}">`).join('')}</datalist><button class="btn primary" id="tmBrAdd">Add branch</button></div>`);
    $('#tmBrAdd', b).onclick = () => guarded(async () => {
      await rpc('tracks_save_branch', { p_id: null, p_name: $('#tmBrName').value, p_region: $('#tmBrReg').value });
      T.data.branches = null; await tabBranches();
    }, 'Branch added.');
    b.querySelectorAll('tr[data-b]').forEach((row) => {
      const id = row.dataset.b, br = T.data.branches.find((x) => x.id === id);
      row.querySelector('[data-see]').onclick = () => { T.branch = id; T.tab = 'people'; renderTabs(); showTab(); };
      row.querySelector('[data-ren]').onclick = () => {
        const td = row.querySelector('td');
        td.innerHTML = `<div class="tmrow"><input type="text" value="${esc(br.name)}" style="width:140px"><input type="text" value="${esc(br.region || '')}" style="width:110px" list="tmRegs"><button class="btn primary">Save</button></div>`;
        const [n, r] = td.querySelectorAll('input'); n.focus();
        td.querySelector('button').onclick = () => guarded(async () => { await rpc('tracks_save_branch', { p_id: id, p_name: n.value, p_region: r.value }); T.data.branches = null; await tabBranches(); }, 'Branch saved.');
      };
      const del = row.querySelector('[data-del]'); if (del) del.onclick = () => {
        if (!confirmInline(del, `Remove ${br.name}?`)) return;
        guarded(async () => { await rpc('tracks_delete_branch', { p_id: id }); T.data.branches = null; await tabBranches(); }, 'Branch removed.');
      };
    });
  }

  /* ---------- Weekly backup (gene's desktop app) ---------- */
  // Once a week, while gene is signed in on the desktop app, a backup of everything except passwords and
  // audio is saved as a JSON file into a folder gene picks: the OneDrive-synced SharePoint library folder.
  const BK = Object.assign({ last: 0, auto: true }, load(K.backup) || {});
  const canBackup = () => !!(DESK && DESK.teamBackupWrite);
  async function backupNow() {
    const data = await rpc('tracks_backup');
    const r = await DESK.teamBackupWrite(JSON.stringify(data, null, 1));
    if (!r || !r.ok) throw new Error(r && r.reason === 'folder' ? 'Choose a backup folder first.' : 'Couldn’t save the backup file' + (r && r.detail ? ': ' + r.detail : '.'));
    BK.last = Date.now(); BK.file = r.file; save(K.backup, BK);
    return r;
  }
  function downloadBackup() {
    return rpc('tracks_backup').then((data) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
      a.download = `Cue Trax team backup ${new Date().toISOString().slice(0, 10)}.json`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    });
  }
  async function tabBackup() {
    const info = canBackup() ? await DESK.teamBackupInfo() : null;
    const b = body(`<p class="note">A backup holds the branches, people and roles, setlists and the last 4 months of sign-in activity. It never holds passwords or audio.</p>
      ${canBackup() ? `<h4 class="sub">Weekly backup to SharePoint</h4>
        <p class="note">Pick the SharePoint library folder that OneDrive syncs to this computer (or a “Backups” folder inside it). Once a week, while you’re signed in here, Cue Trax saves a backup file there and keeps the newest 12.</p>
        <div class="tmrow"><button class="btn" id="tmBkPick">${info && info.folder ? 'Change folder' : 'Choose folder…'}</button><span class="note">${info && info.folder ? esc(info.folder) : 'No folder chosen yet'}</span></div>
        <label class="chk"><input type="checkbox" id="tmBkAuto" ${BK.auto ? 'checked' : ''}> Back up automatically every week</label>
        <div class="tmrow"><button class="btn primary" id="tmBkNow" ${info && info.folder ? '' : 'disabled'}>Back up now</button><span class="note">Last backup: ${BK.last ? esc(stamp(BK.last)) : 'never'}</span></div>`
        : `<p class="note">Weekly automatic backups run from the desktop app on your computer. Here you can download one now.</p>`}
      <div class="tmrow"><button class="btn" id="tmBkDl">Download a backup file</button></div>
      <h4 class="sub">Keeping the free server awake</h4>
      <p class="note">A free Supabase project sleeps after a week with no use. Every copy of Cue Trax that’s open checks in with it, and a scheduled job in the app’s GitHub repository checks in every 2 days, so it stays awake even in quiet weeks.</p>`);
    $('#tmBkDl', b).onclick = () => guarded(downloadBackup, 'Backup downloaded.');
    if (canBackup()) {
      $('#tmBkPick', b).onclick = () => guarded(async () => { const r = await DESK.teamBackupChoose(); if (r && r.folder) tabBackup(); });
      $('#tmBkAuto', b).onchange = (e) => { BK.auto = e.target.checked; save(K.backup, BK); };
      $('#tmBkNow', b).onclick = () => guarded(async () => { const r = await backupNow(); tabBackup(); foot('Saved ' + r.file, true); });
    }
  }
  async function weeklyBackup() {
    if (!isSuper() || !canBackup() || !BK.auto || Date.now() - BK.last < 7 * 864e5) return;
    try { const info = await DESK.teamBackupInfo(); if (info && info.folder) await backupNow(); } catch (e) {}
  }

  /* ---------- Settings: server address (for testing before it's published) ---------- */
  function settingsSection() {
    const list = $('#midiDlg .vd-list'); if (!list) return;
    const m = load(K.cfg) || {};
    const sec = el(`<details class="sgrp" id="tmSet"><summary class="sethead">Team server <span class="note">For testing</span></summary><div class="sbody">
      <div style="display:grid;gap:8px">
      <p class="note" style="margin:0">The address normally comes with the app; fill these in only to test another team server.</p>
      <label class="range" style="margin:0">Supabase project URL<input type="url" id="tmSetUrl" placeholder="https://xxxx.supabase.co" value="${esc(m.url || '')}" spellcheck="false"></label>
      <label class="range" style="margin:0">Publishable (anon) key<input type="text" id="tmSetKey" placeholder="sb_publishable_…" value="${esc(m.key || '')}" spellcheck="false" autocomplete="off"></label>
      <div class="offrow"><button class="btn" id="tmSetSave">Save</button><button class="btn" id="tmSetClear">Use the built-in server</button><span class="note" id="tmSetMsg"></span></div></div></div></details>`);
    list.append(sec); // last in Settings: nobody needs it day to day
    $('#tmSetSave').onclick = () => {
      const url = $('#tmSetUrl').value.trim(), key = $('#tmSetKey').value.trim();
      if (url && !OK_URL.test(url)) { $('#tmSetMsg').textContent = 'The URL looks like https://xxxx.supabase.co'; return; }
      save(K.cfg, url && key ? { url, key } : null);
      $('#tmSetMsg').textContent = 'Saved.'; reconfigure();
    };
    $('#tmSetClear').onclick = () => { save(K.cfg, null); $('#tmSetUrl').value = ''; $('#tmSetKey').value = ''; $('#tmSetMsg').textContent = 'Using the built-in server.'; reconfigure(); };
  }
  // The account button at the top of the main page (one for computers and tablets, one in the phone header).
  function settingsStatus() {
    const inn = !!(T.me && T.sess), f = following() ? T.follow : null;
    const label = inn ? (T.me.full_name || T.me.email).split(/[\s@]/)[0] : T.login || T.ask ? 'Waiting…' : f ? f.branch : 'Sign in';
    const tip = inn ? `Signed in as ${T.me.full_name || T.me.email} · ${ROLE[T.me.role] || ''} · ${T.me.branch || 'All branches'}` : T.login ? 'Your login is waiting for approval' : T.ask ? `Waiting for a leader at ${T.ask.branch}` : f ? `This device gets the ${f.branch} setlists` : 'Sign in or choose your church';
    document.querySelectorAll('.acct').forEach((b) => {
      b.hidden = !T.cfg; b.classList.toggle('in', label !== 'Sign in'); b.title = tip; b.setAttribute('aria-label', tip + (T.waiting ? `, ${T.waiting} waiting to join` : ''));
      b.querySelector('.al').textContent = label; const n = b.querySelector('.an'); n.hidden = !T.waiting; n.textContent = T.waiting || '';
      b.onclick = () => {
        if (T.me && T.sess) openTeam(T.waiting ? 'join' : 'account');
        else if (T.sess) { if (T.login) show('loginwait'); else noTeam(); }
        else show(T.ask ? 'askwait' : following() ? 'mychurch' : 'church');
      };
    });
  }
  function reconfigure() {
    const before = T.cfg && T.cfg.url;
    T.cfg = pickCfg();
    if (before && (T.cfg && T.cfg.url) !== before) { T.stamp = null; forget(); }
    applyRole(); start(false);
  }

  /* ---------- Start-up ---------- */
  let started = false;
  async function start(fromRetry) {
    T.cfg = pickCfg();
    applyRole();
    if (!T.cfg) return;
    const ping = rpc('tracks_ping', {}, false).then(() => true, () => false); // also keeps the free project awake
    if (!T.sess && await joinLink()) return;
    if (T.sess) {
      try {
        const me = await whoami();
        if (fromRetry) closeGate();
        if (!me) { await noTeam(true); return; }
        if (me.disabled) { show('disabled'); return; }
        if (!started) rpc('tracks_log', { p_event: 'app_open', p_device: DEVICE, p_version: VERSION }).catch(() => {});
        started = true; weeklyBackup(); joinLink();
      } catch (e) {
        if (e.code === 'network') { applyRole(); return; } // offline: keep the saved sign-in and carry on
        forget(); openGate('signin');
      }
      return;
    }
    if (T.ask) { checkAsk(); if (!T.cfg.required) return; show('askwait'); return; }
    if (following()) return; // joined: don't ask for a sign-in
    const skipped = load(K.skip);
    if (T.cfg.required || !skipped || Date.now() - skipped > 7 * 864e5) {
      const up = await ping;
      openGate(true);
      if (!up) show('offline');
    }
  }

  // library.json (fetched by the app) may bring the server settings; pick them up when it arrives.
  window.addEventListener('storage', (e) => { if (e.key === 'cueline-lib') reconfigure(); });
  window.addEventListener('trax-lib', () => { const c = pickCfg(); if (JSON.stringify(c) !== JSON.stringify(T.cfg)) reconfigure(); });

  settingsSection(); settingsStatus();
  // Check in every 6 hours while the app stays open (keeps the server awake and the sign-in fresh).
  setInterval(() => { if (T.cfg) { rpc('tracks_ping', {}, false).catch(() => {}); if (T.sess) whoami().then(weeklyBackup).catch(() => {}); } }, 6 * 3600e3);
  window.addEventListener('online', () => { if (T.cfg && !T.online) start(false); });

  /* ---------- Team setlists ----------
     Each branch's setlists live in tracks_setlists (the database lets people read only their own branch's).
     gene (super admin, no branch of his own) picks his church in My account; the app only ever lists that one. */
  function setlistBranch() {
    if (!T.me || T.me.disabled) return '';
    return T.me.branch_id || (T.me.role === 'super_admin' ? load(K.home) || '' : '');
  }
  // The branch this device follows: {code or key, branch_id, branch, stale}. Read-only, no login.
  // key: this device was approved. code: it joined with the join link. "stale" means that stopped (removed, or a new link); the setlists already here stay, so nothing vanishes before a service.
  function following() { return !!(T.follow && (T.follow.code || T.follow.key) && !T.follow.stale); }
  // What a Home Screen icon made from this page needs to be joined too: the code, or ~key for an approved (or waiting) device.
  const token = () => (following() ? T.follow.code || '~' + T.follow.key : T.ask ? '~' + T.ask.key : '');
  function sharedBranch() { return setlistBranch() || (following() ? T.follow.branch_id : ''); }
  function setFollow(f) { T.follow = f; if (window.traxJoinAddress) window.traxJoinAddress(token()); T.stamp = null; save(K.follow, f); applyRole(); settingsStatus(); }
  function setAsk(a) { T.ask = a; T.askAt = Date.now(); save(K.ask, a); if (window.traxJoinAddress) window.traxJoinAddress(token()); settingsStatus(); window.dispatchEvent(new Event('trax-team')); }
  function leaveKey(key) { if (key) rpc('tracks_leave_join', { p_key: key }, false).catch(() => {}); }
  // Has a leader answered this device's request yet?
  async function checkAsk() {
    const a = T.ask; if (!a || !T.cfg || T.asking) return; T.asking = true;
    try {
      const r = await rpc('tracks_follow_device', { p_key: a.key, p_stamp: '' }, false); if (T.ask !== a) return;
      if (r && r.status === 'waiting') return;
      const open = gate.open && T.view === 'askwait';
      if (r && r.status === 'approved') {
        if (window.__traxTeam && T.follow && T.follow.branch_id !== r.branch_id && !window.__traxTeam.leave()) return; // a song from the old church is playing: next time
        if (T.follow && T.follow.key && T.follow.key !== a.key) leaveKey(T.follow.key);
        T.ask = null; save(K.ask, null); took({ key: a.key, branch_id: r.branch_id, branch: r.branch });
        if (open) show('joined'); else if (window.__traxTeam) window.__traxTeam.status(`You’re in: the ${r.branch} setlists are under Shared.`);
      } else { setAsk(null); if (open) { show('church', { church: a.branch_id }); $('#tmErr').textContent = `Your request to join ${a.branch} wasn’t approved. Check with your leader, then ask again.`; } else if (window.__traxTeam) window.__traxTeam.status(`Your request to join ${a.branch} wasn’t approved. Check with your leader.`); }
    } catch (e) {} finally { T.asking = false; }
  }
  async function checkLogin() {
    if (!T.sess || T.me || !T.login) return;
    try { const me = await whoami(); if (me) { T.login = null; await afterSignIn('sign_in'); return; }
      const q = await rpc('tracks_my_login_request'); if (q && q.status !== 'waiting') { T.login = null; if (gate.open) await noTeam(); } } catch (e) {}
  }
  // The notice in the setlist panel for worship leaders, pastors and gene.
  async function joinCount() {
    let n = 0; if (T.sess && canShare() && !T.me.disabled) { try { n = await rpc('tracks_join_count', { p_home: setlistBranch() || null }) || 0; } catch (e) { if (e.code === 'network') return; } }
    T.waiting = n; const box = $('#slAsk'); if (!box) return;
    box.hidden = !n; if (n) box.querySelector('span').textContent = n === 1 ? '1 person wants to join' : `${n} people want to join`;
    settingsStatus(); if (dlg.open) renderTabs();
  }
  let beat = 0;
  setInterval(() => { // every 5 s for the first 10 minutes of waiting, then every minute
    if (!T.cfg || document.visibilityState !== 'visible') return; beat++;
    if (Date.now() - T.askAt < 600e3 || beat % 12 === 0) { if (T.ask) checkAsk(); if (T.login) checkLogin(); }
    if (beat % 6 === 0) joinCount();
  }, 5000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { T.askAt = Date.now(); checkAsk(); checkLogin(); joinCount(); } });
  window.addEventListener('trax-team', () => joinCount());
  async function followCode(code) {
    code = String(code || '').trim();
    if (!code) throw new Error('Type your branch code first.');
    const r = await rpc('tracks_follow', { p_code: code, p_stamp: null }, false);
    if (!r) throw new Error('That branch code isn’t right. Check it with your worship leader or pastor.');
    save(K.skip, Date.now());
    dropAsk(); setFollow({ code, branch_id: r.branch_id, branch: r.branch });
    return r;
  }
  /* A join link: follow its branch. On iPhone and iPad the Home Screen icon opens the link every time, so each code is
     taken once (K.joined); a code typed later isn't undone by it. Returns true when it has shown a window. */
  function linkCode() { const m = /^#join=([^&]+)/.exec(location.hash) || (navigator.standalone && /(?:^|; )cueline-join=([^;]+)/.exec(document.cookie)); if (!m) return ''; try { return decodeURIComponent(m[1]).trim().slice(0, 40); } catch (e) { return ''; } }
  const dropAsk = () => { if (T.ask) { leaveKey(T.ask.key); T.ask = null; save(K.ask, null); } };
  function joined(code, r) { save(K.joined, code); clearLink(); dropAsk(); took({ [code[0] === '~' ? 'key' : 'code']: code.replace('~', ''), branch_id: r.branch_id, branch: r.branch }); show('joined'); }
  function took(f) {
    save(K.skip, Date.now());
    try { localStorage.setItem('cueline-welcomed', '1'); } catch (e) {} // they came for the setlists, not the tour
    setFollow(f);
  }
  const clearLink = () => { if (!window.traxJoinAddress && /^#join=/.test(location.hash) && !navigator.standalone) history.replaceState(null, '', location.pathname + location.search); };
  async function joinLink() {
    const code = linkCode(); if (!code || !T.cfg) return false;
    if (load(K.joined) === code) { clearLink(); return false; } // taken already
    if (setlistBranch()) { // signed in to a branch: its setlists come with the account
      save(K.joined, code); clearLink(); return false;
    }
    if (T.ask && '~' + T.ask.key === code) return false; // this device's own request
    if (following() && (T.follow.code || '~' + T.follow.key) === code) { save(K.joined, code); clearLink(); if (window.__traxTeam) window.__traxTeam.showShared(); return false; }
    const key = code[0] === '~' ? code.slice(1) : '';
    let r; try { r = await (key ? rpc('tracks_follow_device', { p_key: key, p_stamp: '' }, false) : rpc('tracks_follow', { p_code: code, p_stamp: null }, false)); }
    catch (e) { if (e.code === 'network') show('joinfail'); else { show('church'); $('#tmErr').textContent = say(e); } return true; }
    if (key && r && r.status === 'waiting') { save(K.joined, code); setAsk({ key, branch_id: r.branch_id, branch: r.branch, name: '' }); show('askwait'); return true; } // asked in Safari, now on the Home Screen
    if (!r || key && r.status !== 'approved') {
      save(K.joined, code); clearLink(); show('church');
      $('#tmErr').textContent = 'That link doesn’t work any more. Pick your church here and ask to join.'; return true;
    }
    if (following() && T.follow.branch_id !== r.branch_id) { save(K.joined, code); clearLink(); show('switchto', { code, branch_id: r.branch_id, branch: r.branch }); return true; }
    joined(code, r); return true;
  }
  window.addEventListener('hashchange', () => { if (linkCode()) { save(K.joined, null); joinLink(); } });
  // Returns null when nothing changed since the setlists were last taken in (see seen()).
  async function followList() {
    const f = T.follow, r = await (f.key ? rpc('tracks_follow_device', { p_key: f.key, p_stamp: T.stamp }, false) : rpc('tracks_follow', { p_code: f.code, p_stamp: T.stamp }, false));
    if (T.follow !== f) return null;
    if (!r || f.key && r.status !== 'approved') { setFollow({ ...f, stale: true }); return null; }
    if (r.branch !== f.branch) { f.branch = r.branch; save(K.follow, f); }
    T.newStamp = r.stamp;
    return r.setlists;
  }
  const SL = '/rest/v1/tracks_setlists';
  const COLS = 'select=id,branch_id,name,songs,updated_at';
  const RET = { Prefer: 'return=representation' };
  const setlistsApi = {
    branch: sharedBranch,
    branchName: () => (!setlistBranch() && T.follow ? T.follow.branch : null) || (T.me && T.me.branch) || (T.data.branches || []).find((b) => b.id === setlistBranch())?.name || load(K.home + '-name') || 'your church',
    canEdit: () => !!(T.me && !T.me.disabled && T.me.role !== 'member' && setlistBranch()),
    stale: () => !!(T.follow && T.follow.stale && !setlistBranch()),
    seen: () => { if (!setlistBranch() && T.newStamp) T.stamp = T.newStamp; }, // the app has taken in the last list
    // have: [id, updated_at] of the setlists the app has. Returns null when that's still what the team has.
    list: async (have) => {
      if (!setlistBranch()) return followList();
      const q = `&branch_id=eq.${encodeURIComponent(setlistBranch())}&order=updated_at.desc`;
      const now = await call(`${SL}?select=id,updated_at${q}`, { method: 'GET' }), key = (l) => l.map(String).sort().join('|');
      return key(now.map((r) => [r.id, r.updated_at])) === key(have || []) ? null : call(`${SL}?${COLS}${q}`, { method: 'GET' });
    },
    create: async (name, songs) => (await call(`${SL}?${COLS}`, { body: { branch_id: setlistBranch(), name, songs }, headers: RET }))[0],
    // Saves only if nobody else changed it since `at`; returns null when someone did.
    update: async (id, at, patch) => (await call(`${SL}?${COLS}&id=eq.${encodeURIComponent(id)}&updated_at=eq.${encodeURIComponent(at)}`, { method: 'PATCH', body: patch, headers: RET }))[0] || null,
    remove: (id) => call(`${SL}?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' }),
  };

  /* ---------- My setlists, backed up to the person's own account ---------- */
  const MY = '/rest/v1/tracks_my_setlists', MCOLS = 'select=id,name,songs,updated_at';
  const mineApi = {
    user: () => (T.sess && T.me && !T.me.disabled ? T.me.user_id : ''),
    index: () => call(`${MY}?select=id,updated_at,deleted`, { method: 'GET' }),
    get: (ids) => call(`${MY}?${MCOLS}&deleted=is.false&id=in.(${ids.map(encodeURIComponent).join(',')})`, { method: 'GET' }),
    add: async (id, name, songs) => (await call(`${MY}?${MCOLS}`, { body: { id, name, songs }, headers: RET }))[0],
    // Saves only if another device didn't change it since `at`; returns null when one did.
    update: async (id, at, patch) => (await call(`${MY}?${MCOLS}&id=eq.${encodeURIComponent(id)}&updated_at=eq.${encodeURIComponent(at)}`, { method: 'PATCH', body: patch, headers: RET }))[0] || null,
    remove: (id) => call(`${MY}?id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', body: { deleted: true } }),
  };

  window.traxTeam = { get me() { return T.me; }, get signedIn() { return !!(T.sess && T.me); }, get online() { return T.online; }, rpc, call, open: openTeam, signIn: () => openGate(false), enterCode: () => show('branchcode'), join: () => show(T.ask ? 'askwait' : 'church'), get asking() { return T.ask ? T.ask.branch : ''; }, setlists: setlistsApi, mine: mineApi };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => start(false)); else setTimeout(() => start(false), 0);
})();
