/* Adalet cloud sync: Firebase email/password login + Firestore. Admins edit, viewers read only. */
(function () {
  const CFG = window.ADALET_FIREBASE;
  if (!CFG || !CFG.apiKey) return; // not configured: app stays offline-only
  const COLS = ['clients', 'logs', 'banks'], VER = '10.14.1';
  const KEY = { clients: c => 'c_' + encodeURIComponent(String(c.name).trim().toLowerCase()), logs: l => String(l.id), banks: b => String(b.id) };
  const stable = v => v && typeof v === 'object' ? (Array.isArray(v) ? '[' + v.map(stable).join(',') + ']' : '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}') : JSON.stringify(v);
  const strip = d => { const o = { ...d }; delete o._ts; return o; };
  let auth, db, role = null, user = null, ready = false, unsubs = [], remote = { clients: {}, logs: {}, banks: {} }, timer = null;
  const $ = id => document.getElementById(id);

  function toast(msg) {
    let t = $('cloud-toast');
    if (!t) { t = document.createElement('div'); t.id = 'cloud-toast'; t.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#111;color:#fff;padding:10px 16px;border-radius:12px;z-index:10001;font-size:.9rem;max-width:90vw'; document.body.appendChild(t); }
    t.textContent = msg; t.style.display = 'block'; clearTimeout(t._h); t._h = setTimeout(() => t.style.display = 'none', 3500);
  }
  function bar(html) {
    let b = $('cloud-bar');
    if (!b) { b = document.createElement('div'); b.id = 'cloud-bar'; b.className = 'no-print'; b.style.cssText = 'font-size:.8rem;padding:6px 16px;display:flex;gap:10px;align-items:center;justify-content:flex-end;flex-wrap:wrap;color:var(--on-surface-variant)'; const ref = $('due-banner'); ref.parentNode.insertBefore(b, ref); }
    b.innerHTML = html;
  }
  function gate(msg, opts = {}) {
    let g = $('cloud-gate');
    if (!g) { g = document.createElement('div'); g.id = 'cloud-gate'; g.style.cssText = 'position:fixed;inset:0;background:#0B2545;z-index:10000;display:flex;align-items:center;justify-content:center;padding:20px'; document.body.appendChild(g); }
    g.innerHTML = `<div style="background:#fff;max-width:380px;width:100%;padding:28px 24px;border-radius:6px;border-top:5px solid #C4161C"><div style="font-weight:700;font-size:1.25rem;color:#0B2545">ADALET FIRE ENGINEERS</div><div style="color:#555;margin:4px 0 16px;font-size:.9rem">Team sign-in</div>
      ${opts.form === false ? '' : `<label style="font-size:.8rem;color:#555">Email</label><input id="cg-email" type="email" autocomplete="username" autocapitalize="off" class="field-input" style="width:100%;margin-bottom:10px"><label style="font-size:.8rem;color:#555">Password</label><input id="cg-pass" type="password" autocomplete="current-password" class="field-input" style="width:100%;margin-bottom:12px"><button id="cg-go" type="button" class="btn btn-primary" style="width:100%">Sign in</button><button id="cg-reset" type="button" class="btn btn-ghost btn-sm" style="width:100%;margin-top:8px">Forgot password?</button>`}
      <div id="cg-msg" style="margin-top:12px;font-size:.85rem;color:${opts.error ? '#C4161C' : '#555'}">${msg || ''}</div>${opts.signout ? '<button id="cg-out" type="button" class="btn btn-secondary" style="width:100%;margin-top:10px">Sign out</button>' : ''}${opts.retry ? '<button id="cg-retry" type="button" class="btn btn-primary" style="width:100%;margin-top:10px">Try again</button>' : ''}</div>`;
    g.style.display = 'flex';
    const go = $('cg-go'), msgEl = $('cg-msg');
    if (go) {
      const submit = async () => {
        msgEl.style.color = '#555'; msgEl.textContent = 'Signing in…';
        try { await auth.signInWithEmailAndPassword($('cg-email').value.trim(), $('cg-pass').value); }
        catch (e) { msgEl.style.color = '#C4161C'; msgEl.textContent = /network/i.test(e.code || e.message) ? 'No internet connection.' : /too-many/.test(e.code || '') ? 'Too many attempts. Wait a few minutes.' : 'Wrong email or password.'; }
      };
      go.onclick = submit; $('cg-pass').onkeydown = e => { if (e.key === 'Enter') submit(); };
      $('cg-reset').onclick = async () => {
        const em = $('cg-email').value.trim(); if (!em) { msgEl.textContent = 'Type your email above first.'; return; }
        try { await auth.sendPasswordResetEmail(em); msgEl.style.color = '#1b7a3a'; msgEl.textContent = 'Password reset email sent.'; } catch (e) { msgEl.style.color = '#C4161C'; msgEl.textContent = 'Could not send the reset email.'; }
      };
    }
    if ($('cg-out')) $('cg-out').onclick = () => auth.signOut();
    if ($('cg-retry')) $('cg-retry').onclick = () => location.reload();
  }
  const hideGate = () => { const g = $('cloud-gate'); if (g) g.style.display = 'none'; };
  const load = src => new Promise((res, rej) => { if (document.querySelector(`script[src="${src}"]`)) return res(); const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
  async function sdk() {
    if (window.firebase && firebase.auth && firebase.firestore) return;
    const b = `https://www.gstatic.com/firebasejs/${VER}/`;
    await load(b + 'firebase-app-compat.js'); await Promise.all([load(b + 'firebase-auth-compat.js'), load(b + 'firebase-firestore-compat.js')]);
  }
  function setStatus(s) {
    if (!user || !role) return;
    const who = `${user.email} · ${role === 'admin' ? 'Admin' : 'View only'}`;
    const label = s === 'syncing' ? 'Syncing…' : s === 'error' ? 'Sync problem (will retry)' : role === 'admin' ? 'Cloud synced' : 'Live view (read only)';
    bar(`<span>${label} · ${who}</span><button type="button" class="btn btn-ghost btn-sm" id="cb-out">Sign out</button>`);
    $('cb-out').onclick = () => auth.signOut();
  }
  function refreshUI() {
    try { populateClientDropdowns(); const p = document.querySelector('.tab-panel.is-active'); switchTab(p ? +p.id.replace('tab-panel-', '') : 1); } catch (e) {}
  }
  function applyRemote() {
    const before = stable([appState.clients, appState.logs, appState.banks || []]);
    COLS.forEach(c => { appState[c] = Object.values(remote[c]).sort((a, b) => (b._ts || 0) - (a._ts || 0)).map(strip); });
    const changed = before !== stable([appState.clients, appState.logs, appState.banks]);
    if (changed) { window._cloudApplying = true; try { saveState(); } finally { window._cloudApplying = false; } refreshUI(); }
    setStatus('ok');
  }
  async function commit(ops) {
    for (let i = 0; i < ops.length; i += 400) {
      const batch = db.batch();
      ops.slice(i, i + 400).forEach(o => { const ref = db.collection(o.col).doc(o.id); o.del ? batch.delete(ref) : batch.set(ref, o.doc); });
      await batch.commit();
    }
  }
  function diff() {
    const ops = [], now = Date.now();
    COLS.forEach(col => {
      const local = appState[col] || [], seen = new Set();
      local.forEach((item, i) => {
        const id = KEY[col](item); seen.add(id);
        const clean = JSON.parse(JSON.stringify(item)), prev = remote[col][id];
        if (!prev || stable(strip(prev)) !== stable(clean)) ops.push({ col, id, doc: { ...clean, _ts: (prev && prev._ts) || now - i } });
      });
      Object.keys(remote[col]).forEach(id => { if (!seen.has(id)) ops.push({ col, id, del: true }); });
    });
    return ops;
  }
  async function push() {
    if (!ready || role !== 'admin') return;
    const ops = diff(); if (!ops.length) return;
    const dels = ops.filter(o => o.del).length;
    if (dels >= 5 && !confirm(`This will delete ${dels} items for everyone on the team. Continue?`)) { applyRemote(); return; }
    ops.forEach(o => { if (o.del) delete remote[o.col][o.id]; else remote[o.col][o.id] = o.doc; });
    setStatus('syncing');
    try { await commit(ops); setStatus('ok'); } catch (e) { setStatus('error'); toast('Could not reach the cloud. Changes stay on this device.'); }
  }
  window.cloudAfterSave = function () {
    if (window._cloudApplying || !ready) return;
    if (role === 'viewer') { setTimeout(() => { applyRemote(); }, 50); toast('View-only account: changes are not saved.'); return; }
    clearTimeout(timer); timer = setTimeout(push, 500);
  };
  async function firstSync() {
    if (role === 'admin') { // upload anything this device has that the cloud does not
      const now = Date.now(), ops = [];
      COLS.forEach(col => (appState[col] || []).forEach((item, i) => { const id = KEY[col](item); if (!(id in remote[col])) ops.push({ col, id, doc: { ...JSON.parse(JSON.stringify(item)), _ts: now - i } }); }));
      ops.forEach(o => { remote[o.col][o.id] = o.doc; });
      try { await commit(ops); } catch (e) { toast('Could not upload existing data yet. It stays on this device.'); }
    }
    ready = true; applyRemote(); refreshUI();
  }
  function listen() {
    unsubs.forEach(u => u()); unsubs = []; ready = false; remote = { clients: {}, logs: {}, banks: {} };
    const pending = new Set(COLS);
    COLS.forEach(col => unsubs.push(db.collection(col).onSnapshot(snap => {
      snap.docChanges().forEach(ch => { if (ch.type === 'removed') delete remote[col][ch.doc.id]; else remote[col][ch.doc.id] = ch.doc.data(); });
      if (pending.has(col)) { pending.delete(col); if (!pending.size) firstSync(); } else if (ready) applyRemote();
    }, () => setStatus('error'))));
  }
  async function onUser(u) {
    if (!u) { user = null; role = null; ready = false; unsubs.forEach(x => x()); unsubs = []; bar(''); gate(''); return; }
    user = u;
    try {
      const r = await db.doc('config/roles').get(), d = r.exists ? r.data() : {}, em = (u.email || '').toLowerCase(), has = a => (a || []).some(x => String(x).toLowerCase() === em);
      role = has(d.admins) ? 'admin' : has(d.viewers) ? 'viewer' : null;
    } catch (e) { role = null; }
    if (!role) { gate('This account does not have access. Ask the administrator to add your email.', { form: false, error: true, signout: true }); return; }
    hideGate(); setStatus('syncing'); listen();
  }
  async function start() {
    gate('Loading…', { form: false });
    try { await sdk(); } catch (e) { gate('Connect to the internet once to sign in.', { form: false, error: true, retry: true }); return; }
    firebase.initializeApp(CFG); auth = firebase.auth(); db = firebase.firestore();
    try { await db.enablePersistence({ synchronizeTabs: true }); } catch (e) {}
    auth.onAuthStateChanged(onUser);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
