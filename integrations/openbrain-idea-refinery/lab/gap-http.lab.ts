// gap-http.lab.ts - rw-brainstorm-gap-caller (brainstorm review v7 F2): the resume sweep's read against a REAL HTTP server (Deno.serve on
// loopback) standing in for the research service: GET /research/derived/result/:id answers 500 once for our finished job, then the result;
// 404 for another key's row. No database, no docker, no secrets.
//   deno test --allow-net=127.0.0.1 --allow-read --no-check lab/gap-http.lab.ts
import { fetchDerivedResult, gapReader, resumeGapDeliveries, type ResumeDeps } from "../gap.ts";

const eq = (a: unknown, b: unknown, m = "") => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const OURS = "11111111-1111-4111-8111-111111111111", THEIRS = "22222222-2222-4222-8222-222222222222";

Deno.test("a 500 from the research service on one tick, the result on the next: delivered with no restart; a 404 row is asked once", async () => {
  const hits: Record<string, number> = {};
  const ac = new AbortController();
  const server = Deno.serve({ port: 0, hostname: "127.0.0.1", signal: ac.signal, onListen: () => {} }, (req) => {
    const id = new URL(req.url).pathname.split("/").pop()!;
    hits[id] = (hits[id] ?? 0) + 1;
    if (req.headers.get("x-brain-key") !== "k-refinery") return new Response("no", { status: 401 });
    if (id === THEIRS) return Response.json({ error: "not found" }, { status: 404 });
    if (hits[id] === 1) return Response.json({ error: "boundary_failed" }, { status: 500 });
    return Response.json({ status: "done", result: { synthesis: "Finished synthesis.", cited_sources: [] } });
  });
  try {
    const base = `http://127.0.0.1:${(server.addr as Deno.NetAddr).port}`;
    const notOurs = new Set<string>();
    const posts: string[] = [], delivered: unknown[] = [];
    const d: ResumeDeps = {
      channelId: "ch1",
      list: () => Promise.resolve([{ job_id: OURS, deliver: { mm_channel: "ch1", mm_root: "rootA" } }, { job_id: THEIRS, deliver: { mm_channel: "ch1", mm_root: "rootX" } }]),
      inFlight: () => false,
      read: gapReader((id) => fetchDerivedResult(fetch, base, "k-refinery", id), notOurs),
      post: (_r, m) => { posts.push(m); return Promise.resolve(); },
      delivered: (x) => { delivered.push(x); return Promise.resolve(); },
    };
    eq(await resumeGapDeliveries(d), 0, "tick 1: the 500 leaves our row open");
    eq(delivered, []);
    eq(await resumeGapDeliveries(d), 1, "tick 2: delivered");
    eq(delivered, [{ job_id: OURS, ok: true }]);
    eq(posts.length, 1);
    eq(hits[OURS], 2); eq(hits[THEIRS], 1, "the 404 row was asked once");
    // the service gone altogether (connection refused) does not blacklist either
    ac.abort(); await server.finished;
    const gone = new Set<string>();
    const read = gapReader((id) => fetchDerivedResult(fetch, base, "k-refinery", id), gone);
    let threw = false; try { await read(OURS); } catch { threw = true; }
    eq([threw, gone.size], [true, 0], "a network error throws and caches nothing");
  } finally { ac.abort(); }
});
