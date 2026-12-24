/*
 * New Papers: adarsharon.com/arxiv
 *
 * Runs entirely in the browser; every page load fetches fresh data from INSPIRE:
 *   1. the newest papers citing INSPIRE author INSPIRE_AUTHOR_ID;
 *   2. all hep-th papers from the last DAYS_BACK days, including those
 *      cross-listed to hep-th, of which only those with at least one followed
 *      author are shown.
 * The followed authors are listed in followed_authors.json next to this file
 * (the page links to GitHub's editor for it). Followed authors are shown in bold,
 * and items first seen on this visit are marked as new.
 *
 * Browser version of the PythonAnywhere app flask_app.py (moved here Nov 2026);
 * the author matching below follows the Python code line by line.
 */
"use strict";

const INSPIRE_AUTHOR_ID = "Adar.Sharon.1";
const INSPIRE_PROFILE_URL = "https://inspirehep.net/authors/1683407";
const AUTHORS_FILE = "/projects/arxiv/followed_authors.json";
const DAYS_BACK = 30;
const NUM_CITATIONS = 3;
const INSPIRE_PAGE_SIZE = 100;       // small pages, fetched in parallel: INSPIRE serves them much faster than one big page
const INSPIRE_MAX_PARALLEL = 10;     // at most this many page requests (stays under INSPIRE's rate limit)
const INSPIRE_API = "https://inspirehep.net/api/literature";
const REQUEST_TIMEOUT_MS = 30000;
const EDIT_AUTHORS_URL = "https://github.com/adarsharon/adarsharon.github.io/edit/main/projects/arxiv/followed_authors.json";

// "New since your last visit": this browser remembers when it first saw each paper and
// citation (localStorage). Loads less than VISIT_GAP_MS apart count as one visit, so a
// reload keeps the markers; an item is new if this visit is the first time it was seen.
const STATE_KEY = "arxiv-tracker-v1";
const VISIT_GAP_MS = 30 * 60 * 1000;
const SEEN_KEEP_MS = 90 * 86400000;
// The lists shown last time, kept in this browser: shown at once on the next visit while INSPIRE
// answers (which takes a few seconds), and kept on screen if INSPIRE can't be reached.
const VIEW_KEY = "arxiv-tracker-view-v1";
const VIEW_KEEP_MS = 30 * 86400000;

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

function cleanText(value) {
  if (value === null || value === undefined || value === "" || value === false) return "";
  return String(value).split(/\s+/).filter(Boolean).join(" ");
}

function normalizeNameText(value) {
  let v = String(value).normalize("NFKD").replace(/\p{Mn}/gu, "");
  v = v.replace(/[^A-Za-z0-9]+/g, " ");
  return v.toLowerCase().split(/\s+/).filter(Boolean).join(" ");
}

function nameTokens(value) {
  const n = normalizeNameText(value);
  return n ? n.split(" ") : [];
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
}

const pad2 = (n) => String(n).padStart(2, "0");

// ---------------------------------------------------------------------------
// Author matching (full names, initials allowed)
// ---------------------------------------------------------------------------

function trackedAuthorCandidatesFromCode(code) {
  const parts = code.split("_").map(normalizeNameText).filter(Boolean);
  if (parts.length < 2) return [];
  // A part can hold several words: a compound surname such as Parra-Martinez becomes
  // "parra martinez", and then the whole surname has to match, not only its last word.
  const cand = (surnamePart, given) => {
    const surname = surnamePart.split(" ");
    return { last: surname[surname.length - 1], surname, given, source: code };
  };
  const candidates = [cand(parts[0], parts.slice(1)), cand(parts[parts.length - 1], parts.slice(0, -1))];
  const unique = [], seen = new Set();
  for (const c of candidates) {
    const key = JSON.stringify([c.surname, c.given]);
    if (!seen.has(key)) { seen.add(key); unique.push(c); }
  }
  return unique;
}

function buildTrackedAuthorCandidates(authors, aliases) {
  const candidates = [];
  for (const author of authors) {
    const codes = [author].concat((aliases && aliases[author]) || []);
    for (const code of codes) candidates.push(...trackedAuthorCandidatesFromCode(code));
  }
  const unique = [], seen = new Set();
  for (const c of candidates) {
    const key = JSON.stringify([c.surname, c.given, c.source]);
    if (!seen.has(key)) { seen.add(key); unique.push(c); }
  }
  return unique;
}

function parseAuthorName(name) {
  name = cleanText(name);
  if (!name) return null;
  if (name.includes(",")) {
    const i = name.indexOf(",");
    const lastTokens = nameTokens(name.slice(0, i));
    const givenTokens = nameTokens(name.slice(i + 1));
    if (!lastTokens.length) return null;
    return { last: lastTokens[lastTokens.length - 1], surname: lastTokens, given: givenTokens };
  }
  const tokens = nameTokens(name);  // "First Last" form: the surname is some tail of the tokens
  if (!tokens.length) return null;
  if (tokens.length === 1) return { last: tokens[0], surname: tokens, given: [] };
  return { last: tokens[tokens.length - 1], surname: tokens, given: tokens.slice(0, -1) };
}

function tokenMatches(expected, seen) {
  if (expected === seen) return true;
  if (expected.length === 1 && seen.startsWith(expected)) return true;
  if (seen.length === 1 && expected.startsWith(seen)) return true;
  return false;
}

function givenNamesMatch(expected, seen) {
  if (!expected.length) return true;
  if (!seen.length) return false;
  if (!tokenMatches(expected[0], seen[0])) return false;
  if (expected.length === 1 || seen.length === 1) return true;
  const shared = Math.min(expected.length, seen.length);
  for (let i = 0; i < shared; i++) {
    if (!tokenMatches(expected[i], seen[i])) return false;
  }
  if (seen.length < expected.length) return seen.every((t) => t.length === 1);
  return true;
}

function endsWith(tokens, tail) {
  return tail.length <= tokens.length && tail.every((t, i) => tokens[tokens.length - tail.length + i] === t);
}

function authorMatches(tracked, actual) {
  return tracked.last === actual.last &&
    (tracked.surname.length < 2 || endsWith(actual.surname, tracked.surname)) &&
    givenNamesMatch(tracked.given, actual.given);
}

function findMatchingTrackedAuthors(authorsList, candidates) {
  const matches = [];
  for (const authorName of authorsList) {
    const actual = parseAuthorName(authorName);
    if (actual === null) continue;
    for (const tracked of candidates) {
      if (authorMatches(tracked, actual)) { matches.push(cleanText(authorName)); break; }
    }
  }
  const seen = new Set(), unique = [];
  for (const m of matches) {
    const key = normalizeNameText(m);
    if (!seen.has(key)) { seen.add(key); unique.push(m); }
  }
  return unique;
}

// ---------------------------------------------------------------------------
// INSPIRE records -> papers and citations
// ---------------------------------------------------------------------------

function parseInspireDate(value, nowMs) {
  value = cleanText(value);
  const patterns = [/^(\d{4})-(\d{1,2})-(\d{1,2})$/, /^(\d{4})-(\d{1,2})$/, /^(\d{4})$/];
  for (const re of patterns) {
    const m = value.match(re);
    if (!m) continue;
    const y = +m[1], mo = m[2] ? +m[2] : 1, d = m[3] ? +m[3] : 1;
    const ms = Date.UTC(y, mo - 1, d);
    const back = new Date(ms);
    if (back.getUTCFullYear() === y && back.getUTCMonth() === mo - 1 && back.getUTCDate() === d) return ms;
  }
  return nowMs;  // missing or unreadable date: treated as "now", as in the Python version
}

function formatDot(ms) {
  const d = new Date(ms);
  return d.getUTCFullYear() + "." + pad2(d.getUTCMonth() + 1) + "." + pad2(d.getUTCDate());
}

function firstTitle(md) {
  const titles = md.titles || [];
  if (!titles.length) return "No title";
  return "title" in titles[0] ? titles[0].title : "No title";
}

function getFirstArxivId(md) {
  for (const e of md.arxiv_eprints || []) {
    const v = cleanText(e.value || "");
    if (v) return v;
  }
  return "";
}

function processRecentPapers(data, candidates, nowMs) {
  const papers = [];
  for (const hit of (data.hits && data.hits.hits) || []) {
    const md = hit.metadata || {};
    const authorsList = [];
    for (const a of md.authors || []) {
      const fullName = cleanText(a.full_name || "");
      if (fullName) authorsList.push(fullName);
    }
    const matched = findMatchingTrackedAuthors(authorsList, candidates);
    if (!matched.length) continue;
    const arxivId = getFirstArxivId(md);
    const recordId = "control_number" in md ? md.control_number : (hit.id || "");
    papers.push({
      title: cleanText(firstTitle(md)),
      authors: authorsList,
      matched_authors: matched,
      published: parseInspireDate(md.earliest_date || "", nowMs),
      id: arxivId ? "https://arxiv.org/abs/" + arxivId : "https://inspirehep.net/literature/" + recordId,
      arxiv_id: arxivId ? arxivId : String(recordId),
    });
  }
  papers.sort((a, b) => b.published - a.published);  // stable: ties keep INSPIRE order
  return papers;
}

function processCitations(data) {
  const out = [];
  for (const hit of (data.hits && data.hits.hits) || []) {
    const md = hit.metadata || {};
    const authorsData = md.authors || [];
    let authors = authorsData.slice(0, 5).map((a) => a.full_name || "");
    if (authorsData.length > 5) authors.push("et al.");
    out.push({
      title: cleanText(firstTitle(md)),
      authors: authors.map(cleanText).filter(Boolean),
      date: md.earliest_date || "",
      record_id: md.control_number || "",
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Math in titles: TeX between $ signs is set by KaTeX (in katex/ next to this file, loaded only
// when a title needs it), MathML from journals is passed on to the browser. Anything that can't be
// read stays as it was written.
// ---------------------------------------------------------------------------

const TEX = /\$\$([\s\S]+?)\$\$|\$((?:\\[\s\S]|[^$\\])+)\$|\\\(([\s\S]+?)\\\)/g;
const MATHML = /<((?:mml:)?math)\b[\s\S]*?<\/\1\s*>/gi;
const MATHML_TAGS = new Set("math mrow mi mn mo mtext mspace msub msup msubsup mover munder munderover mfrac msqrt mroot mstyle mpadded mphantom mtable mtr mtd".split(" "));
const ACCENTS = { "'": "\u0301", "`": "\u0300", "^": "\u0302", '"': "\u0308", "~": "\u0303" };

function hasTex(title) { return String(title).search(TEX) >= 0; }

function plainTitleHtml(text) {
  const t = text.replace(/\\(['`^"~])\s*(?:\{\\?([A-Za-z])\}|([A-Za-z]))/g, (_, a, x, y) => ((x || y) + ACCENTS[a]).normalize("NFC"))
    .replace(/\\([$%&#_])/g, "$1");
  let html = escapeHtml(t);
  for (const tag of ["sub", "sup", "i", "em", "b"]) {   // journals also use simple HTML
    const pair = new RegExp("&lt;" + tag + "&gt;((?:(?!&lt;/?" + tag + "&gt;)[\\s\\S])*)&lt;/" + tag + "&gt;", "gi");
    html = html.replace(pair, "<" + tag + ">$1</" + tag + ">");
  }
  return html;
}

function mathmlHtml(source) {
  let open = 0, out = "";
  for (const part of source.split(/(<[^>]*>)/)) {
    const m = /^<(\/?)(?:mml:)?([a-z]+)\b[^>]*?(\/?)>$/i.exec(part);
    if (!m) { out += part.replace(/&(?!#?\w+;)/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); continue; }
    const tag = m[2].toLowerCase();
    if (!MATHML_TAGS.has(tag)) continue;
    if (m[3]) { out += "<" + tag + "></" + tag + ">"; continue; }
    open += m[1] ? -1 : 1;
    if (open < 0) return null;
    out += "<" + m[1] + tag + ">";
  }
  return open === 0 ? out : null;
}

function texHtml(source, tex) {
  const katex = globalThis.katex;
  if (!katex) return escapeHtml(source);
  try { return katex.renderToString(tex, { throwOnError: true, strict: "ignore", trust: false }); }
  catch (_) { return escapeHtml(source); }
}

function titleHtml(title) {
  const pieces = (text, re, found, rest) => {
    let out = "", at = 0;
    for (const m of text.matchAll(re)) { out += rest(text.slice(at, m.index)) + found(m); at = m.index + m[0].length; }
    return out + rest(text.slice(at));
  };
  return pieces(String(title), MATHML, (m) => mathmlHtml(m[0]) || escapeHtml(m[0].replace(/<[^>]*>/g, "")),
    (text) => pieces(text, TEX, (m) => texHtml(m[0], m[1] || m[2] || m[3]), plainTitleHtml));
}

let mathLoading = null;
function loadMath() {   // resolves when KaTeX is there, or after 4 s or an error without it
  if (globalThis.katex) return Promise.resolve();
  return mathLoading || (mathLoading = new Promise((done) => {
    const css = document.createElement("link");
    css.rel = "stylesheet"; css.href = "/projects/arxiv/katex/katex.min.css?v=0.19.1";
    const js = document.createElement("script");
    js.src = "/projects/arxiv/katex/katex.min.js?v=0.19.1";
    let left = 2;
    const one = () => { if (--left === 0) done(); };
    css.onload = js.onload = one;
    css.onerror = js.onerror = () => { mathLoading = null; done(); };
    setTimeout(done, 4000);
    document.head.append(css, js);
  }));
}

// ---------------------------------------------------------------------------
// HTML
// ---------------------------------------------------------------------------

function formatAuthorName(author) {
  author = cleanText(author);
  if (!author.includes(",")) return author;
  const i = author.indexOf(",");
  const last = cleanText(author.slice(0, i)), given = cleanText(author.slice(i + 1));
  if (!last || !given) return author;
  return given + " " + last;
}

// Author list with the followed authors in bold.
function formatAuthorsHtml(list, matched) {
  const followed = new Set((matched || []).map(normalizeNameText));
  return list.map((a) => {
    const name = formatAuthorName(a);
    if (!name) return "";
    return followed.has(normalizeNameText(cleanText(a))) ? "<strong>" + escapeHtml(name) + "</strong>" : escapeHtml(name);
  }).filter(Boolean).join("; ");
}

const NEW_LABEL = '<span class="new-label">New</span>';
const ext = (url) => 'href="' + escapeHtml(url) + '" target="_blank" rel="noopener"';

function paperKey(p) { return "p:" + p.arxiv_id; }
function citationKey(c) { return "c:" + c.record_id; }

function formatPaperHtml(p, isNew) {
  return '<li class="item' + (isNew ? " new" : "") + '">' +
    '<div class="item-top"><a class="paper-id" ' + ext(p.id) + '>' + escapeHtml(p.arxiv_id) + '</a>' +
    '<span class="date">' + escapeHtml(formatDot(p.published)) + '</span>' + (isNew ? NEW_LABEL : "") + '</div>' +
    '<a class="title" ' + ext(p.id) + '>' + titleHtml(p.title) + '</a>' +
    '<div class="authors">' + formatAuthorsHtml(p.authors, p.matched_authors) + '</div></li>';
}

function formatCitationHtml(c, isNew) {
  const dateStr = c.date ? c.date.slice(0, 10).replace(/-/g, ".") : "Unknown date";
  const link = c.record_id ? "https://inspirehep.net/literature/" + c.record_id : "https://inspirehep.net/literature";
  const lastNames = c.authors.map((a) => (a === "et al." ? "et al." : a.split(",")[0].trim()));
  // one line: date, title, authors (wraps only when the title is too long)
  return '<li class="item cite' + (isNew ? " new" : "") + '">' +
    '<span class="date">' + escapeHtml(dateStr) + '</span><span class="cite-body">' + (isNew ? NEW_LABEL : "") +
    '<a class="title" ' + ext(link) + '>' + titleHtml(c.title) + '</a>' +
    (lastNames.length ? '<span class="authors">' + escapeHtml(lastNames.join(", ")) + '</span>' : "") + '</span></li>';
}

function sectionHead(title, total, nNew, links) {  // total = null: show only the number of new items
  const parts = (total === null ? [] : [String(total)]).concat(nNew ? ['<em>' + nNew + ' new</em>'] : []);
  const count = parts.join(" &middot; ");
  return '<div class="section-head"><h2>' + title + (count ? '<span class="count">' + count + '</span>' : "") + '</h2>' +
    '<div class="head-links">' + links.map(([label, url]) => '<a ' + ext(url) + '>' + label + '&nbsp;<span>&#8599;</span></a>').join("") + '</div></div>';
}

function renderSections(papers, citations, citationError, paperError, newKeys) {
  newKeys = newKeys || new Set();
  const nNewC = citations.filter((c) => newKeys.has(citationKey(c))).length;
  const nNewP = papers.filter((p) => newKeys.has(paperKey(p))).length;
  const out = ['<section class="section">', sectionHead("Citations", null, nNewC, [["INSPIRE profile", INSPIRE_PROFILE_URL]])];
  if (citations.length) out.push('<ul class="list">' + citations.map((c) => formatCitationHtml(c, newKeys.has(citationKey(c)))).join("") + '</ul>');
  else out.push('<p class="empty">' + (citationError ? "Could not load citations: " + escapeHtml(citationError) : "No recent citations found.") + '</p>');
  out.push('</section><section class="section">');
  out.push(sectionHead("Followed authors", papers.length, nNewP, [["Edit list", EDIT_AUTHORS_URL], ["arXiv hep-th", "https://arxiv.org/list/hep-th/new"]]));
  if (papers.length) out.push('<ul class="list">' + papers.map((p) => formatPaperHtml(p, newKeys.has(paperKey(p)))).join("") + '</ul>');
  else out.push('<p class="empty">' + (paperError ? "Could not load papers: " + escapeHtml(paperError) : "No recent papers found.") + '</p>');
  out.push('</section>');
  return out.join("");
}

// ---------------------------------------------------------------------------
// Visit memory (per browser)
// ---------------------------------------------------------------------------

function loadState() {
  try { return JSON.parse(localStorage.getItem(STATE_KEY)) || {}; } catch (_) { return {}; }
}
function saveState(st) {
  try { localStorage.setItem(STATE_KEY, JSON.stringify(st)); } catch (_) { /* private mode etc. */ }
}
function beginVisit(st, now) {
  st.seen = st.seen || {};
  if (!st.lastLoad || now - st.lastLoad > VISIT_GAP_MS) {
    st.prevVisitEnd = st.lastLoad || null;
    st.visitStart = now;
  }
  st.lastLoad = now;
  return st;
}
// Records the keys as seen and returns those that are new on this visit.
function markSeen(st, keys, now) {
  const isNew = new Set();
  for (const k of keys) {
    if (!(k in st.seen)) st.seen[k] = now;
    if (st.prevVisitEnd && st.seen[k] >= st.visitStart) isNew.add(k);
  }
  for (const [k, t] of Object.entries(st.seen)) if (now - t > SEEN_KEEP_MS) delete st.seen[k];
  return isNew;
}
function ago(ms) {
  const min = Math.round(ms / 60000);
  if (min < 1) return "a moment ago";
  if (min < 60) return min + (min === 1 ? " minute" : " minutes") + " ago";
  const h = Math.round(min / 60);
  if (h < 48) return h + (h === 1 ? " hour" : " hours") + " ago";
  return Math.round(h / 24) + " days ago";
}

// ---------------------------------------------------------------------------
// Network (retries on 429/5xx like the Python session did)
// ---------------------------------------------------------------------------

async function fetchJson(url, attempts = 3) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, 800 * 2 ** (i - 1)));
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
      let resp;
      try { resp = await fetch(url, { signal: ctrl.signal }); } finally { clearTimeout(timer); }
      if (resp.ok) return await resp.json();
      lastErr = new Error(new URL(url).host + " returned " + resp.status);
      if (![429, 500, 502, 503, 504].includes(resp.status)) break;
    } catch (e) {
      lastErr = e.name === "AbortError" ? new Error("request timed out") : e;
    }
  }
  throw lastErr;
}

function inspireUrl(params) {
  return INSPIRE_API + "?" + new URLSearchParams(params).toString();
}

function recentPapersUrl(nowMs, page = 1, size = INSPIRE_PAGE_SIZE, fields = "titles,authors.full_name,arxiv_eprints,control_number,earliest_date") {
  const start = new Date(nowMs - DAYS_BACK * 86400000).toISOString().slice(0, 10);
  return inspireUrl({
    q: "arxiv_eprints.categories:hep-th and de > " + start,  // hep-th as primary or cross-list
    sort: "mostrecent",
    size: String(size),
    page: String(page),
    fields,
  });
}

// All pages of the recent-papers query, merged into one INSPIRE-style response.
async function fetchRecentPapers(nowMs) {
  // A one-record request gives the total; then all pages are fetched in parallel.
  // Measured 2026-12-01 for ~1030 papers: about 3 s, against 8-11 s for one 1000-record page.
  const count = await fetchJson(recentPapersUrl(nowMs, 1, 1, "control_number"));
  const total = (count.hits && count.hits.total) || 0;
  const size = Math.max(INSPIRE_PAGE_SIZE, Math.ceil(total / INSPIRE_MAX_PARALLEL));
  const pages = Math.ceil(total / size);
  const all = await Promise.all(Array.from({ length: pages }, (_, i) => fetchJson(recentPapersUrl(nowMs, i + 1, size))));
  // A record added while the pages are being fetched shifts the rest, so one can turn up on two pages.
  const seen = new Set();
  const hits = all.flatMap((d) => (d.hits && d.hits.hits) || []).filter((h) => {
    const id = (h.metadata && h.metadata.control_number) || h.id;
    if (id === undefined || !seen.has(id)) { seen.add(id); return true; }
    return false;
  });
  return { hits: { total, hits } };
}

function citationsUrl() {
  return inspireUrl({
    q: "refersto author " + INSPIRE_AUTHOR_ID,
    sort: "mostrecent",
    size: String(NUM_CITATIONS),
    fields: "titles,authors.full_name,control_number,earliest_date",
  });
}

// ---------------------------------------------------------------------------
// Which arXiv listing INSPIRE has caught up to
// ---------------------------------------------------------------------------
// INSPIRE adds each arXiv listing in one batch, a few hours after arXiv announces it
// (in the evening US Eastern time, Sunday to Thursday). A record created before 20:00
// Eastern belongs to that day's listing; one created later belongs to the next day's;
// weekend days fall back to Friday's. Single stragglers (a late record for an older
// paper) are ignored: a listing counts only once at least LISTING_MIN_RECORDS of its
// recent hep-th records are on INSPIRE.
const LISTING_MIN_RECORDS = 5;
const LISTING_RECENT_DAYS = 10;
const ET_PARTS = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", hourCycle: "h23",
});

function listingDayOf(createdMs) {  // returns the listing's date as a UTC-midnight timestamp
  const p = {};
  for (const { type, value } of ET_PARTS.formatToParts(new Date(createdMs))) p[type] = +value;
  let day = Date.UTC(p.year, p.month - 1, p.day) + (p.hour >= 20 ? 86400000 : 0);
  const wd = new Date(day).getUTCDay();
  if (wd === 6) day -= 86400000;          // Saturday -> Friday's listing
  else if (wd === 0) day -= 2 * 86400000; // Sunday (before the evening announcement) -> Friday's
  return day;
}

// The newest listing INSPIRE has, and when it added it (median creation time of its records).
function inspireListing(data, nowMs) {
  const byDay = new Map();
  for (const hit of (data.hits && data.hits.hits) || []) {
    const created = Date.parse(hit.created || "");
    if (!isFinite(created) || nowMs - created > LISTING_RECENT_DAYS * 86400000) continue;
    const day = listingDayOf(created);
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(created);
  }
  const days = [...byDay.keys()].filter((d) => byDay.get(d).length >= LISTING_MIN_RECORDS).sort((a, b) => b - a);
  if (!days.length) return null;
  const times = byDay.get(days[0]).sort((a, b) => a - b);
  return { day: days[0], added: times[Math.floor(times.length / 2)] };
}

function formatListingLine(listing) {
  const d = new Date(listing.day);
  const date = d.toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "long" }) + ", " +
    d.toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "long" });
  const added = new Date(listing.added).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" })
    .replace(/\s?AM$/, " am").replace(/\s?PM$/, " pm");
  return "INSPIRE is up to date through arXiv's listing for <strong>" + escapeHtml(date) + "</strong>" +
    " (added " + escapeHtml(added) + ").";
}

function utcStamp(ms) {
  const d = new Date(ms);
  return d.getUTCFullYear() + "-" + pad2(d.getUTCMonth() + 1) + "-" + pad2(d.getUTCDate()) +
    " " + pad2(d.getUTCHours()) + ":" + pad2(d.getUTCMinutes());
}

function loadView(nowMs) {
  try {
    const v = JSON.parse(localStorage.getItem(VIEW_KEY));
    return v && nowMs - v.t < VIEW_KEEP_MS && Array.isArray(v.papers) && Array.isArray(v.citations) ? v : null;
  } catch (_) { return null; }
}
function saveView(view) {
  try { localStorage.setItem(VIEW_KEY, JSON.stringify(view)); } catch (_) { /* private mode etc. */ }
}

async function main() {
  const status = document.getElementById("status");
  const results = document.getElementById("results");
  const listingEl = document.getElementById("listing");
  const nowMs = Date.now();
  const st = beginVisit(loadState(), nowMs);
  saveState(st);
  // ?demo-new: also mark the top two papers and citations as New, for display only
  // (what this browser has seen is recorded exactly as on a normal visit).
  const demo = typeof location !== "undefined" && /[?&]demo-new(?:[=&]|$)/.test(location.search);
  let shown = "";
  // Draws the lists and returns the keys that are new on this visit.
  const draw = async (v, citationError, paperError) => {
    if (v.citations.concat(v.papers).some((x) => hasTex(x.title))) await loadMath();
    const newKeys = markSeen(st, v.citations.map(citationKey).concat(v.papers.map(paperKey)), nowMs);
    saveState(st);
    const marked = new Set(newKeys);
    if (demo) {
      v.citations.slice(0, 2).forEach((c) => marked.add(citationKey(c)));
      v.papers.slice(0, 2).forEach((p) => marked.add(paperKey(p)));
    }
    const html = renderSections(v.papers, v.citations, citationError, paperError, marked);
    if (html !== shown) { results.innerHTML = html; shown = html; }
    if (listingEl && v.listing) { listingEl.innerHTML = formatListingLine(v.listing); listingEl.hidden = false; }
    return newKeys;
  };

  const last = loadView(nowMs);
  const view = { t: nowMs, citations: null, papers: null, listing: null };
  let citationError = "", paperError = "";
  const citationsTask = fetchJson(citationsUrl())
    .then((d) => { view.citations = processCitations(d); })
    .catch((e) => { citationError = e.message || String(e); });
  const papersTask = Promise.all([fetchJson(AUTHORS_FILE + "?t=" + nowMs, 1), fetchRecentPapers(nowMs)])
    .then(([cfg, d]) => {
      const candidates = buildTrackedAuthorCandidates(cfg.authors || [], cfg.aliases || {});
      view.papers = processRecentPapers(d, candidates, nowMs);
      try { view.listing = inspireListing(d, nowMs); } catch (_) { view.listing = null; }
    })
    .catch((e) => { paperError = e.message || String(e); });
  if (last) {
    await draw(last, "", "");
    status.textContent = "Showing the lists from " + ago(nowMs - last.t) + " while INSPIRE is checked for new papers…";
  }
  await Promise.all([citationsTask, papersTask]);

  const failed = citationError || paperError;
  if (!failed) saveView(view);
  // a list that couldn't be fetched keeps last time's content
  if (!view.citations) { view.citations = last ? last.citations : []; if (last) citationError = ""; }
  if (!view.papers) { view.papers = last ? last.papers : []; if (last) { paperError = ""; view.listing = last.listing; } }
  const newKeys = await draw(view, citationError, paperError);
  if (failed) {
    status.textContent = "INSPIRE could not be reached (" + failed + ")." +
      (last ? " Showing the lists from " + ago(nowMs - last.t) + "." : "") + " Reload to try again.";
    return;
  }
  let visitNote;
  if (!st.prevVisitEnd) visitNote = " First visit recorded in this browser: from now on, items added since your previous visit are marked new.";
  else if (newKeys.size) visitNote = ' <span class="new-count">' + newKeys.size + " new</span> since your last visit " + ago(nowMs - st.prevVisitEnd) + ".";
  else visitNote = " Nothing new since your last visit " + ago(nowMs - st.prevVisitEnd) + ".";
  if (demo) visitNote += " Demo: the top two items in each list are marked New for display only.";
  status.innerHTML = "Fresh data fetched at " + utcStamp(Date.now()) + " UTC." + visitNote;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    cleanText, normalizeNameText, buildTrackedAuthorCandidates, parseAuthorName, findMatchingTrackedAuthors,
    parseInspireDate, processRecentPapers, processCitations, formatPaperHtml, formatCitationHtml,
    renderSections, recentPapersUrl, citationsUrl, formatDot, fetchRecentPapers, beginVisit, markSeen, ago,
    formatAuthorsHtml, titleHtml, hasTex, listingDayOf, inspireListing, formatListingLine,
  };
}
if (typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", main);
  else main();
}
