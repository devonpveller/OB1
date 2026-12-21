// rw-idea-topics-first (operator 2026-12-20): the Ideas screen's research line. The automatic research on an idea is shown as
// the amended canvas draws it (Ideas artboard, research line states 2026-12-20): Queued (N topics), Researching (N questions),
// Started privately, Done (links to the reports) and Failed (the shared R4 card, Retry = the same automatic pipeline). It
// never asks the person to write, edit or rephrase a question and never draws a question box. Retry is a write: it is sent
// only while the page's stateEpoch is unchanged AND the server says the same person is signed in (isSamePerson).
// The back end is e2e/ideas-fake.mjs, the SAME module the headless-Chromium lab serves.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { readFileSync, readdirSync } from "node:fs";
import { App } from "../src/App";
import { ResearchLine } from "../src/screens/ideas/Ideas";
import { researchView, type ResearchState } from "../src/screens/ideas/ideas-data";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { createFake, type Who } from "../e2e/ideas-fake.mjs";

const Q = ["What is publicly known about CPU power draw?", "Which LGA2066 CPUs fit a 7820X board?", "What cooling does a 165 W part need?"];
const many = (n: number, status: string) => Array.from({ length: n }, (_, i) => ({ id: `c4000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`, run: "derived" as const, status, question: Q[i % 3] + (i >= 3 ? ` (${i + 1})` : "") }));
const st = (jobs: ResearchState["jobs"], state = "queued", review: ResearchState["review"] = null): ResearchState => ({ state, review, jobs });
const line = (rs: ResearchState, onRetry?: () => Promise<unknown>) => { cleanup(); render(<ResearchLine rs={rs} onRetry={onRetry} />); return screen.queryByTestId("research-state"); };
const text = (id: string) => screen.getByTestId(id).textContent;

describe("the five states, with N of 1, 2, 3 and a private run", () => {
  for (const n of [1, 2, 3]) {
    it(`Queued: ${n} topic(s) found, each a waiting generic question`, () => {
      const el = line(st(many(n, "queued")))!;
      expect(el.getAttribute("data-phase")).toBe("queued");
      expect([text("rl-pill"), text("rl-title"), text("rl-line")]).toEqual(["queued", "Research queued", `${n} topic${n === 1 ? "" : "s"} found in your idea. Research starts on your schedule.`]);
      const rows = screen.getAllByTestId("rl-topic");
      expect(rows.length).toBe(n);
      for (const r of rows) { expect(r.getAttribute("data-state")).toBe("waiting"); expect(r.textContent).toMatch(/generic question; your wording stays here/); }
      expect(screen.queryByTestId("rl-report")).toBeNull();
    });
    it(`Researching: ${n} question(s), the finished ones link to their report`, () => {
      const jobs = many(n, "running"); const f = n > 1 ? 1 : 0; if (f) jobs[0].status = "done";
      line(st(jobs));
      expect([text("rl-pill"), text("rl-title"), text("rl-line")]).toEqual(["researching", `Researching ${n} question${n === 1 ? "" : "s"}`, `${f} finished, ${n - f} running`]);
      const links = screen.queryAllByTestId("rl-report");
      expect(links.length).toBe(f);
      if (f) expect(links[0].getAttribute("href")).toBe("/research?run=" + jobs[0].id);
    });
  }
  it("Started privately: the private run - no topic rows, private to you, no web search, no box", () => {
    const el = line(st([{ id: "c5000000-0000-4000-8000-000000000001", run: "private", status: "queued", question: "" }]))!;
    expect(el.getAttribute("data-phase")).toBe("private");
    expect([text("rl-pill"), text("rl-title"), text("rl-line"), text("rl-note"), text("rl-private")]).toEqual(["private", "Research started privately",
      "Nothing shareable could be taken from the idea, so it is researched on this server only.", "No web search. The report is yours alone.", "private to you"]);
    expect(screen.queryByTestId("rl-topics")).toBeNull();
    expect(el.querySelector("textarea, input")).toBeNull();
    expect(screen.queryByText(/Make it shareable/)).toBeNull(); // the optional review is not built: never drawn
  });
  it("Done, private: one 'Private report' row that opens the report", () => {
    line(st([{ id: "c5000000-0000-4000-8000-000000000001", run: "private", status: "done", question: "" }], "delivered"));
    expect([text("rl-pill"), text("rl-title"), text("rl-line")]).toEqual(["finished", "Research finished", "1 report ready"]);
    expect(text("rl-question")).toBe("Private report");
    expect(screen.getByTestId("rl-report").getAttribute("href")).toBe("/research?run=c5000000-0000-4000-8000-000000000001");
  });
  for (const n of [1, 3, 12]) {
    it(`Done: ${n} report link(s), the list scrolls inside its own region (R1)`, () => {
      line(st(many(n, "done"), "delivered"));
      expect([text("rl-title"), text("rl-line")]).toEqual(["Research finished", `${n} report${n === 1 ? "" : "s"} ready`]);
      expect(screen.getAllByTestId("rl-report").length).toBe(n);
      expect(screen.getByTestId("rl-topics").className).toBe("rl-list");
    });
  }
  it("Failed: the R4 card - what happened, can you fix it (no), what happens next, Retry, Show details, the research queue", () => {
    const jobs = many(3, "done"); jobs[1].status = "error"; jobs[2].status = "cancelled";
    const el = line(st(jobs), () => Promise.resolve())!;
    expect(el.getAttribute("data-phase")).toBe("failed");
    expect([text("rl-pill"), text("rl-title"), text("rl-line")]).toEqual(["needs attention", "Research did not finish", "2 of 3 questions were not answered"]);
    expect(screen.getByTestId("rl-failed").getAttribute("role")).toBe("alert");
    expect(text("fc-what")).toMatch(/did not finish/);
    expect(text("fc-fixable")).toMatch(/^Can you fix it\? No\./);
    expect(text("fc-next")).toMatch(/nothing for you to fix/);
    expect(screen.getByTestId("fc-retry").textContent).toBe("Retry");
    expect(screen.getByRole("button", { name: "Show details" })).toBeTruthy();
    expect(screen.getByTestId("rl-queue").getAttribute("href")).toBe("/research");
    expect(el.querySelector("textarea, input")).toBeNull();
    expect(screen.queryByTestId("rl-topics")).toBeNull(); // canvas v116: the failed state draws no topic list
  });
});

describe("never a rewrite prompt", () => {
  it("awaiting_owner with an EMPTY candidate renders the private-run line, not a box", () => {
    const el = line(st([], "awaiting_owner", { candidate: "", failing: [] }))!;
    expect(el.getAttribute("data-phase")).toBe("private");
    expect(el.querySelector("textarea, input, [contenteditable]")).toBeNull();
    expect(el.textContent).not.toMatch(/edit the question|rephrase|rewrite|write (a|the) question|waiting for you/i);
  });
  it("awaiting_owner with a candidate: still no box (the optional review is not built)", () => {
    const el = line(st([], "awaiting_owner", { candidate: "Which CPUs fit this board?", failing: ["acme"] }))!;
    expect(el.querySelector("textarea, input")).toBeNull();
    expect(el.textContent).not.toMatch(/Which CPUs|acme/);
  });
  it("no copy in the Ideas screen asks to edit, rephrase or write the question", () => {
    for (const f of readdirSync("src/screens/ideas")) {
      const src = readFileSync("src/screens/ideas/" + f, "utf8");
      expect(src, f).not.toMatch(/Edit the question|rephrase|review-question|Approve this question|Run it privately/i);
    }
  });
  it("every state the server can answer maps to a line (none draws nothing)", () => {
    expect(researchView(st([], "none"))).toBeNull();
    for (const s of ["pending", "queued", "refused", "delivered", "failed", "awaiting_owner", "something-new"]) expect(researchView(st([], s))).not.toBeNull();
  });
});

// ---- Retry, in the real screen: the person guard
let fake = createFake();
let who: Who = "alice";
let ideaId = "";
let hold: { whoami?: Promise<void> } = {};
function seedAndStub() {
  fake = createFake();
  ideaId = fake.addIdea(fake.people.alice.sub, { title: "Plan the CPU upgrade", summary: "ALPHA-PLANTED-9f3c move to a top part", status: "researched", created: fake.iso(3 * fake.D) });
  const jobs = [{ status: "done", question: Q[0] }, { status: "error", question: Q[1] }, { status: "error", question: Q[2] }];
  fake.hook("research-jobs", { id: ideaId, state: "queued", jobs });
  setFetcher(async (u, init) => {
    if (/\/workbench\/workspace\/whoami/.test(u) && hold.whoami) await hold.whoami;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const a = fake.handle((init?.method ?? "GET").toUpperCase(), u, body, who);
    return new Response(JSON.stringify(a.body), { status: a.status });
  });
}
const renderIdeas = async () => {
  window.history.pushState({}, "", "/ideas");
  render(<App />);
  await screen.findByTestId("idea-view");
  await waitFor(() => expect(screen.getByTestId("research-state").getAttribute("data-phase")).toBe("failed"));
};
const posts = () => requestLog().filter((r) => r.method !== "GET").map((r) => r.method + " " + r.url);

describe("Retry: the same automatic pipeline, only for the same person on the same page", () => {
  beforeEach(() => { cleanup(); clearRequestLog(); resetState(); who = "alice"; hold = {}; seedAndStub(); window.localStorage.clear(); window.sessionStorage.clear(); });
  afterEach(() => { hold = {}; });
  it("Retry asks for the idea's own research-now (never a question box, never Start research)", async () => {
    await renderIdeas();
    fireEvent.click(screen.getByTestId("fc-retry"));
    await waitFor(() => expect(posts()).toEqual([`POST /workbench/ideas/${ideaId}/research-now`]));
    await waitFor(() => expect(screen.getByTestId("research-state").getAttribute("data-state")).toBe("pending"));
    expect(document.querySelector("textarea")).toBeNull();
  });
  it("PERSON guard: the server says another person is signed in -> nothing is sent", async () => {
    await renderIdeas();
    clearRequestLog();
    let release: () => void = () => {};
    hold.whoami = new Promise<void>((r) => { release = r; });
    fireEvent.click(screen.getByTestId("fc-retry"));
    who = "bob"; // the session changed under the page; the shell has not noticed yet
    release();
    await waitFor(() => expect(requestLog().some((r) => /whoami/.test(r.url))).toBe(true));
    await waitFor(() => expect(screen.getByTestId("idea-error").textContent).toMatch(/person signed in changed/));
    expect(posts()).toEqual([]);
  });
  it("EPOCH guard: the page was reset (a person switch) while who-is-signed-in was asked -> nothing is sent", async () => {
    await renderIdeas();
    clearRequestLog();
    let release: () => void = () => {};
    hold.whoami = new Promise<void>((r) => { release = r; });
    fireEvent.click(screen.getByTestId("fc-retry"));
    await waitFor(() => expect(requestLog().some((r) => /whoami/.test(r.url))).toBe(true));
    resetState(); // the shell's reset on a change of person: the epoch moves (the server still answers alice here)
    release();
    await new Promise((r) => setTimeout(r, 300));
    expect(posts()).toEqual([]);
  });
});

describe("fixtures of varying size: 0, 1, 8 and 120 ideas on the screen", () => {
  beforeEach(() => { cleanup(); clearRequestLog(); resetState(); who = "alice"; hold = {}; window.localStorage.clear(); window.sessionStorage.clear(); });
  for (const n of [0, 1, 8, 120]) {
    it(`${n} idea(s): the list renders; the open idea's research line shows its topics`, async () => {
      fake = createFake();
      for (let i = 0; i < n; i++) fake.addIdea(fake.people.alice.sub, { title: `Idea ${i + 1}`, summary: `ALPHA-PLANTED-9f3c wording ${i + 1}`, status: "new", created: fake.iso((i + 1) * fake.H) });
      const first = [...fake.ideas.values()].sort((a: any, b: any) => (a.updated_at < b.updated_at ? 1 : -1))[0];
      if (first) fake.hook("research-jobs", { id: first.id, jobs: [{ status: "queued", question: Q[0] }, { status: "queued", question: Q[1] }] });
      setFetcher(async (u, init) => {
        const a = fake.handle((init?.method ?? "GET").toUpperCase(), u, init?.body ? JSON.parse(String(init.body)) : undefined, who);
        return new Response(JSON.stringify(a.body), { status: a.status });
      });
      window.history.pushState({}, "", "/ideas");
      render(<App />);
      if (n === 0) { expect((await screen.findByTestId("ideas-empty")).textContent).toMatch(/no ideas yet/); expect(screen.queryByTestId("research-state")).toBeNull(); return; }
      await screen.findByTestId("idea-view");
      await waitFor(() => expect(screen.getAllByTestId("idea-row").length).toBe(n), { timeout: 10000 });
      await waitFor(() => expect(screen.getByTestId("research-state").getAttribute("data-phase")).toBe("queued"));
      expect(screen.getAllByTestId("rl-topic").length).toBe(2);
    }, 60000);
  }
});
