// Takes in items sent to the groceries list from outside (the iPad's automation, which forwards what Siri was told)
// and files them where the groceries page picks them up. Run by .github/workflows/groceries.yml.
// The items are encrypted to the list's public key before they are saved, so only the list can read them;
// this script never prints them, because the run's log is public.
import { webcrypto as crypto } from "node:crypto";
import fs from "node:fs";

const api = (process.env.GITHUB_API_URL || "https://api.github.com") + "/repos/" + process.env.GITHUB_REPOSITORY;
const BRANCH = "groceries-data", DATA = "groceries/data.json", INBOX = "groceries/inbox/";
const payload = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")).client_payload || {};
// { "text": "milk\neggs" } (one item per line) or { "items": ["milk", "eggs"] }
const items = [...(Array.isArray(payload.items) ? payload.items : []), ...String(payload.text ?? "").split(/\r?\n/)]
  .map(s => String(s).replace(/\s+/g, " ").trim().slice(0, 200)).filter(Boolean).slice(0, 200);
if (!items.length) { console.log("nothing to add"); process.exit(0); }

const call = (path, opts = {}) => fetch(api + path, { ...opts, headers: { Authorization: "Bearer " + process.env.GITHUB_TOKEN, Accept: opts.accept || "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", ...(opts.body ? { "Content-Type": "application/json" } : {}) } });
const list = await call(`/contents/${DATA}?ref=${BRANCH}`, { accept: "application/vnd.github.raw+json" });
if (list.status === 404) { console.error("the groceries list has not been set up yet"); process.exit(1); }
if (!list.ok) { console.error(`could not read the list (${list.status})`); process.exit(1); }
const { inboxKey } = await list.json();

const b64 = u => Buffer.from(u).toString("base64"), curve = { name: "ECDH", namedCurve: "P-256" };
const recipient = await crypto.subtle.importKey("jwk", inboxKey, curve, false, []);
const eph = await crypto.subtle.generateKey(curve, true, ["deriveKey"]);
const key = await crypto.subtle.deriveKey({ name: "ECDH", public: recipient }, eph.privateKey, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
const iv = crypto.getRandomValues(new Uint8Array(12));
const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify({ items, at: Date.now() })));
const epk = await crypto.subtle.exportKey("jwk", eph.publicKey);
// the name sorts by time, so batches are taken in the order they came
const id = new Date().toISOString().replace(/[-:.]/g, "") + "-" + Buffer.from(crypto.getRandomValues(new Uint8Array(6))).toString("hex");
const content = b64(Buffer.from(JSON.stringify({ v: 1, epk, iv: b64(iv), ct: b64(new Uint8Array(ct)) })));

for (let attempt = 1; ; attempt++) {
  const r = await call(`/contents/${INBOX}${id}.json`, { method: "PUT", body: JSON.stringify({ message: "Update data", branch: BRANCH, content }) });
  if (r.ok) break;
  if (attempt === 6 || ![409, 422, 500, 502, 503].includes(r.status)) { console.error(`could not save the items (${r.status})`); process.exit(1); }
  await new Promise(done => setTimeout(done, 1500 * attempt));      // the list was being saved at the same moment: try again
}
console.log(`added ${items.length} item(s)`);
