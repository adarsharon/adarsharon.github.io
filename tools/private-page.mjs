// Password-locked page (used for pages.html).
//   PAGE_PASS=… node tools/private-page.mjs close <source.html> <page.html> [storeKey]  — lock source into page
//   PAGE_PASS=… node tools/private-page.mjs open  <page.html> <source.html>             — get the source back
// The page holds only ciphertext: AES-256-GCM with a key from the password (PBKDF2-SHA256, 600k).
// Re-locking keeps the salt, so devices that chose "remember" stay unlocked.
import fs from "fs"; import { webcrypto as crypto } from "crypto";
const [cmd, a, b, storeKey = "pages:key"] = process.argv.slice(2), pass = process.env.PAGE_PASS;
if (!pass) throw Error("Set PAGE_PASS");
const b64 = u => Buffer.from(u).toString("base64"), bytes = s => Uint8Array.from(Buffer.from(s, "base64"));
const derive = async salt => crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 600000 },
  await crypto.subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveKey"]), { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
const readP = f => JSON.parse(fs.readFileSync(f, "utf8").match(/const P = (\{[^\n]*\});/)[1]);
if (cmd === "open") {
  const P = readP(a), key = await derive(bytes(P.salt));
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes(P.iv) }, key, bytes(P.data));
  fs.writeFileSync(b, Buffer.from(plain)); console.log("opened", a, "→", b);
} else if (cmd === "close") {
  const source = fs.readFileSync(a, "utf8");
  const title = (source.match(/<title>([^<]*)<\/title>/) || [, "Private"])[1];
  let salt; try { salt = bytes(readP(b).salt); } catch { salt = crypto.getRandomValues(new Uint8Array(16)); }
  const key = await derive(salt), iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(source)));
  const P = JSON.stringify({ salt: b64(salt), iv: b64(iv), iter: 600000, data: b64(data) });
  const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${title}</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/favicon-32.png" sizes="32x32" type="image/png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;450;500;600;700&family=Newsreader:opsz,wght@6..72,400;6..72,450;6..72,500;6..72,600&display=swap" rel="stylesheet">
<style>
  [hidden] { display: none !important; }
  body { margin: 0; background: #f8f7f3; color: #253438; font: 15px/1.6 "DM Sans", system-ui, -apple-system, "Segoe UI", sans-serif; -webkit-font-smoothing: antialiased; }
  main { max-width: 460px; margin: 12vh auto 0; padding: 0 22px; }
  .eyebrow { display: inline-flex; align-items: center; gap: 10px; color: #46615c; font-size: 11px; text-transform: uppercase; font-weight: 700; letter-spacing: .04em; text-decoration: none; }
  .eyebrow span { display: inline-block; height: 1px; width: 29px; background: #ad6a49; }
  h1 { font: 450 40px/1.05 "Newsreader", Georgia, serif; letter-spacing: -.04em; margin: 10px 0 6px; }
  h1 b { color: #ad6a49; font-weight: 450; }
  p { color: #646f6d; margin: 0 0 18px; }
  form { display: flex; flex-wrap: wrap; gap: 10px; }
  input[type=password] { flex: 1 1 220px; font: inherit; padding: 10px 12px; border: 1px solid #bac7c0; border-radius: 2px; background: #fffefa; color: #253438; }
  input[type=password]:focus { outline: none; border-color: #ad6a49; box-shadow: 0 0 0 3px rgba(173,106,73,.2); }
  button { font: inherit; font-weight: 600; padding: 10px 20px; border: 0; background: #253438; color: #f9f8f4; cursor: pointer; }
  button:hover { background: #3d595a; }
  button:disabled { opacity: .6; cursor: default; }
  label { flex-basis: 100%; color: #646f6d; font-size: 13.5px; }
  .msg { color: #a16244; font-weight: 600; min-height: 1.6em; margin-top: 12px; }
</style>
</head>
<body>
<main id="gate" hidden>
<a class="eyebrow" href="/"><span></span>adarsharon.com</a>
<h1>${title.split(/ [—–-] | &mdash; /)[0]}<b>.</b></h1>
<p>This page is private. Enter the password to open it.</p>
<form id="f">
  <input type="password" id="pw" autocomplete="current-password" placeholder="Password" required>
  <button id="go">Open</button>
  <label><input type="checkbox" id="rem" checked> Remember this device for a year</label>
</form>
<p class="msg" id="msg" role="alert"></p>
</main>
<script>
// The page is stored encrypted (AES-256-GCM, key from the password by PBKDF2-SHA256);
// it is decrypted in the browser and never sent anywhere.
const P = ${P};
const STORE = ${JSON.stringify(storeKey)};
const bin = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const show = async raw => {
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
  const html = new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bin(P.iv) }, key, bin(P.data)));
  window.pageKey = raw; window.pageSalt = P.salt;      // for the settings at the bottom of /pages
  document.open(); document.write(html); document.close();
};
(async () => {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) || "null");
    if (saved && saved.exp > Date.now()) { await show(bin(saved.key)); return; }
  } catch { try { localStorage.removeItem(STORE); } catch {} }
  document.getElementById("gate").hidden = false;
  document.getElementById("pw").focus();
})();
document.getElementById("f").addEventListener("submit", async e => {
  e.preventDefault();
  const go = document.getElementById("go"), msg = document.getElementById("msg");
  go.disabled = true; msg.textContent = "Opening…";
  try {
    const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(document.getElementById("pw").value), "PBKDF2", false, ["deriveBits"]);
    const raw = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: bin(P.salt), iterations: P.iter }, material, 256));
    try { await crypto.subtle.decrypt({ name: "AES-GCM", iv: bin(P.iv) }, await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]), bin(P.data)); }
    catch { msg.textContent = "Wrong password."; go.disabled = false; return; }
    if (document.getElementById("rem").checked) {
      try { localStorage.setItem(STORE, JSON.stringify({ key: btoa(String.fromCharCode(...raw)), exp: Date.now() + 365 * 864e5 })); } catch {}
    }
    await show(raw);
  } catch { msg.textContent = "This browser could not open the page."; go.disabled = false; }
});
</script>
</body>
</html>
`;
  fs.writeFileSync(b, page); console.log("locked", a, "→", b, `(${page.length} bytes)`);
}
