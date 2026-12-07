// A fake of the workbench's proposed-changes back end for the Review screen's tests (rwr-doc-review): the vitest suite
// (test/review.test.tsx) and the e2e stub (e2e/review.stub.mjs) both drive THIS one, so the two cannot drift. It sits on top of
// docs-fake.mjs (the document's file) and copies the real routes' behaviour as the app sees it
// (OB1/docker/workbench/src/routes/documents_changes.ts, documents/changes.ts):
//   - GET /documents/changes?path=&state=&limit= answers { path, counts: {open, merged, discarded}, total, changes: [summary] }, newest
//     first; state is open | merged | discarded | all (default open), anything else 400; a path that is not the caller's listed
//     document is 404 {"error":"no such document"}; a limit over 200 is 400;
//   - GET /documents/changes/:id answers the summary plus parts_list (id, index, line, decision, comment, old_text, new_text,
//     context_before, context_after, fit, decided_at), overlap_with and merge { can_merge, blockers, cites_to_place }; another
//     person's change, a missing one and a malformed id are the SAME 404 {"error":"no such change"};
//   - POST /documents/changes/:id/decide { part_id, decision?, comment? } or { all: accepted | rejected }: one part, or every part still
//     undecided; a closed change is 409 "this change is already <state>"; an unknown part is 404 "no such part";
//   - POST /documents/changes/:id/merge: the accepted parts go into the CURRENT text as a NEW version (commit message
//     "documents: merge change into <path>"); undecided parts without a comment, or no accepted part, or a part that no longer fits
//     is 409 and nothing is written; answers { version, applied, cites_to_place, cites_queued, change };
//   - POST /documents/changes/:id/discard closes it, kept readable (state discarded); a merged one cannot be (409);
//   - blockers is the server's own list of sentences (counts of undecided parts without a comment, "no part is accepted", accepted parts
//     that no longer fit).
// Nothing here is a producer: `plant()` is how a test or the stub makes a change (the producers - chat, Refine, research - are other items).
import { createHash } from "node:crypto";
import { PEOPLE } from "./docs-fake.mjs";

const NO_CHANGE = { status: 404, body: { error: "no such change" } };
const NO_DOC = { status: 404, body: { error: "no such document" } };
const NO_PART = { status: 404, body: { error: "no such part" } };
const bad = (error, status = 400, more = {}) => ({ status, body: { error, ...more } });
const UUIDISH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DECISIONS = ["undecided", "accepted", "rejected", "sent_back"];
const COMMENT_MAX = 2000;
const sha256 = (t) => createHash("sha256").update(String(t), "utf8").digest("hex");
const fileText = (d) => d.raw ?? `---\ntitle: ${JSON.stringify(d.title)}\n---\n${d.body}`;
const versionCount = (d) => d.history.filter((_, i) => d.blobs?.[i] !== undefined).length;
// the server keeps each line WITH its terminator (changes_hunks.ts toLines; a part's text is its lines joined with ""): "a\nb\n" is two lines
const toLines = (text) => {
  if (text === "") return [];
  const out = [];
  let from = 0;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", from)) { out.push(text.slice(from, i + 1)); from = i + 1; }
  if (from < text.length) out.push(text.slice(from));
  return out;
};
const term = (l) => (l.endsWith("\n") ? l : l + "\n");
const SUBTREE = /^(documents\/(?:[^./][^/]*\/)?)\.(trash|archive)\//;

const eqLines = (a, b, at) => b.every((l, i) => a[at + i] === l);
// where an accepted part goes in the CURRENT text (null: it no longer fits): the exact place when the text is as the change found it;
// else its old lines must occur once; an insertion needs its saved context adjacent.
function placeOf(cur, same, p) {
  if (same) return p.base_start;
  const hits = [];
  if (p.old.length) {
    for (let i = 0; i + p.old.length <= cur.length; i++) if (eqLines(cur, p.old, i)) hits.push(i);
    return hits.length === 1 ? hits[0] : null;
  }
  for (let i = 0; i <= cur.length; i++) {
    if (eqLines(cur, p.before, i - p.before.length) && i - p.before.length >= 0 && eqLines(cur, p.after, i) && (p.before.length || p.after.length)) hits.push(i);
  }
  return hits.length === 1 ? hits[0] : null;
}
function apply(text, same, parts) {
  const cur = toLines(text);
  const placed = parts.map((p) => ({ p, at: placeOf(cur, same, p) }));
  const unfit = placed.filter((x) => x.at === null).map((x) => x.p.idx);
  if (unfit.length) return { text, unfit };
  let out = [...cur];
  for (const { p, at } of [...placed].sort((a, b) => b.at - a.at)) out.splice(at, p.old.length, ...p.neu);
  return { text: out.join(""), unfit: [], applied: parts.length };
}

// `vers` (optional, rwr-history-changes): the versions fake (versions-fake.mjs); with it a change's base version and its re-checked-against
// version are the document's current version as that route reports it (the History tab's tests), without it the document's own version count.
export function createChangesFake({ docs, vers = null, now = () => Date.now() }) {
  let changes = [];
  let n = 0;
  const reset = () => { changes = []; n = 0; };
  const nid = (k) => `c${k}000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
  const stamp = () => new Date(now() + n).toISOString();
  const currentVersion = (person, path, d) => {
    if (!vers) return versionCount(d) || null;
    const r = vers.handle(person, "GET", `/workbench/documents/versions?path=${encodeURIComponent(path)}&limit=1`);
    return r && r.status === 200 ? r.body.current_version : null;
  };

  // plant({ owner: "alice", path, title, origin_kind, origin_ref, origin_class, parts: [{ start, old: [..], neu: [..] }] }): the parts are
  // line hunks against the file as it is now (start = 0-based line of the first replaced line, or the line an insertion goes before)
  // The History tab's form (rwr-history-changes): plant(person, { path, title, kind, ref, cls, state, parts: <a count> }) answers the new id; the
  // change has that many undecided one-line parts and is written against the document and its current version as they are NOW.
  function plant(o, h) {
    if (typeof o === "string") {
      const who = PEOPLE[o];
      const d = docs.db().docs.get(h.path);
      if (!d || d.owner !== who.sub) throw new Error("plant: not that person's document");
      const state = h.state ?? "open";
      const c = plant1({ owner: o, path: h.path, title: h.title, origin_kind: h.kind ?? "chat", origin_ref: h.ref ?? "", origin_class: h.cls ?? "local",
        parts: Array.from({ length: h.parts ?? 1 }, (_, i) => ({ start: i, old: [], neu: [] })) });
      c.state = state;
      if (state !== "open") c.closed_at = c.created_at;
      return c.id;
    }
    return plant1(o);
  }
  function plant1(o) {
    const who = PEOPLE[o.owner];
    const d = docs.db().docs.get(o.path);
    const text = fileText(d);
    const lines = toLines(text);
    const id = nid("c");
    const c = {
      id, owner: who.sub, path: o.path, title: o.title, origin_kind: o.origin_kind ?? "refine", origin_ref: o.origin_ref ?? "", origin_class: o.origin_class ?? "local",
      person: o.owner, state: "open", base_version: currentVersion(o.owner, o.path, d), base_hash: sha256(text), created_at: stamp(), closed_at: null, merged_version: null,
      parts: o.parts.map((p, i) => ({
        id: nid("d"), idx: i, base_start: p.start, old: p.old.map(term), neu: p.neu.map(term),
        before: lines.slice(Math.max(0, p.start - 3), p.start), after: lines.slice(p.start + p.old.length, p.start + p.old.length + 3),
        decision: "undecided", comment: "", decided_at: null,
      })),
    };
    changes.push(c);
    return c;
  }

  const counts = (parts) => {
    const c = { total: parts.length, accepted: 0, rejected: 0, sent_back: 0, undecided: 0, undecided_without_comment: 0 };
    for (const p of parts) { c[p.decision]++; if (p.decision === "undecided" && p.comment === "") c.undecided_without_comment++; }
    return c;
  };
  const docOf = (c) => docs.db().docs.get(c.path);
  const places = (c) => {
    const d = docOf(c);
    const text = fileText(d);
    const cur = toLines(text);
    const same = sha256(text) === c.base_hash;
    return new Map(c.parts.map((p) => [p.idx, placeOf(cur, same, p)]));
  };
  const overlapsOf = (c) => {
    if (c.state !== "open") return [];
    const mine = places(c);
    const out = [];
    for (const o of changes) {
      if (o.id === c.id || o.owner !== c.owner || o.path !== c.path || o.state !== "open") continue;
      const theirs = places(o);
      const a = c.parts.filter((p) => mine.get(p.idx) != null && o.parts.some((q) => theirs.get(q.idx) != null && collide(mine.get(p.idx), p, theirs.get(q.idx), q)));
      const b = o.parts.filter((q) => theirs.get(q.idx) != null && c.parts.some((p) => mine.get(p.idx) != null && collide(mine.get(p.idx), p, theirs.get(q.idx), q)));
      if (a.length) out.push({ change_id: o.id, title: o.title, part_ids: a.map((p) => p.id), other_part_ids: b.map((p) => p.id) });
    }
    return out;
  };
  const collide = (x, p, y, q) => x <= y + q.old.length && y <= x + p.old.length;
  const blockersOf = (c, fits) => {
    if (c.state !== "open") return [`this change is ${c.state}`];
    const out = [];
    const k = counts(c.parts);
    if (k.undecided_without_comment) out.push(`${k.undecided_without_comment} part${k.undecided_without_comment === 1 ? " is" : "s are"} undecided and ha${k.undecided_without_comment === 1 ? "s" : "ve"} no comment`);
    if (!k.accepted) out.push("no part is accepted");
    const nofit = c.parts.filter((p) => p.decision === "accepted" && fits.get(p.idx) === false).length;
    if (nofit) out.push(`${nofit} accepted part${nofit === 1 ? " no longer fits" : "s no longer fit"} the document as it is now`);
    return out;
  };
  const summary = (c) => {
    const d = docOf(c);
    const moved = c.state === "open" && sha256(fileText(d)) !== c.base_hash;
    return {
      id: c.id, path: c.path, title: c.title, origin: { kind: c.origin_kind, ref: c.origin_ref, class: c.origin_class }, state: c.state, base_version: c.base_version,
      re_checked_against: moved ? currentVersion(c.person, c.path, d) : null, document_moved_on: moved, parts: counts(c.parts), overlaps: overlapsOf(c).length,
      created_at: c.created_at, closed_at: c.closed_at, merged_version: c.merged_version,
    };
  };
  const full = (c) => {
    const open = c.state === "open";
    const pl = open ? places(c) : null;
    const fits = new Map(c.parts.map((p) => [p.idx, open ? pl.get(p.idx) != null : null]));
    const blockers = blockersOf(c, fits);
    return {
      ...summary(c),
      parts_list: c.parts.map((p) => ({
        id: p.id, index: p.idx, line: p.base_start + 1, decision: p.decision, comment: p.comment, old_text: p.old.join(""), new_text: p.neu.join(""),
        context_before: p.before.join(""), context_after: p.after.join(""), fit: open ? (fits.get(p.idx) ? "fits" : "no_longer_fits") : null, decided_at: p.decided_at,
      })),
      overlap_with: overlapsOf(c),
      merge: { can_merge: open && blockers.length === 0, blockers, cites_to_place: 0 },
    };
  };
  const find = (who, id) => (UUIDISH.test(id) ? changes.find((c) => c.id === id && c.owner === who.sub) : undefined);

  function commit(d, message) {
    const text = fileText(d);
    const at = new Date(now()).toISOString();
    d.committed = text;
    d.hdates = [...(d.hdates ?? d.history.map(() => d.updated)), at];
    d.history.push(message);
    d.blobs = { ...(d.blobs ?? {}), [d.history.length - 1]: text };
    d.updated = at;
  }

  // handle(person, method, url, body) -> { status, body } | null (null: not a changes route)
  function handle(person, method, url, body = {}) {
    const u = new URL(url, "http://x");
    const p = u.pathname;
    const m = /^\/workbench\/documents\/changes(?:\/([^/]+?)(?:\/(decide|merge|discard))?)?$/.exec(p);
    if (!m) return null;
    const who = PEOPLE[person];
    if (!who) return { status: 401, body: { error: "sign in" } };
    const [, id, verb] = m;
    if (!id && method === "GET") {
      const q = (k) => u.searchParams.get(k);
      const state = q("state") ?? "open";
      let limit = 50;
      if (q("limit") != null) { limit = /^\d{1,9}$/.test(q("limit")) ? Number(q("limit")) : NaN; if (!(limit >= 1)) return bad("limit is a whole number, 1 or more"); if (limit > 200) return bad("limit is at most 200"); }
      let rel = null;
      if (q("path")) {
        const raw = q("path");
        rel = raw.startsWith("documents/") ? raw : `documents/${who.key}/${raw}`;
        const d = docs.db().docs.get(rel);
        if (!d || d.owner !== who.sub) return NO_DOC;
      }
      if (state !== "all" && !["open", "merged", "discarded"].includes(state)) return bad("state is open, merged, discarded or all");
      const mine = changes.filter((c) => c.owner === who.sub && (!rel || c.path === rel));
      const tally = { open: 0, merged: 0, discarded: 0 };
      for (const c of mine) tally[c.state]++;
      const listed = mine.filter((c) => state === "all" || c.state === state).sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).slice(0, limit);
      return { status: 200, body: { path: rel, counts: tally, total: state === "all" ? mine.length : tally[state], changes: listed.map(summary) } };
    }
    const c = id ? find(who, id) : undefined;
    if (id && method === "GET" && !verb) return c ? { status: 200, body: full(c) } : NO_CHANGE;
    if (!id || method !== "POST" || !verb) return null;
    if (!c) return NO_CHANGE;
    const closed = () => bad(`this change is already ${c.state}`, 409);
    if (verb === "decide") {
      const hasAll = body.all != null, hasPart = body.part_id != null;
      if (hasAll === hasPart) return bad("name one part (part_id) or all of the undecided ones (all), not both and not neither");
      let decision = null;
      if (body.decision != null) { if (!DECISIONS.includes(body.decision)) return bad(`decision is one of ${DECISIONS.join(", ")}`); decision = body.decision; }
      if (hasAll) {
        if (body.all !== "accepted" && body.all !== "rejected") return bad("all is accepted or rejected");
        if (body.comment != null) return bad("a comment belongs to one part");
        decision = body.all;
      }
      let comment = null;
      if (body.comment != null) {
        const s = typeof body.comment === "string" ? body.comment.trim() : "";
        // eslint-disable-next-line no-control-regex
        if (typeof body.comment !== "string" || Array.from(s).length > COMMENT_MAX || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(s)) return bad(`a comment is text of at most ${COMMENT_MAX} characters, with no control characters`);
        comment = s;
      }
      if (decision === null && comment === null) return bad("give a decision, a comment, or both");
      if (c.state !== "open") return closed();
      if (hasAll) { for (const q of c.parts) if (q.decision === "undecided") { q.decision = decision; q.decided_at = stamp(); } return { status: 200, body: full(c) }; }
      const part = UUIDISH.test(String(body.part_id)) ? c.parts.find((q) => q.id === body.part_id) : undefined;
      if (!part) return NO_PART;
      if (decision !== null) { part.decision = decision; part.decided_at = stamp(); }
      if (comment !== null) part.comment = comment;
      return { status: 200, body: full(c) };
    }
    if (verb === "discard") {
      if (c.state === "merged") return closed();
      if (c.state === "open") { c.state = "discarded"; c.closed_at = stamp(); }
      return { status: 200, body: full(c) };
    }
    // merge
    if (c.state !== "open") return closed();
    const d = docOf(c);
    if (SUBTREE.test(c.path)) return bad("put the document back from the trash or the archive before merging a change");
    const k = counts(c.parts);
    if (k.undecided_without_comment) return bad(`${k.undecided_without_comment} part${k.undecided_without_comment === 1 ? " is" : "s are"} undecided and ha${k.undecided_without_comment === 1 ? "s" : "ve"} no comment: decide or comment on every part before merging`, 409, { reason: "undecided", undecided: k.undecided_without_comment });
    if (!k.accepted) return bad("no part is accepted: there is nothing to merge (discard the change instead)", 409, { reason: "nothing_accepted" });
    const last = d.blobs?.[Math.max(...Object.keys(d.blobs ?? { 0: 0 }).map(Number))];
    if (last !== undefined && fileText(d) !== last) commit(d, `documents: edit ${c.path}`);
    const cur = fileText(d);
    const accepted = c.parts.filter((q) => q.decision === "accepted");
    const res = apply(cur, sha256(cur) === c.base_hash, accepted);
    if (res.unfit.length) {
      const ids = accepted.filter((q) => res.unfit.includes(q.idx)).map((q) => q.id);
      return bad(`${ids.length} accepted part${ids.length === 1 ? " no longer fits" : "s no longer fit"} the document as it is now (re-checked against v${versionCount(d)}): nothing was merged; decide ${ids.length === 1 ? "it" : "them"} again`, 409, { reason: "no_longer_fits", no_longer_fits: ids, re_checked_against: versionCount(d) });
    }
    if (res.text === cur) return bad("the accepted parts change nothing: the document already has them", 409, { reason: "no_change" });
    d.raw = res.text;
    commit(d, `documents: merge change into ${c.path}`);
    c.state = "merged"; c.closed_at = stamp(); c.merged_version = versionCount(d);
    return { status: 200, body: { version: c.merged_version, applied: res.applied, cites_to_place: 0, cites_queued: 0, change: full(c) } };
  }
  const setState = (id, state) => { const c = changes.find((x) => x.id === id); if (c) c.state = state; };
  return { handle, reset, plant, setState, all: () => changes, rows: () => changes.map((c) => ({ ...c })) };
}
