// A fake of the workbench's proposed-changes LIST route for the History tab's tests (rwr-history-changes): the vitest suite
// (test/history-changes.test.tsx) and the e2e stub (e2e/history.stub.mjs) both drive THIS one. It sits on docs-fake.mjs (who owns a
// document, its text) and versions-fake.mjs (its current version) and copies the real route as the app sees it
// (OB1/docker/workbench/src/routes/documents_changes.ts GET /changes, documents/changes.ts listChanges / summary):
//   - GET /documents/changes?path=&state=&limit= answers { path, counts: { open, merged, discarded }, total, changes: [summary] }, newest
//     first; state is open (the default) | merged | discarded | all (400 "state is open, merged, discarded or all"); limit a whole
//     number 1 or more, at most 200 (400); `counts` always tallies every state of the asked document (or of all the caller's);
//   - a summary is { id, path, title, origin: { kind, ref, class }, state, base_version, re_checked_against, document_moved_on,
//     parts, overlaps, created_at, closed_at, merged_version }; re_checked_against is the document's CURRENT version for an OPEN change
//     whose document text differs from the text the change was written against (null otherwise, and always null once closed);
//   - a path that is not the caller's document answers EXACTLY like a missing one: 404 {"error":"no such document"};
//   - every query is filtered by owner: one person never sees another's change, in a list or a count.
// plant() is the test door (the real store is created by POST /changes, which this item does not use).
import { createHash } from "node:crypto";
import { PEOPLE } from "./docs-fake.mjs";

const NO = { status: 404, body: { error: "no such document" } };
const bad = (error, status = 400) => ({ status, body: { error } });
const LIMIT_MAX = 200, LIMIT_DEFAULT = 50;
const STATES = ["open", "merged", "discarded"];
const whole = (v) => (typeof v === "number" ? v : typeof v === "string" && /^\d{1,9}$/.test(v) ? Number(v) : NaN);
const fileText = (d) => d.raw ?? `---\ntitle: ${JSON.stringify(d.title)}\n---\n${d.body}`;
const hashOf = (d) => createHash("sha256").update(fileText(d)).digest("hex");

export function createChangesFake({ docs, vers, now = () => Date.now() }) {
  let rows = []; // { id, owner, path, title, kind, ref, cls, state, base_version, base_hash, parts, created }
  let n = 0;
  const reset = () => { rows = []; n = 0; };
  const currentVersion = (person, path) => {
    const r = vers.handle(person, "GET", `/workbench/documents/versions?path=${encodeURIComponent(path)}&limit=1`);
    return r && r.status === 200 ? r.body.current_version : null;
  };

  // a change as POST /changes would store it: written against the document as it is NOW (its version and its text)
  function plant(person, { path, title, kind = "chat", ref = "", cls = "local", state = "open", parts = 1 }) {
    const who = PEOPLE[person];
    const d = docs.db().docs.get(path);
    if (!d || d.owner !== who.sub) throw new Error("plant: not that person's document");
    const row = { id: `c0000000-0000-4000-8000-${String(++n).padStart(12, "0")}`, owner: who.sub, path, title, kind, ref, cls, state,
      base_version: currentVersion(person, path), base_hash: hashOf(d), parts, created: new Date(now() + n).toISOString() };
    rows.push(row);
    return row.id;
  }
  const setState = (id, state) => { const r = rows.find((x) => x.id === id); if (r) r.state = state; };

  function handle(person, method, url) {
    const u = new URL(url, "http://x");
    if (method !== "GET" || u.pathname !== "/workbench/documents/changes") return null;
    const who = PEOPLE[person];
    if (!who) return { status: 401, body: { error: "sign in" } };
    const q = (k) => u.searchParams.get(k);
    const limitQ = q("limit");
    let limit = LIMIT_DEFAULT;
    if (limitQ != null) { limit = whole(limitQ); if (!Number.isInteger(limit) || limit < 1) return bad("limit is a whole number, 1 or more"); if (limit > LIMIT_MAX) return bad(`limit is at most ${LIMIT_MAX}`); }
    let rel = null;
    const raw = q("path");
    if (raw) {
      const p = raw.startsWith("documents/") ? raw : `documents/${who.key}/${raw}`;
      const d = docs.db().docs.get(p);
      if (!d || d.owner !== who.sub) return NO;
      rel = p;
    }
    const state = q("state") ?? "open";
    if (state !== "all" && !STATES.includes(state)) return bad("state is open, merged, discarded or all");
    const mine = rows.filter((r) => r.owner === who.sub && (rel == null || r.path === rel));
    const counts = { open: 0, merged: 0, discarded: 0 };
    for (const r of mine) counts[r.state]++;
    const listed = mine.filter((r) => state === "all" || r.state === state).sort((a, b) => (a.created < b.created ? 1 : a.created > b.created ? -1 : 0)).slice(0, limit);
    const changes = listed.map((r) => {
      const d = docs.db().docs.get(r.path);
      const moved = r.state === "open" && d != null && hashOf(d) !== r.base_hash;
      return { id: r.id, path: r.path, title: r.title, origin: { kind: r.kind, ref: r.ref, class: r.cls }, state: r.state, base_version: r.base_version,
        re_checked_against: moved ? currentVersion(person, r.path) : null, document_moved_on: moved,
        parts: { total: r.parts, accepted: 0, rejected: 0, sent_back: 0, undecided: r.parts, undecided_without_comment: r.parts }, overlaps: 0,
        created_at: r.created, closed_at: r.state === "open" ? null : r.created, merged_version: null };
    });
    return { status: 200, body: { path: rel, counts, total: state === "all" ? counts.open + counts.merged + counts.discarded : counts[state], changes } };
  }
  return { handle, plant, setState, reset, rows: () => rows.map((r) => ({ ...r })) };
}
