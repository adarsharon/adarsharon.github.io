// Password-locked page (used for pages.html).
//   PAGE_PASS=… node tools/private-page.mjs close <source.html> <page.html> — lock source into page
//   PAGE_PASS=… node tools/private-page.mjs open  <page.html> <source.html>             — get the source back
// The page holds only ciphertext: AES-256-GCM with a key from the password (PBKDF2-SHA256, 600k).
// Re-locking keeps the salt, so unlocked devices stay unlocked. The lock screen is in tools/site-lock.js.
import fs from "fs"; import { webcrypto as crypto } from "crypto";
const [cmd, a, b] = process.argv.slice(2), pass = process.env.PAGE_PASS;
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
<link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&family=EB+Garamond:ital,wght@0,400;0,500;1,400;1,500&display=swap" rel="stylesheet">
<style>body { margin: 0; background: #f8f7f3; }</style>
</head>
<body>
<script src="/tools/site-lock.js?v=3"></script>
<script>
// The page is stored encrypted (AES-256-GCM, key from the password by PBKDF2-SHA256);
// it is decrypted in the browser and never sent anywhere.
const P = ${P};
{
  const bin = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  let html;
  SiteLock.start({
    name: ${JSON.stringify(title)}, salt: () => P.salt,
    check: async raw => {
      const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
      html = new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bin(P.iv) }, key, bin(P.data)));
    },
    open: async raw => {
      window.pageKey = raw; window.pageSalt = P.salt;      // for the settings at the bottom of /pages
      document.open(); document.write(html); document.close();
    },
  });
}
</script>
</body>
</html>
`;
  fs.writeFileSync(b, page); console.log("locked", a, "→", b, `(${page.length} bytes)`);
}
