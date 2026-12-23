// "Used in this chat", attempt-2 fixes (rwr-chat-used-panel): ONE function flags; Coverage's text is the whole claim under ONE rule; the panel's words are true in
// the state they describe and are not shown in the nearest state where they would be false (the message table in the findings is tested here, row by row).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { App } from "../src/App";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState, setLockedDocument } from "../src/lib/state";
import { createChatFake, plant, type Who } from "../e2e/chat-fake.mjs";
import { coverageText } from "../src/screens/chat/used-data";

let fake = createChatFake();
let who: Who = "alice";
let ids: Record<string, string> = {};
let wrap: ((u: string, init?: RequestInit) => Promise<Response | null> | Response | null) | null = null;
function seed() { fake = createChatFake(); ids = plant(fake); }
function stub() {
  setFetcher(async (u, init) => {
    const o = await wrap?.(u, init);
    if (o) return o;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const a = fake.handle((init?.method ?? "GET").toUpperCase(), u, body, who);
    if (a.drop) throw new TypeError("network down");
    if (a.hang) return new Promise<Response>(() => {});
    return new Response(JSON.stringify(a.body), { status: a.status });
  });
}
const ctx = (sids: string[], chunk = 1) => sids.map((id) => ({ source_id: id, chunk, held: false, kind: "source", private: false }));
function plantAnswer(room: string, context: any[]) { const r = fake.rooms.get(room); fake.addEntry(r, "user", "question"); fake.addEntry(r, "assistant", "ANSWER " + context.map((_, i) => `[${i + 1}]`).join(" "), context, { passages: context.length }); }
const boot = async (room: string) => { window.history.pushState({}, "", `/chat?room=${room}`); render(<App />); await screen.findByTestId("used"); };
const rowsIn = (l: "used-sources" | "used-claims") => within(screen.getByTestId(l)).queryAllByTestId("used-row");
const tickOf = (r: HTMLElement) => within(r).getByTestId("used-tick");
const nS = () => Number(screen.getByTestId("used-n-sources").textContent);
const nC = () => Number(screen.getByTestId("used-n-claims").textContent);
const btn = (id: string) => screen.getByTestId(id);
const off = (id: string) => btn(id).getAttribute("aria-disabled") === "true";
const hint = () => screen.getByTestId("used-hint").textContent!;
const waitTitles = async () => { await waitFor(() => expect(screen.queryAllByTestId("used-title").some((t) => t.textContent === "A source in the library")).toBe(false)); };
const posts = () => requestLog().filter((r) => r.method !== "GET" && !/source-states$/.test(r.url));
const bodiesOf = (re: RegExp) => fake.state.log.filter((l) => l.method === "POST" && re.test(l.url)).map((l) => l.body);
const nap = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const otherDocs = () => [...fake.refs.db().docs.entries()].filter(([p, d]: any) => d.owner === "u-alice" && p !== fake.CPU && !/\/\.(trash|archive)\//.test(p)).map(([p, d]: any) => ({ path: p as string, title: d.title as string }));
const lock = (path: string) => fake.account.alice.set("ui.locked_document", { value: path, version: 1 });
// one source row and one claim row in a chat of `room` (default: a document chat, whose own document is the target)
async function one(room = ids.rDoc, claimText?: string) {
  const set = fake.hook("plant-set", { n: 1, claims: 1, prefix: "TBL" }) as { sources: string[]; claims: string[] };
  if (claimText !== undefined) fake.refs.state().claims.get(set.claims[0]).text = claimText;
  plantAnswer(room, ctx(set.sources));
  await boot(room);
  await waitFor(() => expect(nC()).toBeGreaterThanOrEqual(1));
  await waitTitles();
  return { set, src: () => rowsIn("used-sources").find((r) => /ALPHA TBL source 1/.test(r.textContent!))!, clm: () => rowsIn("used-claims").find((r) => /TBL claim 1|^[LWa-z]/.test(within(r).getByTestId("used-title").textContent!)) ?? rowsIn("used-claims")[0] };
}

beforeEach(() => { cleanup(); clearRequestLog(); resetState(); who = "alice"; wrap = null; seed(); stub(); document.documentElement.removeAttribute("data-theme"); window.history.pushState({}, "", "/"); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("ONE function flags (the bar, the row and Retry), and it asks the server first", () => {
  it("source scan: the flags route is written in one place; the panel never posts a flag itself and its flag path is flagOnce", () => {
    const data = readFileSync("src/screens/chat/used-data.ts", "utf8").replace(/\/\/.*$/gm, "");
    const panel = readFileSync("src/screens/chat/UsedPanel.tsx", "utf8").replace(/\/\/.*$/gm, "");
    expect(data.match(/"POST", "\/workbench\/contract\/flags"/g)?.length).toBe(1);
    expect(data).not.toMatch(/export (async )?function (writeFlag|postFlag)/);
    expect(panel).not.toMatch(/contract\/flags|writeFlag|postFlag|\bapi\(/);
    expect(panel.match(/flagOnce\(/g)?.length).toBe(1);
    expect(panel).toMatch(/action === "flag" \? new Set<string>\(\)/); // no memory of its own beside the server's list
  });
  async function row() { const t = await one(ids.rLibrary); return t.src(); }
  it("a lost answer, then Flag it (the bar, then the row) instead of Retry: nothing is doubled", async () => {
    const r = await row();
    fake.hook("inject", { method: "POST", url: "contract/flags", after: true, times: 1 });
    fireEvent.click(tickOf(r)); fireEvent.click(btn("act-flag"));
    await screen.findByTestId("used-failure");
    expect(fake.flags.rows().length).toBe(1);
    fireEvent.click(btn("act-flag"));
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(/already flagged/));
    fireEvent.click(within(r).getByTestId("used-flag"));
    await nap(60);
    expect(fake.flags.rows().length).toBe(1);
  });
  it("another tab flagged the row after this panel opened: the press reads first and does not flag again", async () => {
    const t = await one(ids.rLibrary);
    const r = t.src();
    expect(within(r).getByTestId("used-flag").textContent).toBe("Flag it");
    fake.flags.handle({ sub: "u-alice", key: "k-a" }, "POST", "/workbench/contract/flags", { item_kind: "source", item_id: t.set.sources[0], reason: "other", from: { kind: "source", ref: t.set.sources[0] } });
    clearRequestLog();
    fireEvent.click(within(r).getByTestId("used-flag"));
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(/already flagged/));
    expect(posts().length).toBe(0);
    expect(fake.flags.rows().length).toBe(1);
  });
  it("the read asks for OPEN flags of the row's kind at the route's largest page, and withdrawn flags, flags on a reference and other people's do not count; ids compare without case", async () => {
    const t = await one(ids.rLibrary);
    const r = t.src();
    const id = t.set.sources[0];
    const mk = (state: string, kind: string, itemId: string) => ({ id: "f" + Math.random(), item_kind: kind, item_id: itemId, reason: "other", note: "", from: { kind: "source", ref: id }, state, created_at: "2026-12-22T00:00:00Z", updated_at: "2026-12-22T00:00:00Z", flagged_by: null });
    const reply: any[] = [];
    const set = (...x: any[]) => { reply.splice(0, reply.length, ...x); };
    fake.hook("inject", { method: "GET", url: "contract/flags", status: 200, reply: { flags: reply, total: 0 } });
    clearRequestLog();
    set(mk("withdrawn", "source", id), mk("open", "reference", id));
    fireEvent.click(within(r).getByTestId("used-flag"));
    await waitFor(() => expect(fake.flags.rows().length).toBe(1)); // neither counted: a real flag was made
    expect(requestLog().some((q) => q.method === "GET" && /contract\/flags\?state=open&item_kind=source&limit=500$/.test(q.url))).toBe(true);
    cleanup(); fake.flags.reset();
    const t2 = await one(ids.rLibrary);
    set(mk("open", "source", t2.set.sources[0].toUpperCase()));
    clearRequestLog();
    fireEvent.click(within(t2.src()).getByTestId("used-flag"));
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(/already flagged/));
    expect(posts().length).toBe(0);
  });
  it("an incomplete read (more open flags of the kind than the route returns) sends nothing, says so, and offers no Retry that could not help", async () => {
    const t = await one(ids.rLibrary);
    fake.hook("inject", { method: "GET", url: "contract/flags", status: 200, reply: { flags: [], total: 501 } });
    clearRequestLog();
    fireEvent.click(within(t.src()).getByTestId("used-flag"));
    const card = await screen.findByTestId("used-failure");
    expect(card.textContent).toMatch(/more open flags of this kind than the page can read \(the newest 500\)/);
    expect(card.textContent).not.toMatch(/dropped connection|server that is busy/);
    expect(within(card).queryByTestId("fc-retry")).toBeNull();
    expect(posts().length).toBe(0);
  });
  it("many WITHDRAWN flags never block a person: Flag it works, because only open flags are asked for", async () => {
    const t = await one(ids.rLibrary);
    for (let i = 0; i < 6; i++) {
      const f = fake.flags.handle({ sub: "u-alice", key: "k-a" }, "POST", "/workbench/contract/flags", { item_kind: "source", item_id: t.set.sources[0], reason: "other", from: { kind: "source", ref: t.set.sources[0] } });
      fake.flags.handle({ sub: "u-alice", key: "k-a" }, "PATCH", "/workbench/contract/flags/" + f.body.id, { state: "withdrawn" });
    }
    fireEvent.click(within(t.src()).getByTestId("used-flag"));
    await waitFor(() => expect(fake.flags.rows().filter((x: any) => x.state === "open").length).toBe(1));
  });
  it("the person changes before the read: it is not made, nothing is shown or used from the other person's list", async () => {
    const t = await one(ids.rLibrary);
    const r = t.src();
    fake.hook("inject", { method: "POST", url: "contract/flags", after: true, times: 1 });
    fireEvent.click(tickOf(r)); fireEvent.click(btn("act-flag"));
    const card = await screen.findByTestId("used-failure");
    who = "bob"; clearRequestLog();
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(screen.getAllByTestId("used-failure").map((c) => c.textContent).join(" ")).toMatch(/may or may not have been flagged/)); // nothing was answered: the row is still not known (the person changed, so nothing was read or sent)
    expect(requestLog().some((q) => /contract\/flags/.test(q.url))).toBe(false);
    expect(within(r).getByTestId("used-flag").textContent).toBe("Flag it");
    expect(tickOf(r).getAttribute("aria-checked")).toBe("true");
  });
  it("the person changes while the read is out: its answer is not used", async () => {
    const t = await one(ids.rLibrary);
    const r = t.src();
    wrap = async (u) => { if (/contract\/flags\?/.test(u)) { const a = fake.handle("GET", u, undefined, "alice"); who = "bob"; return new Response(JSON.stringify({ flags: [{ id: "x", item_kind: "source", item_id: t.set.sources[0], state: "open", reason: "other", note: "", from: { kind: "source", ref: "r" }, created_at: "", updated_at: "" }], total: 1 }), { status: a.status }); } return null; };
    fireEvent.click(tickOf(r)); fireEvent.click(btn("act-flag"));
    await waitFor(() => expect(screen.getByTestId("used-failure").textContent).toMatch(/the person signed in changed/));
    expect(screen.queryByTestId("used-note")).toBeNull();
    expect(within(r).getByTestId("used-flag").textContent).toBe("Flag it");
    expect(tickOf(r).getAttribute("aria-checked")).toBe("true");
    expect(posts().length).toBe(0);
  });
  it("the person changes before the read starts (the read's own check): no read is made, nothing is sent", async () => {
    const t = await one(ids.rLibrary);
    let n = 0;
    wrap = async (u) => { if (/whoami/.test(u) && ++n === 1) return new Response(JSON.stringify({ subject_sub: "u-bob", actor_sub: "u-bob", name: "Bob" }), { status: 200 }); return null; };
    clearRequestLog();
    fireEvent.click(tickOf(t.src())); fireEvent.click(btn("act-flag"));
    await waitFor(() => expect(screen.getByTestId("used-failure").textContent).toMatch(/the person signed in changed/));
    expect(requestLog().some((q) => /contract\/flags/.test(q.url))).toBe(false);
    expect(posts().length).toBe(0);
  });
  it("the person changes after the read and before the write (the person check stays before EVERY write): nothing is sent", async () => {
    const t = await one(ids.rLibrary);
    let n = 0;
    wrap = async (u) => { if (/whoami/.test(u) && ++n === 3) return new Response(JSON.stringify({ subject_sub: "u-bob", actor_sub: "u-bob", name: "Bob" }), { status: 200 }); return null; };
    clearRequestLog();
    fireEvent.click(tickOf(t.src())); fireEvent.click(btn("act-flag"));
    await waitFor(() => expect(screen.getByTestId("used-failure").textContent).toMatch(/the person signed in changed/));
    expect(posts().length).toBe(0);
  });
  it("a flag on a gone item is 'gone', not 'maybe' (the server answered)", async () => {
    const t = await one(ids.rLibrary);
    fake.hook("inject", { method: "POST", url: "contract/flags", status: 404, reply: { error: "no such source" } });
    fireEvent.click(within(t.src()).getByTestId("used-flag"));
    const card = await screen.findByTestId("used-failure");
    expect(card.textContent).toMatch(/no longer available, so it was not flagged/);
    expect(card.textContent).not.toMatch(/may or may not/);
  });
  it("while the flags are being read (and the read never answers) the hint does not claim a state it is not in", async () => {
    const t = await one(ids.rLibrary);
    fake.hook("inject", { method: "GET", url: "contract/flags", hang: true });
    fireEvent.click(tickOf(t.src()));
    expect(hint()).toBe("Add to Coverage needs a document: this chat has none, so it is off."); // true: a library chat with no locked document
    fireEvent.click(btn("act-flag"));
    await waitFor(() => expect(hint()).toBe("Working on the ticked rows..."));
    expect(hint()).not.toMatch(/Ready/);
    expect(posts().length).toBe(0);
  });
});

describe("Coverage's text: one rule, the whole claim", () => {
  const sent = async (text: string) => {
    const t = await one(ids.rDoc, text);
    fireEvent.click(tickOf(t.clm()));
    clearRequestLog();
    fireEvent.click(btn("act-coverage"));
    await nap(150);
    return bodiesOf(/contract\/gaps$/)[0]?.text as string | undefined;
  };
  const cases: [string, string, boolean][] = [
    ["1,999 plain characters", "a".repeat(1999), true],
    ["2,000 plain characters", "a".repeat(2000), true],
    ["2,001 plain characters", "a".repeat(2001), false],
    ["2,600 characters with a space at 2,000", "a".repeat(1999) + " " + "b".repeat(600), false],
    ["1,500 emoji (3,000 UTF-16 units, 1,500 characters)", "\u{1F600}".repeat(1500), true],
    ["1,990 letters and 20 emoji (2,010 characters)", "a".repeat(1990) + "\u{1F600}".repeat(20), false],
    ["an emoji across the old cut", "a".repeat(1999) + "\u{1F600}" + "tail", false],
    ["a joined family emoji near the end, under the limit", "a".repeat(1990) + "\u{1F468}‍\u{1F469}‍\u{1F467}", true],
  ];
  for (const [name, text, goes] of cases) {
    it(name + (goes ? ": sent whole" : ": nothing is sent and the row says so"), async () => {
      const got = await sent(text);
      if (goes) expect(got).toBe(text);
      else { expect(got).toBeUndefined(); expect(screen.getByTestId("used-failure").textContent).toMatch(/longer than the 2,000 characters Coverage takes/); }
    });
  }
  it("coverageText is the one rule: control characters become spaces, the text is trimmed, an empty one is refused, never cut", () => {
    expect(coverageText("  a\u0001b  ")).toEqual({ text: "a b" });
    expect(coverageText("   ")).toEqual({ why: "refused" });
    expect(coverageText("x".repeat(2000))).toEqual({ text: "x".repeat(2000) });
    expect(coverageText("x".repeat(2001))).toEqual({ why: "too-long" });
    expect(coverageText("\u{1F600}".repeat(2000))).toEqual({ text: "\u{1F600}".repeat(2000) });
  });
  it("no shortened text is used as data: the reader is read without source-data's 2,000-unit cut", () => {
    const d = readFileSync("src/screens/chat/used-data.ts", "utf8");
    expect(d.replace(/\/\/.*$/gm, "")).not.toMatch(/readReader/);
    expect(readFileSync("src/screens/chat/used-model.ts", "utf8")).toMatch(/text: cl\.text/);
  });
});

describe("the words are true where they are shown, and not where they would be false", () => {
  it("an idea that is GONE (404) is not a dropped connection: no Retry, a plain sentence, nothing goes anywhere", async () => {
    const t = await one(ids.rIdea);
    cleanup(); // the idea row is read when the chat opens
    fake.ideas.ideas.delete(ids.idea);
    clearRequestLog();
    await boot(ids.rIdea);
    await waitFor(() => expect(nS()).toBeGreaterThan(0));
    await waitTitles();
    fireEvent.click(tickOf(rowsIn("used-sources")[0]));
    await waitFor(() => expect(hint()).toMatch(/This idea is no longer available, so nothing can be added to its document from here/));
    expect(screen.queryByTestId("used-idea-failure")).toBeNull();
    expect(off("act-refs")).toBe(true);
    void t;
  });
  it("a document chat whose document disappears while the panel is open never says 'choose another document', and then blocks like a gone one", async () => {
    const t = await one(ids.rDoc);
    fireEvent.click(tickOf(t.src()));
    fake.hook("remove-document", { path: fake.CPU });
    fireEvent.click(btn("act-refs"));
    const card = await screen.findByTestId("used-failure");
    expect(card.textContent).toMatch(/This chat's document is no longer available, so the ticked items were not added to it\. Nothing is sent to another document/);
    expect(card.textContent).not.toMatch(/choose another document/);
    expect(within(card).queryByTestId("fc-retry")).toBeNull();
    await waitFor(() => expect(hint()).toMatch(/document is no longer available, so nothing can be added to it from here/));
    expect(off("act-refs")).toBe(true);
    fireEvent.click(tickOf(t.clm()));
    expect(off("act-coverage")).toBe(true);
  });
  it("a gone document chat sends Coverage nowhere, also with another document LOCKED", async () => {
    const other = otherDocs()[0];
    lock(other.path);
    const set = fake.hook("plant-set", { n: 1, claims: 1, prefix: "GCV" }) as { sources: string[] };
    plantAnswer(ids.rDoc, ctx(set.sources));
    fake.hook("remove-document", { path: fake.CPU });
    await boot(ids.rDoc);
    await waitFor(() => expect(nC()).toBeGreaterThanOrEqual(1));
    await waitTitles();
    fireEvent.click(tickOf(rowsIn("used-claims")[0]));
    expect(off("act-coverage")).toBe(true);
    clearRequestLog();
    fireEvent.click(btn("act-coverage"));
    await nap(60);
    expect(posts().length).toBe(0);
  });
  it("the person's own pick is not remembered for the next question (the lock leads again)", async () => {
    const [a, b] = otherDocs();
    lock(a.path);
    const t = await one(ids.rLibrary);
    fireEvent.click(tickOf(t.src()));
    fireEvent.click(btn("act-refs"));
    let q = await screen.findByTestId("used-ask");
    await waitFor(() => expect(within(q).getAllByTestId("used-doc").length).toBeGreaterThan(1));
    fireEvent.click(within(q).getAllByTestId("used-doc").find((d) => d.textContent!.includes(b.title))!.querySelector("input")!);
    fireEvent.click(screen.getByTestId("used-ask-cancel"));
    fireEvent.click(btn("act-refs"));
    q = await screen.findByTestId("used-ask");
    await waitFor(() => expect(screen.getByTestId("used-ask-ok").textContent).toContain(a.title));
    act(() => { setLockedDocument({ id: b.path, title: b.title }); });
    await waitFor(() => expect(screen.getByTestId("used-ask-ok").textContent).toContain(b.title));
  });
  it("Retry on the idea card reads the idea again", async () => {
    const set = fake.hook("plant-set", { n: 1, claims: 0, prefix: "IDR" }) as { sources: string[] };
    plantAnswer(ids.rIdea, ctx(set.sources));
    fake.hook("inject", { method: "GET", url: "contract/ideas/", status: 503, times: 1 });
    await boot(ids.rIdea);
    await waitFor(() => expect(nS()).toBe(1));
    await waitTitles();
    fireEvent.click(tickOf(rowsIn("used-sources")[0]));
    const card = await screen.findByTestId("used-idea-failure");
    const reads = () => requestLog().filter((r) => r.method === "GET" && /contract\/ideas\//.test(r.url)).length;
    const before = reads();
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(reads()).toBe(before + 1));
  });
});

describe("focus after Retry, on every card", () => {
  async function retryAndExpect(card: HTMLElement, expectedTestId: string) {
    const b = within(card).getByTestId("fc-retry");
    b.focus();
    fireEvent.click(b);
    await waitFor(() => expect(document.querySelector(`[data-testid="${card.getAttribute("data-testid")}"]`)).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId(expectedTestId)));
  }
  it("a Save card, a references card, a flags-read card, the claims card, the states card and the idea card each hand the focus to their own control", async () => {
    // Save
    let t = await one(ids.rLibrary);
    fake.hook("inject", { method: "POST", url: "contract/saved", status: 503, times: 1 });
    fireEvent.click(tickOf(t.src())); fireEvent.click(btn("act-save"));
    await retryAndExpect(await screen.findByTestId("used-failure"), "act-save");
    // the flags card (the read fails once)
    fake.hook("inject", { method: "GET", url: "contract/flags", status: 500, times: 1 });
    fireEvent.click(tickOf(t.src())); fireEvent.click(btn("act-flag"));
    await retryAndExpect(await screen.findByTestId("used-failure"), "act-flag");
    // references (library chat: ask, then the write fails once)
    cleanup(); clearRequestLog(); seed(); stub();
    t = await one(ids.rDoc);
    fake.hook("inject", { method: "POST", url: "pending-refs", status: 503, times: 1 });
    fireEvent.click(tickOf(t.src())); fireEvent.click(btn("act-refs"));
    await retryAndExpect(await screen.findByTestId("used-failure"), "act-refs");
    // the claims read
    cleanup(); seed(); stub();
    const set = fake.hook("plant-set", { n: 1, claims: 1, prefix: "FCS" }) as { sources: string[] };
    plantAnswer(ids.rLibrary, ctx(set.sources));
    fake.hook("inject", { method: "GET", url: "reader", status: 500, times: 1 });
    await boot(ids.rLibrary);
    await retryAndExpect(await screen.findByTestId("used-claims-failure"), "used-lists");
    // the states read
    cleanup(); seed(); stub();
    const s2 = fake.hook("plant-set", { n: 1, claims: 0, prefix: "FST" }) as { sources: string[] };
    plantAnswer(ids.rLibrary, ctx(s2.sources));
    fake.hook("inject", { method: "POST", url: "source-states", status: 500, times: 1 });
    await boot(ids.rLibrary);
    await retryAndExpect(await screen.findByTestId("used-states-failure"), "used-lists");
    // the idea card
    cleanup(); seed(); stub();
    const s3 = fake.hook("plant-set", { n: 1, claims: 0, prefix: "FID" }) as { sources: string[] };
    plantAnswer(ids.rIdea, ctx(s3.sources));
    fake.ideas.ideas.get(ids.idea).document = { path: fake.CPU, title: "ALPHA Upgrading the CPU" };
    fake.hook("inject", { method: "GET", url: "contract/ideas/", status: 503, times: 1 });
    await boot(ids.rIdea);
    await waitFor(() => expect(nS()).toBe(1)); await waitTitles();
    fireEvent.click(tickOf(rowsIn("used-sources")[0]));
    await retryAndExpect(await screen.findByTestId("used-idea-failure"), "act-refs");
  });
});

// ── the message table: every sentence a card can show, in the state that makes it true, and in the states beside it where it would be false ──
describe("every failure card says what is true: one state per (action, cause), and no other cause's words", () => {
  type Spec = { action: "refs" | "coverage" | "save" | "flag"; why: string; inject?: any; setup?: () => void; text?: string; person?: "out" | "unknown" | "other"; expect: RegExp };
  const R = (s: string) => new RegExp(s);
  const specs: Spec[] = [
    { action: "refs", why: "maybe", inject: { method: "POST", url: "pending-refs", status: 503 }, expect: R("may or may not have been added to the references") },
    { action: "refs", why: "gone", inject: { method: "POST", url: "pending-refs", status: 404, reply: { error: "no such source" } }, expect: R("no longer available, so they were not added to the references") },
    { action: "refs", why: "full", inject: { method: "POST", url: "pending-refs", status: 409, reply: { error: "full" } }, expect: R("to-place list is full") },
    { action: "refs", why: "no-document-bound", inject: { method: "POST", url: "pending-refs", status: 404, reply: { error: "no such document" } }, expect: R("This chat's document is no longer available, so the ticked items were not added to it") },
    { action: "coverage", why: "maybe", inject: { method: "POST", url: "contract/gaps", status: 503 }, expect: R("may or may not have been added to Coverage") },
    { action: "coverage", why: "failed", inject: { method: "POST", url: "contract/gaps", status: 401 }, expect: R("not added to Coverage: the server did not take them") },
    { action: "coverage", why: "refused", inject: { method: "POST", url: "contract/gaps", status: 422 }, expect: R("not accepted by Coverage") },
    { action: "coverage", why: "no-document-bound", inject: { method: "POST", url: "contract/gaps", status: 404, reply: { error: "no such document" } }, expect: R("did not go to its Coverage|not added to its Coverage") },
    { action: "coverage", why: "too-long", text: "z".repeat(2100), expect: R("longer than the 2,000 characters Coverage takes") },
    { action: "save", why: "maybe", inject: { method: "POST", url: "contract/saved", status: 503 }, expect: R("may or may not have been saved for reading") },
    { action: "save", why: "gone", inject: { method: "POST", url: "contract/saved", status: 404 }, expect: R("no longer available, so they were not saved") },
    { action: "save", why: "full", inject: { method: "POST", url: "contract/saved", status: 409 }, expect: R("Saved list is full") },
    { action: "flag", why: "failed", inject: { method: "POST", url: "contract/flags", status: 401 }, expect: R("not flagged: the server did not take them") },
    { action: "flag", why: "maybe", inject: { method: "POST", url: "contract/flags", after: true }, expect: R("may or may not have been flagged") },
    { action: "flag", why: "gone", inject: { method: "POST", url: "contract/flags", status: 404 }, expect: R("no longer available, so they were not flagged") },
    { action: "flag", why: "refused", inject: { method: "POST", url: "contract/flags", status: 422 }, expect: R("not accepted as flags") },
    { action: "flag", why: "flags-unread", inject: { method: "GET", url: "contract/flags", status: 500 }, expect: R("your own flags could not be read first") },
    { action: "flag", why: "flags-incomplete", inject: { method: "GET", url: "contract/flags", status: 200, reply: { flags: [], total: 501 } }, expect: R("more open flags of this kind than the page can read") },
    ...(["refs", "coverage", "save", "flag"] as const).flatMap((a) => [
      { action: a, why: "signed-out", person: "out" as const, expect: R("you are signed out") },
      { action: a, why: "unknown", person: "unknown" as const, expect: R("could not tell who is signed in") },
      { action: a, why: "changed", person: "other" as const, expect: R("the person signed in changed") },
    ]),
  ];
  const DISTINCT: Record<string, RegExp[]> = {
    refs: [R("may or may not"), R("the server did not take them just now"), R("no longer available, so they were not added to the references"), R("to-place list is full"), R("This chat's document is no longer available"), R("you are signed out"), R("could not tell who is signed in"), R("the person signed in changed")],
    coverage: [R("may or may not"), R("the server did not take them"), R("not accepted by Coverage"), R("not added to its Coverage"), R("longer than the 2,000"), R("you are signed out"), R("could not tell who is signed in"), R("the person signed in changed")],
    save: [R("may or may not"), R("the server did not take"), R("no longer available, so they were not saved"), R("Saved list is full"), R("you are signed out"), R("could not tell who is signed in"), R("the person signed in changed")],
    flag: [R("the server did not take them"), R("may or may not"), R("no longer available, so they were not flagged"), R("not accepted as flags"), R("could not be read first"), R("more open flags"), R("you are signed out"), R("could not tell who is signed in"), R("the person signed in changed")],
  };
  for (const sp of specs) {
    it(`${sp.action}: ${sp.why}`, async () => {
      // the state: a document chat (references and Coverage go to its own document), one source and one claim
      const t = await one(ids.rDoc, sp.text);
      const target = sp.action === "coverage" ? t.clm() : t.src();
      fireEvent.click(tickOf(target));
      if (sp.person === "out") fake.ideas.hook("fail-whoami", { status: 401 });
      if (sp.person === "unknown") fake.ideas.hook("fail-whoami", { status: 500 });
      if (sp.person === "other") who = "bob";
      if (sp.inject) fake.hook("inject", { times: 1_000_000, ...sp.inject });
      fireEvent.click(btn("act-" + sp.action));
      const card = await screen.findByTestId("used-failure");
      expect(card.textContent).toMatch(sp.expect);
      // the nearest states where the OTHER sentences are true must not leak into this one
      const mine = DISTINCT[sp.action].filter((d) => !d.test(card.textContent!));
      expect(mine.length).toBe(DISTINCT[sp.action].length - 1);
      const ROWLINE: Record<string, RegExp> = { failed: /could not be sent just now/, gone: /no longer available/, full: /list is full/, "no-document-bound": /document is not available/, refused: /not accepted/, "too-long": /longer than the 2,000 characters Coverage takes/, maybe: /not known whether it was saved/, "flags-unread": /your own flags could not be read first/, "flags-incomplete": /more open flags of this kind than the page can read/, "signed-out": /you are signed out/, unknown: /could not tell who is signed in/, changed: /the person signed in changed/ };
      expect(within(target).getByTestId("used-row-line").textContent).toMatch(ROWLINE[sp.why]);
      // and it says whether you can fix it and what happens next, in the app's words, never a server's
      expect(card.querySelector("[data-testid=fc-fixable]")?.textContent).toMatch(/^Can you fix it\? (No|Not from here)/);
      expect(card.querySelector("[data-testid=fc-next]")?.textContent).toMatch(/What happens next:/);
    });
  }
});

describe("the hint says only what is true", () => {
  it("each hint in its state, and not in the state beside it", async () => {
    // nothing ticked / ticked
    let t = await one(ids.rLibrary);
    expect(hint()).toBe("Tick sources or claims; the buttons act on the ticked ones only.");
    fireEvent.click(tickOf(t.src()));
    expect(hint()).not.toMatch(/Tick sources or claims/);
    expect(hint()).toBe("Add to Coverage needs a document: this chat has none, so it is off."); // library chat, none locked
    // the same chat with a locked document: Coverage works on claims only
    cleanup(); seed(); stub(); lock(fake.CPU);
    t = await one(ids.rLibrary);
    await waitFor(() => expect(document.body.textContent).toMatch(/ALPHA Upgrading the CPU/));
    fireEvent.click(tickOf(t.src()));
    await waitFor(() => expect(hint()).toBe("Add to Coverage works on ticked claims."));
    fireEvent.click(tickOf(t.clm()));
    expect(hint()).toBe("Ready: acting on 2 ticked.");
    fireEvent.click(tickOf(t.clm()));
    expect(hint()).not.toMatch(/Ready/);
  });
  it("'Looking up the idea's document' only while it is being read, 'could not be read' only after a failure, 'no longer available' only after a 404", async () => {
    const mk = async (inject: any) => {
      cleanup(); seed(); stub();
      const set = fake.hook("plant-set", { n: 1, claims: 0, prefix: "IDH" }) as { sources: string[] };
      plantAnswer(ids.rIdea, ctx(set.sources));
      fake.ideas.ideas.get(ids.idea).document = { path: fake.CPU, title: "ALPHA Upgrading the CPU" };
      if (inject) fake.hook("inject", { method: "GET", url: "contract/ideas/", ...inject });
      await boot(ids.rIdea);
      await waitFor(() => expect(nS()).toBe(1)); await waitTitles();
      fireEvent.click(tickOf(rowsIn("used-sources")[0]));
    };
    await mk({ hang: true });
    expect(hint()).toMatch(/Looking up the idea's document/);
    await mk({ status: 503 });
    await waitFor(() => expect(hint()).toMatch(/The idea's document could not be read, so Add to Coverage is off\. Retry reads it again\./));
    expect(hint()).not.toMatch(/Looking up|no longer available/);
    await mk({ status: 404, reply: { error: "no idea with this id" } });
    await waitFor(() => expect(hint()).toMatch(/This idea is no longer available/));
    expect(hint()).not.toMatch(/could not be read|Looking up/);
    await mk(null);
    await waitFor(() => expect(hint()).not.toMatch(/Looking up|could not be read|no longer available/));
  });
  it("the gone-document sentence only on a document chat whose document is gone", async () => {
    const t = await one(ids.rDoc);
    fireEvent.click(tickOf(t.src()));
    expect(hint()).not.toMatch(/no longer available/);
    cleanup(); seed(); stub();
    const set = fake.hook("plant-set", { n: 1, claims: 0, prefix: "GDH" }) as { sources: string[] };
    plantAnswer(ids.rDoc, ctx(set.sources));
    fake.hook("remove-document", { path: fake.CPU });
    await boot(ids.rDoc);
    await waitFor(() => expect(nS()).toBeGreaterThan(0)); await waitTitles();
    fireEvent.click(tickOf(rowsIn("used-sources")[0]));
    expect(hint()).toMatch(/This chat's document is no longer available/);
  });
});

describe("the notes say only what was done", () => {
  it("references: 'Added N to the references of', Coverage: 'Added N claim to the Coverage of', Save: 'Saved N for reading', Flag: 'Flagged N'; a repeat says 'already'", async () => {
    const t = await one(ids.rDoc);
    const s = t.src(), c = t.clm();
    const note = () => screen.getByTestId("used-note").querySelector("span")!.textContent!;
    fireEvent.click(tickOf(s)); fireEvent.click(btn("act-refs"));
    await waitFor(() => expect(note()).toMatch(/^Added 1 to the references of “ALPHA Upgrading the CPU”\. They wait in its References tab until you place them\.$/));
    fireEvent.click(tickOf(c)); fireEvent.click(btn("act-coverage"));
    await waitFor(() => expect(note()).toMatch(/^Added 1 claim to the Coverage of “ALPHA Upgrading the CPU”\.$/));
    expect(note()).not.toMatch(/references|Saved|Flagged/);
    fireEvent.click(tickOf(s)); fireEvent.click(btn("act-save"));
    await waitFor(() => expect(note()).toBe("Saved 1 for reading (Library, Saved)."));
    fireEvent.click(tickOf(s)); fireEvent.click(btn("act-save"));
    await waitFor(() => expect(note()).toBe("1 item was already saved for reading."));
    fireEvent.click(tickOf(s)); fireEvent.click(btn("act-flag"));
    await waitFor(() => expect(note()).toBe("Flagged 1. See Cleanup, Flagged by you."));
    fireEvent.click(tickOf(s)); fireEvent.click(btn("act-flag"));
    await waitFor(() => expect(note()).toBe("1 item was already flagged."));
    fireEvent.click(tickOf(c)); fireEvent.click(btn("act-coverage"));
    await waitFor(() => expect(note()).toBe("1 item was already on its list."));
  });
});

describe("the other sentences, each in its state and in the state beside it", () => {
  it("empty and reading texts", async () => {
    await boot(ids.rLibrary);
    expect(screen.getByTestId("used-no-sources").textContent).toBe("No source used yet. Sources the answers rely on appear here.");
    expect(screen.getByTestId("used-no-claims").textContent).toBe("No claim used yet.");
    cleanup(); seed(); stub();
    const set = fake.hook("plant-set", { n: 1, claims: 1, prefix: "EMP" }) as { sources: string[] };
    plantAnswer(ids.rLibrary, ctx(set.sources));
    fake.hook("inject", { method: "GET", url: "reader", hang: true });
    await boot(ids.rLibrary);
    await waitFor(() => expect(nS()).toBe(1));
    expect(screen.queryByTestId("used-no-sources")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("used-reading").textContent).toBe("Reading the claims of the cited sources..."));
    expect(screen.queryByTestId("used-no-claims")).toBeNull(); // not "no claim used yet" while they are being read
    cleanup(); seed(); stub();
    const s2 = fake.hook("plant-set", { n: 1, claims: 1, prefix: "EM2" }) as { sources: string[] };
    plantAnswer(ids.rLibrary, ctx(s2.sources));
    await boot(ids.rLibrary);
    await waitFor(() => expect(nC()).toBe(1));
    expect(screen.queryByTestId("used-reading")).toBeNull();
    expect(screen.queryByTestId("used-no-claims")).toBeNull();
  });
  it("'Private to you.' on a private chat only, and the Bound line on a document chat only", async () => {
    await boot(ids.rDoc);
    expect(screen.getByTestId("head-private").textContent).toBe("Private to you.");
    expect(screen.getByTestId("head-bound")).toBeTruthy();
    cleanup(); await boot(ids.rLibrary);
    expect(screen.queryByTestId("head-private")).toBeNull();
    expect(screen.queryByTestId("head-bound")).toBeNull();
  });
  it("the document question's own sentences: looking, could not be read, no match, showing N of M", async () => {
    const t = await one(ids.rLibrary);
    fireEvent.click(tickOf(t.src()));
    fake.hook("inject", { method: "GET", url: "contract/documents", hang: true });
    fireEvent.click(btn("act-refs"));
    const q = await screen.findByTestId("used-ask");
    await waitFor(() => expect(q.textContent).toMatch(/Looking for your documents\.\.\./));
    expect(q.textContent).not.toMatch(/could not be read|No document matches|Showing/);
    fireEvent.click(screen.getByTestId("used-ask-cancel"));
    fake.hook("inject-clear");
    fake.hook("inject", { method: "GET", url: "contract/documents", status: 500 });
    fireEvent.click(btn("act-refs"));
    await waitFor(() => expect(screen.getByTestId("used-ask").textContent).toMatch(/Your documents could not be read just now\. Nothing was added\./));
    expect(screen.getByTestId("used-ask").textContent).not.toMatch(/Looking for|No document matches/);
    fireEvent.click(screen.getByTestId("used-ask-cancel"));
    fake.hook("inject-clear");
    fireEvent.click(btn("act-refs"));
    const q3 = await screen.findByTestId("used-ask");
    await waitFor(() => expect(within(q3).getAllByTestId("used-doc").length).toBeGreaterThan(0));
    expect(q3.textContent).not.toMatch(/Showing|No document matches|could not be read|Looking for/);
    fireEvent.change(screen.getByTestId("used-ask-search"), { target: { value: "zzzzzz-nothing" } });
    await waitFor(() => expect(screen.getByTestId("used-ask").textContent).toMatch(/No document matches\. Nothing was added\./));
    expect(within(screen.getByTestId("used-ask")).queryAllByTestId("used-doc").length).toBe(0);
    fireEvent.change(screen.getByTestId("used-ask-search"), { target: { value: "" } });
    for (let i = 0; i < 9; i++) fake.refs.db().docs.set(`documents/k-a/Many/doc-${i}.md`, { ...fake.refs.db().docs.get(fake.CPU), title: `ALPHA many ${i}` });
    fireEvent.click(screen.getByTestId("used-ask-cancel"));
    fireEvent.click(btn("act-refs"));
    await waitFor(() => expect(screen.getByTestId("used-ask").textContent).toMatch(/Showing 8 of \d+\. Search to narrow\./));
  });
});
