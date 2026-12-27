// A fake of the workbench's back end for the Library shell (rwr-lib-shell): the vitest suite (test/library.test.tsx) and the
// e2e stub (e2e/library.stub.mjs) both drive THIS one, so the two cannot drift. It copies the real routes' behaviour as the
// app sees it:
//   - the account's UI state keys: GET /settings, PUT /settings/<key> (versioned), DELETE /settings/<key>?version= (versioned,
//     a delete is a version, a key's number never goes back): settings/routes.ts, init-ui-state.sql setting_problem /
//     user_setting_set / user_setting_clear. library.recent is a ref_list: at most 24 items, each {kind, id[, locked]} and no
//     other key, kind one of source/claim/topic/gap/document/idea/run, an id an opaque identifier (a document id a documents/
//     path), at most 120 characters, no credential-shaped text, the whole value at most 4096 characters. A stale version is 409.
//   - POST /contract/source-states {ids, urls}: contracts/repo/knowledge.ts sourceStates - a sources row (its lifecycle) or a
//     tombstone ("erased"); a HELD source, an unknown id and anything else is ABSENT from by_id, never a hint; ids are
//     lower-cased and de-duplicated; at most 200.
//   - GET /contract/search?q=&limit=: contracts/repo/knowledge.ts search. A claim drawn from a user's private idea report
//     (research_private_report_claims, private-only) is returned to the OWNER of the marking report and to nobody else
//     (claimVisibleTo in repo/private_claims.ts - the filter rw-private-claim-reads added; the first copy of this fake, from
//     rwr-lib-shell, predated it and returned the planted claim to anyone - rwr-search corrected it, with a test that fails if it
//     returns to anyone again). The caller is the person the stub is serving.
//   - the document's "to place" queue: GET/POST /contract/documents/pending-refs and DELETE .../<id>: contracts/routes/
//     pending_refs.ts, repo/pending_refs.ts, schemas/pending_refs.ts. The body is strict (an unknown field is 400), exactly one
//     of source_id / claim_id (400), the document must be the caller's own LISTED document (404 "no such document", the same
//     answer for another user's), a source must exist in the shared library or be the caller's held source (404 "no such
//     source": a suppressed or cut-loose source is still a source; an erased one is not), a claim must exist (404 "no such
//     claim": ANY claim, a private-report claim included - the real route has no private-report check), the same cite and
//     quote twice is 409 with the row already waiting, a queue holds at most 200 cites (409), another user's row is 404 "no
//     such pending reference".
//   - the one-source screen (rwr-source), each as the real route answers it:
//       GET /contract/sources/<id>/reader   (contracts/routes/source_reader.ts, repo/source_reader.ts): the chunks in order with the
//           section each sits in and the claims placed in them (e2e/source-logic.mjs is the server's own derivation, held to the
//           real files by test/source-drift.test.ts); a claim drawn from a private idea report only to its owner; a PRIVATE (inlet)
//           source only to its owner - anyone else gets the very 404 body a missing source gets; a held source is not served; an
//           erased one (no row) is a 404; a suppressed / cut-loose one is served with its state and state_detail.reason;
//       GET /contract/references/<id>       a shared source: its state and the `source` block (type, domain, family); a private
//           or unknown one falls through (404 in the documents fake);
//       GET /contract/sources/<id>/quality, GET /contract/neighbours?id=content/source/<id>, GET /documents/citations?source_id=
//           (the CALLER's own documents whose links name the source), and POST .../pending-refs/<id>/place (the quote must be
//           a substring of the source text, else 422 "the quote is not in revision N of <id>").
//     A claim cite of a private-report claim that is not the caller's answers 404 "no such claim" (claimVisibleTo, as the real route).
//   - the Discover tab (rwr-lib-discover), each as the real route answers it:
//       GET /contract/neighbours?id=&depth=&limit=   contracts/routes/appendix.ts + contracts/repo/knowledge.ts neighbours: the walk over
//           wiki_pages in BOTH directions (a page's own links and the pages that link to it, at most 200 per step), nodes nearest first
//           then by slug, at most `limit` (default 400, at most 800), `truncated` when the cap was reached; links ({source, target}, NO
//           type) only between returned nodes; the leaf page of a source carries its source's lifecycle, and for a non-admin a hidden
//           (suppressed / cut-loose / erased) source's node is reduced: its title becomes the slug's last segment and `contested` false.
//           A page with an `owner` is that person's own: any other caller does not get it (the fake's stand-in for the server keeping
//           private pages out of wiki_pages and out of its answers; the server's own isolation is its lab's);
//       GET /contract/library/topics?limit=          contracts/routes/library.ts + repo/library.ts topics (added by this item's fix round 1): the
//           library's topics, most sources first, with the exact total; the Discover map is made of them. The step of the neighbours walk above
//           keeps an ARBITRARY 200 (a seeded hash; the real union has no ORDER BY), never the alphabetical first 200;
//       GET /contract/claims?source_id=&limit=      repo/knowledge.ts claims: the claims with an edge to that source, each with `sources`
//           (every edge: edge_id, source_id, edge_type, lifecycle, title) and `edges_by_type`; a claim drawn from a private idea report only
//           to its owner (claimVisibleTo); a source_id that names a hidden or erased source answers like a missing one (count 0) for a
//           non-admin; the title of a hidden source's edge is withheld ("").
// Identity comes from the `person` the caller passes (the stub's mode), never from a body. The fake is not the server: the
// server's own isolation is its lab's (the contract tests).
import { PEOPLE } from "./docs-fake.mjs";
import { chunkText, sectionsFor, placeClaim } from "./source-logic.mjs";

export const KINDS = ["source", "claim", "topic", "gap", "document", "idea", "run"];
export const UI_KEYS = ["ui.locked_document", "ui.last_document", "ui.start_screen", "library.recent"];
// rwr-lib-strip-pin: the person's two Recently viewed settings, as GET /settings returns them (settings/store.ts keyOut: `value` is what
// the person stored, else null, and `default` is the registry's, init-settings-labels.sql): library.recent_size accepts ONLY 5, 8, 10 or
// 15 (validation.options, setting_limits_problem; default 8), library.clear_on_signout a boolean (default false).
export const PREF_KEYS = { "library.recent_size": 8, "library.clear_on_signout": false, "library.show_suggestions": true };
export const RECENT_SIZE_OPTIONS = [5, 8, 10, 15];
// rwr-suggest-key (slot 815, init-show-suggestions.sql): library.show_suggestions, a boolean (default true) judged by setting_problem's generic boolean branch:
// only true or false is stored (null, the text "false", a number, an object, a list: 400). The row is listed with the registry's own words (keyOut's shape) so the
// Settings screen can draw it; the other two PREF_KEYS stay the bare shape the Library reads. noSuggestKey = a server where slot 815 is not applied (not listed, 404).
export const SUGGEST_KEY = "library.show_suggestions";
export const SUGGEST_ROW = {
  tier: "user", type: "boolean", section: "ui", position: 135, label: "Show suggestions",
  help: "On: Insights offers Next to your interests and Edges warming up. Off: both are hidden and Insights says so. Kept with your account, so it stays as you set it in any browser.",
  env: null, read_by: "openbrain-workbench-app Insights (Next to your interests, Edges warming up)", validation: {}, editable: true, tag: "only_you", unit: null, unit_divisor: 1, limits: null,
};
// rwr-lib-timeline (slot 807): the Library time strip's remembered span. A user-tier string key (max 64) judged by the registry's string rules and,
// on top, by the guard trigger of init-timeline-span.sql (timeline_span_problem). `settingProblem` below mirrors both.
export const SPAN_KEY = "library.timeline_span";
export const START_SCREENS = ["home", "research", "chat", "documents", "ideas", "podcasts", "library"];
export const MAX_PER_DOCUMENT = 200;

const hex = (n) => n.toString(16).padStart(2, "0");
// twelve shared, active sources; the marker SRC-SHARED is in every title so a leak is a string match
export const SRC = (n) => `b3000000-0000-4000-8000-0000000000${hex(n)}`;
export const SRC_HIDDEN = "b3000000-0000-4000-8000-0000000000a1"; // suppressed
export const SRC_CUT = "b3000000-0000-4000-8000-0000000000a2"; // unlinked
export const SRC_GONE = "b3000000-0000-4000-8000-0000000000a3"; // erased: only its tombstone is left
export const SRC_HELD_A = "b3000000-0000-4000-8000-0000000000b1"; // alice's held source (a refinery's): not library material
export const CLAIM_SHARED = "c3000000-0000-4000-8000-000000000001";
export const CLAIM_PRIVATE_A = "c3000000-0000-4000-8000-0000000000f1"; // drawn from alice's PRIVATE idea report
export const PRIVATE_MARKER = "CLAIM-PRIVATE-ALICE-REPORT";
// rwr-source: sources with a text. SRC(1) is short (one chunk, three headings); SRC(2) is long (several chunks, overlapping).
export const SRC_PRIVATE_A = "b3000000-0000-4000-8000-0000000000c1"; // alice's PRIVATE (inlet) source: only she reads it
export const PRIVATE_SRC_MARKER = "SRC-PRIVATE-ALICE";
export const HIDDEN_TEXT = "HIDDEN-TEXT-MARKER the suppressed source's own words";
export const CLAIM_TORQUE = "c3000000-0000-4000-8000-0000000000a1"; // verbatim in SRC(1): has a span
export const CLAIM_CREEP = "c3000000-0000-4000-8000-0000000000a2";  // found only by word overlap: no span
export const CLAIM_LOST = "c3000000-0000-4000-8000-0000000000a3";   // in no chunk: unplaced
export const CLAIM_INLET_A = "c3000000-0000-4000-8000-0000000000a4"; // grounded in alice's private source
export const CLAIM_STAGE4 = "c3000000-0000-4000-8000-0000000000a5"; // verbatim in SRC(2), in a later chunk
export const TEXT_1 = [
  "# Flange assembly", "",
  "The flange needs 12 Nm of torque at assembly. Check the bolt pattern first.", "",
  "## Gasket", "",
  "Seat the gasket dry. A wet gasket creeps under heat and loses its seal.", "",
  "## Inspection", "",
  "Look for scoring on the sealing face. Replace the flange if scoring is deeper than 0.2 mm.", "",
].join("\n");
export const TEXT_2 = Array.from({ length: 5 }, (_, i) => [`## Part ${i + 1}`, "",
  ...Array.from({ length: 6 }, (_, k) => `Paragraph ${i + 1}.${k + 1} covers the bolt torque table for stage ${i + 1}. It lists values for sizes M6 to M20.`)
    .flatMap((x) => [x, ""]),
  ...(i === 3 ? ["Stage 4 alone allows a retorque after twenty hours.", ""] : [])].join("\n")).join("\n");
// two sections called Notes, a heading that is a prefix of an earlier one, a heading directly above a sub-heading
export const TEXT_3 = [
  "# Guide", "", "## Notes", "", "First notes sentence.", "", "## Setup", "", "Do the setup.", "", "## Notes", "", "Second notes sentence.", "",
  "## Gasket removal", "Pull the old ring out.", "", "## Gasket", "Seat the gasket dry.", "", "## Empty", "", "### Sub", "", "Sub body here.", "", "## Again", "", "Seat the gasket dry.", "",
].join("\n");
export const TEXT_PRIVATE ="# Inbox note\n\nThe courier will leave the parcel with the neighbour. PRIVATE-NOTE-BODY stays with its owner.\n";

const UUIDISH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CTRL_ID = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁤⁦-⁩﻿]/;
const CREDENTIAL = /(^|[^A-Za-z0-9])(sk-|sk_|ghp_|gho_|github_pat_|xox[abpr]-|AKIA|AIza|ya29\.|eyJ)|(^|[^a-z0-9])bearer\s/i;
const CLEAN = (s) => !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(s);
const ADDED_FROM = /^[a-z][a-z0-9_.:-]{0,63}$/;
const iso = (ms) => new Date(ms).toISOString();

// the text of a jsonb, as the database counts it (members joined by ", ", key and value by ": ")
function jsonbText(v) {
  if (Array.isArray(v)) return "[" + v.map(jsonbText).join(", ") + "]";
  if (v && typeof v === "object") {
    const keys = Object.keys(v).sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0));
    return "{" + keys.map((k) => JSON.stringify(k) + ": " + jsonbText(v[k])).join(", ") + "}";
  }
  return JSON.stringify(v);
}

// init-ui-state.sql setting_problem, for the four keys: null = fine, else the refusal's words
const CTRL_ANY = /[\u0000-\u001f\u007f-\u009f]/;
const SPAN_BODY = /^custom:(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/;
const realDay = (s) => { const t = Date.parse(s + "T00:00:00Z"); return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s; };
// init-timeline-span.sql timeline_span_problem(): null = fine
export function spanProblem(value) {
  if (typeof value !== "string") return "a span is text such as this_week";
  const body = value.replace(/;hidden$/, "");
  if (body === "this_week" || body === "this_month") return null;
  const m = SPAN_BODY.exec(body);
  if (!m) return "a span is this_week, this_month or custom:YYYY-MM-DD..YYYY-MM-DD, optionally followed by ;hidden";
  if (!realDay(m[1]) || !realDay(m[2])) return "a custom span needs two real calendar days";
  if (m[1] > m[2]) return "a custom span starts on or before the day it ends";
  if (m[1] < "2000-01-01" || m[2] > "2100-12-31") return "a custom span lies between 2000 and 2100";
  return null;
}
export function settingProblem(key, value) {
  if (key === SPAN_KEY) {
    // setting_problem (type string, max_len 64) first, then the guard trigger
    if (value === null || value === undefined) return "a value is required (delete the setting to go back to the default)";
    if (jsonbText(value).length > 4096) return "the value is too large";
    if (typeof value !== "string") return "must be text";
    if (value.trim() === "") return "must not be empty (delete the setting to go back to the default)";
    if (value.length > 64) return "must be at most 64 characters";
    if (CTRL_ANY.test(value)) return "must not hold control characters";
    if (CREDENTIAL.test(value)) return "this looks like a credential; secrets are not stored in settings";
    return spanProblem(value);
  }
  if (!UI_KEYS.includes(key) && !(key in PREF_KEYS)) return `${key} is not a setting`;
  if (value === null || value === undefined) return "a value is required (delete the setting to go back to the default)";
  if (key === "library.recent_size") return typeof value === "number" && RECENT_SIZE_OPTIONS.includes(value) ? null : `${key}: must be one of 5, 8, 10 or 15 items`;
  if (key === "library.clear_on_signout" || key === SUGGEST_KEY) return typeof value === "boolean" ? null : "must be true or false";
  if (jsonbText(value).length > 4096) return "the value is too large";
  if (key === "ui.start_screen") return typeof value === "string" && START_SCREENS.includes(value) ? null : `must be one of ${JSON.stringify(START_SCREENS)}`;
  if (key === "ui.locked_document" || key === "ui.last_document") {
    if (typeof value !== "string") return "must be text";
    const s = value;
    if (s.trim() === "") return "must not be empty (delete the setting to go back to the default)";
    if (s.length > 400) return "must be at most 400 characters";
    if (/[\u0000-\u001f\u007f]/.test(s)) return "must not hold control characters";
    if (CREDENTIAL.test(s)) return "this looks like a credential; secrets are not stored in settings";
    if (!/^documents\/./.test(s)) return "a document path starts with documents/";
    if (CTRL_ID.test(s) || s.includes("\\")) return "a document path has no control, invisible or direction characters";
    if (/(^|\/)\.\.?(\/|$)/.test(s)) return "a document path has no dot segments";
    return null;
  }
  // library.recent: ref_list
  if (!Array.isArray(value)) return "must be a list";
  if (value.length > 24) return "the list is too long";
  const bad = value.some((e) => {
    if (!e || typeof e !== "object" || Array.isArray(e)) return true;
    if (Object.keys(e).some((k) => !["kind", "id", "locked"].includes(k))) return true;
    if (typeof e.kind !== "string" || typeof e.id !== "string") return true;
    if ("locked" in e && typeof e.locked !== "boolean") return true;
    if (!KINDS.includes(e.kind)) return true;
    if (e.id.trim() === "" || e.id.length > 120) return true;
    if (CTRL_ID.test(e.id) || e.id.includes("\\") || /(^|\/)\.\.?(\/|$)/.test(e.id) || e.id.includes("..")) return true;
    if (CREDENTIAL.test(e.id)) return true;
    return e.kind === "document" ? !/^documents\/./.test(e.id) : !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(e.id);
  });
  return bad ? 'every item must be {"kind": one of the allowed kinds, "id": an identifier[, "locked": true or false]}' : null;
}

export function createLibraryFake({ docs, now = () => Date.now() }) {
  let noSpanKey = false;
  let noSuggestKey = false;
  let sources, claims, held, tombstones, privateClaims, accounts, pending, seq, edges, privSources, records, graph, pages, reports;
  const reset = () => {
    noSuggestKey = false;
    reports = new Map(); // rwr-report-nodes: none until a test plants one
    const t = now();
    sources = new Map();
    for (let n = 1; n <= 12; n++) sources.set(SRC(n), { id: SRC(n), title: `SRC-SHARED Source ${n}`, lifecycle: "active", url: `https://example.org/s${n}`, created: iso(t - n * 3600e3) });
    sources.set(SRC_HIDDEN, { id: SRC_HIDDEN, title: "SRC-SHARED Hidden source", lifecycle: "suppressed", url: "https://example.org/hidden", created: iso(t - 30 * 3600e3) });
    sources.set(SRC_CUT, { id: SRC_CUT, title: "SRC-SHARED Cut loose source", lifecycle: "unlinked", url: "https://example.org/cut", created: iso(t - 31 * 3600e3) });
    tombstones = new Map([[SRC_GONE, { id: "d3000000-0000-4000-8000-000000000001", url: "https://example.org/gone" }]]);
    held = new Map([[SRC_HELD_A, { id: SRC_HELD_A, owner: PEOPLE.alice.sub, title: "SRC-HELD-ALICE refinery notes" }]]);
    claims = new Map([
      [CLAIM_SHARED, { id: CLAIM_SHARED, text: "CLAIM-SHARED the socket takes 165 W", created: iso(t - 5 * 3600e3) }],
      [CLAIM_PRIVATE_A, { id: CLAIM_PRIVATE_A, text: `${PRIVATE_MARKER} the owner's own finding`, created: iso(t - 4 * 3600e3) }],
    ]);
    privateClaims = new Map([[CLAIM_PRIVATE_A, PEOPLE.alice.sub]]); // research_private_report_claims: claim -> report owner
    // rwr-source: the sources' texts, the claim -> source edges, alice's private source, the records `place` made, the page graph
    const withText = (id, extra) => Object.assign(sources.get(id), extra);
    withText(SRC(1), { content: TEXT_1, content_type: "article", domain: "example.org", family: "scholarly", quality: { value: 0.82, reason: "two independent sources agree" } });
    withText(SRC(3), { content: TEXT_3, content_type: "article", domain: "example.org", family: "general", quality: null });
    withText(SRC(2), { content: TEXT_2, content_type: "paper", domain: "example.org", family: "general", quality: null });
    withText(SRC_HIDDEN, { content: HIDDEN_TEXT, content_type: "article", domain: "example.org", family: "general", reason: "retracted by the operator: spam", quality: { value: 0.1, reason: "hidden" } });
    withText(SRC_CUT, { content: "Cut loose text.", content_type: "article", domain: "example.org", family: "general", reason: "cut loose by the operator", quality: null });
    for (const [id, text] of [[CLAIM_TORQUE, "The flange needs 12 Nm of torque at assembly."], [CLAIM_CREEP, "A wet gasket creeps under heat, loses its seal, and a dry gasket seats"], [CLAIM_LOST, "Titanium bolts never fatigue in service"], [CLAIM_INLET_A, "The courier will leave the parcel with the neighbour."], [CLAIM_STAGE4, "Stage 4 alone allows a retorque after twenty hours."]]) {
      claims.set(id, { id, text, created: iso(t - 3 * 3600e3) });
    }
    edges = [
      { claim: CLAIM_TORQUE, source: SRC(1), edge: "states" }, { claim: CLAIM_TORQUE, source: SRC(1), edge: "corroborates" }, // one claim, two edges (uq_claim_sources_source allows it)
      { claim: CLAIM_CREEP, source: SRC(1), edge: "corroborates" },
      { claim: CLAIM_LOST, source: SRC(1), edge: "contradicts" }, { claim: CLAIM_PRIVATE_A, source: SRC(1), edge: "states" },
      { claim: CLAIM_SHARED, source: SRC(2), edge: "states" }, { claim: CLAIM_STAGE4, source: SRC(2), edge: "states" }, { claim: CLAIM_INLET_A, source: SRC_PRIVATE_A, edge: "states" },
    ];
    privSources = new Map([[SRC_PRIVATE_A, { id: SRC_PRIVATE_A, owner: PEOPLE.alice.sub, title: `${PRIVATE_SRC_MARKER} inbox note`, url: "https://mail.example.org/m/1", content: TEXT_PRIVATE }]]);
    records = [];
    graph = new Map([[SRC(1), [
      { slug: `content/source/${SRC(2)}`, title: sources.get(SRC(2)).title, page_class: "source", lifecycle: "active" },
      { slug: `content/source/${SRC_HIDDEN}`, title: sources.get(SRC_HIDDEN).title, page_class: "source", lifecycle: "suppressed" },
      { slug: "content/tool/flange", title: "Flange", page_class: "entity", lifecycle: null },
      { slug: "content/notebook/pump-room", title: "Pump room notebook", page_class: "notebook", lifecycle: null },
      { slug: "content/thought/t1", title: "THOUGHT-MARKER a private thought", page_class: "thought", lifecycle: null },
    ]]]);
    // rwr-lib-discover: the wiki_pages the Discover map reads. Two compiler-owned hub pages (notebooks, entities) link the topics; each topic
    // links the source leaf pages it holds; the page graph is shared material only (alice's private source and thought are hers)
    pages = new Map();
    const page = (slug, title, page_class, links = [], owner = null) => pages.set(slug, { slug, title, page_class, links, owner });
    const leaf = (id) => `content/source/${id}`;
    page("notebooks", "Notebooks", "root", ["content/notebook/pump-room"]);
    page("entities", "Entities", "root", ["content/tool/flange", "content/tool/gasket"]);
    page("content/notebook/pump-room", "Pump room notebook", "notebook", [leaf(SRC(1)), leaf(SRC(2)), leaf(SRC(3))]);
    page("content/tool/flange", "Flange", "entity", [leaf(SRC(4)), leaf(SRC(5)), leaf(SRC_HIDDEN), leaf(SRC_CUT)]);
    page("content/tool/gasket", "Gasket", "entity", [leaf(SRC(6)), leaf(SRC(7)), leaf(SRC(8))]);
    for (let n = 1; n <= 8; n++) page(leaf(SRC(n)), sources.get(SRC(n)).title, "source", []);
    page(leaf(SRC_HIDDEN), sources.get(SRC_HIDDEN).title, "source", []);
    page(leaf(SRC_CUT), sources.get(SRC_CUT).title, "source", []);
    // alice's own pages (the fake's stand-in: the real wiki_pages holds none) link INTO the shared topic, so only she gets them back from a walk
    page(leaf(SRC_PRIVATE_A), `${PRIVATE_SRC_MARKER} inbox note page`, "source", ["content/notebook/pump-room"], PEOPLE.alice.sub);
    page("content/thought/t1", "THOUGHT-MARKER a private thought", "thought", ["content/notebook/pump-room"], PEOPLE.alice.sub);
    accounts = { alice: new Map(), bob: new Map() }; // key -> { value, version } (live) ; tombstone versions below
    accounts.tomb = { alice: new Map(), bob: new Map() };
    pending = [];
    seq = 0;
  };
  reset();

  // keyOut's shape for library.show_suggestions: the listing and the PUT / DELETE answers say the same thing (version, value and is_default of the caller's own row)
  const suggestOut = (person) => ({ key: SUGGEST_KEY, ...SUGGEST_ROW, value: accounts[person].get(SUGGEST_KEY)?.value ?? null, default: true, is_default: !accounts[person].has(SUGGEST_KEY), version: cur(person, SUGGEST_KEY) });
  const cur = (person, key) => accounts[person].get(key)?.version ?? accounts.tomb[person].get(key) ?? 0;
  const err = (status, error, extra = {}) => ({ status, body: { error, ...extra } });

  const ownsDocument = (who, path) => docs.db().docs.get(path)?.owner === who.sub;

  function settings(person, who, method, p, u, body) {
    if (p === "/workbench/settings" && method === "GET") {
      const keys = noSpanKey ? UI_KEYS : [...UI_KEYS, SPAN_KEY]; // noSpanKey: a server where slot 807 is not applied
      // a key a test planted (a registry key another item adds, e.g. library.show_suggestions) is listed once it is planted: a server without it does not list it
      // (the PREF_KEYS are listed below with their defaults, so a stored one is not listed twice)
      // V8 landing R8: and never the span key, which is listed only when served (noSpanKey: slot 807 not applied), even if a value was stored before
      const prefs = Object.entries(PREF_KEYS).filter(([k]) => !(k === SUGGEST_KEY && noSuggestKey));
      const planted = [...accounts[person].keys()].filter((k) => !keys.includes(k) && !(k in PREF_KEYS) && k !== SPAN_KEY);
      return { status: 200, body: { admin: false, settings: [
        ...[...keys, ...planted].map((k) => ({ key: k, value: accounts[person].get(k)?.value ?? null, version: cur(person, k) })),
        ...prefs.map(([k, d]) => (k === SUGGEST_KEY ? suggestOut(person) : { key: k, value: accounts[person].get(k)?.value ?? null, default: d, is_default: !accounts[person].has(k), version: cur(person, k) })),
      ] } };
    }
    const m = /^\/workbench\/settings\/(.+)$/.exec(p);
    if (!m) return null;
    const key = decodeURIComponent(m[1]);
    if ((!UI_KEYS.includes(key) && !(key in PREF_KEYS) && !(key === SPAN_KEY && !noSpanKey)) || (key === SUGGEST_KEY && noSuggestKey)) return err(404, `${key} is not a setting`);
    if (method === "PUT") {
      if (!body || typeof body !== "object" || !("value" in body)) return err(400, "a JSON body {value, version?} is required");
      if (body.version !== undefined && (!Number.isInteger(body.version) || body.version < 0)) return err(400, "version must be a whole number");
      const why = settingProblem(key, body.value);
      if (why) return err(400, key === SPAN_KEY || key === SUGGEST_KEY ? `${key}: ${why}` : why);
      // the owner scope: a document path that is another user's answers like a missing one
      if ((key === "ui.locked_document" || key === "ui.last_document") && docs.db().docs.has(body.value) && !ownsDocument(who, body.value)) return err(404, "no such document");
      const c = cur(person, key);
      if (body.version !== undefined && body.version !== c) return err(409, `the setting changed since it was read (version ${c}, not ${body.version})`);
      accounts[person].set(key, { value: body.value, version: c + 1 });
      accounts.tomb[person].delete(key);
      if (key === SUGGEST_KEY) return { status: 200, body: suggestOut(person) }; // the route answers with the row as stored (keyOut), never a bare value
      return { status: 200, body: { key, value: body.value, version: c + 1 } };
    }
    if (method === "DELETE") {
      const v = u.searchParams.get("version");
      if (v !== null && !/^\d{1,9}$/.test(v)) return err(400, "version must be a whole number");
      const c = cur(person, key);
      if (v !== null && Number(v) !== c) return err(409, `the setting changed since it was read (version ${c}, not ${v})`);
      if (!accounts[person].has(key)) return { status: 200, body: key === SUGGEST_KEY ? suggestOut(person) : { key, value: null, version: c } };
      accounts[person].delete(key);
      accounts.tomb[person].set(key, c + 1);
      return { status: 200, body: key === SUGGEST_KEY ? suggestOut(person) : { key, value: null, version: c + 1 } };
    }
    return null;
  }

  function sourceStates(body) {
    if (!body || typeof body !== "object") return err(400, "invalid request");
    if (body.ids !== undefined && (!Array.isArray(body.ids) || body.ids.length > 200)) return err(400, "invalid request", { detail: { issues: ["ids: at most 200"] } });
    if (body.urls !== undefined && (!Array.isArray(body.urls) || body.urls.length > 200)) return err(400, "invalid request");
    const ids = [...new Set((body.ids ?? []).filter((x) => typeof x === "string" && UUIDISH.test(x)).map((x) => x.toLowerCase()))].slice(0, 200);
    const by_id = {};
    for (const id of ids) {
      const s = sources.get(id);
      if (s) by_id[id] = { id, url: s.url, lifecycle: s.lifecycle, tombstone_id: null };
      else if (tombstones.has(id)) by_id[id] = { id, url: tombstones.get(id).url, lifecycle: "erased", tombstone_id: tombstones.get(id).id };
      // a held source, an unknown id: absent - never a hint
    }
    return { status: 200, body: { by_id, by_url: {} } };
  }

  function search(u, who) {
    const q = (u.searchParams.get("q") ?? "").trim();
    if (q.length < 2) return err(400, "invalid request");
    const limit = Math.min(50, Math.max(1, Number(u.searchParams.get("limit") || 25) || 25));
    const hit = (kind, id, title, text, extra) => ({
      kind, id, title: title.slice(0, 120), snippet: text.slice(0, 300), state: "current", lifecycle: null, page_class: null,
      topics: [], date: null, quality: null, cited_by: null, author: null, ...extra,
    });
    const has = (t) => t.toLowerCase().includes(q.toLowerCase());
    const results = [];
    for (const s of sources.values()) if (has(s.title)) results.push(hit("source", s.id, s.title, s.title, { lifecycle: s.lifecycle, date: s.created }));
    for (const c of claims.values()) if (has(c.text) && (!privateClaims.has(c.id) || privateClaims.get(c.id) === who?.sub)) results.push(hit("claim", c.id, c.text, c.text, { date: c.created }));
    return { status: 200, body: { query: q, kinds: ["page", "claim", "source"], scope: { refinery_id: null }, count: Math.min(results.length, limit), results: results.slice(0, limit) }, headers: { "cache-control": "no-store, private" } };
  }

  function listedDoc(who, path) {
    if (typeof path !== "string" || path === "" || /[\u0000-\u001f]/.test(path)) return { err: err(400, "path must be a document path (a .md file under documents/)") };
    const segs = path.replace(/\\/g, "/").split("/").filter((s) => s !== "" && s !== ".");
    const out = [];
    for (const s of segs) { if (s === "..") out.pop(); else out.push(s); }
    let rel = out.join("/");
    if (!rel.endsWith(".md")) return { err: err(400, "path must be a document path (a .md file under documents/)") };
    if (!rel.startsWith("documents/")) rel = `documents/${who.key}/${rel}`;
    const d = docs.db().docs.get(rel);
    if (!d || d.owner !== who.sub) return { err: err(404, "no such document") }; // another user's, an unlisted and a missing one: the one answer
    return { rel };
  }

  function pendingRefs(who, method, p, u, body) {
    const base = "/workbench/contract/documents/pending-refs";
    if (p !== base && !p.startsWith(base + "/")) return null;
    const rowOut = (r) => ({ id: r.id, path: r.path, source_id: r.source_id, claim_id: r.claim_id, section: r.section, quote: r.quote, added_from: r.added_from, created_at: r.created_at });
    if (p === base && method === "GET") {
      const path = u.searchParams.get("path");
      if (!path) return err(400, "path (the document's vault path) is required");
      const d = listedDoc(who, path);
      if (d.err) return d.err;
      const lim = Math.min(200, Math.max(1, Number(u.searchParams.get("limit") || 100) || 100));
      const mine = pending.filter((r) => r.owner === who.sub && r.path === d.rel);
      return { status: 200, body: { path: d.rel, pending_refs: mine.slice(0, lim).map(rowOut), total: mine.length } };
    }
    if (p === base && method === "POST") {
      if (!body || typeof body !== "object" || Array.isArray(body)) return err(400, "invalid request: the body must be a JSON object");
      const allowed = ["path", "source_id", "claim_id", "section", "quote", "added_from"];
      const issues = [];
      if (Object.keys(body).some((k) => !allowed.includes(k))) issues.push("unrecognized key");
      if (typeof body.path !== "string" || body.path.length < 1 || body.path.length > 1024 || !CLEAN(body.path)) issues.push("path");
      for (const k of ["source_id", "claim_id"]) if (k in body && !(typeof body[k] === "string" && UUIDISH.test(body[k]))) issues.push(k);
      if ("section" in body && !(typeof body.section === "string" && Array.from(body.section).length <= 200 && CLEAN(body.section))) issues.push("section");
      if ("quote" in body && !(typeof body.quote === "string" && Array.from(body.quote).length <= 4000 && CLEAN(body.quote))) issues.push("quote");
      if (!(typeof body.added_from === "string" && ADDED_FROM.test(body.added_from))) issues.push("added_from");
      if (issues.length) return err(400, "invalid request", { detail: { issues } });
      if ((body.source_id === undefined) === (body.claim_id === undefined)) return err(400, "give exactly one of source_id or claim_id");
      const d = listedDoc(who, body.path);
      if (d.err) return d.err;
      if (body.source_id !== undefined) {
        const id = body.source_id.toLowerCase();
        const h = held.get(id);
        if (!sources.has(id) && !(h && h.owner === who.sub)) return err(404, "no such source"); // erased, unknown, or another user's held
      } else if (!claims.has(body.claim_id) || !claimVisible(body.claim_id, who.sub)) {
        return err(404, "no such claim"); // a private-report claim that is not the caller's answers as a missing one (claimVisibleTo)
      }
      const mine = pending.filter((r) => r.owner === who.sub && r.path === d.rel);
      const key = (r) => (r.source_id ?? "claim:" + r.claim_id) + "|" + r.quote;
      const want = { source_id: body.source_id ?? null, claim_id: body.claim_id ?? null, quote: body.quote ?? "" };
      const dup = mine.find((r) => key(r) === key(want));
      if (dup) return err(409, "this cite is already waiting in this document", { detail: { pending_ref_id: dup.id } });
      if (mine.length >= MAX_PER_DOCUMENT) return err(409, `this document's to-place queue is full (${MAX_PER_DOCUMENT} cites): place or remove some first`);
      const row = { id: `9e1d0000-0000-4000-8000-${String(++seq).padStart(12, "0")}`, owner: who.sub, path: d.rel, source_id: want.source_id, claim_id: want.claim_id,
        section: body.section ?? "", quote: want.quote, added_from: body.added_from, created_at: iso(now()) };
      pending.push(row);
      return { status: 201, body: rowOut(row) };
    }
    const pm = /^\/workbench\/contract\/documents\/pending-refs\/([^/]+)\/place$/.exec(p);
    if (pm && method === "POST") {
      const id = decodeURIComponent(pm[1]);
      const i = UUIDISH.test(id) ? pending.findIndex((r) => r.id === id && r.owner === who.sub) : -1;
      if (i < 0) return err(404, "no such pending reference");
      const form = body?.form ?? "chip";
      if (form !== "chip" && form !== "transclusion") return err(400, "form is chip or transclusion");
      const row = pending[i];
      if (form === "transclusion" && !row.quote.trim()) return err(400, "a transclusion needs a quote: this cite has none");
      const sid = row.source_id ?? edges.find((e) => e.claim === row.claim_id && e.source)?.source;
      const text = sourceText(sid);
      if (text === null) return err(422, "the claim states from no source to place a reference on");
      const exact = row.quote.trim() ? row.quote : null;
      let start = 0, end = 0;
      if (exact) {
        start = text.indexOf(exact);
        if (start < 0) return err(422, `the quote is not in revision 1 of ${sid}`); // the row stays in the queue
        end = start + exact.length;
      }
      pending.splice(i, 1);
      const rec = { id: `a3000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`, source_id: sid, pinned_revision: 1, scope: exact ? "span" : "source", holder: row.path,
        selectors: exact ? { quote: { exact, prefix: text.slice(Math.max(0, start - 32), start), suffix: text.slice(end, end + 32) }, position: { start, end } } : {} };
      records.push(rec);
      return { status: 201, body: { pending_ref_id: row.id, form, record: rec, insert: form === "transclusion" ? `{{ref:${rec.id}}}${exact}{{/ref}}` : `[@ref:${rec.id}]` } };
    }
    const dm = /^\/workbench\/contract\/documents\/pending-refs\/([^/]+)$/.exec(p);
    if (dm && method === "DELETE") {
      const id = decodeURIComponent(dm[1]);
      const i = UUIDISH.test(id) ? pending.findIndex((r) => r.id === id && r.owner === who.sub) : -1;
      if (i < 0) return err(404, "no such pending reference");
      pending.splice(i, 1);
      return { status: 200, body: { removed: id } };
    }
    return null;
  }

  const claimVisible = (claimId, sub) => { const o = privateClaims.get(claimId); return !o || o === sub; };
  const sourceText = (id) => (sources.get(id)?.content ?? held.get(id)?.content ?? null);

  // GET /contract/sources/{id}/reader (contracts/routes/source_reader.ts, repo/source_reader.ts)
  function reader(who, idRaw) {
    const id = idRaw.toLowerCase();
    const shape = (base, content, chunkRows, claimRows) => {
      const { sections, chunkSection } = sectionsFor(content, chunkRows);
      const placed = chunkRows.map(() => []);
      const unplaced = [];
      for (const cl of claimRows) {
        const row = { claim_id: cl.id, text: cl.text, edge_type: cl.edge, epistemic_tag: "sourced", status: "active" };
        const pl = placeClaim(cl.text, chunkRows);
        if (pl) placed[chunkRows.findIndex((c) => c.idx === pl.idx)].push({ ...row, span: pl.span, overlap: pl.overlap });
        else unplaced.push({ ...row, span: null, overlap: null });
      }
      return { status: 200, headers: { "cache-control": "no-store" }, body: { ...base, sections,
        chunks: chunkRows.map((c, i) => ({ idx: c.idx, chunk_id: `${base.source_id}:${c.idx}`, section: chunkSection[i], content: c.content, claims: placed[i] })), unplaced_claims: unplaced } };
    };
    const s = sources.get(id);
    if (s) {
      const chunkRows = chunkText(s.content ?? "").map((content, idx) => ({ idx, content }));
      const claimRows = edges.filter((e) => e.source === id && claimVisible(e.claim, who.sub)).map((e) => ({ ...claims.get(e.claim), edge: e.edge }));
      const detail = s.lifecycle === "suppressed" || s.lifecycle === "unlinked" ? { reason: s.reason ?? "retracted (legacy, no reason recorded)", context: { title: s.title, url: s.url, suppressed_by: "operator" } } : {};
      return shape({ source_id: s.id, state: s.lifecycle, state_detail: detail, lifecycle: s.lifecycle, revision: 1, private: false, title: s.title, url: s.url ?? null }, s.content ?? "", chunkRows, claimRows);
    }
    const ps = privSources.get(id);
    if (ps && ps.owner === who.sub) {
      const chunkRows = chunkText(ps.content).map((content, idx) => ({ idx, content }));
      const claimRows = edges.filter((e) => e.source === id).map((e) => ({ ...claims.get(e.claim), edge: e.edge }));
      return shape({ source_id: ps.id, state: "current", state_detail: {}, lifecycle: null, revision: null, private: true, title: ps.title, url: ps.url }, ps.content, chunkRows, claimRows);
    }
    return err(404, "no source with this id"); // a missing, held, erased, another user's private source: one answer
  }

  // GET /contract/neighbours (contracts/routes/appendix.ts, repo/knowledge.ts neighbours)
  const LEAF = /^content\/source\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
  const HIDDEN_LC = ["suppressed", "unlinked", "erased"];
  const lifecycleOfLeaf = (slug) => { const m = LEAF.exec(slug); if (!m) return null; const id = m[1].toLowerCase(); return sources.get(id)?.lifecycle ?? (tombstones.has(id) ? "erased" : null); };
  // the real step has no ORDER BY, so which 200 it keeps is arbitrary: a seeded hash stands in, so no test can lean on the slug order
  let stepSeed = "seed-1";
  const stepKey = (sl) => { let h = 2166136261; for (const ch of stepSeed + sl) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return h >>> 0; };
  function neighboursRoute(who, slug, u) {
    const depth = Math.min(5, Math.max(1, Number(u.searchParams.get("depth") ?? 2) || 2));
    const lim = Math.min(800, Math.max(1, Number(u.searchParams.get("limit") ?? 400) || 400));
    const shown = (pg) => !!pg && (!pg.owner || pg.owner === who.sub); // a page of someone else's is not in the caller's answer
    const out = (sl) => (shown(pages.get(sl)) ? pages.get(sl).links : []);
    const back = new Map();
    for (const pg of pages.values()) if (shown(pg)) for (const t of pg.links) { if (!back.has(t)) back.set(t, []); back.get(t).push(pg.slug); }
    const dist = new Map([[slug, 0]]);
    let frontier = [slug];
    for (let d = 1; d <= depth; d++) {
      const next = [];
      for (const n of frontier) {
        const step = [...new Set([...out(n), ...(back.get(n) ?? [])])].sort((a, b) => stepKey(a) - stepKey(b) || (a < b ? -1 : 1)).slice(0, 200); // LIMIT 200 per step, in NO order the caller can rely on (the real lateral union has no ORDER BY)
        for (const t of step) if (!dist.has(t) && pages.has(t) && shown(pages.get(t))) { dist.set(t, d); next.push(t); }
      }
      frontier = next;
    }
    const rows = [...dist.entries()].sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1)).slice(0, lim);
    const present = new Set(rows.map(([sl]) => sl));
    const links = [];
    const seen = new Set();
    for (const [sl] of rows) for (const t of out(sl)) { if (!present.has(t) || seen.has(`${sl} ${t}`)) continue; seen.add(`${sl} ${t}`); links.push({ source: sl, target: t }); }
    const nodes = rows.map(([sl, d]) => {
      const pg = pages.get(sl);
      const lifecycle = lifecycleOfLeaf(sl);
      const hidden = lifecycle !== null && HIDDEN_LC.includes(lifecycle);
      return { kind: "page", id: sl, title: hidden ? (sl.split("/").pop() || sl) : (pg.title || sl.split("/").pop()), page_class: pg.page_class, state: "current", distance: d, lifecycle, contested: hidden ? false : contestedLeaf(sl, who) };
    });
    return { status: 200, body: { root: slug, depth, truncated: rows.length >= lim, links, nodes } };
  }
  // a source leaf page whose source grounds a contradicted claim (a contradicts edge of a claim the caller may see)
  const contestedLeaf = (sl, who) => { const m = LEAF.exec(sl); return !!m && edges.some((e) => e.source === m[1].toLowerCase() && e.edge === "contradicts" && claimVisible(e.claim, who.sub)); };

  // GET /contract/library/topics?limit= (contracts/routes/library.ts, repo/library.ts topics): the entity and notebook pages with source pages
  // linked (the source page links the topic, or the topic page links the source leaf), the active ones counted as `sources`, every other
  // lifecycle (and a leaf with no source row) as `not_active`; most sources first, then slug; `total` is every such topic. Shared knowledge:
  // a page with an `owner` (the fake's stand-in for what the real wiki_pages does not hold) is in no count, for anyone.
  function topicsRoute(u) {
    const lim = Math.min(300, Math.max(1, Number(u.searchParams.get("limit") ?? 100) || 100));
    const pairs = new Set();
    for (const pg of pages.values()) {
      if (pg.owner) continue;
      if (pg.page_class === "source") for (const t of pg.links) pairs.add(`${t}|${pg.slug}`);
      if (pg.page_class === "entity" || pg.page_class === "notebook") for (const l of pg.links) if (LEAF.test(l)) pairs.add(`${pg.slug}|${l}`);
    }
    const per = new Map();
    for (const k of pairs) {
      const [topic, leaf] = k.split("|");
      if (!LEAF.test(leaf)) continue;
      const tp = pages.get(topic);
      if (!tp || tp.owner || (tp.page_class !== "entity" && tp.page_class !== "notebook")) continue;
      const row = per.get(topic) ?? { sources: 0, not_active: 0 };
      if (lifecycleOfLeaf(leaf) === "active") row.sources++; else row.not_active++;
      per.set(topic, row);
    }
    // fix round 2 (F2): HAVING count(*) FILTER (WHERE lc = 'active') > 0 - a topic with no active source is not returned (nor counted in total)
    const all = [...per.entries()].filter(([, r]) => r.sources > 0).sort((a, b) => b[1].sources - a[1].sources || (a[0] < b[0] ? -1 : 1));
    return { status: 200, body: { total: all.length, topics: all.slice(0, lim).map(([sl, r]) => ({ slug: sl, title: pages.get(sl).title || sl.split("/").pop(), page_class: pages.get(sl).page_class, sources: r.sources, not_active: r.not_active })) } };
  }

  // rwr-lib-discover-fid: the four shared-library reads of Discover, each as contracts/routes/library.ts + repo/library.ts answer them (shared
  // knowledge, no caller identity: the same answer for everyone; a private-report claim is left out for EVERYONE, its owner included).
  const claimShared = (c) => !privateClaims.has(c.id);
  const srcActive = (s) => s.lifecycle === "active";
  // GET /library/recent?days=&limit= (repo/library.ts recentSources): the active sources first added in the window, newest first
  function recentRoute(u) {
    const days = Math.min(90, Math.max(1, Math.trunc(Number(u.searchParams.get("days") ?? 7)) || 7));
    const lim = Math.min(50, Math.max(1, Math.trunc(Number(u.searchParams.get("limit") ?? 5)) || 5));
    const since = now() - days * 86400e3;
    const rows = [...sources.values()].filter((s) => srcActive(s) && Date.parse(s.created) >= since).sort((a, b) => (a.created < b.created ? 1 : a.created > b.created ? -1 : a.id < b.id ? -1 : 1));
    const nClaims = [...claims.values()].filter((c) => claimShared(c) && Date.parse(c.created) >= since).length;
    return { status: 200, body: { days, sources_total: rows.length, claims_total: nClaims, sources: rows.slice(0, lim).map((s) => ({ id: s.id, title: s.title, url: s.url ?? null, content_type: s.content_type ?? "web_article", created_at: s.created })) } };
  }
  // GET /library/waiting-claims?limit= (repo/library.ts waitingClaims): a shared claim backed by exactly ONE distinct active source (states or
  // corroborates), not contradicted (a contradicts edge from a source filed after the claim), newest first, with the exact total
  function waitingRoute(u) {
    const lim = Math.min(50, Math.max(1, Math.trunc(Number(u.searchParams.get("limit") ?? 5)) || 5));
    const rows = [...claims.values()].filter((c) => {
      if (!claimShared(c)) return false;
      const backing = new Set(edges.filter((e) => e.claim === c.id && (e.edge === "states" || e.edge === "corroborates") && sources.has(e.source) && srcActive(sources.get(e.source))).map((e) => e.source));
      if (backing.size !== 1) return false;
      return !edges.some((e) => e.claim === c.id && e.edge === "contradicts" && sources.has(e.source) && Date.parse(sources.get(e.source).created) > Date.parse(c.created));
    }).sort((a, b) => (a.created < b.created ? 1 : a.created > b.created ? -1 : a.id < b.id ? -1 : 1));
    return { status: 200, body: { total: rows.length, claims: rows.slice(0, lim).map((c) => ({ id: c.id, text: c.text, created_at: c.created })) } };
  }
  const dayOfMs = (t) => new Date(t).toISOString().slice(0, 10);
  const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s ?? "") && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
  // GET /library/joined-days?from=&to= (repo/library.ts joinedDays): per UTC day the active shared sources and claims that joined; 400s as the route
  function joinedDaysRoute(u) {
    const from = u.searchParams.get("from"), to = u.searchParams.get("to");
    if (!isDay(from) || !isDay(to)) return err(400, "from and to must be days as YYYY-MM-DD");
    if (from > to) return err(400, "from must not be after to");
    if ((Date.parse(to) - Date.parse(from)) / 86400e3 >= 400) return err(400, "at most 400 days");
    const by = new Map();
    const bump = (created, k) => { const d = dayOfMs(Date.parse(created)); if (d < from || d > to) return; const x = by.get(d) ?? { day: d, sources: 0, claims: 0 }; x[k]++; by.set(d, x); };
    for (const s of sources.values()) if (srcActive(s)) bump(s.created, "sources");
    for (const c of claims.values()) if (claimShared(c)) bump(c.created, "claims");
    const days = [...by.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
    return { status: 200, body: { from, to, sources_total: days.reduce((n, d) => n + d.sources, 0), claims_total: days.reduce((n, d) => n + d.claims, 0), days } };
  }
  // GET /library/joined?ids= (repo/library.ts joinedOf): an active shared source or claim is answered; EVERY other id is absent (and a malformed one is dropped)
  function joinedRoute(u) {
    const raw = String(u.searchParams.get("ids") ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    if (raw.length > 200) return err(400, "at most 200 ids");
    const ids = [...new Set(raw.filter((x) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x)).map((x) => x.toLowerCase()))];
    const items = [];
    for (const id of ids) {
      const s = sources.get(id), c = claims.get(id);
      if (s && srcActive(s)) items.push({ id, kind: "source", joined_at: s.created });
      else if (c && claimShared(c)) items.push({ id, kind: "claim", joined_at: c.created });
    }
    items.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return { status: 200, body: { items } };
  }

  // GET /contract/claims?source_id=&limit= (repo/knowledge.ts claims; the selector and the withheld hidden title as there)
  function claimsRoute(who, u) {
    const sid = (u.searchParams.get("source_id") ?? "").toLowerCase();
    const lim = Math.min(200, Math.max(1, Number(u.searchParams.get("limit") ?? 50) || 50));
    if (sid && ((sources.get(sid) && HIDDEN_LC.includes(sources.get(sid).lifecycle)) || tombstones.has(sid))) return { status: 200, body: { count: 0, claims: [] } };
    const ids = [...new Set(edges.filter((e) => !sid || e.source === sid).map((e) => e.claim))].filter((c) => claims.has(c) && claimVisible(c, who.sub));
    const rows = ids.slice(0, lim).map((cid, k) => {
      const c = claims.get(cid);
      const es = edges.map((e, i) => ({ e, i })).filter(({ e }) => e.claim === cid && (sources.has(e.source) || privSources.has(e.source)))
        .map(({ e, i }) => {
          const s = sources.get(e.source);
          const hidden = !!s && HIDDEN_LC.includes(s.lifecycle);
          return { edge_id: i + 1, source_id: e.source, edge_type: e.edge, lifecycle: s ? s.lifecycle : "active", title: hidden ? "" : (s ? s.title : "") , url: null };
        }).filter((e) => !privSources.has(e.source_id));
      const byType = {};
      for (const e of es) byType[e.edge_type] = (byType[e.edge_type] ?? 0) + 1;
      return { id: c.id, text: c.text, epistemic_tag: "sourced", status: "active", confidence: 0.5, contradicted: es.some((e) => e.edge_type === "contradicts"), grounded: true, thread_id: null, synthesis_id: null,
        state: "current", state_detail: {}, edges_by_type: byType, sources: es, verdict: null, corroborations: 0, contradicted_by_newer: false, community_only: null, community_consensus: null };
    });
    return { status: 200, body: { count: rows.length, claims: rows } };
  }

  // rwr-report-nodes: GET contract/library/reports/linked?ids= and /{id} as contracts/routes/library_reports.ts and repo/library_reports.ts answer
  // them (test/report-drift.test.ts holds the shapes and limits to those files). A private report is its owner's alone, everywhere; a shared one
  // is everybody's while it is active; its question and what it started from go only to the owner of the run.
  const REPORT_404 = { status: 404, body: { error: "not found" } };
  const seesReport = (r, sub) => (r.owner ? r.owner === sub : r.lifecycle === "active");
  const byNewest = (a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? -1 : 1);
  const activeSource = (id) => sources.get(id)?.lifecycle === "active";
  const reportNode = (r, sub) => ({ id: r.id, kind: "report", title: r.title, date: r.date, sources: r.cites.filter(activeSource).length,
    claims: r.claims.filter((c) => claims.has(c) && (r.owner || claimVisible(c, sub))).length, private: !!r.owner });
  function reportsRoute(who, p, u) {
    if (p === "/workbench/contract/library/reports/linked") {
      const ids = String(u.searchParams.get("ids") ?? "").split(",").map((x) => x.trim()).filter(Boolean).map((x) => x.toLowerCase());
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
      if (!ids.length || ids.length > 200 || !ids.every((x) => uuid.test(x)) || new Set(ids).size !== ids.length) return err(400, "ids must be 1 to 200 distinct source or claim ids, comma-separated");
      const mine = [...reports.values()].filter((r) => seesReport(r, who.sub)).sort(byNewest);
      const items = [];
      for (const id of [...ids].sort()) {
        const src = activeSource(id);
        const own = mine.some((r) => r.owner && r.claims.includes(id));
        const clm = !src && claims.has(id) && (claimVisible(id, who.sub) || own);
        if (!src && !clm) continue;
        const linked = mine.filter((r) => (src ? r.cites.includes(id) : r.claims.includes(id)));
        items.push({ id, kind: src ? "source" : "claim", relation: src ? "cited_by" : "produced_by", total: linked.length,
          reports: linked.slice(0, 20).map((r) => ({ id: r.id, title: r.title, date: r.date, private: !!r.owner })) });
      }
      return { status: 200, body: { per_item: 20, items } };
    }
    const id = decodeURIComponent(p.slice("/workbench/contract/library/reports/".length)).toLowerCase();
    const r = reports.get(id);
    if (!r || !seesReport(r, who.sub)) return REPORT_404;
    const ownRun = !r.owner && r.runOwner === who.sub;
    return { status: 200, body: { ...reportNode(r, who.sub), question: r.owner ? (r.question ?? "") : ownRun ? r.question ?? "" : null,
      started_from: (r.owner || ownRun) && r.startedKind ? { kind: r.startedKind, id: "e7000000-0000-4000-8000-000000000001" } : null,
      run_id: ownRun ? "e8000000-0000-4000-8000-000000000001" : null } };
  }

  function sourceRead(who, method, p, u) {
    if (method !== "GET") return null;
    if (p.startsWith("/workbench/contract/library/reports/")) return reportsRoute(who, p, u);
    let m = /^\/workbench\/contract\/sources\/([^/]+)\/reader$/.exec(p);
    if (m) return reader(who, decodeURIComponent(m[1]));
    m = /^\/workbench\/contract\/references\/([^/]+)$/.exec(p);
    if (m) {
      const s = sources.get(decodeURIComponent(m[1]).toLowerCase());
      if (!s) return null; // not a shared source of this fake: the documents fake answers (or 404s)
      return { status: 200, body: { id: s.id, kind: "source", requested_version: null, state: s.lifecycle, lifecycle: s.lifecycle, version: 1, state_detail: {},
        source: { title: s.title, url: s.url, content_type: s.content_type ?? "article", domain: s.domain ?? null, family: s.family ?? "general", excerpt: String(s.content ?? "").slice(0, 200), created_at: s.created, updated_at: s.created }, tombstone: null, held: null, record: null } };
    }
    m = /^\/workbench\/contract\/sources\/([^/]+)\/quality$/.exec(p);
    if (m) {
      const s = sources.get(decodeURIComponent(m[1]).toLowerCase());
      if (!s || !("quality" in s)) return null;
      return { status: 200, body: { source_id: s.id, state: s.lifecycle, state_detail: {}, lifecycle: s.lifecycle, family: s.family ?? "general",
        score: { value: s.quality ? s.quality.value : null, refinery_scoped: null, version: "d15", computed_from: "D15" }, claim_kind: null, signals: {},
        corroborated_by: [], contradicted_by: [], history: [], factors: [{ name: "family", value: 0.5, reason: s.quality?.reason ?? "no credibility record and no derivable signal" }] } };
    }
    // GET /workbench/sources/:id (routes/sources.ts): the head text the reader chunks and the queue's quote is placed in. A shared source in
    // any state; the owner's private one is not asked for by the page; anything else 404 "not found".
    if (p.startsWith("/workbench/sources/") && p.split("/").length === 4) {
      const s = sources.get(decodeURIComponent(p.split("/")[3]).toLowerCase());
      if (!s) return err(404, "not found");
      return { status: 200, body: { source: { id: s.id, url: s.url, title: s.title, content: s.content ?? "", content_type: s.content_type ?? "article" }, gravity: { notebooks: 0, pages: 0 } } };
    }
    if (p === "/workbench/contract/neighbours") {
      const slug = (u.searchParams.get("id") ?? "").replace(/^\/+|\/+$/g, "");
      const lm = /^content\/source\/([0-9a-f-]{36})$/i.exec(slug);
      if (pages.has(slug) && !(lm && graph.has(lm[1].toLowerCase()))) return neighboursRoute(who, slug, u); // (the source screen's own planted graph for SRC(1) stays as it was)
      const sm = /^content\/source\/([0-9a-f-]{36})$/i.exec(slug);
      if (!sm) return { status: 200, body: { root: slug, depth: 1, truncated: false, nodes: [], links: [] } }; // no such page: the walk finds nothing

      const near = graph.get(sm[1].toLowerCase()) ?? [];
      const root = sources.get(sm[1].toLowerCase());
      const nodes = root ? [{ kind: "page", id: slug, title: root.title, page_class: "source", state: "current", distance: 0, lifecycle: root.lifecycle, contested: false }] : [];
      for (const n of near) nodes.push({ kind: "page", id: n.slug, title: n.title, page_class: n.page_class, state: "current", distance: 1, lifecycle: n.lifecycle, contested: false });
      return { status: 200, body: { root: slug, depth: 1, truncated: false, links: [], nodes } };
    }
    if (p === "/workbench/contract/claims") return claimsRoute(who, u);
    if (p === "/workbench/contract/library/topics") return topicsRoute(u);
    if (p === "/workbench/contract/library/recent") return recentRoute(u);
    if (p === "/workbench/contract/library/waiting-claims") return waitingRoute(u);
    if (p === "/workbench/contract/library/joined-days") return joinedDaysRoute(u);
    if (p === "/workbench/contract/library/joined") return joinedRoute(u);
    if (p === "/workbench/documents/citations") {
      const sid = (u.searchParams.get("source_id") ?? "").toLowerCase();
      const out = [];
      for (const [path, d] of docs.db().docs.entries()) {
        if (d.owner !== who.sub) continue; // user documents are per user: only the caller's own
        if ((d.links ?? []).some((l) => l.kind === "source" && String(l.id).toLowerCase() === sid)) out.push({ path, title: d.title });
      }
      out.sort((a, b) => (a.path < b.path ? -1 : 1));
      return { status: 200, body: { source_id: sid, documents: out } };
    }
    return null;
  }

  // handle(person, method, url, body) -> { status, body, headers? } | null (null: not one of these routes)
  function handle(person, method, url, body = {}) {
    const who = PEOPLE[person];
    const u = new URL(url, "http://x");
    const p = u.pathname;
    const mine = p.startsWith("/workbench/settings") || p.startsWith("/workbench/contract/source-states") || p.startsWith("/workbench/contract/search") || p.startsWith("/workbench/contract/documents/pending-refs");
    if (!mine) {
      if (!who) return null;
      return sourceRead(who, method, p, u);
    }
    if (!who) return err(401, "sign in");
    if (p.startsWith("/workbench/settings")) return settings(person, who, method, p, u, body);
    if (p === "/workbench/contract/source-states" && method === "POST") return sourceStates(body);
    if (p === "/workbench/contract/search" && method === "GET") return search(u, who);
    return pendingRefs(who, method, p, u, body);
  }

  return {
    handle, reset,
    // test and stub controls (not routes)
    setLifecycle(id, lifecycle) { const s = sources.get(id); if (s) s.lifecycle = lifecycle; },
    erase(id) { const s = sources.get(id); if (s) { sources.delete(id); tombstones.set(id, { id: "d3000000-0000-4000-8000-0000000000ff", url: s.url }); } },
    setUrl(id, url) { const s = sources.get(id); if (s) s.url = url; },
    rename(id, title) { const s = sources.get(id); if (s) s.title = title; },
    pendingRows() { return pending.map((r) => ({ ...r })); },
    setNoSpanKey(v) { noSpanKey = !!v; },
    setNoSuggestKey(v) { noSuggestKey = !!v; },
    // rwr-lib-discover test controls (not routes): replace the wiki pages / add claim edges
    // rwr-lib-discover-fid: set when a source or claim joined the library (its created_at), and read the number of joined reads served
    setJoined(id, at) { const x = sources.get(id) ?? claims.get(id); if (x) x.created = at; },
    setStepSeed(seed) { stepSeed = String(seed); },
    // every source leaf page has its source row, as on the real database (a leaf with no row would read as not active)
    plantPages(list) {
      pages = new Map(list.map((x) => [x.slug, { owner: null, links: [], ...x }]));
      for (const x of list) { const m = LEAF.exec(x.slug); if (m && !sources.has(m[1].toLowerCase())) sources.set(m[1].toLowerCase(), { id: m[1].toLowerCase(), title: x.title, lifecycle: "active", url: null, created: iso(now()) }); }
    },
    pageCount() { return pages.size; },
    // rwr-discover-focus: a library whose centres have DIFFERENT numbers of real neighbours, of mixed kinds and edge types, so a fixed-slot picture
    // cannot pass. Replaces the wiki pages; adds claims and edges (reset() clears them). Returns the ids.
    //   focus source F: 8 claims (states / corroborates / contradicts / inferred_from), 3 other sources on those claims (one hidden), 3 topics => 14 neighbours
    //   topic BIG: 15 member sources + the focus source + 2 related topics => 18;  MID: 6 members + F => 7;  THREE: 2 + F => 3;  ONE: 1
    plantFocus() {
      const L = (n) => `content/source/b6000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
      const F = "b6000000-0000-4000-8000-0000000000f0";
      const pg = (slug, title, page_class, links = []) => ({ slug, title, page_class, links });
      const list = [];
      const big = Array.from({ length: 15 }, (_, i) => L(i + 1));
      big.forEach((sl, i) => list.push(pg(sl, `FOCUS-BIG source ${i + 1}`, "source")));
      const mid = Array.from({ length: 6 }, (_, i) => L(100 + i));
      mid.forEach((sl, i) => list.push(pg(sl, `FOCUS-MID source ${i + 1}`, "source")));
      const three = Array.from({ length: 2 }, (_, i) => L(200 + i));
      three.forEach((sl, i) => list.push(pg(sl, `FOCUS-THREE source ${i + 1}`, "source")));
      const twelve = Array.from({ length: 12 }, (_, i) => L(400 + i));
      twelve.forEach((sl, i) => list.push(pg(sl, `FOCUS-TWELVE source ${i + 1}`, "source")));
      const one = [L(300)];
      list.push(pg(L(300), "FOCUS-ONE source", "source"));
      const leafF = `content/source/${F}`;
      list.push(pg(leafF, "FOCUS-F the focus source", "source"));
      list.push(pg("content/tool/focus-rel-a", "Related topic A", "entity"));
      list.push(pg("content/tool/focus-rel-b", "Related topic B", "notebook"));
      list.push(pg("content/tool/focus-big", "Focus big topic", "entity", [...big, leafF, "content/tool/focus-rel-a", "content/tool/focus-rel-b"]));
      list.push(pg("content/tool/focus-mid", "Focus mid topic", "entity", [...mid, leafF]));
      list.push(pg("content/tool/focus-three", "Focus three topic", "notebook", [...three, leafF]));
      list.push(pg("content/tool/focus-one", "Focus one topic", "entity", one));
      list.push(pg("content/tool/focus-twelve", "Focus twelve topic", "notebook", twelve));
      this.plantPages(list);
      const kinds = ["states", "corroborates", "contradicts", "inferred_from", "states", "corroborates", "contradicts", "corroborates"];
      const claimIds = kinds.map((_, i) => `c6000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`);
      claimIds.forEach((id, i) => { this.plantClaim(id, `FOCUS-CLAIM ${i + 1}`); this.plantEdge(id, F, kinds[i]); });
      this.plantEdge(claimIds[0], SRC(2), "corroborates");   // another active source on claim 1
      this.plantEdge(claimIds[1], SRC(3), "corroborates");   // another on claim 2
      this.plantEdge(claimIds[2], SRC_HIDDEN, "contradicts"); // a hidden one: shown by its state, never its title
      return { F, claims: claimIds, kinds, topics: { big: "content/tool/focus-big", mid: "content/tool/focus-mid", three: "content/tool/focus-three", one: "content/tool/focus-one", twelve: "content/tool/focus-twelve" },
        counts: { F: 14, big: 18, mid: 7, three: 3, one: 1, twelve: 12 } };
    },
    // rwr-report-nodes: a research report. owner: "alice"/"bob" = that person's PRIVATE report; null = shared. runOwner: whose run a shared
    // report came from. cites: source ids; claims: the claim ids it produced. Returns the id.
    plantReport({ n, title, date = "2026-11-18", owner = null, runOwner = null, cites = [], claims: made = [], question = null, startedKind = null, lifecycle = "active" }) {
      const id = `e6000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
      reports.set(id, { id, title: title ?? `Report number ${n}`, date, at: `${date}T12:00:00.${String(n).padStart(3, "0")}Z`, owner: owner ? PEOPLE[owner].sub : null,
        runOwner: runOwner ? PEOPLE[runOwner].sub : null, cites, claims: made, question, startedKind, lifecycle });
      return id;
    },
    dropReport(id) { reports.delete(id); },
    plantEdge(claim, source, edge) { edges.push({ claim, source, edge }); },
    plantClaim(id, text) { claims.set(id, { id, text, created: iso(now()) }); },
    account(person) { return Object.fromEntries([...accounts[person].entries()].map(([k, v]) => [k, { ...v }])); },
    plantAccount(person, key, value) { const c = cur(person, key); accounts[person].set(key, { value, version: c + 1 }); accounts.tomb[person].delete(key); },
    privateClaimOwner(id) { return privateClaims.get(id) ?? null; },
    placedRecords() { return records.map((r) => ({ ...r })); },
    sourceTitle(id) { return sources.get(id)?.title ?? held.get(id)?.title ?? null; },
  };
}
