// The fake of the workbench's settings routes for the kept-query tests (hook-level and screen-level): one store per identity (the server's seam),
// versioned PUT, and the registry's own caps as 400s (the same rules init-kept-queries.sql enforces). Shared so the two test files cannot drift.
import { KEPT_BOXES, keptKey, type KeptBox } from "../src/lib/kept-query";

type Row = { value: unknown; version: number };
// the server: one store per identity (the seam's business), the registry's caps as 400s (the same rules init-kept-queries.sql enforces)
const BAD = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁤⁦-⁩﻿]/;
const CRED = /(^|[^A-Za-z0-9])(sk-|sk_|ghp_|gho_|github_pat_|xox[abpr]-|AKIA|AIza|ya29\.|eyJ)|(^|[^a-z0-9])bearer\s/i;
// what the database does to the keys of a stored object (jsonb): shorter first, then by bytes. The order a value was sent in is lost.
const asStored = (v: any) => ({ ...v, slots: Object.fromEntries(Object.entries(v.slots).sort(([a], [b]) => Buffer.byteLength(a) - Buffer.byteLength(b) || Buffer.compare(Buffer.from(a), Buffer.from(b)))) });
export function problem(v: any, key?: string): string | null {
  if (!v || typeof v !== "object" || Array.isArray(v) || Object.keys(v).some((k) => k !== "slots") || !v.slots || typeof v.slots !== "object" || Array.isArray(v.slots)) return "must be {slots}";
  const ids = Object.keys(v.slots);
  if (ids.length > 4) return "at most 4 slots";
  for (const id of ids) {
    const s = v.slots[id];
    if (id !== "general" && (!id.startsWith("documents/") || id.length > 200 || BAD.test(id) || id.includes("\\"))) return "slot id";
    if (!s || typeof s !== "object" || Object.keys(s).some((k) => k !== "q" && k !== "recent" && k !== "s" && !(k === "u" && key === keptKey("find"))) || typeof s.q !== "string" || !Array.isArray(s.recent)) return "slot shape";
    // rwr-search-scope: an optional s, one of the three scope words (kept_query_problem() in init-kept-queries.sql)
    if ("s" in s && (typeof s.s !== "string" || !["document", "library", "library+mine"].includes(s.s))) return "slot scope";
    if ("u" in s && !(Number.isSafeInteger(s.u) && s.u >= 0)) return "slot order";
    if (s.recent.length > 5) return "at most 5 recent";
    for (const t of [s.q, ...s.recent]) if (typeof t !== "string" || t.length > 80 || BAD.test(t) || CRED.test(t)) return "query";
  }
  return null;
}
export function fakeServer() {
  const stores = new Map<string, Map<string, Row>>();
  const seen: { method: string; url: string; body?: any; who: string }[] = [];
  let who = "alice";
  let down = 0;
  let acting = false; // an admin is acting as `who`: the real server withholds kept queries and refuses their writes (settings/routes.ts actingAs)
  const mine = (w = who) => { if (!stores.has(w)) stores.set(w, new Map()); return stores.get(w)!; };
  const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status });
  // `handle` answers the settings routes only (null: not one), so a screen test puts it in front of its own fake
  const handle = async (url: string, init?: RequestInit): Promise<Response | null> => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    seen.push({ method, url, body, who });
    if (down) return json(down, { error: "down" });
    const u = new URL(url, "http://x");
    // who is signed in (rwr-doc-find-tool): the hook asks before every write; the real server always answers it
    if (u.pathname === "/workbench/workspace/whoami" && method === "GET") return json(200, { subject_sub: `u-${who}`, actor_sub: `u-${who}`, name: who });
    if (u.pathname === "/workbench/settings" && method === "GET") {
      return json(200, { admin: false, settings: KEPT_BOXES.map((b) => ({ key: keptKey(b), value: acting ? null : mine().get(keptKey(b))?.value ?? null, version: acting ? 0 : mine().get(keptKey(b))?.version ?? 0 })) });
    }
    const m = /^\/workbench\/settings\/(.+)$/.exec(u.pathname);
    if (m && method === "PUT") {
      const key = decodeURIComponent(m[1]);
      if (acting) return json(403, { error: "kept searches are not kept while acting as another person" });
      const why = problem(body.value, key);
      if (why) return json(400, { error: `${key}: ${why}` });
      const cur = mine().get(key)?.version ?? 0;
      if (body.version !== undefined && body.version !== cur) return json(409, { error: `the setting changed since it was read (version ${cur}, not ${body.version})` });
      mine().set(key, { value: asStored(body.value), version: cur + 1 });
      return json(200, { key, value: body.value, version: cur + 1 });
    }
    return null;
  };
  const fetcher = async (url: string, init?: RequestInit) => (await handle(url, init)) ?? json(404, { error: "no such route" });
  return {
    handle, fetcher, seen, mine,
    as: (w: string) => { who = w; },
    set down(n: number) { down = n; },
    set acting(b: boolean) { acting = b; },
    puts: (box: KeptBox) => seen.filter((r) => r.method === "PUT" && r.url.endsWith(encodeURIComponent(keptKey(box)))),
    stored: (box: KeptBox, w = who) => mine(w).get(keptKey(box))?.value as { slots: Record<string, { q: string; recent: string[]; s?: string }> } | undefined,
  };
}

