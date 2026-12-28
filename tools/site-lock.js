/* The lock shared by the private pages (/pages, /todo, /running, /seminars).
   One password opens them all (one key, made from the password with one salt), so unlocking any of them on a device
   unlocks the others too, and Lock locks them all. One GitHub token saves for all of them. Both are set at the bottom of /pages.
   The token is kept encrypted in shared/settings.json. Used by the pages themselves and by tools/change-password.mjs. */
(function (root) {
  "use strict";
  if (root.SiteLock) return;
  const C = root.crypto, ITER = 600000, REPO = "adarsharon/adarsharon.github.io", BRANCH = "main", STORE = "pages:key";
  const SHARED = "shared/settings.json", PAGES = "pages.html", TODO = "todo/index.html", LISTS = "todo/data.json", CORE = "running/data/core.json", TALKS = "seminars/data.json";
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
  // the site's token, or null if this key doesn't open the file
  const token = async (file, raw) => { try { return (await openSettings(raw, file)).ghToken || null; } catch { return null; } };

  /* ---- unlocking ---- */
  const YEAR = 365 * 864e5, page = typeof document !== "undefined", bus = page && "BroadcastChannel" in root ? new BroadcastChannel("site-lock") : null;
  const remembered = () => { try { const r = JSON.parse(localStorage.getItem(STORE) || "null"); return r && r.exp > Date.now() ? un(r.key) : null; } catch { return null; } };
  const remember = raw => { try { localStorage.setItem(STORE, JSON.stringify({ key: b64(raw), exp: Date.now() + YEAR })); } catch {} };
  function lock() { try { localStorage.removeItem(STORE); } catch {} if (bus) bus.postMessage("lock"); location.reload(); }
  if (bus) bus.onmessage = () => location.reload();                      // locked in another tab
  if (page) root.addEventListener("pageshow", e => { if (e.persisted && !remembered()) location.reload(); });
  // the password as typed, plus the usual accidental variants: outer spaces, phone curly quotes, ". " from a double space
  function variants(s) {
    const straight = x => x.replace(/[\u2018\u2019\u201B\u2032]/g, "'").replace(/[\u201C\u201D\u2033]/g, '"').replace(/[\u2013\u2014]/g, "-");
    const out = [s, s.trim(), straight(s), straight(s).trim(), s.normalize("NFC"), s.replace(/\. /g, "  ").trim()];
    return out.filter((v, i) => v && out.indexOf(v) === i);
  }
  /* Opens a private page: with the key this device remembers, or else through the lock screen.
       name         shown on the lock screen
       salt()       the page's salt (base64); throws, with a message, if its data couldn't be loaded
       check(raw)   throws if the key doesn't fit
       open(raw)    shows the page; if it throws, the message is shown under the password box */
  async function start({ name, salt, check, open }) {
    let note = "";
    const kept = remembered();
    if (kept) {
      let fits = false; try { salt(); await check(kept); fits = true; } catch {}
      if (fits) try { await open(kept); return; } catch (e) { console.error(e); note = e.message; }
    }
    try { salt(); } catch (e) { note = e.message; }
    const box = lockScreen(name, note);
    box.form.onsubmit = async ev => {
      ev.preventDefault(); box.button.disabled = true; box.button.textContent = "Opening…"; box.error.textContent = "";
      let right = false;
      try {
        for (const typed of variants(box.input.value)) {
          const raw = await rawKey(typed, un(salt()));
          try { await check(raw); } catch { continue; }
          right = true; remember(raw); await open(raw); box.root.remove(); return;
        }
        throw Error("Wrong password.");
      } catch (e) { console.warn(e); box.error.textContent = (right ? "Your password is right. " : "") + e.message; }
      box.button.disabled = false; box.button.textContent = "Open";
    };
  }
  function lockScreen(name, note) {
    const el = document.createElement("div"); el.id = "siteLock";
    el.innerHTML = `<style>
#siteLock { min-height: 100vh; display: grid; place-items: center; padding: 24px; box-sizing: border-box; background: #f8f7f3; color: #253438; font: 400 15px/1.55 "DM Sans", system-ui, sans-serif; }
#siteLock form { box-sizing: border-box; width: min(400px, 100%); margin: 0; padding: 30px 30px 26px; background: #fffefa; border: 1px solid #bac7c0; border-top: 4px solid #253438; }
#siteLock h1 { font: 400 40px/1 "EB Garamond", Georgia, serif; letter-spacing: 0; margin: 0 0 6px; }
#siteLock p { margin: 0 0 20px; color: #646f6d; font-size: 14px; }
#siteLock label { display: block; margin: 0 0 12px; font-size: 12.5px; font-weight: 600; color: #394c50; }
#siteLock #sitePass { display: block; box-sizing: border-box; width: 100%; margin: 5px 0 0; padding: 10px 12px; border: 1px solid #bac7c0; border-radius: 0; background: #fffefa; color: #253438; font: 400 16px/1.4 "DM Sans", system-ui, sans-serif; }
#siteLock #sitePass:focus { outline: 2px solid #46615c; outline-offset: 0; }
#siteLock .site-hint { margin: 0 0 14px; font-size: 13px; }
#siteLock .site-error { margin: 0 0 12px; color: #9c2f45; font-size: 13.5px; font-weight: 600; }
#siteLock .site-error:empty { display: none; }
#siteLock button { display: block; width: 100%; margin: 0; padding: 12px 18px; border: 0; border-radius: 0; background: #253438; color: #fffefa; font: 600 15px/1.4 "DM Sans", system-ui, sans-serif; cursor: pointer; }
#siteLock button:hover { background: #3d595a; }
#siteLock button:disabled { opacity: .6; cursor: default; }
</style>
<form><h1></h1><p>This page is private. Enter your password to open it.</p>
<input type="text" name="username" value="adarsharon.com" autocomplete="username" hidden>
<label>Password<input type="password" id="sitePass" autocomplete="current-password" required></label>
<p class="site-hint">Opens all the private pages on this device for a year, or until you tap Lock.</p>
<p class="site-error" id="siteErr" role="alert"></p>
<button id="siteOpen">Open</button></form>`;
    const at = s => el.querySelector(s);
    at("h1").textContent = name; at("#siteErr").textContent = note;
    document.body.prepend(el); at("#sitePass").focus();
    return { root: el, form: at("form"), input: at("#sitePass"), error: at("#siteErr"), button: at("#siteOpen") };
  }

  /* ---- a new password for everything ---- */
  // read(path) → text, or null if there is no such file. Returns { path: new text }. Throws, with nothing changed, if anything doesn't fit.
  async function changePassword(read, oldPass, newPass) {
    if (newPass.length < 8) throw Error("Use at least 8 characters.");
    const out = {}, need = async p => { const t = await read(p); if (t == null) throw Error("Couldn't find " + p + ". Nothing was changed."); return t; };
    const once = (s, a, b) => { if (s.split(a).length !== 2) throw Error("A page has changed in a way this doesn't expect. Nothing was changed."); return s.replace(a, () => b); };
    const made = {}, oldKey = (s, iter) => made[b64(s) + iter] ||= rawKey(oldPass, s, iter);
    const attempt = async (what, fn) => { try { return await fn(); } catch { throw Error(what); } };

    // /pages: the content, and the settings file with the token
    const page = await need(PAGES), line = page.match(/const P = (\{[^\n]*\});/), P = JSON.parse(line[1]), salt = un(P.salt);
    const oldRaw = await oldKey(salt, P.iter), newRaw = await rawKey(newPass, salt, P.iter), newKey = await aes(newRaw);
    const source = await attempt("The current password is wrong.", async () => open(await aes(oldRaw), un(P.iv), un(P.data)));
    const s = await seal(newKey, source);
    out[PAGES] = once(page, line[0], "const P = " + JSON.stringify({ ...P, iv: b64(s.iv), data: b64(s.ct) }) + ";");
    const shared = await read(SHARED);
    if (shared != null) out[SHARED] = await sealSettings(newRaw, P.salt, await attempt("The saved token opens with a different password. Nothing was changed.", () => openSettings(oldRaw, JSON.parse(shared))));

    // the seminars page: which sheet it reads
    const talks = await read(TALKS);
    if (talks != null) out[TALKS] = await sealSettings(newRaw, P.salt, await attempt("The seminars page opens with a different password. Nothing was changed.", () => openSettings(oldRaw, JSON.parse(talks))));

    // the to-do page: blobs are salt(16) | iv(12) | ciphertext
    let html = await need(TODO);
    const constant = n => { const m = html.match(new RegExp("const " + n + "='([^']+)'")); if (!m) throw Error("The to-do page has changed in a way this doesn't expect. Nothing was changed."); return m[1]; };
    const pSalt = un(constant("seed")).slice(0, 16), pOldRaw = await oldKey(pSalt, ITER), pOld = await aes(pOldRaw);
    const unpack = async b => { b = un(b); return JSON.parse(text(await open(pOld, b.slice(16, 28), b.slice(28)))); };
    const unpackAny = async (blob, earlier) => {      // a device with an old copy may have saved it with an earlier key
      try { return await unpack(blob); } catch (e) { const b = un(blob); for (const raw of earlier) try { return JSON.parse(text(await open(await aes(un(raw)), b.slice(16, 28), b.slice(28)))); } catch {} throw e; }
    };
    const pack = async v => { const x = await seal(newKey, utf8(JSON.stringify(v))), o = new Uint8Array(28 + x.ct.length); o.set(salt); o.set(x.iv, 16); o.set(x.ct, 28); return b64(o); };
    await attempt("The to-do page opens with a different password. Nothing was changed.", async () => {
      const before = [].concat(await unpack(constant("wrappedPreviousKey")));
      const next = { seed: await unpack(constant("seed")), wrappedLegacyKey: await unpack(constant("wrappedLegacyKey")), wrappedPreviousKey: [...new Set([b64(pOldRaw), ...before])] };
      for (const [n, v] of Object.entries(next)) html = once(html, `const ${n}='${constant(n)}'`, `const ${n}='${await pack(v)}'`);
      out[TODO] = html;
      const plan = await read(LISTS);
      if (plan != null) { const d = JSON.parse(plan), p = await unpackAny(d.blob, before); if (!Array.isArray(p)) p.updated = later(d.updated); out[LISTS] = JSON.stringify({ ...d, updated: later(d.updated), blob: await pack(p) }); }
    });

    // the running page: a new data key, so every file is sealed again and nothing the old password opened opens the new files
    const core = JSON.parse(await need(CORE)), w = core.wraps.pw;
    const dek = await attempt("The running page opens with a different password. Nothing was changed.", async () => aes(await open(await aes(await oldKey(un(w.salt), w.iter)), un(w.iv), un(w.key))));
    const nextRaw = rnd(32), nextDek = await aes(nextRaw), wrap = await seal(newKey, nextRaw);
    const reseal = async f => { const x = await seal(nextDek, await open(dek, un(f.iv), un(f.ct))); return { ...f, updated: later(f.updated), iv: b64(x.iv), ct: b64(x.ct) }; };
    for (const y of core.years) { const p = `running/data/${y}.json`; out[p] = JSON.stringify(await reseal(JSON.parse(await need(p)))); }
    out[CORE] = JSON.stringify({ ...(await reseal(core)), keyId: b64(rnd(9)), wraps: { pw: { salt: P.salt, iter: P.iter, iv: b64(wrap.iv), key: b64(wrap.ct) } } });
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
  root.SiteLock = { start, lock, remember, remembered, token, changePassword, sealSettings, openSettings, github, b64, SHARED };
})(globalThis);
