// A fake of the owner-private routes (rw-owner-private-view), for the "Only me" tab and the Research screen's private jobs
// (rwr-lib-private): the vitest suites and the e2e stub (e2e/private.stub.mjs) drive THIS one, so the two cannot drift. It copies
// the real routes (docker/workbench/src/contracts/routes/private.ts, repo/private.ts, schemas/private.ts) as the app sees them:
//   GET /workbench/contract/private/claims?q=&kind=all|private|mixed&source_id=&before=&limit=   newest first (created_at, then id),
//        limit default 50 and at most 200, `next` = an opaque cursor (base64url of "<created_at>|<id>") whenever the page is FULL
//        (so the last page can be empty with next null), a cursor that does not parse is ignored (the first page), no count anywhere
//   GET /workbench/contract/private/claims/<id>                   one claim, or the unknown-id 404 { error: "not found" }
//   GET /workbench/contract/private/sources?q=&mode=text|semantic&kind=all|email|podcast&limit=   best first, limit default 20, at most
//        50, q of at least 2 characters else no hits, ONE ROW PER MATCHING CHUNK (a source can appear several times), no `next`, no
//        count; semantic mode is 503 "search is not available" (no embedder in the fake, as in a lab without a key)
//   GET /workbench/contract/private/sources/list?kind=all|email|podcast&before=&limit=   (rw-private-sources-list) the owner's moved sources,
//        ONE ROW PER SOURCE { id, title, kind, created_at, snippet } newest first (created_at, then id), limit default 50 and at most 200
//        (1 to 4 digits, else 400), `next` as claims (set whenever the page is full), kind all includes "other", an unknown kind is all, a
//        cursor that does not parse is ignored, no count or total; anyone who is not a planted owner gets { private, sources: [], next: null }
//   GET /workbench/contract/private/jobs?before=&limit=            as claims (default 50, at most 200)
//   GET /workbench/contract/private/jobs/<id>                      the job's own text, or the unknown-id 404
// Every answer is `Cache-Control: no-store, private` and says `private: true`. Whose: ONLY the caller's own rows. Anyone who is not a
// planted owner - another person, a non-owner admin, a service - gets the EMPTY answer (a list) or the 404, with no count, exactly
// as the server's privateEligible() gate does (sign-in off: no `sign_in_required` flag; opts.signIn turns it on).
// Also copied (attempt 2, from the tester's drift list): the text search (init-owner-private-view.sql owner_private_source_text) is
// websearch_to_tsquery('simple') over title + ' ' + chunk: WHOLE words (letters and digits), ANY order, all of them (AND), the title
// counts, NO prefix match; a snippet is one fragment of at most 30 words with a marker pair around EACH matched word and none when only
// the title matched; a moved source with no chunk is searched on its own body and answers idx -1; hits are ordered rank desc, created_at
// desc, id, idx; `limit` must be 1 to 4 digits (else 400); a service caller is the seam's 403 first (person "service"); a non-GET is the
// framework's own 404 (`{ error: "not found" }`, no cache header); the claims `q` is trimmed; a source can be of kind "other".
// DELIBERATELY NOT copied: Postgres's tokenizer keeps e-mail addresses, URLs and hyphenated forms as extra tokens, and websearch syntax
// (quoted phrases, `or`, a leading `-`) is read as plain words here; ts_rank is a stand-in (the number of query words found in the title
// and the chunk) - only its ORDER matters to the page; ts_headline's choice of fragment is "from a few words before the first match".
import { PEOPLE } from "./docs-fake.mjs";
import { SRC_PRIVATE_A, PRIVATE_MARKER, PRIVATE_SRC_MARKER } from "./library-fake.mjs";

export const PRIV_CLAIM_PRIVATE = 160; // alice's own private claims (besides the private-report claim)
export const PRIV_CLAIM_MIXED = 70; // shared claims carrying her private link
export const PRIV_MAIL = 40;
export const PRIV_POD = 35;
export const PRIV_JOBS = 210;
export const PRIV_MARK = "PRIV-ALICE"; // in every planted text of alice's, so a leak is a string match
export const BOB_MARK = "PRIV-BOB";
export const SHARED_GROUNDING = "SHARED-GROUNDING";
export const MAX_CLAIMS_PAGE = 200;

const hex12 = (n) => n.toString(16).padStart(12, "0");
export const CLAIM_ID = (n) => `f5100000-0000-4000-8000-${hex12(n)}`;
export const MSRC_ID = (n) => `f5000000-0000-4000-8000-${hex12(n)}`;
export const JOB_ID = (n) => `f5200000-0000-4000-8000-${hex12(n)}`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AT_RE = /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(\.\d{1,6})?(Z|[+-]\d\d(:?\d\d)?)$/;
const b64u = (s) => Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const NOT_FOUND = { error: "not found" };
const HEAD = { "cache-control": "no-store, private" };

function cursorOf(raw) {
  const t = (raw ?? "").trim();
  if (!/^[A-Za-z0-9_-]{20,120}$/.test(t)) return null;
  let plain;
  try { plain = Buffer.from(t.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"); } catch { return null; }
  const i = plain.indexOf("|");
  const at = plain.slice(0, i), id = plain.slice(i + 1);
  if (i < 0 || !AT_RE.test(at) || !UUID.test(id)) return null;
  return { at, id };
}
const tokens = (t) => (String(t ?? "").toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []);
const LIMIT_RE = /^[0-9]{1,4}$/;
const bad = () => ({ status: 400, body: { error: "invalid request", detail: { issues: ["limit"] } }, headers: HEAD });
// ts_headline stand-in: <= 30 words, a marker pair around each matched word, none when no word of the fragment matches
function headline(body, want) {
  const words = String(body ?? "").split(/\s+/).filter(Boolean);
  const hit = (w) => tokens(w).some((t) => want.has(t));
  const first = words.findIndex(hit);
  const start = first < 0 ? 0 : Math.max(0, first - 5);
  return words.slice(start, start + 30).map((w) => (hit(w) ? `<<HL>>${w}<</HL>>` : w)).join(" ");
}
const clamp = (raw, def, max) => Math.min(max, Math.max(1, parseInt(raw ?? "", 10) || def));
const word = (raw, allowed, def) => (allowed.includes((raw ?? "").trim()) ? (raw ?? "").trim() : def);

// newest first: created_at desc, then id desc; `before` = strictly after the cursor in that order
const newestFirst = (rows) => [...rows].sort((a, b) => (a.cursor_at < b.cursor_at ? 1 : a.cursor_at > b.cursor_at ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
function pageOf(rows, before, n) {
  let r = newestFirst(rows);
  if (before) r = r.filter((x) => x.cursor_at < before.at || (x.cursor_at === before.at && x.id < before.id));
  r = r.slice(0, n);
  const last = r[r.length - 1];
  return { rows: r.map(({ cursor_at, owner, ...x }) => x), next: r.length >= n && last ? b64u(`${last.cursor_at}|${last.id}`) : null };
}

export function createPrivateFake({ now = () => Date.now(), signIn = false } = {}) {
  let claims, msources, jobs, seq;
  const iso = (ms) => new Date(ms).toISOString();
  const reset = () => {
    const t = now();
    claims = []; msources = []; jobs = [];
    // alice's claims: a block of rows that SHARE a created_at (a page boundary can fall inside a tie), the rest one minute apart
    const at = (i) => iso(t - 3600e3 - Math.floor(i / 7) * 60e3); // seven rows per timestamp
    let n = 0;
    const add = (owner, kind, text, extra = {}) => {
      n++;
      const c = { id: CLAIM_ID(n), owner, kind, text, status: "active", epistemic_tag: "sourced", confidence: 0.6, contradicted: false, created_at: at(n), cursor_at: at(n),
        private_sources: [], private_parents: [], shared_sources: [], ...extra };
      claims.push(c);
      return c;
    };
    for (let i = 1; i <= PRIV_CLAIM_PRIVATE; i++) add(PEOPLE.alice.sub, "private", `${PRIV_MARK} private claim ${i}: the courier note says item ${i} is late`,
      { private_sources: i % 5 === 0 ? [{ id: SRC_PRIVATE_A, title: `${PRIVATE_SRC_MARKER} inbox note`, kind: "email", created_at: iso(t - 7200e3) }] : [], private_parents: i % 11 === 0 ? [{ id: CLAIM_ID(1), text: `${PRIV_MARK} parent claim` }] : [] });
    for (let i = 1; i <= PRIV_CLAIM_MIXED; i++) add(PEOPLE.alice.sub, "mixed", `${PRIV_MARK} mixed claim ${i}: a shared claim with my private link`,
      { private_sources: [{ id: MSRC_ID(1), title: `${PRIV_MARK} mail 1`, kind: "email", created_at: iso(t - 7200e3) }],
        shared_sources: [{ id: "b3000000-0000-4000-8000-000000000001", title: `${SHARED_GROUNDING} Source 1`, url: "https://example.org/s1" }] });
    // the claim drawn from alice's private idea report (the library fake's CLAIM_PRIVATE_A text): private, hers alone
    add(PEOPLE.alice.sub, "private", `${PRIVATE_MARKER} the owner's own finding`, { private_sources: [{ id: SRC_PRIVATE_A, title: `${PRIVATE_SRC_MARKER} inbox note`, kind: "email", created_at: iso(t - 7200e3) }] });
    for (let i = 1; i <= 3; i++) add(PEOPLE.bob.sub, "private", `${BOB_MARK} private claim ${i}`);
    // moved sources (email bodies and podcast transcripts)
    seq = 0;
    const src = (owner, kind, title, bodies, content = "") => { seq++; msources.push({ id: MSRC_ID(seq), owner, kind, title, created_at: iso(t - seq * 60e3), bodies, content }); };
    for (let i = 1; i <= PRIV_MAIL; i++) src(PEOPLE.alice.sub, "email", `${PRIV_MARK} mail ${i} quarterly invoice`, [`the quarterly invoice number ${i} is attached`, i <= 5 ? `second part: the invoice total for ${i}` : `ordinary closing words ${i}`]);
    for (let i = 1; i <= PRIV_POD; i++) src(PEOPLE.alice.sub, "podcast", `${PRIV_MARK} podcast ${i} quarterly invoice`, [`episode ${i} talks about the quarterly invoice at length`]);
    src(PEOPLE.bob.sub, "email", `${BOB_MARK} mail quarterly invoice`, ["bob's own quarterly invoice"]);
    src(PEOPLE.alice.sub, "other", `${PRIV_MARK} loose note`, [], "a loose note about the gasket lorry"); // kind other, NO chunk: searched on its own body, idx -1
    msources.push({ id: SRC_PRIVATE_A, owner: PEOPLE.alice.sub, kind: "email", title: `${PRIVATE_SRC_MARKER} inbox note`, created_at: iso(t - 5 * 60e3), content: "", bodies: ["The courier will leave the parcel with the neighbour. PRIVATE-NOTE-BODY stays with its owner."] });
    // alice's seeded research jobs (a block shares a created_at too)
    for (let i = 1; i <= PRIV_JOBS; i++) {
      const a = iso(t - 86400e3 - Math.floor(i / 6) * 30e3);
      jobs.push({ id: JOB_ID(i), owner: PEOPLE.alice.sub, root_job_id: null, created_at: a, cursor_at: a, state: i % 4 === 0 ? "running" : i % 9 === 0 ? "error" : "done",
        query: `${PRIV_MARK} job ${i}: what did the courier say about item ${i}?`,
        result: i % 4 === 0 ? null : { summary: `${PRIV_MARK} result text ${i}` }, progress: { step: "synthesis", n: i }, error: i % 9 === 0 ? `${PRIV_MARK} error text ${i}` : null });
    }
    for (let i = 1; i <= 3; i++) { const a = iso(t - 3600e3 * i); jobs.push({ id: JOB_ID(1000 + i), owner: PEOPLE.bob.sub, root_job_id: null, created_at: a, cursor_at: a, state: "done", query: `${BOB_MARK} job ${i}`, result: { summary: `${BOB_MARK} result` }, progress: null, error: null }); }
  };
  reset();

  const eligible = (person) => {
    const w = PEOPLE[person];
    return w ? w.sub : null; // a planted person is eligible as themselves; an admin who is not the owner, a service, anyone else: nobody
  };
  const ok = (body) => ({ status: 200, body: { private: true, ...body }, headers: HEAD });
  const empty = (key, extra = {}) => ok({ [key]: [], ...(["claims", "jobs", "sources"].includes(key) ? { next: null } : {}), ...(signIn ? { sign_in_required: true } : {}), ...extra });
  const nf = () => ({ status: 404, body: NOT_FOUND, headers: HEAD });

  function handle(person, method, url) {
    const u = new URL(url, "http://x");
    const p = u.pathname;
    const PRE = "/workbench/contract/private/";
    if (!p.startsWith(PRE)) return null;
    if (person === "service") return { status: 403, body: { error: "a service has no user front end; sign in as a user" } }; // the seam's USER_ONLY, before any route
    if (method !== "GET") return { status: 404, body: NOT_FOUND }; // no such route: the framework's own 404, not the route's no-store one
    for (const k of ["limit"]) { const v = u.searchParams.get(k); if (v !== null && !LIMIT_RE.test(v)) return bad(); }
    const sub = eligible(person);
    const rest = p.slice(PRE.length);
    const q = (k) => u.searchParams.get(k);
    if (rest === "claims") {
      if (!sub) return empty("claims");
      const n = clamp(q("limit") ?? undefined, 50, 200);
      const src = q("source_id");
      if (src && !UUID.test(src)) return ok({ claims: [], next: null });
      const text = (q("q") ?? "").trim().slice(0, 200).toLowerCase();
      const kind = word(q("kind") ?? undefined, ["all", "private", "mixed"], "all");
      const mine = claims.filter((c) => c.owner === sub && (kind === "all" || c.kind === kind) && (!text || c.text.toLowerCase().includes(text)) && (!src || c.private_sources.some((s) => s.id === src)));
      const pg = pageOf(mine, cursorOf(q("before") ?? undefined), n);
      return ok({ claims: pg.rows, next: pg.next });
    }
    let m = /^claims\/([^/]+)$/.exec(rest);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const c = sub && UUID.test(id) ? claims.find((x) => x.id === id && x.owner === sub) : null;
      if (!c) return nf();
      const { cursor_at, owner, ...claim } = c;
      return ok({ claim });
    }
    if (rest === "sources/list") {
      if (!sub) return empty("sources");
      const n = clamp(q("limit") ?? undefined, 50, 200);
      const kind = word(q("kind") ?? undefined, ["all", "email", "podcast"], "all");
      const mine = msources.filter((s) => s.owner === sub && (kind === "all" || s.kind === kind))
        .map((s) => ({ id: s.id, title: s.title, kind: s.kind, created_at: s.created_at, cursor_at: s.created_at, snippet: String((s.bodies[0] ?? s.content) ?? "").replace(/\s+/g, " ").trim().slice(0, 160) }));
      const pg = pageOf(mine, cursorOf(q("before") ?? undefined), n);
      return ok({ sources: pg.rows, next: pg.next });
    }
    if (rest === "sources") {
      const mode = word(q("mode") ?? undefined, ["text", "semantic"], "text");
      if (!sub) return ok({ mode, hits: [], ...(signIn ? { sign_in_required: true } : {}) });
      const text = (q("q") ?? "").trim().slice(0, 200);
      const kind = word(q("kind") ?? undefined, ["all", "email", "podcast"], "all");
      const n = clamp(q("limit") ?? undefined, 20, 50);
      if (text.length < 2) return ok({ mode, hits: [] });
      if (mode === "semantic") return { status: 503, body: { error: "search is not available" }, headers: HEAD };
      const want = new Set(tokens(text));
      const hits = [];
      if (want.size === 0) return ok({ mode, hits: [] });
      for (const s of msources) {
        if (s.owner !== sub || (kind !== "all" && s.kind !== kind)) continue;
        const parts = s.bodies.length ? s.bodies.map((b, idx) => ({ b, idx })) : [{ b: s.content, idx: -1 }];
        for (const { b, idx } of parts) {
          const have = tokens(s.title + " " + b); // title + chunk: whole words, any order, all of them, no prefix
          if (![...want].every((w) => have.includes(w))) continue;
          const rank = have.filter((w) => want.has(w)).length;
          hits.push({ source_id: s.id, title: s.title, kind: s.kind, created_at: s.created_at, idx, snippet: headline(b, want), score: rank });
        }
      }
      hits.sort((a, b) => b.score - a.score || (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0) || (a.source_id < b.source_id ? -1 : a.source_id > b.source_id ? 1 : 0) || a.idx - b.idx);
      return ok({ mode, hits: hits.slice(0, n) });
    }
    if (rest === "jobs") {
      if (!sub) return empty("jobs");
      const n = clamp(q("limit") ?? undefined, 50, 200);
      const pg = pageOf(jobs.filter((j) => j.owner === sub), cursorOf(q("before") ?? undefined), n);
      return ok({ jobs: pg.rows.map(({ result, progress, error, ...j }) => j), next: pg.next });
    }
    m = /^jobs\/([^/]+)$/.exec(rest);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const j = sub && UUID.test(id) ? jobs.find((x) => x.id === id && x.owner === sub) : null;
      if (!j) return nf();
      return ok({ job: { id, query: j.query, result: j.result, progress: j.progress, error: j.error } });
    }
    return nf();
  }

  return {
    handle, reset,
    // test and stub controls (not routes)
    ownerRows(person) { const sub = PEOPLE[person]?.sub; return { claims: claims.filter((c) => c.owner === sub).map((c) => c.id), jobs: jobs.filter((j) => j.owner === sub).map((j) => j.id), sources: msources.filter((s) => s.owner === sub).map((s) => s.id) }; },
    plantClaims(person, k, text = "extra") { const sub = PEOPLE[person].sub; const t = now(); for (let i = 0; i < k; i++) { const at = iso(t + (i + 1) * 1000); claims.push({ id: CLAIM_ID(100000 + claims.length), owner: sub, kind: "private", text: `${text} ${i}`, status: "active", epistemic_tag: "sourced", confidence: 0.5, contradicted: false, created_at: at, cursor_at: at, private_sources: [], private_parents: [], shared_sources: [] }); } },
    // k more moved sources for `person`, in groups of `tie` that share one created_at (a page boundary can fall inside a tie), newer than the planted ones
    plantSources(person, k, { tie = 4, kind = "mixed", text = "planted" } = {}) {
      const sub = PEOPLE[person].sub; const t = now();
      for (let i = 0; i < k; i++) {
        seq++;
        const kd = kind === "mixed" ? (i % 2 === 0 ? "email" : "podcast") : kind;
        msources.push({ id: MSRC_ID(50000 + seq), owner: sub, kind: kd, title: `${person === "alice" ? PRIV_MARK : BOB_MARK} ${text} ${i + 1}`, created_at: iso(t + 3600e3 + Math.floor(i / tie) * 1000), bodies: [`${text} body of source ${i + 1}`], content: "" });
      }
    },
    // exactly k moved sources for `person` (every other one of theirs is removed first); the claims and jobs are left as they are
    setSources(person, k, o) { const sub = PEOPLE[person].sub; msources = msources.filter((s) => s.owner !== sub); this.plantSources(person, k, o); },
    dropAll(person) { const sub = PEOPLE[person].sub; claims = claims.filter((c) => c.owner !== sub); jobs = jobs.filter((j) => j.owner !== sub); msources = msources.filter((s) => s.owner !== sub); },
  };
}
