// A fake of the workbench's versions back end for the History tab's tests (rwr-doc-history): the vitest suite
// (test/history.test.tsx) and the e2e stub (e2e/history.stub.mjs) both drive THIS one, so the two cannot drift. It sits on top of
// docs-fake.mjs (the documents' text per history line is `blobs` there) and copies the real routes' behaviour as the app sees it
// (OB1/docker/workbench/src/routes/documents_versions.ts and documents/versions.ts):
//   - a VERSION is a history line that CHANGED the text (created / edit / restore); a move (archive, trash, ...) is not one, so
//     the numbers never shift; numbered from 1 at the oldest; the unsaved text on disk is NOT a version until a snapshot or a restore
//     settles it (commits it);
//   - GET /documents/versions?path=&limit=&before= answers { path, current_version, unsaved_changes, total, versions: [{ version,
//     commit, saved_at, author, message, snapshots: [{ id, name, kind, version, created_at }] }], next }, newest first; limit at most 500
//     (400 "limit is at most 500"), a limit / before that is not a whole number 1 or more is 400;
//   - GET /documents/snapshots?path= answers { path, total, snapshots };
//   - POST /documents/snapshot { path, name, version? } -> 201 { snapshot, current_version }; the name is 1 to 120 characters with no control
//     character (400 "a snapshot needs a name of 1 to 120 characters"); a version that is not there is 404 "no such version";
//   - POST /documents/restore-version { path, version | snapshot_id } names exactly one (400); a trashed / archived document is 400; a
//     target that is not there is 404 "no such version" / "no such snapshot" (another person's snapshot answers the same); the target's
//     text equal to the current one answers { restored: false, unchanged: true, ... } and changes nothing; otherwise "Before restoring
//     vN" is added as a snapshot (kind before_restore) on the current version and the old text becomes a NEW version;
//   - GET /documents/compare?path=&from=&to= answers { path, from, to, identical, added, removed, diff } (git-style unified diff);
//   - another person's document answers EXACTLY like a missing one: 404 {"error":"no such document"}, before anything else is read;
//   - an author is shown only when it is the caller's own name, a message only the app's own ("documents: ...").
import { createHash } from "node:crypto";
import { PEOPLE } from "./docs-fake.mjs";

const SUBTREE = /^(documents\/(?:[^./][^/]*\/)?)\.(trash|archive)\//;
const NO = { status: 404, body: { error: "no such document" } };
const bad = (error, status = 400) => ({ status, body: { error } });
const NAME_MAX = 120;
const LIMIT_MAX = 500, LIMIT_DEFAULT = 100;
const sha1 = (t) => createHash("sha1").update(String(t)).digest("hex");
const whole = (v) => (typeof v === "number" ? v : typeof v === "string" && /^\d{1,9}$/.test(v) ? Number(v) : NaN);
const isWhole = (n) => Number.isInteger(n) && n >= 1;
const UUIDISH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// the file as the documents fake holds it now (docs-fake.mjs fileText)
const fileText = (d) => d.raw ?? `---\ntitle: ${JSON.stringify(d.title)}\n---\n${d.body}`;

// a git-style unified diff of two texts: one hunk between the common first and last lines (enough for the preview)
export function unifiedDiff(path, a, b) {
  const x = a.split("\n"), y = b.split("\n");
  let s = 0;
  while (s < x.length && s < y.length && x[s] === y[s]) s++;
  let e = 0;
  while (e < x.length - s && e < y.length - s && x[x.length - 1 - e] === y[y.length - 1 - e]) e++;
  const rem = x.slice(s, x.length - e), add = y.slice(s, y.length - e);
  const c0 = Math.max(0, s - 3), c1 = Math.min(x.length, x.length - e + 3);
  const ctxA = x.slice(c0, s), ctxB = x.slice(x.length - e, c1);
  return [`diff --git a/${path} b/${path}`, "index 0000000..1111111 100644", `--- a/${path}`, `+++ b/${path}`,
    `@@ -${c0 + 1},${c1 - c0} +${c0 + 1},${ctxA.length + add.length + ctxB.length} @@`,
    ...ctxA.map((l) => " " + l), ...rem.map((l) => "-" + l), ...add.map((l) => "+" + l), ...ctxB.map((l) => " " + l)].join("\n") + "\n";
}

export function createVersionsFake({ docs, now = () => Date.now() }) {
  let snaps = []; // { id, owner, commit, blob, name, kind, created_at }
  let n = 0;
  const reset = () => { snaps = []; n = 0; };

  const versionsOf = (d, path) => {
    const out = [];
    d.history.forEach((message, i) => {
      const blob = d.blobs?.[i];
      if (blob === undefined) return; // a move: the text is the same
      out.push({ version: out.length + 1, commit: sha1(`${path}:${i}:${message}`), blobText: blob, blob: sha1("blob:" + blob), date: (d.hdates ?? [])[i] ?? d.updated, message: /^created /.test(message) ? `documents: create ${path}` : message });
    });
    return out;
  };
  const pending = (d, vs) => fileText(d) !== (vs[vs.length - 1]?.blobText ?? "");
  const commit = (d, message) => {
    const text = fileText(d);
    const at = new Date(now()).toISOString();
    d.committed = text;
    d.hdates = [...(d.hdates ?? d.history.map(() => d.updated)), at];
    d.history.push(message);
    d.blobs = { ...(d.blobs ?? {}), [d.history.length - 1]: text };
    d.updated = at;
  };
  const settle = (d, path) => { const vs = versionsOf(d, path); if (pending(d, vs)) commit(d, `documents: edit ${path}`); return versionsOf(d, path); };
  const snapOut = (s, version) => ({ id: s.id, name: s.name, kind: s.kind, version, created_at: s.created_at });
  const snapsAmong = (who, vs) => {
    const m = new Map();
    for (const s of snaps) { if (s.owner !== who.sub) continue; for (const v of vs) if (v.commit === s.commit && v.blob === s.blob) m.set(v.commit, [...(m.get(v.commit) ?? []), s]); }
    return m;
  };
  const addSnap = (who, v, name, kind) => {
    const s = { id: `5a000000-0000-4000-8000-${String(++n).padStart(12, "0")}`, owner: who.sub, commit: v.commit, blob: v.blob, name, kind, created_at: new Date(now() + n).toISOString() };
    snaps.push(s);
    return s;
  };
  const cleanName = (v) => {
    const name = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
    // eslint-disable-next-line no-control-regex
    if (!name || name.length > NAME_MAX || /[\u0000-\u001f\u007f]/.test(name)) return null;
    return name;
  };

  // handle(person, method, url, body) -> { status, body } | null (null: not a versions route)
  function handle(person, method, url, body = {}) {
    const who = PEOPLE[person];
    const u = new URL(url, "http://x");
    const p = u.pathname;
    const routes = { GET: ["/workbench/documents/versions", "/workbench/documents/snapshots", "/workbench/documents/compare"], POST: ["/workbench/documents/snapshot", "/workbench/documents/restore-version"] };
    if (!(routes[method] ?? []).includes(p)) return null;
    if (!who) return { status: 401, body: { error: "sign in" } };
    const q = (k) => u.searchParams.get(k);
    const raw = method === "GET" ? (q("path") ?? "") : String(body.path ?? "");
    const path = raw.startsWith("documents/") ? raw : `documents/${who.key}/${raw}`;
    const d = docs.db().docs.get(path);
    if (!d || d.owner !== who.sub) return NO; // another person's and a missing one are the same answer
    const rel = path;

    if (p === "/workbench/documents/versions") {
      const limitQ = q("limit"), beforeQ = q("before");
      let limit = LIMIT_DEFAULT, before = null;
      if (limitQ != null) { limit = whole(limitQ); if (!isWhole(limit)) return bad("limit is a whole number, 1 or more"); if (limit > LIMIT_MAX) return bad(`limit is at most ${LIMIT_MAX}`); }
      if (beforeQ != null) { before = whole(beforeQ); if (!isWhole(before)) return bad("before is a whole number, 1 or more"); }
      const vs = versionsOf(d, rel);
      const sn = snapsAmong(who, vs);
      const older = vs.filter((v) => before == null || v.version < before).reverse();
      const page = older.slice(0, limit);
      return { status: 200, body: {
        path: rel, current_version: vs.length ? vs[vs.length - 1].version : null, unsaved_changes: pending(d, vs), total: vs.length,
        versions: page.map((v) => ({ version: v.version, commit: v.commit, saved_at: v.date, author: who.name, message: v.message.startsWith("documents: ") ? v.message : "",
          snapshots: (sn.get(v.commit) ?? []).map((s) => snapOut(s, v.version)) })),
        next: older.length > limit ? page[page.length - 1].version : null,
      } };
    }
    if (p === "/workbench/documents/snapshots") {
      const vs = versionsOf(d, rel);
      const sn = snapsAmong(who, vs);
      const all = [];
      for (const v of vs) for (const s of sn.get(v.commit) ?? []) all.push(snapOut(s, v.version));
      all.sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : b.version - a.version));
      return { status: 200, body: { path: rel, total: all.length, snapshots: all } };
    }
    if (p === "/workbench/documents/compare") {
      const a = whole(q("from")), b = whole(q("to"));
      if (!isWhole(a)) return bad("from is a whole number, 1 or more");
      if (!isWhole(b)) return bad("to is a whole number, 1 or more");
      const vs = versionsOf(d, rel);
      const va = vs.find((v) => v.version === a), vb = vs.find((v) => v.version === b);
      if (!va || !vb) return bad("no such version", 404);
      const diff = va.blob === vb.blob ? "" : unifiedDiff(rel, va.blobText, vb.blobText);
      let added = 0, removed = 0, inHunk = false;
      for (const l of diff.split("\n")) { if (l.startsWith("@@")) inHunk = true; else if (l.startsWith("diff --git")) inHunk = false; else if (inHunk && l.startsWith("+")) added++; else if (inHunk && l.startsWith("-")) removed++; }
      const meta = (v) => ({ version: v.version, commit: v.commit, saved_at: v.date });
      return { status: 200, body: { path: rel, from: meta(va), to: meta(vb), identical: va.blob === vb.blob, added, removed, diff } };
    }
    if (p === "/workbench/documents/snapshot") {
      const name = cleanName(body.name);
      if (!name) return bad(`a snapshot needs a name of 1 to ${NAME_MAX} characters`);
      let want = null;
      if (body.version != null) { want = whole(body.version); if (!isWhole(want)) return bad("version is a whole number, 1 or more"); }
      let vs = versionsOf(d, rel);
      if (want == null) vs = settle(d, rel);
      const v = want == null ? vs[vs.length - 1] : vs.find((x) => x.version === want);
      if (!v) return bad("no such version", 404);
      const s = addSnap(who, v, name, "named");
      return { status: 201, body: { snapshot: snapOut(s, v.version), current_version: vs[vs.length - 1].version } };
    }
    // restore-version
    if (SUBTREE.test(rel)) return bad("put the document back from the trash or the archive before restoring a version");
    const hasV = body.version != null, hasS = body.snapshot_id != null;
    if (hasV === hasS) return bad("name the version or the snapshot to restore, not both and not neither");
    let wantV = null, snapId = null;
    if (hasV) { wantV = whole(body.version); if (!isWhole(wantV)) return bad("version is a whole number, 1 or more"); }
    else { snapId = typeof body.snapshot_id === "string" ? body.snapshot_id : ""; if (!UUIDISH.test(snapId)) return bad("no such snapshot", 404); }
    let vs = versionsOf(d, rel);
    let target;
    if (snapId) {
      const row = snaps.find((s) => s.id === snapId && s.owner === who.sub);
      target = row ? vs.find((v) => v.commit === row.commit && v.blob === row.blob) : undefined;
      if (!target) return bad("no such snapshot", 404);
    } else {
      target = vs.find((v) => v.version === wantV);
      if (!target) return bad("no such version", 404);
    }
    vs = settle(d, rel);
    const current = vs[vs.length - 1];
    if (target.blob === current.blob) return { status: 200, body: { restored: false, unchanged: true, from_version: target.version, version: current.version, snapshot: null } };
    const before = addSnap(who, current, `Before restoring v${target.version}`, "before_restore");
    d.raw = target.blobText;
    const t = /^title\s*:\s*(.*)$/m.exec(/^---\r?\n([\s\S]*?)\r?\n---/.exec(target.blobText)?.[1] ?? "")?.[1];
    if (t) { try { d.title = JSON.parse(t.trim()); } catch { d.title = t.trim(); } }
    commit(d, `documents: restore ${rel} to v${target.version}`);
    const after = versionsOf(d, rel);
    return { status: 200, body: { restored: true, unchanged: false, from_version: target.version, version: after[after.length - 1].version, snapshot: snapOut(before, current.version),
      hash: createHash("sha256").update(target.blobText, "utf8").digest("hex"), listing: { ok: true } } };
  }
  return { handle, reset, snapshots: () => snaps };
}
