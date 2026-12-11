// rwr-pod-progress-api, the render service's side: what it tells a request's row while it renders, with no database and no network.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { MIN_GAP_MS, RequestStageReport } from "./stage-report.ts";
import { renderTranscript } from "./renderer.ts";

function rig() {
  const patches: Record<string, unknown>[] = [];
  let t = 1_000_000;
  const store = { updateRequest: (_id: string, p: Record<string, unknown>) => { patches.push(p); return Promise.resolve(); } };
  return { patches, store, at: (ms: number) => { t = 1_000_000 + ms; }, now: () => t };
}

Deno.test("start resets the row, then reports the script stage; each stage enters at progress 0", async () => {
  const r = rig();
  const rep = new RequestStageReport(r.store, "req-1", { now: r.now });
  rep.start();
  r.at(2000);
  rep.enter("voices");
  r.at(5000);
  rep.enter("mixing");
  await rep.finish();
  assertEquals(r.patches[0], { stage: null, stage_progress: null, stage_started_at: null, stage_durations: {} });
  assertEquals(r.patches.slice(1, 4).map((p) => [p.stage, p.stage_progress]), [["script", 0], ["voices", 0], ["mixing", 0]]);
  assertEquals(rep.durations(), { script: 2000, voices: 3000, mixing: 0 });
  assertEquals(r.patches[r.patches.length - 1], { stage_durations: { script: 2000, voices: 3000, mixing: 0 } });
});

Deno.test("progress inside a stage is throttled, only goes up, and the last fraction (1) is always sent", async () => {
  const r = rig();
  const rep = new RequestStageReport(r.store, "req-1", { now: r.now });
  rep.enter("voices");
  rep.progress(0.1); // too soon
  r.at(MIN_GAP_MS + 1);
  rep.progress(0.3);
  rep.progress(0.2); // backwards: dropped
  rep.progress(0.9); // too soon after 0.3
  rep.progress(1); // always
  rep.progress(Number.NaN);
  await rep.finish();
  assertEquals(r.patches.filter((p) => "stage_progress" in p && !("stage" in p)).map((p) => p.stage_progress), [0.3, 1]);
});

Deno.test("a refused write stops the reports for the request (no throw, no retry storm), and the log line has no body", async () => {
  const logs: string[] = [];
  let calls = 0;
  const store = { updateRequest: () => { calls++; return Promise.reject(new Error('PostgREST PATCH podcast_render_requests: 400 {"message":"column stage does not exist","marker":"PLANTED-MARKER"}')); } };
  const rep = new RequestStageReport(store, "req-1", { log: (m) => logs.push(m) });
  rep.start();
  rep.enter("voices");
  rep.progress(1);
  await rep.finish();
  assertEquals(calls, 1);
  assertEquals(logs.length, 1);
  assert(logs[0].includes("(400)") && !logs[0].includes("PLANTED-MARKER"));
});

Deno.test("what is reported is a stage name, numbers and a time: nothing else (no title, no turn text)", async () => {
  const r = rig();
  const rep = new RequestStageReport(r.store, "req-1", { now: r.now });
  rep.start();
  rep.enter("voices");
  rep.progress(1);
  rep.enter("mixing");
  await rep.finish();
  const keys = new Set(r.patches.flatMap((p) => Object.keys(p)));
  assertEquals([...keys].sort(), ["stage", "stage_durations", "stage_progress", "stage_started_at"]);
});

Deno.test("renderTranscript calls onTurn once per voiced turn, counting up to the total, and a throwing hook costs nothing", async () => {
  const seen: [number, number][] = [];
  const cache = { stats: { hits: 0, misses: 0, coalesced: 0 }, get: () => Promise.resolve({ pcm: new Uint8Array(4), hit: false, key: "k" }) };
  const team = { id: "t", name: "T", presenters: [{ id: "a", name: "A", voice: { id: "v", route: "r", voice: "x", speed: 1 } }] };
  const t = { title: "T", turns: [{ presenterId: "a", text: "one" }, { presenterId: "a", text: "two" }, { presenterId: "a", text: "three" }] };
  // deno-lint-ignore no-explicit-any
  const out = await renderTranscript(t, team as any, { cache: cache as any, concurrency: 2, onTurn: (n, total) => { seen.push([n, total]); throw new Error("hook"); } });
  assertEquals(seen, [[1, 3], [2, 3], [3, 3]]);
  assertEquals(out.turns.length, 3);
});
