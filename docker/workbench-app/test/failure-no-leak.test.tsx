// rwr-research-fid fix round 1 (F1): the shared Failure box never shows what a server wrote. At EVERY site that draws it (runs-failed, run-failed, run-note,
// start-note, leaves-failed, leaves-refused, docs-failed) the server answers a failing status with a HOSTILE body - a question text, a document title,
// an internal-looking address, another person's id - Show details is opened, and none of it is anywhere on the page. The details are only a status line, a
// known refusal code, or the fixed words. (Each case is red against a mutant that puts the body into details: see the test plan.)
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { refusalDetails, statusDetails, REFUSAL_CODES } from "../src/screens/research/details";
import { createRunsFake } from "../e2e/runs-fake.mjs";
import { createPrivateFake } from "../e2e/private-fake.mjs";

const SENT = ["SENTINEL-QUESTION-does the CPU overheat", "SENTINEL-TITLE-Upgrading Alice's secret plan", "http://internal.corp.local:9000/admin/secret", "u-someone-else-4242"];
const HOSTILE = { error: SENT.join(" | "), question: SENT[0], title: SENT[1], url: SENT[2], owner: SENT[3], detail: { sub: SENT[3] } };
const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
const hostile = (status: number) => j(HOSTILE, status);
const clean = () => { for (const s of SENT) expect(document.documentElement.outerHTML, "a hostile string reached the page: " + s).not.toContain(s); };
const openAllDetails = (root: HTMLElement) => { for (const b of within(root).queryAllByRole("button", { name: "Show details" })) fireEvent.click(b); };
const DETAIL = /^(The server answered [1-5]\d\d\.|The server did not give an answer this screen could read\.|reason: [a-z_]+)$/;

let fake = createRunsFake();
let RUN = "";
let runs: "ok" | "list500" | "run500" | "post500" | "post409" = "ok";
const SUB = "u-alice";
function researchStub() {
  fake = createRunsFake();
  RUN = fake.addRun({ owner: SUB, question: "ordinary run", status: "running", step: "step-1" }).id;
  const priv = createPrivateFake(); priv.dropAll("alice");
  setFetcher(async (u, init) => {
    const url = new URL(u, "http://x"); const p = url.pathname; const method = (init?.method ?? "GET").toUpperCase();
    if (p === "/workbench/workspace/whoami") return j({ subject_sub: SUB, actor_sub: SUB, name: "alice" });
    if (p === "/workbench/auth/me") return j({ mode: "forward-auth" });
    if (p === "/workbench/settings") return j({ admin: false, settings: [] });
    const pv = priv.handle("alice", method, u); if (pv) return j(pv.body, pv.status);
    if (runs === "list500" && p === "/workbench/contract/research/runs") return hostile(500);
    if (runs === "run500" && p === `/workbench/contract/research/runs/${RUN}`) return hostile(500);
    if (method === "POST" && runs === "post500") return hostile(500);
    if (method === "POST" && runs === "post409") return hostile(409);
    const a = fake.handle(method, u, init?.body ? JSON.parse(String(init.body)) : undefined, SUB);
    if (a && !a.stream) return j(a.body, a.status);
    return a ? new Response(new ReadableStream({ start() { /* an open stream with nothing in it */ } }), { status: 200, headers: { "content-type": "text/event-stream" } }) : j({}, 404);
  });
}
const openResearch = async (href: string, ready: string) => { window.history.pushState({}, "", href); render(<App />); await screen.findByTestId(ready, undefined, { timeout: 150000 }); };

beforeEach(() => { cleanup(); clearRequestLog(); resetState(); runs = "ok"; window.localStorage.clear(); window.sessionStorage.clear(); window.history.pushState({}, "", "/"); });
afterEach(() => cleanup());

describe("Research: no server text in any failure", () => {
  it("runs-failed (the list cannot be read)", async () => {
    researchStub(); runs = "list500";
    await openResearch("/research", "runs-failed");
    openAllDetails(screen.getByTestId("runs-failed"));
    expect(screen.getByTestId("fail-details").textContent).toMatch(DETAIL);
    clean();
  });
  it("run-failed (the run cannot be opened)", async () => {
    researchStub(); runs = "run500";
    await openResearch("/research?run=" + RUN, "run-failed");
    openAllDetails(screen.getByTestId("run-failed"));
    expect(screen.getByTestId("fail-details").textContent).toMatch(DETAIL);
    clean();
  });
  it("run-note (an action the server refuses: 500 and 409) ", async () => {
    for (const mode of ["post500", "post409"] as const) {
      cleanup(); researchStub();
      await openResearch("/research?run=" + RUN, "run");
      runs = mode;
      fireEvent.click(screen.getByTestId("act-archive"));
      const note = await screen.findByTestId("run-note");
      openAllDetails(note);
      expect(within(note).getByTestId("fail-details").textContent).toMatch(DETAIL);
      clean();
      // a refused steer too
      fireEvent.click(screen.getByTestId("act-steer"));
      fireEvent.change(screen.getByTestId("steer-text"), { target: { value: "ordinary words" } });
      fireEvent.click(screen.getByTestId("steer-send"));
      await waitFor(() => expect(screen.getByTestId("run-note")).toBeTruthy());
      openAllDetails(screen.getByTestId("run-note"));
      clean();
    }
  });
});

// ── Start research ──
const DOCS = [{ id: "c0000000-0000-4000-8000-000000000001", title: "ordinary doc", path: "documents/alice/a.md" }];
let pv: (b: any) => Response = () => hostile(500);
let st: (b: any) => Response = () => hostile(500);
let docs: () => Response = () => j({ documents: DOCS.map((d) => ({ ...d, updated: new Date().toISOString(), outbound_links: [] })) });
function startStub() {
  setFetcher(async (u, init) => {
    const p = new URL(u, "http://x").pathname; const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (p === "/workbench/workspace/whoami") return j({ subject_sub: SUB, actor_sub: SUB, name: "alice" });
    if (p === "/workbench/auth/me") return j({ mode: "forward-auth" });
    if (p === "/workbench/settings") return j({ admin: false, settings: [] });
    if (p === "/workbench/contract/documents") return docs();
    if (p === "/workbench/research/preview") return pv(body);
    if (p === "/workbench/research") return st(body);
    return j({}, 404);
  });
}
const okPreview = (b: any) => j({ ok: true, question: "clean: " + b.question, topic: "t", links: [], depth: { name: "standard", rounds: 2, max_fetch: 40, wall_ms: 600000 }, refusal: null, sources: "credible" });
const openStart = async () => { window.history.pushState({}, "", "/research/start"); render(<App />); await screen.findByTestId("start-dialog"); };
const type = (t: string) => fireEvent.change(screen.getByTestId("start-question"), { target: { value: t } });

describe("Start research: no server text in any failure", () => {
  it("leaves-failed (a preview that fails with a hostile body: 500 and 404 on a document)", async () => {
    startStub(); pv = () => hostile(500);
    await openStart(); type("an ordinary question");
    const f = await screen.findByTestId("leaves-failed", undefined, { timeout: 150000 });
    openAllDetails(f);
    expect(within(f).getByTestId("fail-details").textContent).toMatch(DETAIL);
    clean();
    cleanup(); startStub(); pv = () => hostile(404);
    await openStart(); fireEvent.click(screen.getByTestId("attach-doc")); fireEvent.click(await screen.findByTestId("doc-choice")); type("another question");
    const g = await screen.findByTestId("leaves-failed", undefined, { timeout: 150000 });
    openAllDetails(g); clean();
  });
  it("leaves-refused: an unknown or hostile refusal code shows the fixed word, a known one shows itself, and no refusal text is the server's", async () => {
    startStub(); pv = () => j({ ok: false, question: null, topic: null, links: [], depth: null, refusal: SENT.join(" "), sources: "credible" });
    await openStart(); type("q");
    const r = await screen.findByTestId("leaves-refused", undefined, { timeout: 150000 });
    openAllDetails(r);
    expect(within(r).getByTestId("fail-details").textContent).toBe("reason: refused");
    clean();
    cleanup(); startStub(); pv = () => j({ ok: false, question: null, topic: null, links: [], depth: null, refusal: "identity_token", sources: "credible" });
    await openStart(); type("q");
    const k = await screen.findByTestId("leaves-refused", undefined, { timeout: 150000 });
    openAllDetails(k);
    expect(within(k).getByTestId("fail-details").textContent).toBe("reason: identity_token");
  });
  it("start-note (every outcome of a start that fails: 409, 404, 503, 403, 500, each with a hostile body)", async () => {
    for (const status of [409, 404, 503, 403, 500]) {
      cleanup(); startStub(); pv = okPreview; st = () => hostile(status);
      await openStart(); type("an ordinary question");
      await waitFor(() => expect((screen.getByTestId("start-go") as HTMLButtonElement).disabled).toBe(false), { timeout: 150000 });
      fireEvent.click(screen.getByTestId("start-go"));
      const n = await screen.findByTestId("start-note", undefined, { timeout: 150000 });
      openAllDetails(n);
      expect(within(n).getByTestId("fail-details").textContent, "status " + status).toMatch(/^The server (answered [1-5]\d\d[.:]|did not accept the start\.)/);
      clean();
    }
  });
  it("docs-failed (the list of documents cannot be read)", async () => {
    startStub(); docs = () => hostile(500);
    await openStart(); fireEvent.click(screen.getByTestId("attach-doc"));
    const f = await screen.findByTestId("docs-failed");
    openAllDetails(f);
    expect(within(f).getByTestId("fail-details").textContent).toBe("The list of your documents did not get an answer this screen could read.");
    clean();
    docs = () => j({ documents: DOCS.map((d) => ({ ...d, updated: new Date().toISOString(), outbound_links: [] })) });
  });
});

describe("the details helpers", () => {
  it("a status is a number only; anything else is the fixed words", () => {
    expect(statusDetails(503)).toBe("The server answered 503.");
    for (const bad of [undefined, null, 0, 99, 600, 1.5, NaN, "500 " + SENT[0] as unknown as number]) expect(statusDetails(bad)).toBe("The server did not give an answer this screen could read.");
  });
  it("a refusal code is shown only when it is on the allow-list (the research-service Refusal enum plus the start door's own)", () => {
    for (const c of REFUSAL_CODES) expect(refusalDetails(c)).toBe("reason: " + c);
    for (const bad of [null, undefined, "", "Identity_Token", SENT[0], "no_public_evidence "]) expect(refusalDetails(bad)).toBe("reason: refused");
    expect([...REFUSAL_CODES].sort()).toEqual(["community_link_in_credible_run", "empty", "identity_token", "link_lookup_failed", "link_not_public", "no_candidate_passed", "no_owner", "no_public_evidence"]);
  });
});
