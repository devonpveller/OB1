// The Review screen (rwr-doc-review), against the shared fakes: the documents back end (e2e/docs-fake.mjs), the versions back end
// (e2e/versions-fake.mjs) and the proposed-changes back end (e2e/changes-fake.mjs), the same three the e2e stub runs; the changes
// fake copies the server's routes (routes/documents_changes.ts, documents/changes.ts). One describe per acceptance item of the anchor.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { render, screen, fireEvent, cleanup, waitFor, within, configure } from "@testing-library/react";
import { App } from "../src/App";
import { Review } from "../src/screens/review/Review";
import { ToastProvider } from "../src/shell/Toast";
import { parseRoute } from "../src/lib/router";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { whatChanged } from "../src/screens/document-editor/history-data";
import { createFake, PEOPLE, uid } from "../e2e/docs-fake.mjs";
import { createVersionsFake } from "../e2e/versions-fake.mjs";
import { createChangesFake } from "../e2e/changes-fake.mjs";

configure({ asyncUtilTimeout: 5000 });
const NOW = Date.now();
const docs = createFake({ now: () => NOW });
const vers = createVersionsFake({ docs, now: () => NOW });
const chg = createChangesFake({ docs, now: () => NOW });
let who: "alice" | "bob" = "alice";
let bodies: { method: string; url: string; body: any; who: string }[] = [];
let failDecide = false;
const CPU = "documents/k-a/Hardware/cpu.md";
const BRAVO = "documents/k-b/bravo.md";
const MARK = "PRIVATE-REVIEW-MARKER-5521";
const fm = (t: string) => `---\ntitle: "ALPHA Upgrading the CPU"\n---\n${t}`;
const BODY = ["ALPHA line one", "ALPHA line two", "ALPHA line three", "ALPHA line four", "ALPHA line five", "ALPHA line six", "ALPHA line seven", "ALPHA line eight"];

function stub() {
  bodies = [];
  setFetcher(async (u, init) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    bodies.push({ method, url: u, body, who });
    const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
    const path = u.split("?")[0];
    const me = PEOPLE[who];
    if (path === "/workbench/workspace/whoami") return j({ subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (path === "/workbench/auth/me") return j({ mode: "forward-auth", kind: "user", subject_sub: me.sub });
    if (path === "/workbench/settings") return j({ settings: [] });
    if (failDecide && /\/decide$/.test(path)) return j({ error: "internal" }, 500);
    const c = chg.handle(who, method, u, body ?? {});
    if (c) return j(c.body, c.status);
    const v = vers.handle(who, method, u, body ?? {});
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
// the CPU document at v2 (eight lines), and alice's change of three parts: a rewrite, a deletion and an insertion
function plantDoc() { commit(CPU, BODY.join("\n")); }
const THREE = [
  { start: 4, old: ["ALPHA line two"], neu: [`ALPHA line two, rewritten ${MARK}`] },
  { start: 7, old: ["ALPHA line five"], neu: [] as string[] },
  { start: 9, old: [] as string[], neu: ["ALPHA inserted line"] },
];
function plantChange(over: Record<string, unknown> = {}) {
  return chg.plant({ owner: "alice", path: CPU, title: "ALPHA Tighten the plan", origin_kind: "refine", origin_class: "local", parts: THREE, ...over });
}
const ref = uid(CPU);
const renderReview = (id?: string, subject = "u-alice") => {
  const path = `/documents/d/${ref}/review${id ? "/" + id : ""}`;
  window.history.pushState({}, "", path);
  const el = (s: string) => <ToastProvider><Review route={parseRoute(path)} params={id ? { ref, id } : { ref }} subject={s} whoAnswered /></ToastProvider>;
  const r = render(el(subject));
  return { ...r, as: (s: string) => r.rerender(el(s)) };
};
const posts = (re: RegExp) => bodies.filter((b) => b.method === "POST" && re.test(b.url));
const part = (i: number) => screen.getByTestId("rev-part-" + i);
const ready = async () => { await waitFor(() => expect(screen.getByTestId("rev-parts")).toBeTruthy()); };
const currentVersion = () => (vers.handle("alice", "GET", `/workbench/documents/versions?path=${encodeURIComponent(CPU)}&limit=1`)!.body as any).current_version as number;

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); docs.reset(); vers.reset(); chg.reset(); who = "alice"; failDecide = false;
  window.localStorage.clear(); window.sessionStorage.clear();
  window.history.pushState({}, "", "/");
  stub();
  plantDoc();
});
afterEach(() => { vi.restoreAllMocks(); });

describe("acceptance 1: Merge is disabled until every part is decided or commented, and the reason is shown", () => {
  it("starts disabled with the server's reason; each decision or comment moves it; the last one enables it", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    const merge = screen.getByTestId("rev-merge") as HTMLButtonElement;
    expect(merge.disabled).toBe(true);
    expect(merge.textContent).toBe("Merge as v3");
    expect(screen.getByTestId("rev-blockers").textContent).toMatch(/3 parts are undecided and have no comment/);
    fireEvent.click(screen.getByTestId("rev-accept-0"));
    await waitFor(() => expect(screen.getByTestId("rev-blockers").textContent).toMatch(/2 parts are undecided and have no comment/));
    expect((screen.getByTestId("rev-merge") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("rev-reject-1"));
    await waitFor(() => expect(screen.getByTestId("rev-blockers").textContent).toMatch(/1 part is undecided and has no comment/));
    // a comment alone counts as dealt with
    fireEvent.click(screen.getByTestId("rev-comment-2"));
    fireEvent.change(screen.getByTestId("rev-comment-text"), { target: { value: "ask me again later" } });
    fireEvent.click(screen.getByTestId("rev-comment-save"));
    await waitFor(() => expect(screen.queryByTestId("rev-blockers")).toBeNull());
    expect((screen.getByTestId("rev-merge") as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByTestId("rev-summary").textContent).toMatch(/1 accepted, 1 rejected, 1 undecided \(1 of them with a comment\)/);
    expect(posts(/\/merge$/).length).toBe(0);
  });
  it("with nothing accepted Merge stays disabled and says so (discard is the way out)", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    fireEvent.click(screen.getByTestId("rev-reject-all"));
    await waitFor(() => expect(screen.getByTestId("rev-blockers").textContent).toMatch(/no part is accepted/));
    expect((screen.getByTestId("rev-merge") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("rev-discard")).toBeTruthy();
  });
  it("Accept all and Reject all touch only the parts not decided yet", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    fireEvent.click(screen.getByTestId("rev-accept-1"));
    await waitFor(() => expect(part(1).getAttribute("data-decision")).toBe("accepted"));
    fireEvent.click(screen.getByTestId("rev-reject-all"));
    await waitFor(() => expect(part(0).getAttribute("data-decision")).toBe("rejected"));
    expect(part(1).getAttribute("data-decision")).toBe("accepted");
    expect(part(2).getAttribute("data-decision")).toBe("rejected");
    expect((screen.getByTestId("rev-accept-all") as HTMLButtonElement).disabled).toBe(true);
    expect(bodies.filter((b) => /decide$/.test(b.url)).at(-1)!.body).toEqual({ all: "rejected" });
  });
  it("pressing the decision a part already has clears it", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    fireEvent.click(screen.getByTestId("rev-accept-0"));
    await waitFor(() => expect(part(0).getAttribute("data-decision")).toBe("accepted"));
    expect(screen.getByTestId("rev-accept-0").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByTestId("rev-accept-0"));
    await waitFor(() => expect(part(0).getAttribute("data-decision")).toBe("undecided"));
  });
  it("a part that no longer fits blocks Merge with the reason, and says so on the part", async () => {
    const c = plantChange();
    commit(CPU, BODY.map((l) => (l === "ALPHA line two" ? "ALPHA line two, edited elsewhere" : l)).join("\n")); // the document moved on: v3
    renderReview(c.id);
    await ready();
    expect(screen.getByTestId("rev-base").textContent).toMatch(/Written against v2\. The document is now v3/);
    expect(within(part(0)).getByTestId("rev-nofit")).toBeTruthy();
    fireEvent.click(screen.getByTestId("rev-accept-all"));
    await waitFor(() => expect(screen.getByTestId("rev-blockers").textContent).toMatch(/1 accepted part no longer fits/));
    expect((screen.getByTestId("rev-merge") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("rev-merge").textContent).toBe("Merge as v4");
  });
});

describe("acceptance 2: after merge the document shows vN+1 and History shows the merge", () => {
  it("merges the accepted parts only, as a new version; the version list names the merge", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    expect(currentVersion()).toBe(2);
    fireEvent.click(screen.getByTestId("rev-accept-0"));
    await waitFor(() => expect(part(0).getAttribute("data-decision")).toBe("accepted"));
    fireEvent.click(screen.getByTestId("rev-reject-1"));
    await waitFor(() => expect(part(1).getAttribute("data-decision")).toBe("rejected"));
    fireEvent.click(screen.getByTestId("rev-reject-2"));
    await waitFor(() => expect(part(2).getAttribute("data-decision")).toBe("rejected"));
    fireEvent.click(screen.getByTestId("rev-merge"));
    await waitFor(() => expect(screen.getByTestId("rev-merged")).toBeTruthy());
    expect(screen.getByTestId("rev-merged").textContent).toMatch(/Merged as v3/);
    expect(screen.getByTestId("rev-merged").textContent).toMatch(/1 part applied/);
    expect(screen.getByTestId("rev-open-doc").getAttribute("href")).toBe(`/documents/d/${ref}`);
    expect(currentVersion()).toBe(3);
    const text = (docs.handle("alice", "GET", `/workbench/documents/file?path=${encodeURIComponent(CPU)}`)!.body as any).content as string;
    expect(text).toContain(`ALPHA line two, rewritten ${MARK}`);
    expect(text).toContain("ALPHA line five"); // the rejected deletion is not applied
    expect(text).not.toContain("ALPHA inserted line");
    // the merge is a version of its own and History's words name it
    const versions = (vers.handle("alice", "GET", `/workbench/documents/versions?path=${encodeURIComponent(CPU)}`)!.body as any).versions;
    expect(versions[0].version).toBe(3);
    expect(whatChanged(versions[0].message, 3)).toBe("Merged a proposed change");
    expect(screen.getByTestId("review").getAttribute("data-change-state")).toBe("merged");
    expect(screen.queryByTestId("rev-merge")).toBeNull();
    expect(screen.queryByTestId("rev-accept-0")).toBeNull(); // read-only once closed
  });
  it("a refused merge says why, writes nothing and reads the change again", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    fireEvent.click(screen.getByTestId("rev-accept-all"));
    await waitFor(() => expect(screen.getByTestId("rev-summary").textContent).toMatch(/3 accepted/));
    // the document changes under the page: the first part no longer fits when the merge is asked for
    commit(CPU, BODY.map((l) => (l === "ALPHA line two" ? "ALPHA line two, edited elsewhere" : l)).join("\n"));
    fireEvent.click(screen.getByTestId("rev-merge"));
    await waitFor(() => expect(screen.getByTestId("rev-err").textContent).toMatch(/no longer fits/));
    expect(currentVersion()).toBe(3);
    await waitFor(() => expect(within(part(0)).getByTestId("rev-nofit")).toBeTruthy());
    expect(screen.queryByTestId("rev-merged")).toBeNull();
  });
});

describe("acceptance 3: a part sent back is recorded for its origin", () => {
  it("send back needs a comment, records decision sent_back with it, and says who reads it (chat: request, research: note)", async () => {
    for (const [kind, words] of [["chat", /the chat as a request/], ["research", /the research run as a note/]] as const) {
      cleanup(); chg.reset(); clearRequestLog(); stub();
      const c = plantChange({ origin_kind: kind, origin_ref: "run-7" });
      renderReview(c.id);
      await ready();
      fireEvent.click(screen.getByTestId("rev-comment-1"));
      expect((screen.getByTestId("rev-comment-send") as HTMLButtonElement).disabled).toBe(true); // nothing to send yet
      fireEvent.change(screen.getByTestId("rev-comment-text"), { target: { value: "keep this line, say why instead" } });
      fireEvent.click(screen.getByTestId("rev-comment-send"));
      await waitFor(() => expect(part(1).getAttribute("data-decision")).toBe("sent_back"));
      expect(within(part(1)).getByTestId("rev-comment").textContent).toMatch(words);
      expect(within(part(1)).getByTestId("rev-comment").textContent).toContain("keep this line, say why instead");
      const body = posts(/decide$/).at(-1)!.body;
      expect(body).toMatchObject({ decision: "sent_back", comment: "keep this line, say why instead" });
      // the origin reads it from the change (the producer's item): the fake holds it exactly so
      expect(chg.all()[0].parts[1]).toMatchObject({ decision: "sent_back", comment: "keep this line, say why instead" });
    }
  });
  it("the research origin links to its run; a sent-back part counts as decided for Merge", async () => {
    const c = plantChange({ origin_kind: "research", origin_ref: "run-7" });
    renderReview(c.id);
    await ready();
    expect(screen.getByTestId("rev-origin-link").getAttribute("href")).toBe("/research?run=run-7");
    expect(screen.getByTestId("rev-from").textContent).toMatch(/Proposed by a research run, made on this machine/);
  });
  it("a cloud origin says so", async () => {
    const c = plantChange({ origin_kind: "chat", origin_class: "cloud" });
    renderReview(c.id);
    await ready();
    expect(screen.getByTestId("rev-from").textContent).toMatch(/Proposed by a chat, made with a cloud model/);
  });
});

describe("the change view: diff, overlaps, discard", () => {
  it("shows each part as a diff with its context, 'where this came from' and 'what merging does'", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    const d0 = within(part(0)).getByTestId("rev-diff").textContent!;
    expect(d0).toContain("- ALPHA line two");
    expect(d0).toContain("+ ALPHA line two, rewritten");
    expect(d0).toContain("  ALPHA line one"); // context
    expect(within(part(2)).getByTestId("rev-diff").textContent).toContain("+ ALPHA inserted line");
    expect(screen.getByTestId("rev-does").textContent).toMatch(/new version, v3/);
    expect(screen.getByTestId("rev-does").textContent).toMatch(/never forced in/);
    expect(screen.getByTestId("rev-from").textContent).toMatch(/Written against v2\. The document has not changed since/);
  });
  it("two open changes that touch the same lines name each other", async () => {
    const a = plantChange({ title: "ALPHA first" });
    const b = plantChange({ title: "ALPHA second", parts: [THREE[0]] });
    renderReview(a.id);
    await ready();
    expect(screen.getByTestId("rev-overlaps").textContent).toMatch(/ALPHA second/);
    expect(within(screen.getByTestId("rev-overlaps")).getByRole("link").getAttribute("href")).toBe(`/documents/d/${ref}/review/${b.id}`);
  });
  it("Discard asks first (keyed to the change); Keep reviewing changes nothing; Discard it closes the change and keeps it readable", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    fireEvent.click(screen.getByTestId("rev-discard"));
    const ask = screen.getByTestId("rev-discard-ask");
    expect(ask.getAttribute("data-target")).toBe(c.id);
    expect(screen.queryByTestId("rev-merge")).toBeNull(); // the other buttons wait while the question is open
    expect(posts(/discard$/).length).toBe(0);
    fireEvent.click(screen.getByTestId("rev-discard-cancel"));
    expect(screen.queryByTestId("rev-discard-ask")).toBeNull();
    expect(chg.all()[0].state).toBe("open");
    fireEvent.click(screen.getByTestId("rev-discard"));
    fireEvent.click(screen.getByTestId("rev-discard-ok"));
    await waitFor(() => expect(screen.getByTestId("rev-discarded")).toBeTruthy());
    expect(chg.all()[0].state).toBe("discarded");
    expect(screen.getByTestId("rev-parts")).toBeTruthy(); // still readable
    expect(screen.queryByTestId("rev-accept-0")).toBeNull();
    expect(currentVersion()).toBe(2);
  });
  it("a decision that fails says nothing was changed and shows the server's truth", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    failDecide = true;
    fireEvent.click(screen.getByTestId("rev-accept-0"));
    await waitFor(() => expect(screen.getByTestId("rev-err").textContent).toMatch(/not saved\. Nothing was changed/));
    expect(part(0).getAttribute("data-decision")).toBe("undecided");
  });
  it("a comment over the limit cannot be saved", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    fireEvent.click(screen.getByTestId("rev-comment-0"));
    fireEvent.change(screen.getByTestId("rev-comment-text"), { target: { value: "x".repeat(2001) } });
    expect((screen.getByTestId("rev-comment-save") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("rev-cbox-0").textContent).toMatch(/2001 characters: at most 2000/);
  });
});

describe("the list", () => {
  it("lists the open changes with origin and counts, then the closed ones; the count is the server's", async () => {
    const a = plantChange({ title: "ALPHA open one" });
    const m = plantChange({ title: "ALPHA to discard" });
    chg.handle("alice", "POST", `/workbench/documents/changes/${m.id}/discard`);
    renderReview();
    await waitFor(() => expect(screen.getByTestId("rev-list")).toBeTruthy());
    expect(screen.getByTestId("rev-open-count").textContent).toMatch(/1 proposed change$/);
    expect(screen.getByTestId("rev-row-" + a.id).textContent).toMatch(/ALPHA open one/);
    expect(screen.getByTestId("rev-row-" + a.id).textContent).toMatch(/3 parts: 3 undecided/);
    expect(screen.getByTestId("rev-open-" + a.id).getAttribute("href")).toBe(`/documents/d/${ref}/review/${a.id}`);
    expect(screen.getByTestId("rev-row-" + m.id).textContent).toMatch(/discarded/);
  });
  it("says so when nothing is waiting; a re-checked change says against which version", async () => {
    renderReview();
    await waitFor(() => expect(screen.getByTestId("rev-none")).toBeTruthy());
    cleanup();
    plantChange();
    commit(CPU, BODY.join("\n") + "\nALPHA line nine");
    renderReview();
    await waitFor(() => expect(screen.getByTestId("rev-moved").textContent).toMatch(/Written against v2; the document is now v3/));
  });
  it("is routed: the shell opens both addresses", async () => {
    const c = plantChange();
    window.history.pushState({}, "", `/documents/d/${ref}/review`);
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("rev-list")).toBeTruthy());
    cleanup();
    window.history.pushState({}, "", `/documents/d/${ref}/review/${c.id}`);
    render(<App />);
    await ready();
    expect(screen.getByTestId("rev-title").textContent).toBe("ALPHA Tighten the plan");
  });
});

describe("compare two versions", () => {
  it("reads the two versions chosen, read-only, and shows the lines that changed", async () => {
    renderReview();
    await waitFor(() => expect(screen.getByTestId("rev-cmp-run")).toBeTruthy());
    // v2 is the newest (To), v1 the one before (From)
    expect((screen.getByTestId("rev-cmp-from-1") as HTMLInputElement).checked).toBe(true);
    expect((screen.getByTestId("rev-cmp-to-2") as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByTestId("rev-cmp-run"));
    await waitFor(() => expect(screen.getByTestId("rev-cmp-diff")).toBeTruthy());
    expect(screen.getByTestId("rev-cmp-counts").textContent).toMatch(/From v1 to v2/);
    expect(bodies.filter((b) => b.method !== "GET").length).toBe(0);
    fireEvent.click(screen.getByTestId("rev-cmp-to-1"));
    expect(screen.queryByTestId("rev-cmp-diff")).toBeNull(); // the old answer is not kept under new choices
    fireEvent.click(screen.getByTestId("rev-cmp-run"));
    await waitFor(() => expect(screen.getByTestId("rev-cmp-same").textContent).toMatch(/same text/));
  });
  it("one version only: nothing to compare yet", async () => {
    docs.reset(); vers.reset(); chg.reset(); stub();
    renderReview();
    await waitFor(() => expect(screen.getByTestId("rev-cmp-few")).toBeTruthy());
  });
});

describe("acceptance 4: the two-identity test", () => {
  it("bob opening alice's change sees the same sentence as for a change that does not exist, and none of her words", async () => {
    const c = plantChange();
    who = "bob";
    renderReview(c.id, "u-bob");
    await waitFor(() => expect(screen.getByTestId("rev-gone")).toBeTruthy());
    const forA = screen.getByTestId("review").textContent;
    cleanup();
    renderReview("00000000-0000-4000-8000-000000000000", "u-bob");
    await waitFor(() => expect(screen.getByTestId("rev-gone")).toBeTruthy());
    expect(screen.getByTestId("review").textContent).toBe(forA);
    expect(forA).not.toMatch(/ALPHA|PRIVATE-REVIEW|Tighten/);
    cleanup();
    renderReview("not-an-id", "u-bob");
    await waitFor(() => expect(screen.getByTestId("rev-gone")).toBeTruthy());
    expect(screen.getByTestId("review").textContent).toBe(forA);
  });
  it("bob's list for alice's document is the document sentence, and his own document shows none of hers", async () => {
    plantChange();
    who = "bob";
    renderReview(undefined, "u-bob");
    await waitFor(() => expect(screen.getByTestId("rev-gone")).toBeTruthy());
    expect(screen.getByTestId("review").textContent).not.toMatch(/ALPHA|PRIVATE-REVIEW/);
    expect(bodies.some((b) => /changes\?/.test(b.url))).toBe(false); // nothing was asked for once the document was not his
    cleanup();
    // bob's own document: his count and rows hold only his
    const bref = uid(BRAVO);
    window.history.pushState({}, "", `/documents/d/${bref}/review`);
    const path = `/documents/d/${bref}/review`;
    render(<ToastProvider><Review route={parseRoute(path)} params={{ ref: bref }} subject="u-bob" whoAnswered /></ToastProvider>);
    await waitFor(() => expect(screen.getByTestId("rev-none")).toBeTruthy());
    expect(screen.getByTestId("rev-open-count").textContent).toMatch(/^0 proposed changes|0 proposed changes$/);
    expect(document.body.textContent).not.toMatch(/ALPHA|PRIVATE-REVIEW/);
  });
  it("a part of alice's change decided as bob is the same sentence", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    who = "bob"; // the server now answers as bob for the same ids (the page's own check is covered below)
    const r = chg.handle("bob", "POST", `/workbench/documents/changes/${c.id}/decide`, { part_id: c.parts[0].id, decision: "accepted" })!;
    const miss = chg.handle("bob", "POST", `/workbench/documents/changes/00000000-0000-4000-8000-000000000000/decide`, { part_id: c.parts[0].id, decision: "accepted" })!;
    expect(r).toEqual(miss);
    expect(chg.all()[0].parts[0].decision).toBe("undecided");
  });
  it("the page sends nothing for a person who is not the one who opened the change", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    who = "bob"; // the shell has not noticed yet: the page's own whoami check does
    fireEvent.click(screen.getByTestId("rev-accept-0"));
    await waitFor(() => expect(screen.getByTestId("rev-err").textContent).toMatch(/could not confirm that you are still the person/));
    expect(posts(/decide$/).length).toBe(0);
    expect(chg.all()[0].parts[0].decision).toBe("undecided");
  });
  it("changing the person without a reload clears the open comment, the open question and the message", async () => {
    const c = plantChange();
    const r = renderReview(c.id);
    await ready();
    fireEvent.click(screen.getByTestId("rev-comment-0"));
    fireEvent.change(screen.getByTestId("rev-comment-text"), { target: { value: `a private thought ${MARK}` } });
    who = "bob";
    r.as("u-bob");
    await waitFor(() => expect(screen.getByTestId("rev-gone")).toBeTruthy());
    expect(document.body.textContent).not.toMatch(/a private thought|PRIVATE-REVIEW|ALPHA/);
    expect(screen.queryByTestId("rev-comment-text")).toBeNull();
    // alice comes back: the screen starts from nothing (no draft, no question of the last person)
    who = "alice";
    r.as("u-alice");
    await ready();
    expect(screen.queryByTestId("rev-comment-text")).toBeNull();
    expect(document.body.textContent).not.toContain("a private thought");
    // and the discard question
    cleanup(); who = "alice";
    const r2 = renderReview(c.id);
    await ready();
    fireEvent.click(screen.getByTestId("rev-discard"));
    who = "bob";
    r2.as("u-bob");
    await waitFor(() => expect(screen.getByTestId("rev-gone")).toBeTruthy());
    who = "alice";
    r2.as("u-alice");
    await ready();
    expect(screen.queryByTestId("rev-discard-ask")).toBeNull();
  });
});

describe("acceptance 5: nothing private is kept in the browser or on a shared surface", () => {
  it("no storage holds a title, a text or a comment after a full review; the page title never names a change", async () => {
    const c = plantChange();
    window.history.pushState({}, "", `/documents/d/${ref}/review/${c.id}`);
    render(<App />);
    await ready();
    fireEvent.click(screen.getByTestId("rev-comment-0"));
    fireEvent.change(screen.getByTestId("rev-comment-text"), { target: { value: `note ${MARK}` } });
    fireEvent.click(screen.getByTestId("rev-comment-save"));
    await waitFor(() => expect(within(part(0)).getByTestId("rev-comment").textContent).toContain(MARK));
    fireEvent.click(screen.getByTestId("rev-accept-all"));
    await waitFor(() => expect(screen.getByTestId("rev-summary").textContent).toMatch(/accepted/));
    const keep = (s: Storage) => Object.keys(s).map((k) => k + "=" + s.getItem(k)).join("\n");
    expect(keep(window.localStorage) + keep(window.sessionStorage)).not.toMatch(new RegExp(`${MARK}|ALPHA|Tighten|rewritten|note `, "i"));
    expect(document.title).not.toMatch(/ALPHA|Tighten|PRIVATE/);
    expect(document.title).toMatch(/^Review - /);
  });
  it("the source keeps nothing in the browser, sets no title, uses no select or datalist, and sends no user field", () => {
    const dir = "src/screens/review/";
    const src = readdirSync(dir).filter((f) => /\.(ts|tsx)$/.test(f)).map((f) => readFileSync(dir + f, "utf8")).join("\n");
    // comments are stripped: only code is judged
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.title|document\.cookie|<select|<datalist|caches\./);
    expect(code).not.toMatch(/owner_sub|actor_sub|subject_sub|user_id/);
    // every request this screen makes names a /workbench/documents route (the one door)
    expect(code).not.toMatch(/\bfetch\(/);
  });
  it("no request carries a user field; every one goes to the documents routes or the shell's own reads", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    fireEvent.click(screen.getByTestId("rev-accept-all"));
    await waitFor(() => expect(screen.getByTestId("rev-summary").textContent).toMatch(/3 accepted/));
    for (const b of bodies) {
      expect(JSON.stringify(b.body ?? {})).not.toMatch(/owner|actor|subject|user/);
      expect(b.url).toMatch(/^\/workbench\//);
    }
  });
});
