// Change the password of all private pages without a browser (same code as the button on /pages).
//   OLD_PASS=… NEW_PASS=… node tools/change-password.mjs [repo folder]
import fs from "fs"; import path from "path"; import "./site-lock.js";
const repo = process.argv[2] || ".", { OLD_PASS, NEW_PASS } = process.env;
if (!OLD_PASS || !NEW_PASS) throw Error("Set OLD_PASS and NEW_PASS");
const read = async p => { const f = path.join(repo, p); return fs.existsSync(f) ? fs.readFileSync(f, "utf8") : null; };
try {
  const { files } = await SiteLock.changePassword(read, OLD_PASS, NEW_PASS);
  for (const [p, t] of Object.entries(files)) fs.writeFileSync(path.join(repo, p), t);
  console.log("password changed in", Object.keys(files).join(", "));
} catch (e) { console.error(e.message); process.exit(1); }
