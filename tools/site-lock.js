/* The lock shared by the private pages (/pages, /planner, /running).
   One password opens all three, and one GitHub token saves for all of them. Both are set at the bottom of /pages.
   The token is kept encrypted in shared/settings.json. Used by the pages themselves and by tools/change-password.mjs. */
(function (root) {
  "use strict";
  const C = root.crypto, ITER = 600000, REPO = "adarsharon/adarsharon.github.io", BRANCH = "main", STORE = "pages:key";
  const SHARED = "shared/settings.json", PAGES = "pages.html", PLANNER = "planner/index.html", PLAN = "planner/data.json", CORE = "running/data/core.json";
  const text = u => new TextDecoder().decode(u), utf8 = s => new TextEncoder().encode(s), rnd = n => C.getRandomValues(new Uint8Array(n));
  const un = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const b64 = a => { let s = ""; const u = new Uint8Array(a); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
  const later = iso => new Date(Date.parse(iso) + 1).toISOString();      // 1 ms on: tabs opened before the change notice, newer unsynced edits still win

  async function rawKey(password, salt, iterations = ITER) {
    const m = await C.subtle.importKey("raw", utf8(password), "PBKDF2", false, ["deriveBits"]);
    return new Uint8Array(await C.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, m, 256));
  }
  const aes = raw => C.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  const open = async (key, iv, ct) => new Uint8Array(await C.subtle.decrypt({ name: "AES-GCM", iv }, key, ct));
  const seal = async (key, bytes) => { const iv = rnd(12); return { iv, ct: new Uint8Array(await C.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes)) }; };

  /* ---- shared/settings.json ---- */
  async function sealSettings(raw, salt, settings) {
    const s = await seal(await aes(raw), utf8(JSON.stringify(settings)));
    return JSON.stringify({ v: 1, updated: new Date().toISOString(), salt, iv: b64(s.iv), ct: b64(s.ct) });
  }
  const openSettings = async (raw, file) => JSON.parse(text(await open(await aes(raw), un(file.iv), un(file.ct))));
  // the site's token, with the key this browser remembers for /pages or else the password just typed; null if neither opens it
  async function token(file, password) {
    const remembered = () => { const r = JSON.parse(localStorage.getItem(STORE) || "null"); return r && r.exp > Date.now() ? un(r.key) : null; };
    for (const get of [remembered, () => password && rawKey(password, un(file.salt))]) {
      try { const raw = await get(); if (raw) return (await openSettings(raw, file)).ghToken || null; } catch {}
    }
    return null;
  }

  /* ---- a new password for everything ---- */
  // read(path) → text, or null if there is no such file. Returns { path: new text }. Throws, with nothing changed, if anything doesn't fit.
  async function changePassword(read, oldPass, newPass) {
    if (newPass.length < 8) throw Error("Use at least 8 characters.");
    if (newPass === oldPass) throw Error("That is already the password.");
    const out = {}, need = async p => { const t = await read(p); if (t == null) throw Error("Couldn't find " + p + ". Nothing was changed."); return t; };
    const once = (s, a, b) => { if (s.split(a).length !== 2) throw Error("A page has changed in a way this doesn't expect. Nothing was changed."); return s.replace(a, () => b); };
    const attempt = async (what, fn) => { try { return await fn(); } catch { throw Error(what); } };

    // /pages: the content, and the settings file with the token
    const page = await need(PAGES), line = page.match(/const P = (\{[^\n]*\});/), P = JSON.parse(line[1]), salt = un(P.salt);
    const oldRaw = await rawKey(oldPass, salt, P.iter), newRaw = await rawKey(newPass, salt, P.iter);
    const source = await attempt("The current password is wrong.", async () => open(await aes(oldRaw), un(P.iv), un(P.data)));
    const s = await seal(await aes(newRaw), source);
    out[PAGES] = once(page, line[0], "const P = " + JSON.stringify({ ...P, iv: b64(s.iv), data: b64(s.ct) }) + ";");
    const shared = await read(SHARED);
    if (shared != null) out[SHARED] = await sealSettings(newRaw, P.salt, await attempt("The saved token opens with a different password. Nothing was changed.", () => openSettings(oldRaw, JSON.parse(shared))));

    // the planner: blobs are salt(16) | iv(12) | ciphertext, all with one salt
    let html = await need(PLANNER);
    const constant = n => { const m = html.match(new RegExp("const " + n + "='([^']+)'")); if (!m) throw Error("The planner has changed in a way this doesn't expect. Nothing was changed."); return m[1]; };
    const pSalt = un(constant("seed")).slice(0, 16), pOldRaw = await rawKey(oldPass, pSalt), pOld = await aes(pOldRaw), pNew = await aes(await rawKey(newPass, pSalt));
    const unpack = async b => { b = un(b); return JSON.parse(text(await open(pOld, b.slice(16, 28), b.slice(28)))); };
    const pack = async v => { const x = await seal(pNew, utf8(JSON.stringify(v))), o = new Uint8Array(28 + x.ct.length); o.set(pSalt); o.set(x.iv, 16); o.set(x.ct, 28); return b64(o); };
    await attempt("The planner opens with a different password. Nothing was changed.", async () => {
      const before = [].concat(await unpack(constant("wrappedPreviousKey")));
      const next = { seed: await unpack(constant("seed")), wrappedLegacyKey: await unpack(constant("wrappedLegacyKey")), wrappedPreviousKey: [b64(pOldRaw), ...before] };
      for (const [n, v] of Object.entries(next)) html = once(html, `const ${n}='${constant(n)}'`, `const ${n}='${await pack(v)}'`);
      out[PLANNER] = html;
      const plan = await read(PLAN);
      if (plan != null) { const d = JSON.parse(plan), p = await unpack(d.blob); if (!Array.isArray(p)) p.updated = later(d.updated); out[PLAN] = JSON.stringify({ ...d, updated: later(d.updated), blob: await pack(p) }); }
    });

    // the running page: a new data key, so every file is sealed again and nothing the old password opened opens the new files
    const core = JSON.parse(await need(CORE)), w = core.wraps.pw;
    const dek = await attempt("The running page opens with a different password. Nothing was changed.", async () => aes(await open(await aes(await rawKey(oldPass, un(w.salt), w.iter)), un(w.iv), un(w.key))));
    const nextRaw = rnd(32), nextDek = await aes(nextRaw), wSalt = rnd(16), wrap = await seal(await aes(await rawKey(newPass, wSalt)), nextRaw);
    const reseal = async f => { const x = await seal(nextDek, await open(dek, un(f.iv), un(f.ct))); return { ...f, updated: later(f.updated), iv: b64(x.iv), ct: b64(x.ct) }; };
    for (const y of core.years) { const p = `running/data/${y}.json`; out[p] = JSON.stringify(await reseal(JSON.parse(await need(p)))); }
    out[CORE] = JSON.stringify({ ...(await reseal(core)), keyId: b64(rnd(9)), wraps: { pw: { salt: b64(wSalt), iter: ITER, iv: b64(wrap.iv), key: b64(wrap.ct) } } });
    return { files: out, pagesKey: newRaw };
  }

  /* ---- GitHub ---- */
  function github(tok) {
    const call = async (path, opts = {}) => {
      const r = await fetch(`https://api.github.com/repos/${REPO}${path}`, { ...opts, cache: "no-store", headers: { Authorization: "Bearer " + tok, Accept: opts.accept || "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", ...(opts.body ? { "Content-Type": "application/json" } : {}) } });
      if (r.status === 401) throw Error("GitHub doesn't accept this token. It may have expired or been deleted.");
      if (r.status === 403 || (r.status === 404 && opts.body)) throw Error("This token can't save to the site. It needs Contents: Read and write on adarsharon.github.io.");
      return r;
    };
    const good = async r => { if (!r.ok) throw Error(`GitHub had a problem (${r.status}). Nothing was changed; try again.`); return r.json(); };
    // make(read) → { path: text }, from one snapshot of the repo, saved as one commit on top of exactly that snapshot
    async function save(make) {
      for (let attempt = 0; ; attempt++) {
        const head = (await good(await call(`/git/ref/heads/${BRANCH}`))).object.sha;
        const files = await make(async path => { const r = await call(`/contents/${path}?ref=${head}`, { accept: "application/vnd.github.raw+json" }); if (r.status === 404) return null; if (!r.ok) throw Error(`Couldn't read the site from GitHub (${r.status}). Nothing was changed.`); return r.text(); });
        const base = (await good(await call(`/git/commits/${head}`))).tree.sha;
        const tree = Object.entries(files).map(([path, content]) => ({ path, mode: "100644", type: "blob", content }));
        const t = await good(await call("/git/trees", { method: "POST", body: JSON.stringify({ base_tree: base, tree }) }));
        const c = await good(await call("/git/commits", { method: "POST", body: JSON.stringify({ message: "Update data", tree: t.sha, parents: [head] }) }));
        const u = await call(`/git/refs/heads/${BRANCH}`, { method: "PATCH", body: JSON.stringify({ sha: c.sha }) });
        if (u.ok) return;
        if (u.status !== 422 || attempt) throw Error(`Saving to GitHub failed (${u.status}). Nothing was changed; try again.`);   // 422: something else was saved meanwhile
      }
    }
    return { save };
  }
  root.SiteLock = { token, changePassword, sealSettings, openSettings, github, b64, SHARED, STORE };
})(globalThis);
