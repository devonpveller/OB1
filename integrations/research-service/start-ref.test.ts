/**
 * start-ref.test.ts - rw-research-text-check, offline: a start sent twice (its answer was lost) makes one job and one branch.
 * The caller sends `request_ref`, a hash it makes for one start; it is kept in the job's options (no migration). A caller that
 * sends none is served exactly as before. The database is a small fake that keeps rows; the SQL half runs in trees.e2e.
 */
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { requestRef, startedBefore } from "./start-ref.ts";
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
  let n = 0;
  const c = {
    // deno-lint-ignore no-explicit-any
    queryObject: (sql: any, args: any[] = []): Promise<any> => {
      const q = String(sql).replace(/\s+/g, " ").trim();
      log.push(q);
      const rows = (r: unknown[]) => Promise.resolve({ rows: r });
      if (/^SELECT .* FROM public\.research_jobs WHERE id = \$1::uuid FOR UPDATE/.test(q)) return rows(jobs.filter((j) => j.id === args[0]));
      if (/FROM public\.research_steers st JOIN public\.research_jobs ch/.test(q)) {
        return rows(steers.filter((s) => s.parent_job_id === args[0] && (jobs.find((j) => j.id === s.child_job_id)?.options as Record<string, unknown>)?.request_ref === args[1]));
      }
      if (/FROM public\.research_job_events WHERE job_id/.test(q)) return rows([{ step_id: args[1] }]);
      if (/^SELECT query, topic_estimate/.test(q)) return rows([{ query: "q", topic_estimate: null }]);
      if (/^INSERT INTO public\.research_jobs/.test(q)) { const id = `c${++n}`; jobs.push({ id, options: JSON.parse(args[3]), query: args[1], caller: "workspace", status: "queued" }); return rows([{ id }]); }
      if (/^INSERT INTO public\.research_steers/.test(q)) {
        const id = `s${++n}`;
        steers.push({ steer_id: id, root_job_id: args[0], parent_job_id: args[1], child_job_id: args[2], step_id: args[4], topic_estimate: args[6], anchor: args[7] });
        return rows([{ id }]);
      }
      if (/options ->> 'request_ref' = \$2/.test(q)) return rows(jobs.filter((j) => j.caller === args[0] && (j.options as Record<string, unknown>)?.request_ref === args[1]));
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
  assertEquals(b, a);
  assertEquals(f.steers.length, 1);
  f.jobs[0].status = "running";
  await go("cd".repeat(24));
  assertEquals(f.steers.length, 2, "another start is another branch");
  await go(null); await go(null);
  assertEquals(f.steers.length, 4, "no reference: as before");
  assertEquals(f.jobs.at(-1)!.options, { lane: "research-branch" }, "no reference, nothing kept");
});

Deno.test("startedBefore: takes the reference's lock first, then looks among this caller's own jobs", async () => {
  const f = fakeDb();
  assertEquals(await startedBefore(f.c, "workspace", REF), null);
  assert(/pg_advisory_xact_lock/.test(f.log[0]) && /caller = \$1/.test(f.log[1]), f.log.join("\n"));
  f.jobs.push({ id: "j9", status: "queued", caller: "workspace", options: { request_ref: REF } });
  assertEquals(await startedBefore(f.c, "workspace", REF), { id: "j9", status: "queued" });
  assertEquals(await startedBefore(f.c, "digest", REF), null, "another caller's reference is not this one's");
});

Deno.test("POST /research: the reference is looked up inside the job's own transaction, and callers cannot set the option themselves", async () => {
  const src = (await Deno.readTextFile(new URL("./index.ts", import.meta.url))).replace(/\r/g, "");
  const door = src.slice(src.indexOf('url.pathname === "/research")'), src.indexOf("// List recent jobs"));
  const [begin, look, insert] = ['queryObject("BEGIN")', "startedBefore(c, caller.name, ref)", "INSERT INTO research_jobs"].map((x) => door.indexOf(x));
  assert(begin > 0 && look > begin && insert > look, `${begin} ${look} ${insert}`);
  assert(/request_ref: _rr/.test(door));
  assert(/starts_once: true/.test(src.slice(src.indexOf('"/health"'), src.indexOf('"/health"') + 1200)), "the service says that it keeps the reference");
});
