/**
 * start-ref.test.ts - rw-research-text-check, offline: a start sent twice (its answer was lost) makes one job and one branch.
 * The caller sends `request_ref`, a hash it makes of what is started; it is kept in the job's options (no migration). A caller that
 * sends none is served exactly as before. The database is a small fake that keeps rows; the SQL half runs in trees.e2e.
 */
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { AGAIN_IN_S, IS_THERE, ONCE_FOR_S, requestRef, startedBefore } from "./start-ref.ts";
import { createSteer } from "./tree.ts";

const REF = "ab".repeat(24);

Deno.test("requestRef: a hash of 32 to 64 hex characters, anything else is no reference", () => {
  assertEquals(requestRef({ request_ref: REF }), REF);
  for (const v of [undefined, null, 5, "", "short", "AB".repeat(24), REF + "'", "ab".repeat(40), { a: 1 }]) assertEquals(requestRef({ request_ref: v }), null, JSON.stringify(v));
});

// research_jobs / research_steers, as far as the two starts read and write them
function fakeDb() {
  const jobs: Record<string, unknown>[] = [{ id: "p", status: "running", query: "q", options: {}, thread_id: null, origin: "workspace", root_job_id: null, branch_kind: "root", anchor: null, topic_estimate: null }];
  const steers: Record<string, unknown>[] = [];
  const log: string[] = [];
  // what IS_THERE says in SQL: waiting or working, or ended well and started a short while ago
  // deno-lint-ignore no-explicit-any
  const there = (j: any) => j?.status === "queued" || j?.status === "running" || (j?.status === "done" && !j.old);
  let n = 0;
  const c = {
    // deno-lint-ignore no-explicit-any
    queryObject: (sql: any, args: any[] = []): Promise<any> => {
      const q = String(sql).replace(/\s+/g, " ").trim();
      log.push(q);
      const rows = (r: unknown[]) => Promise.resolve({ rows: r });
      if (/^SELECT .* FROM public\.research_jobs WHERE id = \$1::uuid FOR UPDATE/.test(q)) return rows(jobs.filter((j) => j.id === args[0]));
      if (/FROM public\.research_steers st JOIN public\.research_jobs ch/.test(q)) {
        assert(q.includes(IS_THERE("ch")), q);
        const child = (s: Record<string, unknown>) => jobs.find((j) => j.id === s.child_job_id)!;
        return rows(steers.filter((s) => s.parent_job_id === args[0] && (child(s).options as Record<string, unknown>)?.request_ref === args[1] && there(child(s))).map((s) => ({ ...s, status: child(s).status, again_in_s: 600 })).reverse());
      }
      if (/FROM public\.research_job_events WHERE job_id/.test(q)) return rows([{ step_id: args[1] }]);
      if (/^SELECT query, topic_estimate/.test(q)) return rows([{ query: "q", topic_estimate: null }]);
      if (/^INSERT INTO public\.research_jobs/.test(q)) { const id = `c${++n}`; jobs.push({ id, options: JSON.parse(args[3]), query: args[1], caller: "workspace", status: "queued" }); return rows([{ id }]); }
      if (/^INSERT INTO public\.research_steers/.test(q)) {
        const id = `s${++n}`;
        steers.push({ steer_id: id, root_job_id: args[0], parent_job_id: args[1], child_job_id: args[2], step_id: args[4], topic_estimate: args[6], anchor: args[7] });
        return rows([{ id }]);
      }
      if (/options ->> 'request_ref' = \$2/.test(q)) { assert(q.includes(IS_THERE("j")), q); return rows(jobs.filter((j) => j.caller === args[0] && (j.options as Record<string, unknown>)?.request_ref === args[1] && there(j)).map((j) => ({ ...j, again_in_s: 600 })).reverse()); }
      return rows([]);
    },
  };
  return { c, jobs, steers, log };
}

Deno.test("a steer sent twice with one reference is one branch, and both answers name it - even when the run has ended since", async () => {
  const f = fakeDb();
  const go = (ref: string | null, text = "heat pumps at night") => createSteer(f.c, { parentId: "p", stepId: "s1", text, actorSub: "alice", requestRef: ref }, () => null);
  const a = await go(REF);
  f.jobs[0].status = "error";
  const b = await go(REF);
  assertEquals([b.child_job_id, b.steer_id, b.step_id, b.repeated, b.status, b.again_in_s], [a.child_job_id, a.steer_id, a.step_id, true, "queued", 600]);
  assertEquals(a.repeated, undefined);
  assertEquals(f.steers.length, 1);
  f.jobs[0].status = "running";
  await go("cd".repeat(24));
  assertEquals(f.steers.length, 2, "another start is another branch");
  await go(null); await go(null);
  assertEquals(f.steers.length, 4, "no reference: as before");
  assertEquals(f.jobs.at(-1)!.options, { lane: "research-branch" }, "no reference, nothing kept");
});

Deno.test("the same words again: one run while it waits, works, or ended well a short while ago; a new one after that, or when it failed or was stopped", async () => {
  assertEquals(ONCE_FOR_S, 900); // 15 minutes; every answer names it
  // the fake below imitates this condition, so the condition itself is pinned here
  assertEquals(IS_THERE("j"), "(j.status IN ('queued', 'running') OR (j.status = 'done' AND j.created_at > now() - interval '900 seconds'))");
  assertEquals(AGAIN_IN_S("j"), "greatest(0, ceil(extract(epoch FROM j.created_at + interval '900 seconds' - now())))::int");
  for (const [status, old, again] of [["queued", false, false], ["running", true, false], ["done", false, false], ["done", true, true], ["error", false, true], ["cancelled", false, true]] as const) {
    const f = fakeDb();
    const go = (stepId: string) => createSteer(f.c, { parentId: "p", stepId, text: "heat pumps at night", actorSub: "alice", requestRef: REF }, () => null);
    const a = await go("s1");
    Object.assign(f.jobs.at(-1)!, { status, old });
    const b = await go("s2"); // the run has moved on to another step
    assertEquals([f.steers.length, b.child_job_id !== a.child_job_id, b.repeated], again ? [2, true, undefined] : [1, false, true], `${status} ${old}`);
    const j = fakeDb();
    j.jobs.push({ id: "j1", status, old, caller: "workspace", options: { request_ref: REF } });
    assertEquals(await startedBefore(j.c, "workspace", REF), again ? null : { id: "j1", status, again_in_s: 600 });
  }
});

Deno.test("startedBefore: takes the reference's lock first, then looks among this caller's own jobs", async () => {
  const f = fakeDb();
  assertEquals(await startedBefore(f.c, "workspace", REF), null);
  assert(/pg_advisory_xact_lock/.test(f.log[0]) && /caller = \$1/.test(f.log[1]), f.log.join("\n"));
  f.jobs.push({ id: "j9", status: "queued", caller: "workspace", options: { request_ref: REF } });
  assertEquals(await startedBefore(f.c, "workspace", REF), { id: "j9", status: "queued", again_in_s: 600 });
  assertEquals(await startedBefore(f.c, "digest", REF), null, "another caller's reference is not this one's");
});

Deno.test("POST /research: the reference is looked up inside the job's own transaction, and callers cannot set the option themselves", async () => {
  const src = (await Deno.readTextFile(new URL("./index.ts", import.meta.url))).replace(/\r/g, "");
  const door = src.slice(src.indexOf('url.pathname === "/research")'), src.indexOf("// List recent jobs"));
  const [begin, look, insert] = ['queryObject("BEGIN")', "startedBefore(c, caller.name, ref)", "INSERT INTO research_jobs"].map((x) => door.indexOf(x));
  assert(begin > 0 && look > begin && insert > look, `${begin} ${look} ${insert}`);
  assert(/request_ref: _rr/.test(door));
  assert(/\.\.\.\(ref \? \{ once_for_s: ONCE_FOR_S \} : \{\}\)/.test(door), "an accepted start says so too: a later failure is then told rightly");
  // review note T-N1: nobody reads once_for_s from /health (the workbench takes it from the answer to a start), so the health answer carries none
  const health = src.slice(src.indexOf('"/health"'), src.indexOf("// REPO-SOURCES-WIRING RS.1: ingest"));
  assert(health.includes('service: "openbrain-research"') && !health.includes("once_for_s"), "the health answer names no once_for_s");
});
