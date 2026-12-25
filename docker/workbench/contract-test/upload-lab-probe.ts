// rw-upload-pool-reconnect: the probes of run-pool-reconnect-lab.ps1 -Phases uploads, run INSIDE the lab workbench container:
//   cd /app && deno run -A --config deno.json /ct/upload-lab-probe.ts        (SCEN selects what it does; it prints ONE json line at the end, or one per event)
// It loads the REAL src/util/upload_store.ts (the worker, the pool) from /app/src - the tree under test - and talks to the lab database with the container's own
// DB_* environment. Every file it saves is named `uplab-<TAG>-...`, so a count in the database tells what was stored. Lab only.
//
//   save     one save of MB megabytes (default 1); prints {ok, ms, err, id}; ends the process when done (a hung worker must not hold it)
//   loop     a small save every EVERY_MS for SECONDS; prints one line per save {t, ok, ms, err}; then {done}
//   speed    SIZES (default "10,200") x RUNS (default 3) saves, timed; prints {size_mb, run, ms}
//   ab       the speed of the base's store against this tree's, alternating in one process (SIZES, RUNS; the base src is mounted at /base/src)
//   ping     uploadStoreHealthy(); prints {ok}
//   session  upload sessions over HTTP (localhost:8000): SIZE_MB in PIECE_MB pieces and a finish; with CUT=1 the database is made unreachable (ALLOW_CONNECTIONS
//            false + every backend terminated) in the middle of the pieces for CUT_S seconds; the probe resends what failed and finishes; prints the timeline and counts
const scen = Deno.env.get("SCEN") ?? "save";
const tag = Deno.env.get("TAG") ?? "x";
const cap = Number(Deno.env.get("CAP_MS") ?? "120000");
const MiB = 1024 * 1024;
const out = (o: unknown) => console.log(JSON.stringify(o));

function pattern(n: number, seed = 7): Uint8Array {
  const b = new Uint8Array(n);
  let x = seed;
  for (let i = 0; i < n; i++) { x = (Math.imul(x, 1103515245) + 12345) >>> 0; b[i] = x >>> 24; }
  return b;
}
const within = async <T>(ms: number, p: Promise<T>): Promise<T | "NO ANSWER"> => {
  let t: ReturnType<typeof setTimeout> | undefined;
  const r = await Promise.race([p, new Promise<"NO ANSWER">((res) => { t = setTimeout(() => res("NO ANSWER"), ms); })]);
  clearTimeout(t);
  return r;
};

if (scen === "session") {
  await sessionScenario();
  if (Deno.env.get("AGAIN") === "1") await sessionScenario(true); // the person starts the upload again (a new session, no fault)
  Deno.exit(0);
}

if (scen === "ab") {
  // speed, base against this tree in ONE process, alternating: both trees' upload stores (each with its own worker) save the same bytes into the same database, A B A B ...,
  // so a slow minute on the host hits both. A = the tree mounted at /base/src (the base), B = /app/src (the tree under test).
  const trees = { base: await import("file:///base/src/util/upload_store.ts"), fix: await import("file:///app/src/util/upload_store.ts") } as const;
  const sizes = (Deno.env.get("SIZES") ?? "10,200").split(",").map(Number);
  const runs = Number(Deno.env.get("RUNS") ?? "4");
  const jobSql = `INSERT INTO public.import_jobs (status, filename) VALUES ('queued', $1) RETURNING id::text AS id, status`;
  for (const mb of sizes) {
    const bytes = pattern(Math.round(mb * MiB), 11);
    for (let run = 1; run <= runs; run++) {
      for (const name of (run % 2 ? ["base", "fix"] : ["fix", "base"]) as ("base" | "fix")[]) {
        const t0 = performance.now();
        const r = await within(cap, trees[name].insertJobWithPayload<{ id: string }>(jobSql, [`uplab-${tag}-ab-${name}-${mb}-${run}`], `ab-${name}.bin`, bytes).then(() => true, () => false));
        out({ tree: name, size_mb: mb, run, ms: Math.round(performance.now() - t0), ok: r === true });
      }
    }
  }
  Deno.exit(0);
}
const store = await import("file:///app/src/util/upload_store.ts");
const JOB = `INSERT INTO public.import_jobs (status, filename) VALUES ('queued', $1) RETURNING id::text AS id, status`;
async function save(name: string, mb: number, seed = 7) {
  const bytes = pattern(Math.round(mb * MiB), seed);
  const t0 = performance.now();
  const r = await within(cap, store.insertJobWithPayload<{ id: string }>(JOB, [name], `${name}.bin`, bytes).then((row) => ({ ok: true, id: row.id }), (e: Error) => ({ ok: false, err: String(e.message).slice(0, 160) })));
  return { ...(r === "NO ANSWER" ? { ok: false, err: "NO ANSWER" } : r), ms: Math.round(performance.now() - t0) };
}

if (scen === "save") {
  out(await save(`uplab-${tag}`, Number(Deno.env.get("MB") ?? "1")));
  Deno.exit(0);
}
if (scen === "ping") {
  const t0 = performance.now();
  out({ ok: await store.uploadStoreHealthy(), ms: Math.round(performance.now() - t0) });
  Deno.exit(0);
}
if (scen === "loop") {
  const every = Number(Deno.env.get("EVERY_MS") ?? "3000");
  const end = performance.now() + Number(Deno.env.get("SECONDS") ?? "60") * 1000;
  const t00 = performance.now();
  let i = 0;
  let lastId: string | null = null;
  while (performance.now() < end) {
    const t = Math.round((performance.now() - t00) / 1000);
    const sv = await save(`uplab-${tag}-${i}`, 0.05);
    if ("id" in sv && sv.id) lastId = String(sv.id);
    // the stored file is read back too (the add pipeline's read of a job's payload: the worker's other request)
    let rd: Record<string, unknown> = {};
    if (lastId) {
      const r0 = performance.now();
      const r = await within(cap, store.readPayload(lastId).then((p) => ({ rok: p !== null && p.bytes.length === Math.round(0.05 * MiB) }), (e: Error) => ({ rok: false, rerr: String(e.message).slice(0, 120) })));
      rd = { ...(r === "NO ANSWER" ? { rok: false, rerr: "NO ANSWER" } : r), rms: Math.round(performance.now() - r0) };
    }
    out({ t, i: i++, ...sv, ...rd });
    await new Promise((r) => setTimeout(r, every));
  }
  out({ done: true });
  Deno.exit(0);
}
if (scen === "speed") {
  for (const mb of (Deno.env.get("SIZES") ?? "10,200").split(",").map(Number)) {
    for (let run = 1; run <= Number(Deno.env.get("RUNS") ?? "3"); run++) {
      const r = await save(`uplab-${tag}-speed-${mb}-${run}`, mb, run);
      out({ size_mb: mb, run, ...r });
      if (!r.ok) break;
    }
  }
  Deno.exit(0);
}
out({ error: `unknown SCEN ${scen}` });
Deno.exit(2);

// ---------------------------------------------------------------------------------------------------------------------------------------------
async function sessionScenario(again = false) {
  const { Pool } = await import("postgres");
  const key = Deno.env.get("WORKBENCH_KEY") ?? "";
  const sub = `uplab-${tag}`;
  const base = "http://localhost:8000/workbench/contract/uploads";
  const sizeMb = Number(Deno.env.get("SIZE_MB") ?? "30");
  const pieceMb = Number(Deno.env.get("PIECE_MB") ?? "8");
  const cut = !again && Deno.env.get("CUT") === "1";
  const cutAt = Deno.env.get("CUT_AT") ?? "piece1"; // piece1: before the second piece is sent; finish: the moment the session turns 'finishing' (the join is under way)
  const cutS = Number(Deno.env.get("CUT_S") ?? "6");
  const sha = async (b: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource))].map((x) => x.toString(16).padStart(2, "0")).join("");
  const call = async (method: string, path: string, body?: unknown, bytes?: Uint8Array) => {
    const headers: Record<string, string> = { "x-brain-key": key, "X-Test-Sub": sub };
    let b: BodyInit | undefined;
    if (bytes) { headers["content-type"] = "application/octet-stream"; b = bytes as unknown as BodyInit; } else if (body !== undefined) { headers["content-type"] = "application/json"; b = JSON.stringify(body); }
    const t0 = performance.now();
    try {
      const r = await fetch(base + path, { method, headers, body: b, signal: AbortSignal.timeout(Number(Deno.env.get("REQ_CAP_MS") ?? "90000")) });
      const text = await r.text();
      let json: Record<string, any> = {}; try { json = JSON.parse(text); } catch { /* not json */ }
      return { status: r.status, json, ms: Math.round(performance.now() - t0) };
    } catch (e) { return { status: 0, json: { error: String(e).slice(0, 80) }, ms: Math.round(performance.now() - t0) }; }
  };
  const admin = () => new Pool({ hostname: Deno.env.get("DB_HOST")!, port: 5432, database: "postgres", user: "postgres", password: Deno.env.get("DB_PASSWORD")! }, 1, true);
  const sql = async (text: string) => { const p = admin(); const c = await p.connect(); try { return (await c.queryObject(text)).rows; } finally { c.release(); await p.end(); } };
  const outage = async (on: boolean) => {
    await sql(`ALTER DATABASE openbrain ALLOW_CONNECTIONS ${on ? "false" : "true"}`);
    if (on) await sql(`SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE datname = 'openbrain'`);
  };
  // the add lands in an existing idea refinery of the caller's (as upload_store_lab_test.ts refineryOfA does)
  const wbCall = async (method: string, path: string, body?: unknown) => {
    const r = await fetch("http://localhost:8000" + path, { method, headers: { "x-brain-key": key, "X-Test-Sub": sub, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000) });
    return { status: r.status, text: await r.text() };
  };
  const made = JSON.parse((await wbCall("POST", "/workbench/documents", { title: `uplab ${tag}` })).text);
  await wbCall("POST", "/workbench/documents/property", { path: made.path, key: "idea", value: "upload lab" });
  await wbCall("POST", "/workbench/documents/refinery/start", { path: made.path });
  const refineryId = JSON.parse((await wbCall("GET", `/workbench/documents/state?path=${encodeURIComponent(made.path)}`)).text).refinery.id as string;
  out({ setup: "done" }); // the document and its refinery exist: a runner that wants a fault AFTER every set-up waits for this line
  const data = pattern(sizeMb * MiB, again ? 5 : 3);
  data.set(new TextEncoder().encode("%PDF-1.4\n"), 0);
  const piece = pieceMb * MiB;
  const t00 = performance.now();
  const log: Record<string, unknown>[] = [];
  const ev = (o: Record<string, unknown>) => { const e = { t: Math.round((performance.now() - t00) / 100) / 10, ...o }; log.push(e); if (Deno.env.get("VERBOSE") === "1") out(e); };
  const st = await call("POST", "", { filename: `uplab-${tag}.pdf`, size: data.length, sha256: await sha(data) });
  ev({ start: st.status, ms: st.ms });
  if (st.status !== 200 && st.status !== 201) { out({ ok: false, why: "start", st, log }); return; }
  const id = st.json.id as string;
  const retries: Record<string, number> = {};
  let cutDone = false;
  const pieces = Math.ceil(data.length / piece);
  for (let k = 0; k < pieces; k++) {
    const off = k * piece;
    const body = data.subarray(off, Math.min(data.length, off + piece));
    for (let attempt = 1; attempt <= 40; attempt++) {
      // the outage opens just before the SECOND piece is sent, so its transaction meets a database that is away
      if (cut && cutAt === "piece1" && !cutDone && k === 1) {
        cutDone = true;
        await outage(true);
        ev({ outage: "on" });
        setTimeout(() => { outage(false).then(() => ev({ outage: "off" })); }, cutS * 1000);
      }
      const r = await call("PUT", `/${id}/pieces?offset=${off}`, undefined, body);
      ev({ piece: k, attempt, status: r.status, ms: r.ms, err: r.json.error ? String(r.json.error).slice(0, 60) : undefined });
      if (r.status === 200) break;
      retries[k] = (retries[k] ?? 0) + 1;
      await new Promise((res) => setTimeout(res, 1500));
    }
  }
  // the finish deletes the piece rows when it makes the add, so the count that says "every piece is recorded once" is taken before it
  const piecesBefore = await (async () => { const p = new Pool({ hostname: Deno.env.get("DB_HOST")!, port: 5432, database: "openbrain", user: "postgres", password: Deno.env.get("DB_PASSWORD")! }, 1, true); const c = await p.connect(); try {
    return (await c.queryObject<{ n: number; d: number }>(`SELECT count(*)::int AS n, count(DISTINCT piece_offset)::int AS d FROM public.upload_session_pieces WHERE session_id = $1::uuid`, [id])).rows[0];
  } finally { c.release(); await p.end(); } })();
  let fin = { status: 0, json: {} as Record<string, any>, ms: 0 };
  for (let attempt = 1; attempt <= 40; attempt++) {
    if (cut && cutAt === "finish" && !cutDone) {
      cutDone = true;
      const sent = call("POST", `/${id}/finish`, { refinery_id: refineryId });
      for (let i = 0; i < 400; i++) { // the moment the session is 'finishing' the file is being joined: the database goes away now
        const p = new Pool({ hostname: Deno.env.get("DB_HOST")!, port: 5432, database: "openbrain", user: "postgres", password: Deno.env.get("DB_PASSWORD")! }, 1, true);
        let state = "";
        try { const c = await p.connect(); try { state = String((await c.queryObject<{ state: string }>(`SELECT state FROM public.upload_sessions WHERE id = $1::uuid`, [id])).rows[0]?.state); } finally { c.release(); } } catch { /* ignore */ } finally { await p.end().catch(() => {}); }
        if (state === "finishing") break;
        await new Promise((res) => setTimeout(res, 40));
      }
      await outage(true);
      ev({ outage: "on", at: "finishing" });
      setTimeout(() => { outage(false).then(() => ev({ outage: "off" })); }, cutS * 1000);
      fin = await sent;
      ev({ finish: 1, status: fin.status, ms: fin.ms, err: fin.json.error ? String(fin.json.error).slice(0, 80) : undefined });
      await new Promise((res) => setTimeout(res, (cutS + 1) * 1000));
      continue;
    }
    fin = await call("POST", `/${id}/finish`, { refinery_id: refineryId });
    ev({ finish: attempt, status: fin.status, ms: fin.ms, err: fin.json.error ? String(fin.json.error).slice(0, 80) : undefined });
    if (fin.status === 200 || fin.status === 201 || fin.status === 202) break;
    if (fin.status === 400 || fin.status === 422 || (fin.status === 409 && !String(fin.json.error ?? "").includes("being finished"))) break;
    await new Promise((res) => setTimeout(res, 1500));
  }
  const rows = await (async () => { const p = new Pool({ hostname: Deno.env.get("DB_HOST")!, port: 5432, database: "openbrain", user: "postgres", password: Deno.env.get("DB_PASSWORD")! }, 1, true); const c = await p.connect(); try {
    const s = (await c.queryObject<{ state: string; job_id: string | null }>(`SELECT state, job_id::text AS job_id FROM public.upload_sessions WHERE id = $1::uuid`, [id])).rows[0];
    const n = (await c.queryObject<{ n: number }>(`SELECT count(*)::int AS n FROM public.upload_session_pieces WHERE session_id = $1::uuid`, [id])).rows[0].n;
    const jobs = (await c.queryObject<{ n: number }>(`SELECT count(*)::int AS n FROM public.import_jobs WHERE id = $1::uuid`, [s?.job_id ?? "00000000-0000-0000-0000-000000000000"])).rows[0].n;
    return { s, n, jobs };
  } finally { c.release(); await p.end(); } })();
  const total = Math.round(performance.now() - t00);
  out({ again, ok: fin.status < 300 && rows.s?.state === "done", size_mb: sizeMb, total_ms: total, retries, finish_status: fin.status, session: rows.s, piece_rows: piecesBefore.n, distinct_offsets: piecesBefore.d, piece_rows_after: rows.n, expected_pieces: pieces, jobs: rows.jobs, log: Deno.env.get("VERBOSE") === "1" ? undefined : log });
}
