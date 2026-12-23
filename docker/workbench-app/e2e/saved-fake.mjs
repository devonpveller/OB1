// A fake of the workbench's Saved back end (rwr-saved): the vitest suite (test/saved.test.tsx) and the e2e stub (e2e/saved.stub.mjs) both
// drive THIS one, so the two cannot drift. It copies the real routes' behaviour as the app sees it
// (OB1/docker/workbench/src/contracts/routes/saved.ts, repo/saved.ts, logic/saved.ts, schemas/saved.ts):
//   - GET    /contract/saved?kind=&limit=      the caller's own {items, total, unread}; reading: unread first then newest; kind a registry key (422)
//   - GET    /contract/saved/favourites-by-topic   the caller's favourites {groups:[{topic, items}], total}; an item under each topic; topic null last
//   - GET    /contract/saved/of-item?item_kind=&item_id=   the caller's own rows for ONE item {saved:[{id, kind, read}]}
//   - POST   /contract/saved                   strict {item_kind, item_id, kind}; kinds are registries (422); an id that is not a uuid is 400;
//                                              an item the caller may not see (another person's private source / private-report claim) is the SAME 404
//                                              "no such item" as a missing one; the same thing twice is the same row; 201; a person holds at most 5000
//   - PATCH  /contract/saved/<id>              strict {read: boolean}; the caller's own reading-list row only; another person's or a missing one is 404
//                                              "no such saved item"; a favourite is 400
//   - DELETE /contract/saved/<id>              the caller's own only; another person's or a missing one is the same 404
// A view is read from the item NOW: an item that is not active shows its state and reason and none of its words (title, snippet, url and topics null / []).
// Identity comes from the `who` the caller passes (the stub's mode), never from a body. The fake is not the server: the server's own isolation is its lab's.
const UUIDISH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const SAVED_KINDS = ["reading", "favourite"];
export const SAVED_ITEM_KINDS = ["source", "claim", "reference"];
export const MAX_SAVED = 5000;
const hex = (n) => n.toString(16).padStart(2, "0");
// shared library: every title carries a marker so a leak is a string match
export const SRC = (n) => `b3000000-0000-4000-8000-0000000000${hex(n)}`;
export const SRC_HIDDEN = "b3000000-0000-4000-8000-0000000000a1"; // suppressed
export const SRC_ERASED = "b3000000-0000-4000-8000-0000000000a3"; // only its marker is left
export const SRC_PRIVATE_A = "b3000000-0000-4000-8000-0000000000e1"; // alice's own private (inlet) source
export const CLAIM = (n) => `c3000000-0000-4000-8000-0000000000${hex(n)}`;
export const CLAIM_PRIVATE_A = "c3000000-0000-4000-8000-0000000000f1"; // drawn from alice's PRIVATE idea report
export const REF = (n) => `d5000000-0000-4000-8000-0000000000${hex(n)}`;
export const PRIVATE_MARKER = "SAVED-PRIVATE-MARKER-4410";
const AT = "2026-11-30T09:00:00.000Z";

export function createSavedFake({ now = () => Date.now() } = {}) {
  let rows, sources, claims, refs, tombs, seq, ownerOfPrivate;
  const reset = () => {
    seq = 0;
    rows = []; // { id, owner_sub, item_kind, item_id, kind, read_at, created_at }
    sources = new Map([
      [SRC(1), { title: "SAVED-SRC Alpha source", url: "https://example.org/alpha", lifecycle: "active", reason: null, tags: ["Topic A"] }],
      [SRC(2), { title: "SAVED-SRC Beta source", url: "https://example.org/beta", lifecycle: "active", reason: null, tags: ["Topic B", "Topic A"] }],
      [SRC(3), { title: "SAVED-SRC Gamma source (no topic)", url: null, lifecycle: "active", reason: null, tags: [] }],
      [SRC_HIDDEN, { title: "SAVED-SRC Hidden source", url: "https://example.org/hidden", lifecycle: "suppressed", reason: "wrong source", tags: ["Topic A"] }],
    ]);
    for (let i = 4; i <= 14; i++) sources.set(SRC(i), { title: `SAVED-SRC Source ${i}`, url: null, lifecycle: "active", reason: null, tags: ["Topic B"] });
    tombs = new Map([[SRC_ERASED, "debunked"]]);
    claims = new Map([
      [CLAIM(1), { text: "SAVED-CLAIM Alpha claim text", status: "active", thread: "Topic A", private_to: null }],
      [CLAIM_PRIVATE_A, { text: `${PRIVATE_MARKER} the owner's own finding`, status: "active", thread: null, private_to: "u-alice" }],
    ]);
    refs = new Map([[REF(1), { source_id: SRC(1), exact: "SAVED-REF quoted words from alpha" }]]);
    ownerOfPrivate = new Map([[SRC_PRIVATE_A, { owner: "u-alice", title: `Private mail ${PRIVATE_MARKER}`, url: "https://mail.example.org/x" }]]);
  };
  reset();
  const bad = (m) => ({ status: 400, body: { error: m } });
  const strict = (b, allowed) => !b || typeof b !== "object" || Array.isArray(b) ? bad("invalid request: the body must be a JSON object") : Object.keys(b).some((k) => !allowed.includes(k)) ? { status: 400, body: { error: "invalid request", detail: { issues: [{ message: "unrecognized key" }] } } } : null;
  const unreg = (registry, value) => ({ status: 422, body: { error: `'${value}' is not a registered ${registry}`, detail: { registry, value } } });
  const NO_SUCH = { status: 404, body: { error: "no such saved item" } };

  const visible = (who, kind, id) => {
    if (kind === "source") return sources.has(id) || ownerOfPrivate.get(id)?.owner === who.sub;
    if (kind === "claim") { const c = claims.get(id); return !!c && (c.private_to === null || c.private_to === who.sub); }
    if (kind === "reference") return refs.has(id);
    return false;
  };
  const hidden = (state, reason, priv = false) => ({ state, reason, title: null, snippet: null, url: null, topics: [], private: priv });
  const cut = (s, n) => { const t = s.replace(/\s+/g, " ").trim(); return t.length <= n ? t : t.slice(0, n - 1).trimEnd() + "…"; };
  const sourceView = (who, id) => {
    const s = sources.get(id);
    if (s) return s.lifecycle === "active" ? { state: "active", reason: null, title: s.title, snippet: null, url: s.url, topics: s.tags.slice(0, 8), private: false } : hidden(s.lifecycle, s.reason ?? "retracted (no reason recorded)");
    if (tombs.has(id)) return hidden("erased", tombs.get(id));
    const p = ownerOfPrivate.get(id);
    if (p && p.owner === who.sub) return { state: "active", reason: null, title: p.title, snippet: null, url: p.url, topics: [], private: true };
    return hidden("unavailable", null);
  };
  const view = (who, r) => {
    if (r.item_kind === "source") return sourceView(who, r.item_id);
    if (r.item_kind === "claim") {
      const c = claims.get(r.item_id);
      if (!c || (c.private_to !== null && c.private_to !== who.sub)) return hidden("unavailable", null);
      return c.status === "active" ? { state: "active", reason: null, title: cut(c.text, 300), snippet: null, url: null, topics: c.thread ? [c.thread] : [], private: c.private_to !== null } : hidden(c.status, "this claim was retracted", c.private_to !== null);
    }
    const f = refs.get(r.item_id);
    if (!f) return hidden("unavailable", null);
    const s = sourceView(who, f.source_id);
    return s.state === "active" ? { ...s, snippet: cut(f.exact, 200) } : s;
  };
  const out = (who, r) => ({ id: r.id, item_kind: r.item_kind, item_id: r.item_id, kind: r.kind, read: r.kind === "reading" && r.read_at !== null, read_at: r.read_at, created_at: r.created_at, view: view(who, r) });
  const mine = (who) => rows.filter((r) => r.owner_sub === who.sub);
  const unread = (who) => mine(who).filter((r) => r.kind === "reading" && r.read_at === null).length;
  const groupBy = (items) => {
    const by = new Map(); const none = [];
    for (const it of items) {
      const ts = [...new Set(it.view.topics)];
      if (!ts.length) none.push(it);
      for (const t of ts) by.set(t, [...(by.get(t) ?? []), it]);
    }
    const groups = [...by.entries()].sort((a, b) => a[0].toLowerCase().localeCompare(b[0].toLowerCase())).map(([topic, items]) => ({ topic, items }));
    if (none.length) groups.push({ topic: null, items: none });
    return groups;
  };

  function handle(who, method, url, body) {
    const u = new URL(url, "http://x");
    const p = u.pathname;
    const P = "/workbench/contract/saved";
    if (p !== P && !p.startsWith(P + "/")) return null;
    const lim = (def, max) => { const n = Number(u.searchParams.get("limit") ?? def); return !Number.isFinite(n) || n <= 0 ? def : Math.min(max, Math.max(1, Math.trunc(n))); };
    if (p === P && method === "GET") {
      const kind = u.searchParams.get("kind");
      if (kind && !SAVED_KINDS.includes(kind)) return unreg("saved_kinds", kind);
      const all = mine(who).filter((r) => !kind || r.kind === kind);
      const sorted = [...all].sort((a, b) => (a.read_at !== null) - (b.read_at !== null) || (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0) || (a.id < b.id ? -1 : 1));
      return { status: 200, body: { items: sorted.slice(0, lim(200, 500)).map((r) => out(who, r)), total: all.length, unread: unread(who) } };
    }
    if (p === P + "/favourites-by-topic" && method === "GET") {
      const all = mine(who).filter((r) => r.kind === "favourite").sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0) || (a.id < b.id ? -1 : 1));
      return { status: 200, body: { groups: groupBy(all.slice(0, lim(500, 500)).map((r) => out(who, r))), total: all.length } };
    }
    if (p === P + "/of-item" && method === "GET") {
      const k = u.searchParams.get("item_kind"), i = u.searchParams.get("item_id");
      if (!k || !i) return bad("item_kind and item_id are required");
      if (!SAVED_ITEM_KINDS.includes(k)) return unreg("saved_item_kinds", k);
      if (!UUIDISH.test(i)) return bad("item_id must be an id");
      return { status: 200, body: { saved: mine(who).filter((r) => r.item_kind === k && r.item_id === i.toLowerCase()).map((r) => ({ id: r.id, kind: r.kind, read: r.kind === "reading" && r.read_at !== null })) } };
    }
    if (p === P && method === "POST") {
      const s = strict(body, ["item_kind", "item_id", "kind"]);
      if (s) return s;
      if (typeof body.item_kind !== "string" || typeof body.item_id !== "string" || typeof body.kind !== "string") return bad("invalid request");
      if (!UUIDISH.test(body.item_id)) return bad("invalid request");
      if (!SAVED_ITEM_KINDS.includes(body.item_kind)) return unreg("saved_item_kinds", body.item_kind);
      if (!SAVED_KINDS.includes(body.kind)) return unreg("saved_kinds", body.kind);
      const id = body.item_id.toLowerCase();
      if (!visible(who, body.item_kind, id)) return { status: 404, body: { error: "no such item" } };
      let r = mine(who).find((x) => x.item_kind === body.item_kind && x.item_id === id && x.kind === body.kind);
      if (!r) {
        if (mine(who).length >= MAX_SAVED) return { status: 409, body: { error: `your saved list is full (${MAX_SAVED}); nothing is removed to make room`, detail: {} } };
        r = { id: `5a0e0000-0000-4000-8000-${String(++seq).padStart(12, "0")}`, owner_sub: who.sub, item_kind: body.item_kind, item_id: id, kind: body.kind, read_at: null, created_at: new Date(now() + seq).toISOString() };
        rows.push(r);
      }
      return { status: 201, body: out(who, r) };
    }
    const m = /^\/workbench\/contract\/saved\/([^/]+)$/.exec(p);
    if (m && method === "PATCH") {
      const s = strict(body, ["read"]);
      if (s) return s;
      if (typeof body.read !== "boolean") return bad("invalid request");
      const r = UUIDISH.test(m[1]) ? mine(who).find((x) => x.id === m[1]) : null;
      if (!r) return NO_SUCH;
      if (r.kind !== "reading") return bad("only a reading-list item can be marked read");
      r.read_at = body.read ? r.read_at ?? new Date(now()).toISOString() : null;
      return { status: 200, body: out(who, r) };
    }
    if (m && method === "DELETE") {
      const r = UUIDISH.test(m[1]) ? mine(who).find((x) => x.id === m[1]) : null;
      if (!r) return NO_SUCH;
      rows = rows.filter((x) => x !== r);
      return { status: 200, body: { id: r.id } };
    }
    return { status: 404, body: { error: "not found" } };
  }
  return {
    handle, reset,
    rows: () => rows,
    // rwr-chat-used-panel: a shared source or claim another fake planted (the Chat lab's own universe), so a save of it is not "no such item"
    plant: (kind, id, o = {}) => {
      if (kind === "source") sources.set(id.toLowerCase(), { title: o.title ?? "planted source", url: null, lifecycle: "active", reason: null, tags: [] });
      if (kind === "claim") claims.set(id.toLowerCase(), { text: o.title ?? "planted claim", status: "active", thread: null, private_to: null });
    },
    // plants a later change under a saved item: the source is hidden / erased after it was saved
    hide: (id, reason = "wrong source") => { const s = sources.get(id); if (s) { s.lifecycle = "suppressed"; s.reason = reason; } },
    erase: (id, reason = "debunked") => { sources.delete(id); tombs.set(id, reason); },
    retractClaim: (id) => { const c = claims.get(id); if (c) c.status = "retracted"; },
  };
}
