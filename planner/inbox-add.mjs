// Add rows to the planner from the repo, without the planner password.
// Each row is encrypted to the planner's public key (planner/inbox.json); only the planner can open it,
// and it adds the rows to the named table the next time it is unlocked.
//
//   node planner/inbox-add.mjs path/to/inbox.json rows.json
//   rows.json: [{ "tab": "Research", "section": "Grants", "cells": ["BSF startup grant", "Feb 1, 2027", "Drafting", "Send budget to Dana"] }, …]
import { webcrypto as crypto } from "node:crypto";
import fs from "node:fs";

const [inboxPath, rowsPath] = process.argv.slice(2);
if (!inboxPath || !rowsPath) { console.error("usage: node inbox-add.mjs planner/inbox.json rows.json"); process.exit(1); }
const inbox = JSON.parse(fs.readFileSync(inboxPath, "utf8"));
if (!inbox.publicKey) { console.error("planner/inbox.json has no public key yet: open the planner once with syncing turned on"); process.exit(1); }
const rows = JSON.parse(fs.readFileSync(rowsPath, "utf8"));
const b64 = u => Buffer.from(u).toString("base64");
const curve = { name: "ECDH", namedCurve: "P-256" };
const recipient = await crypto.subtle.importKey("jwk", inbox.publicKey, curve, false, []);
inbox.items ||= [];
for (const row of rows) {
  if (!row.tab || !row.section || !Array.isArray(row.cells) || !row.cells[0]) throw new Error("each row needs tab, section and cells (first cell not empty)");
  const eph = await crypto.subtle.generateKey(curve, true, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey({ name: "ECDH", public: recipient }, eph.privateKey, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(row)));
  const { d, ...epk } = await crypto.subtle.exportKey("jwk", eph.publicKey);
  inbox.items.push({ id: b64(crypto.getRandomValues(new Uint8Array(12))), created: new Date().toISOString(), epk, iv: b64(iv), ct: b64(new Uint8Array(ct)) });
}
fs.writeFileSync(inboxPath, JSON.stringify(inbox));
console.log(`added ${rows.length} item(s); inbox now holds ${inbox.items.length}`);
