// rw-lost-answers-honest: the Review screen after a LOST answer. For each of the five writes (decide, decide all, comment, merge, discard) and each way an answer can
// be lost (dropped connection, 502, 503, 504, a 200 that is a page of HTML, no answer at all) the write is applied on the fake or not, the answer is lost, and the screen
// must say what a fresh read shows: landed, not landed, something else (another person acted first), or "may or may not" when the read fails too. A real refusal says what
// it said before. The fake is the same one review.test.tsx uses (e2e/changes-fake.mjs, a port of the server's routes).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, act as flushEffects } from "@testing-library/react";
import { Review } from "../src/screens/review/Review";
import { ToastProvider } from "../src/shell/Toast";
import { parseRoute } from "../src/lib/router";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { WRITE_LIMIT } from "../src/lib/lost-answer";
import { createFake, PEOPLE, uid } from "../e2e/docs-fake.mjs";
import { createVersionsFake } from "../e2e/versions-fake.mjs";
import { createChangesFake } from "../e2e/changes-fake.mjs";

const NOW = Date.now();
const docs = createFake({ now: () => NOW });
const vers = createVersionsFake({ docs, now: () => NOW });
const chg = createChangesFake({ docs, now: () => NOW });
const CPU = "documents/k-a/Hardware/cpu.md";
const fm = (t: string) => `---\ntitle: "ALPHA Upgrading the CPU"\n---\n${t}`;
const BODY = ["ALPHA line one", "ALPHA line two", "ALPHA line three", "ALPHA line four", "ALPHA line five", "ALPHA line six", "ALPHA line seven", "ALPHA line eight"];
const THREE = [
  { start: 4, old: ["ALPHA line two"], neu: ["ALPHA line two, rewritten"] },
  { start: 7, old: ["ALPHA line five"], neu: [] as string[] },
  { start: 9, old: [] as string[], neu: ["ALPHA inserted line"] },
];
const ref = uid(CPU);

type How = "drop" | "502" | "503" | "504" | "html200" | "hang";
type Plan = { re: RegExp; how: How; apply: boolean; readDown: "no" | "502" | "drop"; bodyRe?: RegExp; flipWho?: boolean };
let signedIn: "alice" | "bob" = "alice";
let plan: Plan | null = null;
let readDown = false;
let whoamiDown = false; let failWhoamiAfterWrite = false; // whoami fails after a write that answered
let holdRead: Promise<void> | null = null; // a read of the change that waits for this (a slow answer)
let readDownHow: "502" | "drop" = "502";
let sent: { method: string; url: string; body: any }[] = [];
let refuse: { re: RegExp; status: number; body: unknown } | null = null;
const WHAT = /^\/workbench\/documents\/changes\/[^/]+$/;

function stub() {
  sent = [];
  setFetcher(async (u, init) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    sent.push({ method, url: u, body });
    const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
    const path = u.split("?")[0];
    const me = PEOPLE[signedIn];
    if (path === "/workbench/workspace/whoami" && whoamiDown) return j({ error: "bad gateway" }, 502);
    if (path === "/workbench/workspace/whoami") return j({ subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (path === "/workbench/settings") return j({ settings: [] });
    if (method === "GET" && WHAT.test(path) && holdRead) { await holdRead; }
    if (method === "GET" && WHAT.test(path) && readDown) {
      if (readDownHow === "drop") throw new TypeError("Failed to fetch");
      return j({ error: "bad gateway" }, 502);
    }
    if (refuse && method === "POST" && refuse.re.test(path)) return j(refuse.body, refuse.status);
    if (plan && method === "POST" && plan.re.test(path) && (!plan.bodyRe || plan.bodyRe.test(JSON.stringify(body ?? {})))) {
      const p = plan; plan = null;
      if (p.apply) chg.handle("alice", method, u, body ?? {});
      if (p.flipWho) signedIn = "bob";
      if (p.readDown !== "no") { readDown = true; readDownHow = p.readDown; }
      if (p.how === "drop") throw new TypeError("Failed to fetch");
      if (p.how === "html200") return new Response("<html><body>Sign in</body></html>", { status: 200, headers: { "content-type": "text/html" } });
      if (p.how === "hang") return new Promise<Response>((_, no) => { init?.signal?.addEventListener("abort", () => no(new DOMException("aborted", "AbortError"))); });
      return j({ error: "gateway" }, Number(p.how));
    }
    const c = chg.handle("alice", method, u, body ?? {});
    if (failWhoamiAfterWrite && method === "POST" && /\/(merge|decide|discard)$/.test(path)) whoamiDown = true;
    if (c) return j(c.body, c.status);
    const v = vers.handle("alice", method, u, body ?? {});
    if (v) return j(v.body, v.status);
    const r = docs.handle("alice", method, u, body ?? {});
    if (r) return j(r.body, r.status);
    if (path === "/workbench/contract/gaps") return j({ gaps: [], total: 0, counts: { open: 0, researching: 0, covered: 0, dismissed: 0 } });
    return j({ error: "not found" }, 404);
  });
}
function plantDoc() {
  const g = docs.handle("alice", "GET", `/workbench/documents/file?path=${encodeURIComponent(CPU)}`)!;
  docs.handle("alice", "PUT", `/workbench/documents/file?path=${encodeURIComponent(CPU)}&commit=1`, { content: fm(BODY.join("\n")), if_match: g.body.hash });
}
const plantChange = () => chg.plant({ owner: "alice", path: CPU, title: "ALPHA Tighten the plan", origin_kind: "refine", origin_class: "local", parts: THREE });
const renderReview = (id: string) => {
  const path = `/documents/d/${ref}/review/${id}`;
  window.history.pushState({}, "", path);
  return render(<ToastProvider><Review route={parseRoute(path)} params={{ ref, id }} subject="u-alice" whoAnswered /></ToastProvider>);
};
const ready = async () => { await waitFor(() => expect(screen.getByTestId("rev-parts")).toBeTruthy()); };
const posts = (re: RegExp) => sent.filter((b) => b.method === "POST" && re.test(b.url));
const err = () => screen.queryByTestId("rev-err")?.textContent ?? "";
const said = () => screen.queryByTestId("rev-said")?.textContent ?? "";
const part = (i: number) => screen.getByTestId("rev-part-" + i);
const HOWS: How[] = ["drop", "502", "503", "504", "html200", "hang"];

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); docs.reset(); vers.reset(); chg.reset();
  plan = null; readDown = false; whoamiDown = false; failWhoamiAfterWrite = false; holdRead = null; refuse = null; signedIn = "alice"; WRITE_LIMIT.ms = 60;
  window.localStorage.clear(); window.sessionStorage.clear();
  window.history.pushState({}, "", "/");
  stub(); plantDoc();
});
afterEach(() => { vi.restoreAllMocks(); WRITE_LIMIT.ms = 30000; });

const ACTIONS: { name: string; re: RegExp; bodyRe?: RegExp }[] = [
  { name: "decide", re: /\/decide$/, bodyRe: /part_id/ },
  { name: "decide all", re: /\/decide$/, bodyRe: /"all"/ },
  { name: "comment", re: /\/decide$/, bodyRe: /comment/ },
  { name: "merge", re: /\/merge$/ },
  { name: "discard", re: /\/discard$/ },
];
// do the action on the screen; every action starts from an open change whose parts are all decided where the action needs it (merge)
async function act(name: string, c: { id: string }) {
  if (name === "decide") fireEvent.click(screen.getByTestId("rev-accept-0"));
  else if (name === "decide all") fireEvent.click(screen.getByTestId("rev-accept-all"));
  else if (name === "comment") { fireEvent.click(screen.getByTestId("rev-sendback-0")); fireEvent.change(screen.getByTestId("rev-comment-text"), { target: { value: "ask me again" } }); fireEvent.click(screen.getByTestId("rev-comment-send")); }
  else if (name === "merge") fireEvent.click(screen.getByTestId("rev-merge"));
  else { fireEvent.click(screen.getByTestId("rev-discard")); fireEvent.click(screen.getByTestId("rev-discard-ok")); }
  void c;
}
async function openFor(name: string) {
  const c = plantChange();
  if (name === "merge") { chg.handle("alice", "POST", `/workbench/documents/changes/${c.id}/decide`, { all: "accepted" }); }
  renderReview(c.id);
  await ready();
  if (name === "merge") await waitFor(() => expect((screen.getByTestId("rev-merge") as HTMLButtonElement).disabled).toBe(false));
  return c;
}
const stateOf = (id: string) => chg.all().find((x: any) => x.id === id)!.state as string;

describe("the write landed and the answer was lost: the screen says what is true, once", () => {
  for (const a of ACTIONS) for (const how of HOWS) {
    it(`${a.name}, ${how}: says it landed, shows it, and does not repeat the write`, async () => {
      const c = await openFor(a.name);
      plan = { re: a.re, bodyRe: a.bodyRe, how, apply: true, readDown: "no" };
      await act(a.name, c);
      await waitFor(() => expect(said()).toMatch(/The answer did not come back\./), { timeout: 3000 });
      expect(said()).not.toMatch(/may or may not/);
      expect(said()).not.toMatch(/(^| )not (merged|saved|discarded)/i);
      expect(err()).toBe("");
      if (a.name === "merge") { expect(said()).toMatch(/merged as v3/); expect(screen.getByTestId("rev-merged")).toBeTruthy(); expect(posts(/\/merge$/).length).toBe(1); }
      if (a.name === "discard") { expect(said()).toMatch(/now discarded/); expect(screen.getByTestId("rev-discarded")).toBeTruthy(); expect(posts(/\/discard$/).length).toBe(1); }
      if (a.name === "decide") { expect(part(0).getAttribute("data-decision")).toBe("accepted"); expect(said()).toMatch(/now shows your decision/); }
      if (a.name === "decide all") { expect(part(2).getAttribute("data-decision")).toBe("accepted"); expect(said()).toMatch(/now show your decisions/); }
      if (a.name === "comment") { expect(part(0).getAttribute("data-decision")).toBe("sent_back"); expect(said()).toMatch(/now shows your comment/); expect(screen.queryByTestId("rev-comment-text")).toBeNull(); }
      expect(posts(a.re).length).toBe(1);
    });
  }
});

describe("the write did not land and the answer was lost: the screen says so after reading", () => {
  const WORDS: Record<string, RegExp> = { decide: /The decision was not saved\. Nothing was changed\./, "decide all": /The decisions were not saved\. Nothing was changed\./, comment: /The comment was not saved\. Nothing was changed\./, merge: /Not merged\. Nothing was changed\./, discard: /Not discarded\. Nothing was changed\./ };
  for (const a of ACTIONS) for (const how of ["drop", "502", "html200"] as How[]) {
    it(`${a.name}, ${how}: not landed`, async () => {
      const c = await openFor(a.name);
      plan = { re: a.re, bodyRe: a.bodyRe, how, apply: false, readDown: "no" };
      await act(a.name, c);
      await waitFor(() => expect(err()).toMatch(WORDS[a.name]), { timeout: 3000 });
      expect(said()).toBe("");
      expect(stateOf(c.id)).toBe("open");
      expect(sent.filter((s) => s.method === "GET" && WHAT.test(s.url.split("?")[0])).length).toBeGreaterThan(1); // the change was read again
      if (a.name === "comment") expect((screen.getByTestId("rev-comment-text") as HTMLTextAreaElement).value).toBe("ask me again"); // the words are still there
      if (a.name === "merge") expect((screen.getByTestId("rev-merge") as HTMLButtonElement).disabled).toBe(false); // known: not merged, so Merge is available again
    });
  }
});

describe("the read fails too: may or may not, and nothing invites a second merge", () => {
  const MAY: Record<string, RegExp> = { decide: /may or may not have been saved/, "decide all": /may or may not have been saved/, comment: /may or may not have been saved/, merge: /may or may not be merged/, discard: /may or may not be discarded/ };
  for (const a of ACTIONS) for (const rd of ["502", "drop"] as const) {
    it(`${a.name}, read ${rd}: says may or may not; Read it again settles it`, async () => {
      const c = await openFor(a.name);
      plan = { re: a.re, bodyRe: a.bodyRe, how: "502", apply: a.name !== "decide", readDown: rd };
      await act(a.name, c);
      await waitFor(() => expect(err()).toMatch(MAY[a.name]), { timeout: 3000 });
      expect(err()).toMatch(/^The answer did not come back, so /);
      expect(err()).not.toMatch(/Nothing was changed/);
      if (a.name === "merge" || a.name === "discard") {
        expect((screen.getByTestId("rev-merge") as HTMLButtonElement).disabled).toBe(true);
        expect(((screen.queryByTestId("rev-discard") ?? screen.getByTestId("rev-discard-ok")) as HTMLButtonElement).disabled).toBe(true);
        fireEvent.click(screen.getByTestId("rev-merge"));
        expect(posts(/\/merge$/).length).toBe(a.name === "merge" ? 1 : 0);
      }
      readDown = false;
      fireEvent.click(screen.getByTestId("rev-recheck"));
      await waitFor(() => expect(screen.queryByTestId("rev-recheck")).toBeNull());
      expect(err()).not.toMatch(/may or may not/); // the sentence goes when it is known
      expect(said() + err()).not.toBe("");
    });
  }
  it("merge lost, did not land, the read fails: after Read it again the answer is known (Not merged), the sentence about may-or-may-not is gone and Merge works again", async () => {
    const c = await openFor("merge");
    plan = { re: /\/merge$/, how: "502", apply: false, readDown: "502" };
    await act("merge", c);
    await waitFor(() => expect(screen.getByTestId("rev-recheck")).toBeTruthy(), { timeout: 3000 });
    readDown = false;
    fireEvent.click(screen.getByTestId("rev-recheck"));
    await waitFor(() => expect(err()).toBe("Not merged. Nothing was changed."));
    expect(screen.queryByTestId("rev-recheck")).toBeNull();
    expect((screen.getByTestId("rev-merge") as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId("rev-discard") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId("rev-merge"));
    await waitFor(() => expect(screen.getByTestId("rev-merged")).toBeTruthy());
    expect(posts(/\/merge$/).length).toBe(2); // the first never landed, the second did
  });
  it("Read it again while the server still does not answer keeps the sentence and the waiting buttons", async () => {
    const c = await openFor("merge");
    plan = { re: /\/merge$/, how: "502", apply: true, readDown: "502" };
    await act("merge", c);
    await waitFor(() => expect(screen.getByTestId("rev-recheck")).toBeTruthy(), { timeout: 3000 });
    fireEvent.click(screen.getByTestId("rev-recheck"));
    await waitFor(() => expect((screen.getByTestId("rev-recheck") as HTMLButtonElement).disabled).toBe(false));
    expect(err()).toMatch(/may or may not be merged/);
    expect((screen.getByTestId("rev-merge") as HTMLButtonElement).disabled).toBe(true);
    readDown = false;
    fireEvent.click(screen.getByTestId("rev-recheck"));
    await waitFor(() => expect(said()).toMatch(/merged as v3/));
    expect(posts(/\/merge$/).length).toBe(1);
  });
});

describe("two people on the same change", () => {
  it("our decide is lost, the other person decided the part differently: the sentence does not claim ours", async () => {
    const c = await openFor("decide");
    plan = { re: /\/decide$/, bodyRe: /part_id/, how: "502", apply: false, readDown: "no" };
    chg.handle("alice", "POST", `/workbench/documents/changes/${c.id}/decide`, { part_id: chg.all()[0].parts[0].id, decision: "rejected" });
    fireEvent.click(screen.getByTestId("rev-accept-0"));
    await waitFor(() => expect(err()).toMatch(/Not saved as you chose: the part now shows the decision the server holds\./), { timeout: 3000 });
    expect(part(0).getAttribute("data-decision")).toBe("rejected");
    expect(said()).toBe("");
  });
  it("our merge is lost, the other person discarded the change: Not merged, and the change is shown discarded", async () => {
    const c = await openFor("merge");
    plan = { re: /\/merge$/, how: "502", apply: false, readDown: "no" };
    chg.handle("alice", "POST", `/workbench/documents/changes/${c.id}/discard`);
    fireEvent.click(screen.getByTestId("rev-merge"));
    await waitFor(() => expect(err()).toMatch(/Not merged: the change is discarded\./), { timeout: 3000 });
    expect(screen.getByTestId("rev-discarded")).toBeTruthy();
  });
  it("our discard is lost, the other person merged it: Not discarded, already merged", async () => {
    const c = await openFor("discard");
    plan = { re: /\/discard$/, how: "504", apply: false, readDown: "no" };
    chg.handle("alice", "POST", `/workbench/documents/changes/${c.id}/decide`, { all: "accepted" });
    chg.handle("alice", "POST", `/workbench/documents/changes/${c.id}/merge`);
    fireEvent.click(screen.getByTestId("rev-discard"));
    fireEvent.click(screen.getByTestId("rev-discard-ok"));
    await waitFor(() => expect(err()).toMatch(/Not discarded: the change is already merged as v3\./), { timeout: 3000 });
  });
});

describe("keyboard and focus on Read it again", () => {
  it("the button keeps the focus while it reads (read still down), and the sentence is not cleared meanwhile", async () => {
    const c = await openFor("merge");
    plan = { re: /\/merge$/, how: "502", apply: true, readDown: "502" };
    await act("merge", c);
    await waitFor(() => expect(screen.getByTestId("rev-recheck")).toBeTruthy(), { timeout: 3000 });
    const btn = screen.getByTestId("rev-recheck") as HTMLButtonElement;
    btn.focus();
    expect(document.activeElement).toBe(btn);
    fireEvent.click(btn);
    expect(err()).toMatch(/may or may not be merged/); // not cleared while it reads
    expect(screen.getByTestId("rev-recheck")).toBe(btn); // the same element: not unmounted
    expect(btn.getAttribute("aria-disabled")).toBe("true");
    await waitFor(() => expect(btn.getAttribute("aria-disabled")).toBe("false"));
    expect(document.activeElement).toBe(btn);
    expect(screen.getByTestId("rev-recheck")).toBe(btn);
  });
  it("when the answer is there and the button goes, the focus is on the new sentence (landed: the quiet line)", async () => {
    const c = await openFor("merge");
    plan = { re: /\/merge$/, how: "502", apply: true, readDown: "502" };
    await act("merge", c);
    await waitFor(() => expect(screen.getByTestId("rev-recheck")).toBeTruthy(), { timeout: 3000 });
    const btn = screen.getByTestId("rev-recheck") as HTMLButtonElement;
    btn.focus(); readDown = false;
    fireEvent.click(btn);
    await waitFor(() => expect(said()).toMatch(/now merged as v3/));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("rev-said")));
  });
  it("when the answer is there and the button goes, the focus is on the new sentence (not landed: the alert)", async () => {
    const c = await openFor("merge");
    plan = { re: /\/merge$/, how: "502", apply: false, readDown: "502" };
    await act("merge", c);
    await waitFor(() => expect(screen.getByTestId("rev-recheck")).toBeTruthy(), { timeout: 3000 });
    const btn = screen.getByTestId("rev-recheck") as HTMLButtonElement;
    btn.focus(); readDown = false;
    fireEvent.click(btn);
    await waitFor(() => expect(err()).toBe("Not merged. Nothing was changed."));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("rev-err")));
  });
  // a late answer must not take the focus away from where the person has gone meanwhile
  const slowRecheck = async () => {
    const c = await openFor("merge");
    plan = { re: /\/merge$/, how: "502", apply: true, readDown: "502" };
    await act("merge", c);
    await waitFor(() => expect(screen.getByTestId("rev-recheck")).toBeTruthy(), { timeout: 3000 });
    const btn = screen.getByTestId("rev-recheck") as HTMLButtonElement;
    let release!: () => void;
    holdRead = new Promise<void>((r) => { release = r; });
    readDown = false;
    btn.focus();
    fireEvent.click(btn);
    return { btn, release: () => { release(); holdRead = null; } };
  };
  it("the person moved to another link while it read: the late answer leaves the focus there", async () => {
    const { release } = await slowRecheck();
    const link = screen.getByTestId("rev-back-doc") as HTMLAnchorElement;
    link.focus();
    expect(document.activeElement).toBe(link);
    release();
    await waitFor(() => expect(said()).toMatch(/now merged as v3/));
    await new Promise((r) => setTimeout(r, 100));
    await flushEffects(async () => {}); // rw-app-gate-under-load: a NEGATIVE focus check ("it stays") cannot wait for the focus; act() runs every pending effect, so a late focus move would have happened by now
    expect(document.activeElement).toBe(link);
  });
  it("the focus is still on the button when the answer comes: it moves to the sentence", async () => {
    const { btn, release } = await slowRecheck();
    expect(document.activeElement).toBe(btn);
    release();
    await waitFor(() => expect(said()).toMatch(/now merged as v3/));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("rev-said")));
  });
  it("the focus was lost to the page (the person clicked on empty page): it moves to the sentence", async () => {
    const { release } = await slowRecheck();
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    release();
    await waitFor(() => expect(said()).toMatch(/now merged as v3/));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("rev-said")));
  });
  it("the focus is on another link and the answer is 'not landed': still there", async () => {
    const c = await openFor("merge");
    plan = { re: /\/merge$/, how: "502", apply: false, readDown: "502" };
    await act("merge", c);
    await waitFor(() => expect(screen.getByTestId("rev-recheck")).toBeTruthy(), { timeout: 3000 });
    let release!: () => void; holdRead = new Promise<void>((r) => { release = r; }); readDown = false;
    (screen.getByTestId("rev-recheck") as HTMLElement).focus(); fireEvent.click(screen.getByTestId("rev-recheck"));
    const link = screen.getByTestId("rev-back-doc") as HTMLAnchorElement; link.focus();
    release(); holdRead = null;
    await waitFor(() => expect(err()).toBe("Not merged. Nothing was changed."));
    await new Promise((r) => setTimeout(r, 100));
    await flushEffects(async () => {}); // rw-app-gate-under-load: a NEGATIVE focus check ("it stays") cannot wait for the focus; act() runs every pending effect, so a late focus move would have happened by now
    expect(document.activeElement).toBe(link);
  });
  it("a second press while it reads does nothing (aria-disabled, not disabled: the focus stays)", async () => {
    const c = await openFor("merge");
    plan = { re: /\/merge$/, how: "502", apply: true, readDown: "502" };
    await act("merge", c);
    await waitFor(() => expect(screen.getByTestId("rev-recheck")).toBeTruthy(), { timeout: 3000 });
    const reads = () => sent.filter((s) => s.method === "GET" && WHAT.test(s.url.split("?")[0])).length;
    const n = reads();
    const btn = screen.getByTestId("rev-recheck");
    fireEvent.click(btn); fireEvent.click(btn); fireEvent.click(btn);
    await waitFor(() => expect(btn.getAttribute("aria-disabled")).toBe("false"));
    expect(reads() - n).toBe(1);
  });
});

describe("the words that decide a verdict", () => {
  it("comment: another person sent the same part back with other words while mine was lost and did not land: not mine", async () => {
    const c = await openFor("comment");
    plan = { re: /\/decide$/, bodyRe: /comment/, how: "502", apply: false, readDown: "no" };
    chg.handle("alice", "POST", `/workbench/documents/changes/${c.id}/decide`, { part_id: chg.all()[0].parts[0].id, decision: "sent_back", comment: "someone else wrote this" });
    await act("comment", c);
    await waitFor(() => expect(err()).toBe("Not saved as you wrote it: the part now shows what the server holds."), { timeout: 3000 });
    expect(said()).toBe("");
  });
  it("comment: the same words by the same person landed: mine", async () => {
    const c = await openFor("comment");
    plan = { re: /\/decide$/, bodyRe: /comment/, how: "502", apply: true, readDown: "no" };
    await act("comment", c);
    await waitFor(() => expect(said()).toBe("The answer did not come back. The part now shows your comment."), { timeout: 3000 });
  });
  it("decide all: someone else had already decided one part: not every part has the decision I chose", async () => {
    const c = await openFor("decide all");
    plan = { re: /\/decide$/, bodyRe: /"all"/, how: "502", apply: true, readDown: "no" };
    chg.handle("alice", "POST", `/workbench/documents/changes/${c.id}/decide`, { part_id: chg.all()[0].parts[0].id, decision: "rejected" });
    await act("decide all", c);
    await waitFor(() => expect(err()).toBe("Not every part has the decision you chose. The parts now show what is saved."), { timeout: 3000 });
    expect(part(0).getAttribute("data-decision")).toBe("rejected");
    expect(part(2).getAttribute("data-decision")).toBe("accepted");
  });
  it("the unknown sentences of merge and discard are exactly these", async () => {
    for (const [name, re, text] of [["merge", /\/merge$/, "may or may not be merged"], ["discard", /\/discard$/, "may or may not be discarded"]] as const) {
      cleanup(); chg.reset(); docs.reset(); stub(); plantDoc(); readDown = false;
      const c = await openFor(name);
      plan = { re, how: "502", apply: false, readDown: "502" };
      await act(name, c);
      await waitFor(() => expect(err()).toMatch(text), { timeout: 3000 });
      expect(err().replace(/ Read it again$/, "")).toBe(`The answer did not come back, so this change ${text}. Merge and Discard stay off until the change can be read.`);
    }
  });
});

describe("a write that answered is used, even when whoami fails afterwards", () => {
  for (const a of ACTIONS) {
    it(`${a.name}: answered 200, then whoami 502: the answer is shown (not silence, not a second write offered)`, async () => {
      const c = await openFor(a.name);
      failWhoamiAfterWrite = true;
      await act(a.name, c);
      await waitFor(() => expect(posts(a.re).length).toBe(1));
      if (a.name === "merge") await waitFor(() => expect(screen.getByTestId("rev-merged")).toBeTruthy(), { timeout: 3000 });
      if (a.name === "discard") await waitFor(() => expect(screen.getByTestId("rev-discarded")).toBeTruthy(), { timeout: 3000 });
      if (a.name === "decide") await waitFor(() => expect(part(0).getAttribute("data-decision")).toBe("accepted"), { timeout: 3000 });
      if (a.name === "decide all") await waitFor(() => expect(part(2).getAttribute("data-decision")).toBe("accepted"), { timeout: 3000 });
      if (a.name === "comment") await waitFor(() => expect(part(0).getAttribute("data-decision")).toBe("sent_back"), { timeout: 3000 });
      expect(err()).toBe("");
      expect(posts(a.re).length).toBe(1);
    });
  }
});

describe("a refusal ends the unknown state", () => {
  it("merge lost with the read down (unknown), then a decide the server refuses: Read it again is gone, the refusal is said", async () => {
    const c = await openFor("merge");
    plan = { re: /\/merge$/, how: "502", apply: true, readDown: "502" };
    await act("merge", c);
    await waitFor(() => expect(screen.getByTestId("rev-recheck")).toBeTruthy(), { timeout: 3000 });
    refuse = { re: /\/decide$/, status: 409, body: { error: "this change is already merged" } };
    fireEvent.click(screen.getByTestId("rev-reject-1"));
    await waitFor(() => expect(err()).toMatch(/already merged/), { timeout: 3000 });
    expect(screen.queryByTestId("rev-recheck")).toBeNull();
    expect(err()).not.toMatch(/may or may not/);
  });
});

describe("the person changes while the answer is lost", () => {
  for (const a of ACTIONS) {
    it(`${a.name}: the read-back is for the person who clicked; when someone else is signed in nothing is said or shown`, async () => {
      const c = await openFor(a.name);
      plan = { re: a.re, bodyRe: a.bodyRe, how: "502", apply: true, readDown: "no", flipWho: true };
      await act(a.name, c);
      await waitFor(() => expect(posts(a.re).length).toBe(1));
      await new Promise((r) => setTimeout(r, 400));
      expect(err()).toBe("");
      expect(said()).toBe("");
      expect(screen.queryByTestId("rev-recheck")).toBeNull();
    });
  }
});

describe("a real refusal says what it said before", () => {
  const cases: { name: string; re: RegExp; status: number; body: unknown; want: RegExp }[] = [
    { name: "decide", re: /\/decide$/, status: 409, body: { error: "this change is no longer open" }, want: /this change is no longer open/ },
    { name: "decide", re: /\/decide$/, status: 403, body: { error: "forbidden" }, want: /The decision was not saved\. Nothing was changed\./ },
    { name: "merge", re: /\/merge$/, status: 409, body: { error: "a part no longer fits" }, want: /a part no longer fits/ },
    { name: "merge", re: /\/merge$/, status: 422, body: { error: "x" }, want: /Not merged\. Nothing was changed\./ },
    { name: "discard", re: /\/discard$/, status: 400, body: { error: "cannot discard" }, want: /cannot discard/ },
    { name: "discard", re: /\/discard$/, status: 404, body: { error: "not found" }, want: /There is no such change./ },
  ];
  for (const k of cases) {
    it(`${k.name} refused with ${k.status}`, async () => {
      const c = await openFor(k.name);
      refuse = { re: k.re, status: k.status, body: k.body };
      await act(k.name, c);
      await waitFor(() => expect(sent.some((s) => s.method === "POST" && k.re.test(s.url))).toBe(true));
      await waitFor(() => expect(err()).toMatch(k.want));
      expect(err()).not.toMatch(/did not come back|may or may not/);
      expect(said()).toBe("");
    });
  }
});
