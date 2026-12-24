// Change the password of running/ without a browser.
//   OLD_PASS=… NEW_PASS=… node tools/running-password.mjs <repo folder>
// Only the password's lock on the data key in running/data/core.json changes; the data itself is untouched,
// and devices that chose "remember" stay unlocked.
import fs from "fs"; import { webcrypto as c } from "crypto";
const file = (process.argv[2] || ".") + "/running/data/core.json", { OLD_PASS, NEW_PASS } = process.env;
if (!OLD_PASS || !NEW_PASS) throw Error("Set OLD_PASS and NEW_PASS");
if (NEW_PASS.length < 8) throw Error("Use at least 8 characters");
const un = s => Uint8Array.from(Buffer.from(s, "base64")), b64 = u => Buffer.from(u).toString("base64"), rnd = n => c.getRandomValues(new Uint8Array(n));
const kek = async (p, salt, iterations) => c.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations },
  await c.subtle.importKey("raw", new TextEncoder().encode(p), "PBKDF2", false, ["deriveKey"]), { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
const unwrap = async (w, p) => new Uint8Array(await c.subtle.decrypt({ name: "AES-GCM", iv: un(w.iv) }, await kek(p, un(w.salt), w.iter), un(w.key)));
const core = JSON.parse(fs.readFileSync(file, "utf8"));
let dek; try { dek = await unwrap(core.wraps.pw, OLD_PASS); } catch { console.error("The old password doesn't open the running page. Nothing changed."); process.exit(1); }
await c.subtle.decrypt({ name: "AES-GCM", iv: un(core.iv) }, await c.subtle.importKey("raw", dek, "AES-GCM", false, ["decrypt"]), un(core.ct));   // the key really opens the data
const salt = rnd(16), iv = rnd(12), iter = 600000;
core.wraps.pw = { salt: b64(salt), iter, iv: b64(iv), key: b64(await c.subtle.encrypt({ name: "AES-GCM", iv }, await kek(NEW_PASS, salt, iter), dek)) };
const same = Buffer.compare(Buffer.from(await unwrap(core.wraps.pw, NEW_PASS)), Buffer.from(dek)) === 0;
if (!same) throw Error("check failed; nothing written");
fs.writeFileSync(file, JSON.stringify(core)); console.log("running page: password changed");
