// The proposed changes on the History tab (rwr-history-changes), against the shared fakes: documents (e2e/docs-fake.mjs), versions
// (e2e/versions-fake.mjs) and the changes LIST route (e2e/changes-fake.mjs, a copy of routes/documents_changes.ts GET /changes), the same three
// the e2e stub runs. One describe per acceptance point of the anchor (anchors/rwr-history-changes.json).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { App } from "../src/App";
import { ToastProvider } from "../src/shell/Toast";
import { HistoryTab } from "../src/screens/document-editor/HistoryTab";
import { useChanges, reviewHref, readOpenChanges } from "../src/screens/document-editor/changes-data";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { createFake, PEOPLE, uid } from "../e2e/docs-fake.mjs";
import { createVersionsFake } from "../e2e/versions-fake.mjs";
import { createChangesFake } from "../e2e/changes-fake.mjs";

const NOW = Date.now();
const docs = createFake({ now: () => NOW });
const vers = createVersionsFake({ docs, now: () => NOW });
const chg = createChangesFake({ docs, vers, now: () => NOW });
let who: "alice" | "bob" = "alice";
let reqs: { method: string; url: string; body: any; who: string }[] = [];
let failChanges = false;
let holdChanges: Promise<void> | null = null;
let queueChanges = false;                    // each changes read is answered with what the server holds NOW, but only when its gate is opened
const gates: (() => void)[] = [];
const CPU = "documents/k-a/Hardware/cpu.md";
const BRAVO = "documents/k-b/bravo.md";
const href = (p: string) => "/documents/d/" + uid(p);
const MARK = "PRIVATE-CHANGE-MARKER-8123";
const fm = (t: string) => `---\ntitle: "ALPHA Upgrading the CPU"\n---\n${t}`;

function stub() {
  reqs = [];
  setFetcher(async (u, init) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    reqs.push({ method, url: u, body, who });
    const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
    const path = u.split("?")[0];
    const me = PEOPLE[who];
    const w0 = who;
    if (path === "/workbench/workspace/whoami") return j({ subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (path === "/workbench/auth/me") return j({ mode: "forward-auth", kind: "user", subject_sub: me.sub });
    if (path === "/workbench/settings") return j({ settings: [] });
    if (path === "/workbench/documents/changes") {
      if (queueChanges) { const c0 = chg.handle(w0, method, u)!; await new Promise<void>((r) => gates.push(r)); return j(c0.body, c0.status); }
      if (holdChanges) await holdChanges;
      if (failChanges) return j({ error: "internal" }, 500);
      const c = chg.handle(w0, method, u);
      return j(c!.body, c!.status);
    }
    const v = vers.handle(w0, method, u, body ?? {});
    if (v) return j(v.body, v.status);
    const r = docs.handle(who, method, u, body ?? {});
    if (r) return j(r.body, r.status);
    if (path === "/workbench/contract/gaps") return j({ gaps: [], total: 0, counts: { open: 0, researching: 0, covered: 0, dismissed: 0 } });
    if (path === "/workbench/contract/documents/coverage") return j({ sessions: [] });
    if (path === "/workbench/contract/sessions") return j({ sessions: [] });
    if (path === "/workbench/intake/jobs") return j({ jobs: [] });
    if (path === "/workbench/contract/cleanup/sources") return j({ sources: [], total: 0 });
    if (path === "/workbench/contract/cleanup/reopen-candidates") return j({ candidates: [] });
    return j({ error: "not found" }, 404);
  });
}
function commit(p: string, text: string, person: "alice" | "bob" = "alice") {
  const g = docs.handle(person, "GET", `/workbench/documents/file?path=${encodeURIComponent(p)}`)!;
  const r = docs.handle(person, "PUT", `/workbench/documents/file?path=${encodeURIComponent(p)}&commit=1`, { content: fm(text), if_match: g.body.hash })!;
  expect(r.status).toBe(200);
}
const openDoc = async (p = CPU, tab = true) => {
  window.history.pushState({}, "", href(p));
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("doc-editor").querySelector(".cm-content")).toBeTruthy());
  await waitFor(() => expect(screen.getByTestId("doc-version").textContent).toMatch(/^v\d/));
  if (tab) fireEvent.click(screen.getByTestId("dtab-history"));
};
const rows = () => screen.getAllByTestId("chg-row");
const ver = (n: number) => screen.getByTestId("ver-" + n);

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); docs.reset(); vers.reset(); chg.reset(); who = "alice"; failChanges = false; holdChanges = null; queueChanges = false; gates.length = 0;
  window.localStorage.clear(); window.sessionStorage.clear();
  window.history.pushState({}, "", "/");
  stub();
});
afterEach(() => { vi.restoreAllMocks(); });

describe("1. the number and the list agree, and only open changes count", () => {
  it("three open changes: 'N proposed changes' with N=3 on the tab and in the tab, exactly those three listed; merged and discarded are neither", async () => {
    chg.plant("alice", { path: CPU, title: "ALPHA tighten the intro", kind: "chat" });
    chg.plant("alice", { path: CPU, title: "ALPHA add the benchmarks", kind: "research" });
    chg.plant("alice", { path: CPU, title: "ALPHA reword the summary", kind: "refine" });
    chg.plant("alice", { path: CPU, title: "ALPHA already merged", state: "merged" });
    chg.plant("alice", { path: CPU, title: "ALPHA already discarded", state: "discarded" });
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("chg-total").textContent).toBe("3 proposed changes"));
    await waitFor(() => expect(rows().length).toBe(3));
    await waitFor(() => expect(screen.getByTestId("dbadge-history").textContent).toBe("3"));
    const text = screen.getByTestId("chg-list").textContent!;
    expect(text).toContain("ALPHA tighten the intro");
    expect(text).toContain("ALPHA add the benchmarks");
    expect(text).toContain("ALPHA reword the summary");
    expect(text).not.toMatch(/already merged|already discarded/);
    // title, where it came from, the version it was written against
    const first = rows().map((r) => r.textContent!).find((t) => t.includes("tighten"))!;
    expect(first).toMatch(/Chat/);
    expect(first).toMatch(/based on v1/);
    await waitFor(() => expect(rows().map((r) => within(r).getByTestId("chg-origin").textContent).sort()).toEqual(["Chat", "Refine", "Research"]));
    // the request asks for open changes only and sends no person
    const asked = reqs.filter((r) => r.url.startsWith("/workbench/documents/changes"));
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((r) => r.method === "GET" && /state=open/.test(r.url) && !/sub|user|owner/i.test(r.url))).toBe(true);
  });
  it("one change reads '1 proposed change'", async () => {
    chg.plant("alice", { path: CPU, title: "ALPHA only one" });
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("chg-total").textContent).toBe("1 proposed change"));
  });
  it("an answer whose count and list disagree is not shown as a number: the list is unavailable", async () => {
    chg.plant("alice", { path: CPU, title: "ALPHA one" });
    const real = chg.handle;
    vi.spyOn(chg, "handle").mockImplementation((p: string, m: string, u: string) => {
      const r = real(p, m, u)!;
      return { status: r.status, body: { ...r.body, counts: { ...r.body.counts, open: 2 } } };
    });
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("chg-failed")).toBeTruthy());
    expect(screen.queryByTestId("chg-total")).toBeNull();
    expect(screen.queryByTestId("dbadge-history")).toBeNull();
  });
});

describe("2. 're-checked against vN'", () => {
  it("a change written against an older version shows the version it was last checked against; one on the current version shows no flag", async () => {
    chg.plant("alice", { path: CPU, title: "ALPHA old base" });          // written against v1
    commit(CPU, "ALPHA body v2.\nSecond line.");                          // the document moves on: v2
    chg.plant("alice", { path: CPU, title: "ALPHA fresh base" });        // written against v2
    await openDoc();
    await waitFor(() => expect(rows().length).toBe(2));
    const old = rows().find((r) => r.textContent!.includes("old base"))!;
    const fresh = rows().find((r) => r.textContent!.includes("fresh base"))!;
    await waitFor(() => expect(within(old).getByTestId("chg-recheck").textContent).toBe("re-checked against v2"));
    expect(old.textContent).toMatch(/based on v1/);
    expect(within(fresh).queryByTestId("chg-recheck")).toBeNull();
    expect(fresh.textContent).toMatch(/based on v2/);
    expect(fresh.textContent).not.toMatch(/re-checked/);
  });
  it("after a restore the flags are read again: the version it was last checked against moves with the document", async () => {
    chg.plant("alice", { path: CPU, title: "ALPHA old base" });          // v1
    commit(CPU, "ALPHA body v2.\nSecond line.");
    chg.plant("alice", { path: CPU, title: "ALPHA fresh base" });        // v2
    await openDoc();
    await waitFor(() => expect(rows().length).toBe(2));
    fireEvent.click(within(ver(1)).getByRole("button", { name: /^restore/i }));
    await waitFor(() => expect(screen.getByTestId("hist-preview")).toBeTruthy());
    fireEvent.click(await screen.findByTestId("hist-restore-ok"));
    // v3 is v1's text: the first change's base text is the document again (no flag); the second one is now behind v3
    await waitFor(() => {
      const fresh = rows().find((r) => r.textContent!.includes("fresh base"))!;
      expect(within(fresh).getByTestId("chg-recheck").textContent).toBe("re-checked against v3");
    });
    const old = rows().find((r) => r.textContent!.includes("old base"))!;
    expect(within(old).queryByTestId("chg-recheck")).toBeNull();
  });
});

describe("3. each row links to Review with titles and versions only", () => {
  it("the link goes to the document's own address plus review and the place of the change; no id, owner, path or origin ref is on the page, in an attribute, an address or the console", async () => {
    const id = chg.plant("alice", { path: CPU, title: "ALPHA first", ref: "ref-secret-77", kind: "chat" });
    const id2 = chg.plant("alice", { path: CPU, title: "ALPHA second", kind: "research" });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await openDoc();
    await waitFor(() => expect(rows().length).toBe(2));
    const links = screen.getAllByTestId("chg-link") as HTMLAnchorElement[];
    const byTitle = (t: string) => links.find((a) => a.textContent === t)!;
    expect(byTitle("ALPHA first").getAttribute("href")).toBe(`${href(CPU)}/review?change=1`);   // oldest = 1
    expect(byTitle("ALPHA second").getAttribute("href")).toBe(`${href(CPU)}/review?change=2`);
    expect(reviewHref(uid(CPU), 3)).toBe(`${href(CPU)}/review?change=3`);
    const html = document.body.innerHTML + document.title + window.location.href;
    for (const secret of [id, id2, "c0000000-", "ref-secret-77", PEOPLE.alice.sub, "k-a", "cpu.md"]) expect(html).not.toContain(secret);
    const logged = JSON.stringify([log, warn, error].map((s) => s.mock.calls));
    for (const secret of [id, id2, "ref-secret-77", PEOPLE.alice.sub]) expect(logged).not.toContain(secret);
  });
  it("a click opens that address without a page load", async () => {
    chg.plant("alice", { path: CPU, title: "ALPHA first" });
    await openDoc();
    await waitFor(() => expect(rows().length).toBe(1));
    fireEvent.click(screen.getByTestId("chg-link"));
    expect(window.location.pathname + window.location.search).toBe(`${href(CPU)}/review?change=1`);
  });
});

describe("4. empty, loading and failed states", () => {
  it("with no open changes the tab says so, the tab reads '0 changes' (canvas)", async () => {
    chg.plant("alice", { path: CPU, title: "ALPHA closed", state: "merged" });
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("chg-empty").textContent).toMatch(/No changes are proposed/));
    await waitFor(() => expect(screen.getByTestId("chg-total").textContent).toBe("0 proposed changes"));
    expect(screen.getByTestId("dbadge-history").textContent).toBe("0"); // rwr-doc-tools-panel: the canvas shows "0 changes", so zero is a number now (a failed or unread count still shows none, see the failed-state tests)
    expect(screen.queryByTestId("chg-list")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
  });
  it("while the list loads the versions and snapshots are already there", async () => {
    let release!: () => void;
    holdChanges = new Promise<void>((r) => { release = r; });
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("chg-loading").textContent).toMatch(/Reading the proposed changes/));
    expect(screen.queryByTestId("chg-total")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("hist-snap-add")).toBeTruthy());
    release();
    await waitFor(() => expect(screen.getByTestId("chg-empty")).toBeTruthy());
  });
  it("when the request fails the tab still shows versions and snapshots and says the list is unavailable; Try again reads it again", async () => {
    chg.plant("alice", { path: CPU, title: "ALPHA one" });
    failChanges = true;
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("chg-failed").textContent).toMatch(/unavailable/));
    await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("hist-snap-add")).toBeTruthy());
    expect(screen.queryByTestId("chg-empty")).toBeNull();    // a failure is never shown as "none"
    expect(screen.queryByTestId("chg-total")).toBeNull();
    expect(screen.queryByTestId("dbadge-history")).toBeNull();
    failChanges = false;
    fireEvent.click(within(screen.getByTestId("chg-failed")).getByRole("button", { name: /try again/i }));
    await waitFor(() => expect(screen.getByTestId("chg-total").textContent).toBe("1 proposed change"));
  });
});

describe("5. two identities", () => {
  it("bob, opening alice's document, sees no document and no hint; the same bytes as for a document that is not there; alice's own page shows the count", async () => {
    chg.plant("alice", { path: CPU, title: `ALPHA ${MARK}` });
    who = "bob";
    const a = chg.handle("bob", "GET", `/workbench/documents/changes?path=${encodeURIComponent(CPU)}&state=open&limit=200`);
    const b = chg.handle("bob", "GET", `/workbench/documents/changes?path=${encodeURIComponent("documents/k-b/none.md")}&state=open&limit=200`);
    expect(a).toEqual(b);
    window.history.pushState({}, "", href(CPU));
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("doc-gone")).toBeTruthy());
    expect(await readOpenChanges(CPU)).toEqual([]);   // read on its own, the 404 is "no changes": no number, no list, no error
    expect(document.body.innerHTML).not.toMatch(new RegExp(`${MARK}|ALPHA|proposed change`));
    expect(screen.queryByTestId("dbadge-history")).toBeNull();
  });
  it("bob's own document with no changes shows the empty state exactly like alice's with none; alice's page never shows bob's change", async () => {
    chg.plant("bob", { path: BRAVO, title: `BRAVO ${MARK}` });
    await openDoc(CPU);                                  // alice, her own document, none planted
    await waitFor(() => expect(screen.getByTestId("chg-empty")).toBeTruthy());
    expect(document.body.innerHTML).not.toMatch(new RegExp(`${MARK}|BRAVO`));
    expect(screen.getByTestId("dbadge-history").textContent).toBe("0"); // own document, none open: "0 changes" (rwr-doc-tools-panel); nothing of bob's
    // alice asking for bob's path gets the missing-document answer: nothing of bob's, no count
    const r = chg.handle("alice", "GET", `/workbench/documents/changes?path=${encodeURIComponent(BRAVO)}&state=all`);
    expect(r).toEqual({ status: 404, body: { error: "no such document" } });
    const mine = chg.handle("alice", "GET", "/workbench/documents/changes?state=all")!;
    expect(mine.body.counts).toEqual({ open: 0, merged: 0, discarded: 0 });
  });
  it("another person's path read inside the tab is the same as no changes: no number, no list, no error text", async () => {
    chg.plant("alice", { path: CPU, title: `ALPHA ${MARK}` });
    who = "bob";
    const props = { path: CPU, settle: async () => true, unsaved: () => false, adopt: async () => "replaced" as const, ifSamePerson: async <T,>(f: () => Promise<T> | T) => ({ ran: true as const, value: await f() }) };
    function Harness({ subject }: { subject: string }) {
      const changes = useChanges(CPU, subject);
      return <HistoryTab subject={subject} {...props} docRef={uid(CPU)} changes={changes} />;
    }
    render(<ToastProvider><Harness subject={PEOPLE.bob.sub} /></ToastProvider>);
    // alice's document is not bob's: the tab answers as for a missing one (its history cannot be read), and the changes say nothing at all
    await waitFor(() => expect(screen.getByTestId("hist-err")).toBeTruthy());
    expect(screen.queryByTestId("chg-total")).toBeNull();
    expect(screen.queryByTestId("chg-list")).toBeNull();
    expect(document.body.innerHTML).not.toMatch(new RegExp(`${MARK}|proposed change`));
  });
  it("another person on the same screen starts from nothing: the last person's list does not stay while the next one's is read", async () => {
    chg.plant("alice", { path: CPU, title: `ALPHA ${MARK}` });
    const props = { path: CPU, settle: async () => true, unsaved: () => false, adopt: async () => "replaced" as const, ifSamePerson: async <T,>(f: () => Promise<T> | T) => ({ ran: true as const, value: await f() }) };
    function Harness({ subject }: { subject: string }) {
      const changes = useChanges(CPU, subject);
      return <><span data-testid="h-count">{String(changes.count)}</span><HistoryTab subject={subject} {...props} docRef={uid(CPU)} changes={changes} /></>;
    }
    const ui = (s: string) => <ToastProvider><Harness subject={s} /></ToastProvider>;
    const r = render(ui(PEOPLE.alice.sub));
    await waitFor(() => expect(screen.getByTestId("chg-total").textContent).toBe("1 proposed change"));
    let release!: () => void;
    holdChanges = new Promise<void>((x) => { release = x; });
    who = "bob";
    await waitFor(() => expect(screen.getByTestId("h-count").textContent).toBe("1"));
    r.rerender(ui(PEOPLE.bob.sub));
    await waitFor(() => expect(screen.getByTestId("h-count").textContent).toBe("null"));   // the number on the tab goes at once, not when the next read answers
    expect(document.body.innerHTML).not.toContain(MARK);
    expect(screen.queryByTestId("chg-list")).toBeNull();
    release();
    await waitFor(() => expect(screen.getByTestId("hist-err")).toBeTruthy());   // bob has no such document
    expect(screen.queryByTestId("chg-total")).toBeNull();
    expect(document.body.innerHTML).not.toContain(MARK);
  });
});

describe("6 and 7. nothing is kept in the browser, nothing leaves the page", () => {
  it("storage, the title and every request hold no change title after viewing the list (planted marker)", async () => {
    chg.plant("alice", { path: CPU, title: `ALPHA ${MARK}` });
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("chg-list").textContent).toContain(MARK));
    const dump = (s: Storage) => JSON.stringify(Object.keys(s).map((k) => [k, s.getItem(k)]));
    expect(dump(window.localStorage)).not.toContain(MARK);
    expect(dump(window.sessionStorage)).not.toContain(MARK);
    // only the ui-state keys the app already keeps (here: none of ours)
    for (const k of Object.keys(window.localStorage)) expect(k).toMatch(/^workbench\./);
    expect(Object.keys(window.sessionStorage)).toEqual([]);
    const idb = (window as any).indexedDB, cs = (window as any).caches;
    if (idb?.databases) expect(await idb.databases()).toEqual([]);
    if (cs?.keys) expect(await cs.keys()).toEqual([]);
    expect(document.title).not.toContain(MARK);
    // the title travels nowhere: every request after the planting is a read, and no request names it
    expect(reqs.every((r) => !JSON.stringify(r).includes(MARK))).toBe(true);
    expect(reqs.filter((r) => r.url.startsWith("/workbench/documents/changes")).every((r) => r.method === "GET")).toBe(true);
    // no shared surface is asked: no search, no contract read carries it
    expect(reqs.filter((r) => /search|shared|rows/.test(r.url))).toEqual([]);
  });
});

describe("Case 12 (R-6): an older read never overwrites a newer one", () => {
  it("two reads in flight, the newer answers first: the older answer, arriving later, changes nothing", async () => {
    chg.plant("alice", { path: CPU, title: "ALPHA one" });
    queueChanges = true;
    function Harness() {
      const changes = useChanges(CPU, PEOPLE.alice.sub);
      return <><span data-testid="h-count">{String(changes.count)}</span><button type="button" data-testid="h-reload" onClick={() => void changes.reload()}>r</button></>;
    }
    render(<Harness />);
    await waitFor(() => expect(gates.length).toBe(1));        // the first read: it saw ONE change
    chg.plant("alice", { path: CPU, title: "ALPHA two" });
    fireEvent.click(screen.getByTestId("h-reload"));
    await waitFor(() => expect(gates.length).toBe(2));        // the second read: it saw TWO
    gates[1]();
    await waitFor(() => expect(screen.getByTestId("h-count").textContent).toBe("2"));
    gates[0]();
    await new Promise((r) => setTimeout(r, 300));
    await waitFor(() => expect(screen.getByTestId("h-count").textContent).toBe("2"));
  });
});
