// The Review screen (rwr-doc-review), against the shared fakes: the documents back end (e2e/docs-fake.mjs), the versions back end
// (e2e/versions-fake.mjs) and the proposed-changes back end (e2e/changes-fake.mjs), the same three the e2e stub runs; the changes
// fake copies the server's routes (routes/documents_changes.ts, documents/changes.ts). One describe per acceptance item of the anchor.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { App } from "../src/App";
import { Review, linesOf } from "../src/screens/review/Review";
import { ToastProvider } from "../src/shell/Toast";
import { parseRoute } from "../src/lib/router";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { whatChanged } from "../src/screens/document-editor/history-data";
import { createFake, PEOPLE, uid } from "../e2e/docs-fake.mjs";
import { createVersionsFake } from "../e2e/versions-fake.mjs";
import { createChangesFake } from "../e2e/changes-fake.mjs";

// the text one displayed block holds, without the spoken labels and signs (data-aux)
const textOfSeg = (el: Element) => { const c = el.cloneNode(true) as Element; c.querySelectorAll("[data-aux]").forEach((x) => x.remove()); return c.textContent ?? ""; };
// the old and the new text of one displayed part, rebuilt from its blocks alone: what is unchanged + what is struck / inserted
const rebuildDom = (root: Element) => {
  let old = "", neu = "";
  for (const el of root.querySelectorAll("[data-seg]")) {
    const t = textOfSeg(el), k = el.getAttribute("data-seg");
    if (k !== "ins") old += t;
    if (k !== "del") neu += t;
  }
  return { old, neu };
};
const NOW = Date.now();
const docs = createFake({ now: () => NOW });
const vers = createVersionsFake({ docs, now: () => NOW });
const chg = createChangesFake({ docs, now: () => NOW });
let who: "alice" | "bob" = "alice";
let bodies: { method: string; url: string; body: any; who: string }[] = [];
let failDecide = false;
let resolveUnlisted = false;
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
    if (resolveUnlisted && path === "/workbench/documents/resolve") return j({ id: ref, path: CPU, listed: false, trashed: false, archived: false });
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
  cleanup(); clearRequestLog(); resetState(); docs.reset(); vers.reset(); chg.reset(); who = "alice"; failDecide = false; resolveUnlisted = false;
  window.localStorage.clear(); window.sessionStorage.clear();
  window.history.pushState({}, "", "/");
  stub();
  plantDoc();
});
afterEach(() => { vi.restoreAllMocks(); });

describe("acceptance 1: Merge is disabled until every part is decided, and the reason is shown", () => {
  it("starts disabled with the server's reason; each decision or comment moves it; the last one enables it", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    const merge = screen.getByTestId("rev-merge") as HTMLButtonElement;
    expect(merge.disabled).toBe(true);
    expect(merge.textContent).toBe("Merge 0 accepted as v3");
    await waitFor(() => expect(screen.getByTestId("rev-blockers").textContent).toMatch(/3 parts are undecided and have no comment/));
    fireEvent.click(screen.getByTestId("rev-accept-0"));
    await waitFor(() => expect(screen.getByTestId("rev-blockers").textContent).toMatch(/2 parts are undecided and have no comment/));
    await waitFor(() => expect((screen.getByTestId("rev-merge") as HTMLButtonElement).disabled).toBe(true));
    fireEvent.click(screen.getByTestId("rev-reject-1"));
    await waitFor(() => expect(screen.getByTestId("rev-blockers").textContent).toMatch(/1 part is undecided and has no comment/));
    // sending the last part back (with its comment) decides it
    fireEvent.click(screen.getByTestId("rev-sendback-2"));
    fireEvent.change(screen.getByTestId("rev-comment-text"), { target: { value: "ask me again later" } });
    fireEvent.click(screen.getByTestId("rev-comment-send"));
    await waitFor(() => expect(screen.queryByTestId("rev-blockers")).toBeNull());
    await waitFor(() => expect((screen.getByTestId("rev-merge") as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByTestId("rev-summary").textContent).toMatch(/1 accepted, 1 rejected, 1 sent back/);
    expect(posts(/\/merge$/).length).toBe(0);
  });
  it("with nothing accepted Merge stays disabled and says so (discard is the way out)", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    fireEvent.click(screen.getByTestId("rev-reject-all"));
    await waitFor(() => expect(screen.getByTestId("rev-blockers").textContent).toMatch(/no part is accepted/));
    await waitFor(() => expect((screen.getByTestId("rev-merge") as HTMLButtonElement).disabled).toBe(true));
    await waitFor(() => expect(screen.getByTestId("rev-discard")).toBeTruthy());
    // rw-app-gate-under-load: the screen shows the decision before the guarded request is even sent; the test ends when that request has reached the fake, or it lands in the next test's `bodies`
    await waitFor(() => expect(bodies.filter((b) => /decide$/.test(b.url)).map((b) => b.body)).toEqual([{ all: "rejected" }]));
  });
  it("Accept all and Reject all touch only the parts not decided yet", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    fireEvent.click(screen.getByTestId("rev-accept-1"));
    await waitFor(() => expect(part(1).getAttribute("data-decision")).toBe("accepted"));
    await waitFor(() => expect(bodies.filter((b) => /decide$/.test(b.url)).length).toBe(1)); // rw-app-gate-under-load: the first decision has been SENT before the second is pressed (on a slow host Reject all otherwise reached the server first)
    fireEvent.click(screen.getByTestId("rev-reject-all"));
    await waitFor(() => expect(part(0).getAttribute("data-decision")).toBe("rejected"));
    expect(part(1).getAttribute("data-decision")).toBe("accepted");
    expect(part(2).getAttribute("data-decision")).toBe("rejected");
    await waitFor(() => expect((screen.getByTestId("rev-accept-all") as HTMLButtonElement).disabled).toBe(true));
    await waitFor(() => expect(bodies.filter((b) => /decide$/.test(b.url)).at(-1)?.body).toEqual({ all: "rejected" })); // rw-app-gate-under-load: the request is read when it has been sent
  });
  it("pressing the decision a part already has clears it", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    fireEvent.click(screen.getByTestId("rev-accept-0"));
    await waitFor(() => expect(part(0).getAttribute("data-decision")).toBe("accepted"));
    await waitFor(() => expect(screen.getByTestId("rev-accept-0").getAttribute("aria-pressed")).toBe("true"));
    fireEvent.click(screen.getByTestId("rev-accept-0"));
    await waitFor(() => expect(part(0).getAttribute("data-decision")).toBe("undecided"));
  });
  it("a part that no longer fits blocks Merge with the reason, and says so on the part", async () => {
    const c = plantChange();
    commit(CPU, BODY.map((l) => (l === "ALPHA line two" ? "ALPHA line two, edited elsewhere" : l)).join("\n")); // the document moved on: v3
    renderReview(c.id);
    await ready();
    await waitFor(() => expect(screen.getByTestId("rev-base").textContent).toMatch(/Written against v2\. The document is now v3/));
    await waitFor(() => expect(within(part(0)).getByTestId("rev-nofit")).toBeTruthy());
    fireEvent.click(screen.getByTestId("rev-accept-all"));
    await waitFor(() => expect(screen.getByTestId("rev-blockers").textContent).toMatch(/1 accepted part no longer fits/));
    await waitFor(() => expect((screen.getByTestId("rev-merge") as HTMLButtonElement).disabled).toBe(true));
    expect(screen.getByTestId("rev-merge").textContent).toBe("Merge 3 accepted as v4");
  });
});

describe("acceptance 2: after merge the document shows vN+1 and History shows the merge", () => {
  it("merges the accepted parts only, as a new version; the version list names the merge", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    await waitFor(() => expect(currentVersion()).toBe(2));
    fireEvent.click(screen.getByTestId("rev-accept-0"));
    await waitFor(() => expect(part(0).getAttribute("data-decision")).toBe("accepted"));
    fireEvent.click(screen.getByTestId("rev-reject-1"));
    await waitFor(() => expect(part(1).getAttribute("data-decision")).toBe("rejected"));
    fireEvent.click(screen.getByTestId("rev-reject-2"));
    await waitFor(() => expect(part(2).getAttribute("data-decision")).toBe("rejected"));
    fireEvent.click(screen.getByTestId("rev-merge"));
    await waitFor(() => expect(screen.getByTestId("rev-merged")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("rev-merged").textContent).toMatch(/Merged as v3/));
    await waitFor(() => expect(screen.getByTestId("rev-merged").textContent).toMatch(/1 part applied/));
    await waitFor(() => expect(screen.getByTestId("rev-open-doc").getAttribute("href")).toBe(`/documents/d/${ref}`));
    await waitFor(() => expect(currentVersion()).toBe(3));
    const text = (docs.handle("alice", "GET", `/workbench/documents/file?path=${encodeURIComponent(CPU)}`)!.body as any).content as string;
    expect(text).toContain(`ALPHA line two, rewritten ${MARK}`);
    expect(text).toContain("ALPHA line five"); // the rejected deletion is not applied
    expect(text).not.toContain("ALPHA inserted line");
    // the merge is a version of its own and History's words name it
    const versions = (vers.handle("alice", "GET", `/workbench/documents/versions?path=${encodeURIComponent(CPU)}`)!.body as any).versions;
    expect(versions[0].version).toBe(3);
    expect(whatChanged(versions[0].message, 3)).toBe("Merged a proposed change");
    await waitFor(() => expect(screen.getByTestId("review").getAttribute("data-change-state")).toBe("merged"));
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
    await waitFor(() => expect(currentVersion()).toBe(3));
    await waitFor(() => expect(within(part(0)).getByTestId("rev-nofit")).toBeTruthy());
    expect(screen.queryByTestId("rev-merged")).toBeNull();
  });
});

describe("acceptance 3: a part sent back is recorded for its origin", () => {
  it("send back needs a comment, records decision sent_back with it, and says who reads it (chat: request, research: note)", async () => {
    for (const [kind, words] of [["chat", /sent back to Chat/], ["research", /sent back to the research run/]] as const) {
      cleanup(); chg.reset(); clearRequestLog(); stub();
      const c = plantChange({ origin_kind: kind, origin_ref: "run-7" });
      renderReview(c.id);
      await ready();
      fireEvent.click(screen.getByTestId("rev-sendback-1"));
      await waitFor(() => expect((screen.getByTestId("rev-comment-send") as HTMLButtonElement).disabled).toBe(true)); // nothing to send yet
      fireEvent.change(screen.getByTestId("rev-comment-text"), { target: { value: "keep this line, say why instead" } });
      fireEvent.click(screen.getByTestId("rev-comment-send"));
      await waitFor(() => expect(part(1).getAttribute("data-decision")).toBe("sent_back"));
      await waitFor(() => expect(within(part(1)).getByTestId("rev-comment").textContent).toMatch(words));
      await waitFor(() => expect(within(part(1)).getByTestId("rev-comment").textContent).toContain("keep this line, say why instead"));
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
    await waitFor(() => expect(screen.getByTestId("rev-origin-link").getAttribute("href")).toBe("/research?run=run-7"));
    await waitFor(() => expect(screen.getByTestId("rev-from").textContent).toMatch(/Proposed by a research run, made on this machine/));
  });
  it("a cloud origin says so", async () => {
    const c = plantChange({ origin_kind: "chat", origin_class: "cloud" });
    renderReview(c.id);
    await ready();
    await waitFor(() => expect(screen.getByTestId("rev-from").textContent).toMatch(/Proposed by a chat, made with a cloud model/));
  });
});

describe("the change view: diff, overlaps, discard", () => {
  it("shows each part as a diff with its context, 'where this came from' and 'what merging does'", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    // (rwr-review-inline-diff: the +/- line diff became prose; the same facts are asserted against the new markup: the old line struck,
    // the new line inserted, the sentence before as context)
    const d0 = within(part(0)).getByTestId("rev-diff");
    expect(within(d0).getByTestId("rev-del").textContent).toContain("ALPHA line two");
    expect(within(d0).getByTestId("rev-ins").textContent).toContain("ALPHA line two, rewritten");
    expect(within(d0).getByTestId("rev-before").textContent).toContain("ALPHA line one"); // context
    await waitFor(() => expect(within(part(2)).getByTestId("rev-ins").textContent).toContain("ALPHA inserted line"));
    await waitFor(() => expect(screen.getByTestId("rev-does").textContent).toMatch(/new version, v3/));
    await waitFor(() => expect(screen.getByTestId("rev-does").textContent).toMatch(/never forced in/));
    await waitFor(() => expect(screen.getByTestId("rev-from").textContent).toMatch(/Written against v2\. The document has not changed since/));
  });
  it("two open changes that touch the same lines name each other", async () => {
    const a = plantChange({ title: "ALPHA first" });
    const b = plantChange({ title: "ALPHA second", parts: [THREE[0]] });
    renderReview(a.id);
    await ready();
    await waitFor(() => expect(screen.getByTestId("rev-overlaps").textContent).toMatch(/ALPHA second/));
    await waitFor(() => expect(within(screen.getByTestId("rev-overlaps")).getByRole("link").getAttribute("href")).toBe(`/documents/d/${ref}/review/${b.id}`));
  });
  it("Discard asks first (keyed to the change); Keep reviewing changes nothing; Discard it closes the change and keeps it readable", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    fireEvent.click(screen.getByTestId("rev-discard"));
    const ask = screen.getByTestId("rev-discard-ask");
    expect(ask.getAttribute("data-target")).toBe(c.id);
    expect((screen.getByTestId("rev-merge") as HTMLButtonElement).disabled).toBe(true); // the other buttons wait while the question is open
    expect(posts(/discard$/).length).toBe(0);
    fireEvent.click(screen.getByTestId("rev-discard-cancel"));
    expect(screen.queryByTestId("rev-discard-ask")).toBeNull();
    expect(chg.all()[0].state).toBe("open");
    fireEvent.click(screen.getByTestId("rev-discard"));
    fireEvent.click(screen.getByTestId("rev-discard-ok"));
    await waitFor(() => expect(screen.getByTestId("rev-discarded")).toBeTruthy());
    expect(chg.all()[0].state).toBe("discarded");
    await waitFor(() => expect(screen.getByTestId("rev-parts")).toBeTruthy()); // still readable
    expect(screen.queryByTestId("rev-accept-0")).toBeNull();
    await waitFor(() => expect(currentVersion()).toBe(2));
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
    fireEvent.click(screen.getByTestId("rev-sendback-0"));
    fireEvent.change(screen.getByTestId("rev-comment-text"), { target: { value: "x".repeat(2001) } });
    expect((screen.getByTestId("rev-comment-send") as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect(screen.getByTestId("rev-cbox-0").textContent).toMatch(/2001 characters: at most 2000/));
  });
});

describe("the list", () => {
  it("lists the open changes with origin and counts, then the closed ones; the count is the server's", async () => {
    const a = plantChange({ title: "ALPHA open one" });
    const m = plantChange({ title: "ALPHA to discard" });
    chg.handle("alice", "POST", `/workbench/documents/changes/${m.id}/discard`);
    renderReview();
    await waitFor(() => expect(screen.getByTestId("rev-list")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("rev-open-count").textContent).toMatch(/1 proposed change$/));
    await waitFor(() => expect(screen.getByTestId("rev-row-" + a.id).textContent).toMatch(/ALPHA open one/));
    await waitFor(() => expect(screen.getByTestId("rev-row-" + a.id).textContent).toMatch(/3 parts: 3 undecided/));
    await waitFor(() => expect(screen.getByTestId("rev-open-" + a.id).getAttribute("href")).toBe(`/documents/d/${ref}/review/${a.id}`));
    await waitFor(() => expect(screen.getByTestId("rev-row-" + m.id).textContent).toMatch(/discarded/));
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
    await waitFor(() => expect(screen.getByTestId("rev-title").textContent).toBe("ALPHA Tighten the plan"));
  });
});

describe("compare two versions", () => {
  it("reads the two versions chosen, read-only, and shows the lines that changed", async () => {
    renderReview();
    await waitFor(() => expect(screen.getByTestId("rev-cmp-run")).toBeTruthy());
    // v2 is the newest (To), v1 the one before (From)
    await waitFor(() => expect((screen.getByTestId("rev-cmp-from-1") as HTMLInputElement).checked).toBe(true));
    await waitFor(() => expect((screen.getByTestId("rev-cmp-to-2") as HTMLInputElement).checked).toBe(true));
    fireEvent.click(screen.getByTestId("rev-cmp-run"));
    await waitFor(() => expect(screen.getByTestId("rev-cmp-diff")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("rev-cmp-counts").textContent).toMatch(/From v1 to v2/));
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
    await waitFor(() => expect(screen.getByTestId("review").textContent).toBe(forA));
    expect(forA).not.toMatch(/ALPHA|PRIVATE-REVIEW|Tighten/);
    cleanup();
    renderReview("not-an-id", "u-bob");
    await waitFor(() => expect(screen.getByTestId("rev-gone")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("review").textContent).toBe(forA));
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
    await waitFor(() => expect(screen.getByTestId("rev-open-count").textContent).toMatch(/^0 proposed changes|0 proposed changes$/));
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
    fireEvent.click(screen.getByTestId("rev-sendback-0"));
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
    fireEvent.click(screen.getByTestId("rev-sendback-0"));
    fireEvent.change(screen.getByTestId("rev-comment-text"), { target: { value: `note ${MARK}` } });
    fireEvent.click(screen.getByTestId("rev-comment-send"));
    await waitFor(() => expect(within(part(0)).getByTestId("rev-comment").textContent).toContain(MARK));
    fireEvent.click(screen.getByTestId("rev-accept-all"));
    await waitFor(() => expect(screen.getByTestId("rev-summary").textContent).toMatch(/accepted/));
    const keep = (s: Storage) => Object.keys(s).map((k) => k + "=" + s.getItem(k)).join("\n");
    expect(keep(window.localStorage) + keep(window.sessionStorage)).not.toMatch(new RegExp(`${MARK}|ALPHA|Tighten|rewritten|note `, "i"));
    expect(document.title).not.toMatch(/ALPHA|Tighten|PRIVATE/);
    await waitFor(() => expect(document.title).toMatch(/^Review - /));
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

describe("fix round 1: the server's text shape, the words, the list guard, ?change=<n>", () => {
  it("D1: the fake gives each line its terminator, as the server stores it (join of the lines with an empty string)", () => {
    const c = plantChange();
    const r = chg.handle("alice", "GET", `/workbench/documents/changes/${c.id}`)!.body;
    expect(r.parts_list[0].old_text).toBe("ALPHA line two\n");
    expect(r.parts_list[0].new_text.endsWith("\n")).toBe(true);
    expect(r.parts_list[0].context_before.endsWith("\n")).toBe(true);
    expect(r.parts_list[1].new_text).toBe(""); // a deletion has no new lines at all
  });
  it("D1: linesOf drops the one trailing terminator and nothing else", () => {
    expect(linesOf("")).toEqual([]);
    expect(linesOf("a\n")).toEqual(["a"]);
    expect(linesOf("a\nb\n")).toEqual(["a", "b"]);
    expect(linesOf("a\n\nb")).toEqual(["a", "", "b"]);   // a blank line inside is a line
    expect(linesOf("a\n\n")).toEqual(["a", ""]);         // a blank last line is still a line
    expect(linesOf("last, no terminator")).toEqual(["last, no terminator"]);
  });
  it("D1: with server-shaped text a block shows exactly its lines: no phantom empty row", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    // (rwr-review-inline-diff: the rows are now the struck and the inserted blocks; the same promise: each shows exactly its text, no phantom
    // empty block, and the server's text is rebuilt from them without a stray terminator)
    const NL = "\n";
    const want: [number, string, string][] = [[0, "ALPHA line two" + NL, `ALPHA line two, rewritten ${MARK}` + NL], [1, "ALPHA line five" + NL, ""], [2, "", "ALPHA inserted line" + NL]];
    for (const [i, o, n] of want) {
      const d = within(part(i)).getByTestId("rev-diff");
      const dels = [...d.querySelectorAll("del")];
      const inss = [...d.querySelectorAll("ins")];
      expect(dels.length, "part " + i + " struck blocks").toBe(o ? 1 : 0);
      expect(inss.length, "part " + i + " inserted blocks").toBe(n ? 1 : 0);
      for (const el of [...dels, ...inss]) expect(textOfSeg(el).trim(), "an empty block in part " + i).not.toBe("");
      const back = rebuildDom(d); // same + struck = the old text, same + inserted = the new text
      expect(back.old, "old text of part " + i).toBe(o);
      expect(back.neu, "new text of part " + i).toBe(n);
    }
  });
  it("T4: sending back never claims delivery, in the box or on the part", async () => {
    const c = plantChange({ origin_kind: "chat" });
    renderReview(c.id);
    await ready();
    fireEvent.click(screen.getByTestId("rev-sendback-1"));
    expect(screen.getByTestId("rev-cbox-1").textContent).not.toMatch(/deliver|hands it|handed|is sent to|sent to the/i);
    fireEvent.change(screen.getByTestId("rev-comment-text"), { target: { value: "why" } });
    fireEvent.click(screen.getByTestId("rev-comment-send"));
    await waitFor(() => expect(part(1).getAttribute("data-decision")).toBe("sent_back"));
    const t = within(part(1)).getByTestId("rev-comment").textContent!;
    expect(t).toMatch(/^You:why\s*sent back to Chat$/); // (rwr-review-inline-diff: the canvas's note line; "You:" is text, the destination is the origin's)
    expect(document.body.textContent).not.toMatch(/deliver/i);
  });
  it("T3: a decision's request body holds only what the server reads", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    fireEvent.click(screen.getByTestId("rev-accept-0"));
    await waitFor(() => expect(part(0).getAttribute("data-decision")).toBe("accepted"));
    fireEvent.click(screen.getByTestId("rev-sendback-1"));
    fireEvent.change(screen.getByTestId("rev-comment-text"), { target: { value: "c" } });
    fireEvent.click(screen.getByTestId("rev-comment-send"));
    await waitFor(() => expect(part(1).getAttribute("data-decision")).toBe("sent_back"));
    fireEvent.click(screen.getByTestId("rev-accept-all"));
    await waitFor(() => expect(part(2).getAttribute("data-decision")).toBe("accepted"));
    const sent = posts(/decide$/).map((b) => Object.keys(b.body).sort().join(","));
    expect(sent).toEqual(["decision,part_id", "comment,decision,part_id", "all"]);
  });
  it("T7: a document that is not listed shows the document sentence and asks for no changes", async () => {
    plantChange();
    resolveUnlisted = true;
    renderReview();
    await waitFor(() => expect(screen.getByTestId("rev-gone").textContent).toBe("There is no such document."));
    expect(bodies.some((b) => /documents\/changes/.test(b.url))).toBe(false);
  });
  const atNumber = (n: string, subject = "u-alice", docRef = ref) => {
    window.history.pushState({}, "", `/documents/d/${docRef}/review?change=${n}`);
    return render(<ToastProvider><Review route={parseRoute(`/documents/d/${docRef}/review`)} params={{ ref: docRef }} subject={subject} whoAnswered /></ToastProvider>);
  };
  it("?change=<n> opens the n-th OPEN change counted from the oldest, without a change id in the address; closed ones are not counted", async () => {
    const gone1 = plantChange({ title: "ALPHA discarded first" });
    chg.handle("alice", "POST", `/workbench/documents/changes/${gone1.id}/discard`);
    plantChange({ title: "ALPHA oldest open" });
    plantChange({ title: "ALPHA newest open", parts: [THREE[1]] });
    atNumber("1");
    await ready();
    await waitFor(() => expect(screen.getByTestId("rev-title").textContent).toBe("ALPHA oldest open"));
    expect(window.location.pathname + window.location.search).toBe(`/documents/d/${ref}/review?change=1`);
    cleanup();
    atNumber("2");
    await ready();
    await waitFor(() => expect(screen.getByTestId("rev-title").textContent).toBe("ALPHA newest open"));
    cleanup();
    atNumber("3");
    await waitFor(() => expect(screen.getByTestId("rev-gone").textContent).toBe("There is no such change."));
    cleanup();
    atNumber("0");   // not a number of a change: the list
    await waitFor(() => expect(screen.getByTestId("rev-list")).toBeTruthy());
  });
  it("?change=<n> on a document that is not listed shows the document sentence and asks for no changes (the guard holds on this door too)", async () => {
    plantChange();
    resolveUnlisted = true;
    atNumber("1");
    await waitFor(() => expect(screen.getByTestId("rev-gone").textContent).toBe("There is no such document."));
    expect(bodies.some((b) => /documents\/changes/.test(b.url))).toBe(false);
  });
  it("?change=<n> asks for the open changes only (state=open), not every state", async () => {
    plantChange({ title: "ALPHA one" });
    atNumber("1");
    await ready();
    const asked = bodies.filter((b) => /documents\/changes\?/.test(b.url)).map((b) => b.url);
    expect(asked.length).toBeGreaterThan(0);
    for (const u of asked) expect(u).toMatch(/state=open/);
  });
  it("?change=<n> works the same for the person's own change only", async () => {
    plantChange({ title: "ALPHA mine" });
    who = "bob";
    atNumber("1", "u-bob");
    await waitFor(() => expect(screen.getByTestId("rev-gone").textContent).toBe("There is no such document."));
    expect(bodies.some((b) => /documents\/changes/.test(b.url))).toBe(false);
    expect(document.body.textContent).not.toMatch(/ALPHA|PRIVATE-REVIEW/);
  });
  it("?change=<n> is routed through the shell", async () => {
    plantChange({ title: "ALPHA via the shell" });
    window.history.pushState({}, "", `/documents/d/${ref}/review?change=1`);
    render(<App />);
    await ready();
    await waitFor(() => expect(screen.getByTestId("rev-title").textContent).toBe("ALPHA via the shell"));
  });
});

// ─────────────────────────────── rwr-review-fid: Review matches the approved canvas (v95) ───────────────────────────────
describe("rwr-review-fid: one segmented choice per part", () => {
  it("each part has Accept / Reject / Send back in one group, never more than one pressed, and no separate Comment button", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    for (let i = 0; i < 3; i++) {
      const g = within(part(i)).getByRole("group", { name: `Decision for part ${i + 1}` });
      expect([...g.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Accept", "Reject", "Send back with a comment"]);
      expect(g.querySelectorAll("[aria-pressed=true]").length).toBe(0);
      expect(screen.queryByTestId("rev-comment-" + i)).toBeNull();
    }
  });
  it("Send back opens the comment box and writes nothing until a comment is sent; then one write holds the decision and the comment", async () => {
    const c = plantChange({ origin_kind: "chat" });
    renderReview(c.id);
    await ready();
    fireEvent.click(screen.getByTestId("rev-sendback-1"));
    expect(screen.getByTestId("rev-cbox-1")).toBeTruthy();
    expect(posts(/decide$/).length).toBe(0);
    expect((screen.getByTestId("rev-comment-send") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId("rev-comment-text"), { target: { value: "   " } });
    expect((screen.getByTestId("rev-comment-send") as HTMLButtonElement).disabled).toBe(true); // blanks are no comment
    fireEvent.change(screen.getByTestId("rev-comment-text"), { target: { value: "which line, and why?" } });
    fireEvent.click(screen.getByTestId("rev-comment-send"));
    await waitFor(() => expect(part(1).getAttribute("data-decision")).toBe("sent_back"));
    expect(posts(/decide$/).length).toBe(1);
    expect(posts(/decide$/)[0].body).toEqual({ part_id: chg.all()[0].parts[1].id, decision: "sent_back", comment: "which line, and why?" });
    expect(screen.queryByTestId("rev-cbox-1")).toBeNull();
    expect(screen.getByTestId("rev-sendback-1").getAttribute("aria-pressed")).toBe("true");
  });
  it("cancelling Send back leaves the part as it was", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    fireEvent.click(screen.getByTestId("rev-sendback-0"));
    fireEvent.change(screen.getByTestId("rev-comment-text"), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("rev-comment-cancel"));
    expect(screen.queryByTestId("rev-cbox-0")).toBeNull();
    expect(part(0).getAttribute("data-decision")).toBe("undecided");
    expect(posts(/decide$/).length).toBe(0);
  });
  it("a part cannot be both Accepted and sent back: choosing one replaces the other, and exactly one button is pressed", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    fireEvent.click(screen.getByTestId("rev-sendback-0"));
    fireEvent.change(screen.getByTestId("rev-comment-text"), { target: { value: "ask first" } });
    fireEvent.click(screen.getByTestId("rev-comment-send"));
    await waitFor(() => expect(part(0).getAttribute("data-decision")).toBe("sent_back"));
    fireEvent.click(screen.getByTestId("rev-accept-0"));
    await waitFor(() => expect(part(0).getAttribute("data-decision")).toBe("accepted"));
    const g = within(part(0)).getByRole("group", { name: "Decision for part 1" });
    expect([...g.querySelectorAll("[aria-pressed=true]")].map((b) => b.textContent)).toEqual(["Accept"]);
    expect(chg.all()[0].parts[0].decision).toBe("accepted");
    fireEvent.click(screen.getByTestId("rev-sendback-0")); // and back again: the box reopens with the earlier comment
    expect((screen.getByTestId("rev-comment-text") as HTMLTextAreaElement).value).toBe("ask first");
  });
  it("another part's Send back waits while a comment box is open (one draft at a time)", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    fireEvent.click(screen.getByTestId("rev-sendback-0"));
    expect((screen.getByTestId("rev-sendback-1") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("rwr-review-fid: the sticky bar and Your decisions", () => {
  it("Merge N accepted as vN and Discard sit in a bar that comes before the parts in the page and is sticky", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    const bar = screen.getByTestId("rev-bar");
    expect(bar.contains(screen.getByTestId("rev-merge"))).toBe(true);
    expect(bar.contains(screen.getByTestId("rev-discard"))).toBe(true);
    expect(bar.contains(screen.getByTestId("rev-merge-why"))).toBe(true);
    expect(bar.compareDocumentPosition(screen.getByTestId("rev-parts")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId("rev-discard").textContent).toBe("Discard this change");
    expect(readFileSync("src/screens/review/review.css", "utf8")).toMatch(/\.rev \.rev-bar \{[^}]*position: sticky;[^}]*top: 0/);
  });
  it("Accept all and Reject all live in the Your decisions card (before the parts), not in the bar", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    const card = screen.getByTestId("rev-decisions");
    expect(card.contains(screen.getByTestId("rev-accept-all"))).toBe(true);
    expect(card.contains(screen.getByTestId("rev-reject-all"))).toBe(true);
    expect(screen.getByTestId("rev-bar").contains(screen.getByTestId("rev-accept-all"))).toBe(false);
    expect(card.compareDocumentPosition(screen.getByTestId("rev-parts")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(card.textContent).toMatch(/0 accepted/);
    expect(card.textContent).toMatch(/3 undecided/);
    fireEvent.click(screen.getByTestId("rev-accept-0"));
    await waitFor(() => expect(card.textContent).toMatch(/1 accepted/));
    expect(card.textContent).toMatch(/2 undecided/);
  });
  it("Merge says how many parts it takes, stays disabled while any part is undecided and says why, then enables", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    const merge = () => screen.getByTestId("rev-merge") as HTMLButtonElement;
    expect(merge().textContent).toBe("Merge 0 accepted as v3");
    expect(merge().disabled).toBe(true);
    expect(screen.getByTestId("rev-merge-why").textContent).toMatch(/Decide every part \(accept, reject or send back\) before merging/);
    fireEvent.click(screen.getByTestId("rev-accept-0"));
    await waitFor(() => expect(merge().textContent).toBe("Merge 1 accepted as v3"));
    fireEvent.click(screen.getByTestId("rev-reject-1"));
    await waitFor(() => expect(part(1).getAttribute("data-decision")).toBe("rejected"));
    expect(merge().disabled).toBe(true);
    expect(screen.getByTestId("rev-merge-why").textContent).toMatch(/1 part is still undecided/);
    fireEvent.click(screen.getByTestId("rev-sendback-2"));
    fireEvent.change(screen.getByTestId("rev-comment-text"), { target: { value: "needs a source" } });
    fireEvent.click(screen.getByTestId("rev-comment-send"));
    await waitFor(() => expect(merge().disabled).toBe(false));
    expect(screen.getByTestId("rev-merge-why").textContent).toMatch(/Ready: merging makes v3 from the 1 accepted part/);
  });
  it("a part that only has a comment (older data) is still undecided for this screen: Merge waits and says so", async () => {
    const c = plantChange();
    const pid = (i: number) => chg.all()[0].parts[i].id;
    for (const [i, how] of [[0, { decision: "accepted" }], [1, { decision: "rejected" }], [2, { comment: "just a note" }]] as const) {
      const r = chg.handle("alice", "POST", `/workbench/documents/changes/${c.id}/decide`, { part_id: pid(i), ...how })!;
      expect(r.status).toBe(200);
    }
    renderReview(c.id);
    await ready();
    expect((screen.getByTestId("rev-merge") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("rev-merge-why").textContent).toMatch(/1 part is still undecided/);
  });
  it("with nothing accepted the reason says to discard or accept a part", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    fireEvent.click(screen.getByTestId("rev-reject-all"));
    await waitFor(() => expect(screen.getByTestId("rev-merge-why").textContent).toMatch(/Nothing accepted: merging would change nothing/));
    expect((screen.getByTestId("rev-merge") as HTMLButtonElement).disabled).toBe(true);
  });
  it("while the Discard question is open the Merge and Discard buttons are disabled, and the question is keyed to this change", async () => {
    const c = plantChange();
    renderReview(c.id);
    await ready();
    fireEvent.click(screen.getByTestId("rev-accept-all"));
    await waitFor(() => expect(screen.getByTestId("rev-merge")).toBeTruthy());
    await waitFor(() => expect((screen.getByTestId("rev-merge") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("rev-discard"));
    expect(screen.getByTestId("rev-discard-ask").getAttribute("data-target")).toBe(c.id);
    expect(screen.getByTestId("rev-bar").contains(screen.getByTestId("rev-discard-ask"))).toBe(true);
    expect((screen.getByTestId("rev-merge") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId("rev-discard")).toBeNull();
  });
});

describe("rwr-review-fid: where the change came from", () => {
  it("shows the breadcrumb '<document> / Review', the headline, and the 'reached from a document' line", async () => {
    const c = plantChange({ origin_kind: "chat" });
    renderReview(c.id);
    await ready();
    await waitFor(() => expect(screen.getByTestId("rev-crumbs").textContent).toMatch(/^ALPHA Upgrading the CPU\s*\/\s*Review/));
    expect(within(screen.getByTestId("rev-crumbs")).getByRole("link", { name: "ALPHA Upgrading the CPU" }).getAttribute("href")).toBe(`/documents/d/${ref}`);
    expect(screen.getByTestId("rev-headline").textContent).toBe('A proposed change to "ALPHA Upgrading the CPU", from a chat - nothing in the document changes until you accept parts and merge.');
    expect(screen.getByTestId("rev-reached").textContent).toMatch(/You reach this screen from a document, not from the main menu/);
  });
  it("How you got here names the way in for each origin and links to it", async () => {
    const want: Record<string, [RegExp, string, string]> = {
      chat: [/Chat about it/, "/chat", "Open that chat"],
      refine: [/Refine/, `/documents/d/${ref}`, "Back to the passage"],
      research: [/Draft an addition/, "/research?run=run-7", "Open the research run"],
    };
    for (const kind of Object.keys(want)) {
      cleanup(); chg.reset(); stub();
      const c = plantChange({ origin_kind: kind, origin_ref: "run-7" });
      renderReview(c.id);
      await ready();
      expect(screen.getByTestId("rev-how").textContent, kind).toMatch(/How you got here:/);
      expect(screen.getByTestId("rev-how").textContent, kind).toMatch(want[kind][0]);
      const link = screen.getByTestId("rev-origin-link");
      expect(link.getAttribute("href"), kind).toBe(want[kind][1]);
      expect(link.textContent, kind).toBe(want[kind][2]);
    }
  });
  it("no select or datalist anywhere on the change view or the list", async () => {
    const c = plantChange();
    const r = renderReview(c.id);
    await ready();
    expect(document.querySelectorAll("select, datalist").length).toBe(0);
    r.unmount();
    renderReview();
    await waitFor(() => expect(screen.getByTestId("rev-compare")).toBeTruthy());
    expect(document.querySelectorAll("select, datalist").length).toBe(0);
  });
});
