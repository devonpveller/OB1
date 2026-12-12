// rw-upload-sessions-imports, attempt 2 fix: a stopped upload (the screen is gone: another person is on the page) sends NOTHING more.
// The client's signal is checked after EVERY await, before the next request. Here, for every request a run makes, the signal is aborted
// while that request is in flight (as a person switch does); after it answers, no further request may be made. Scenarios cover every
// path: the plain run, a retry after a dropped piece, a resume with a known id, a finish that finds another finish joining (waitForFinish),
// and an abort during a backoff sleep and during the wait for a finish.
import { describe, it, expect, beforeEach } from "vitest";
import { setFetcher } from "../src/lib/api";
import { uploadInPieces } from "../src/lib/uploads";
import { createFake, UPLOAD_LIMITS } from "../e2e/imports-fake.mjs";

const UP = "/workbench/contract/uploads";
const WHO = "u-alice";
const file = () => new File([new TextEncoder().encode("%PDF-1.7 " + "x".repeat(3000))], "mark-stop.pdf", { type: "application/pdf" });
type Scn = { name: string; dropFirstPut?: boolean; prepare?: (fake: ReturnType<typeof createFake>, f: File) => string; finishing?: number };

const SCNS: Scn[] = [
  { name: "plain run (list, start, status, piece, finish)" },
  { name: "a dropped piece is retried (backoff, status, piece again)", dropFirstPut: true },
  {
    name: "a resume with a known id; another finish is joining, so this one waits on the status (waitForFinish)", finishing: 2,
    prepare: (fake, f) => {
      const s = fake.handle({ who: WHO, method: "POST", path: UP, json: { filename: f.name, size: f.size, sha256: "a".repeat(64) } })!;
      fake.handle({ who: WHO, method: "PUT", path: `${UP}/${s.body.id}/pieces`, query: { offset: "0" }, bytes: { length: f.size, head: "%PDF-1.7 " } });
      return s.body.id;
    },
  },
];

async function run(scn: Scn, abortAt: number | "sleep"): Promise<{ calls: string[]; outcome: string }> {
  const fake = createFake();
  fake.docs.push({ owner: WHO, path: "documents/k-a/alpha-plan.md", title: "ALPHA plan", refinery: true });
  const f = file();
  const resumeId = scn.prepare ? scn.prepare(fake, f) : "";
  if (scn.finishing && resumeId) fake.startFinishing(resumeId, scn.finishing, { path: "documents/k-a/alpha-plan.md" });
  const ctl = new AbortController();
  const calls: string[] = [];
  let dropped = !scn.dropFirstPut;
  setFetcher(async (u, init) => {
    const x = new URL(u, "http://x");
    const method = init?.method ?? "GET";
    calls.push(method + " " + x.pathname.replace(/[0-9a-f-]{36}/, "{id}"));
    if (abortAt === calls.length) ctl.abort(); // the person switches while this request is in flight
    if (method === "PUT" && !dropped) { dropped = true; if (abortAt === "sleep") setTimeout(() => ctl.abort(), 15); throw new TypeError("network error"); }
    let json: any = {}, bytes: any = null;
    if (method === "PUT") bytes = { length: (init!.body as Blob).size, head: "%PDF-1.7 " };
    else if (init?.body) json = JSON.parse(String(init.body));
    const r = fake.handle({ who: WHO, method, path: x.pathname, query: Object.fromEntries(x.searchParams), json, bytes })!;
    if (abortAt === "sleep" && scn.finishing && r.status === 409 && (r.body.detail as any)?.state === "finishing") setTimeout(() => ctl.abort(), 15);
    return new Response(JSON.stringify(r.body), { status: r.status });
  });
  let outcome = "resolved";
  await uploadInPieces(f, { path: "documents/k-a/alpha-plan.md", retryDelayMs: abortAt === "sleep" ? 60 : 0, retries: 3, signal: ctl.signal, resumeId: resumeId || undefined })
    .catch((e) => { outcome = e instanceof DOMException && e.name === "AbortError" ? "aborted" : "failed: " + e; });
  const at = calls.length;
  await new Promise((r) => setTimeout(r, abortAt === "sleep" ? 250 : 80)); // anything still going out would be seen now
  expect(calls.length, `${scn.name}: requests after the stop`).toBe(at);
  return { calls, outcome };
}

describe("a stopped upload sends nothing more (the signal is checked after every await)", () => {
  beforeEach(() => { expect(UPLOAD_LIMITS.max_file_bytes).toBeGreaterThan(0); });
  for (const scn of SCNS) {
    it(scn.name + ": abort while each request is in flight", async () => {
      const base = await run(scn, 9999); // never aborted: how many requests the run makes
      expect(base.outcome).toBe("resolved");
      expect(base.calls.length).toBeGreaterThanOrEqual(5);
      for (let k = 1; k <= base.calls.length; k++) {
        const r = await run(scn, k);
        expect(r.calls.length, `${scn.name}: aborted at request ${k} (${base.calls[k - 1]})`).toBe(k);
        if (k < base.calls.length) expect(r.outcome, `abort at ${k}`).toBe("aborted");
      }
    }, 600000);
  }
  it("abort during the backoff sleep after a dropped piece: no status read, no piece afterwards", async () => {
    const r = await run(SCNS[1], "sleep");
    expect(r.outcome).toBe("aborted");
    expect(r.calls.filter((c) => c.startsWith("PUT")).length).toBe(1);
    expect(r.calls[r.calls.length - 1]).toBe("PUT " + UP + "/{id}/pieces");
  }, 600000);
  it("abort during the wait for another finish: no further status read", async () => {
    const r = await run(SCNS[2], "sleep");
    expect(r.outcome).toBe("aborted");
    expect(r.calls.filter((c) => c === "GET " + UP + "/{id}").length).toBeLessThanOrEqual(2);
  }, 600000);
});
