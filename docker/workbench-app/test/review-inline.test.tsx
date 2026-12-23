// rwr-review-inline-diff: the Review screen's parts as prose, in the component, against the same fakes the e2e lab runs (docs-fake, versions-fake,
// changes-fake). One describe per promise: the sizes (0, 1, 4, 60 parts and one 1,500-character sentence), struck and inserted told apart without
// colour, the document's words as TEXT never HTML, FIDELITY of what is displayed (a property over generated edits, in the DOM), the document read
// that names where a part is (fast, slow, 4xx, 5xx, dropped, never answers, moved on), a part shown raw, and the buttons keyed per part.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { Review } from "../src/screens/review/Review";
import { InlineDiff, drawn } from "../src/screens/review/InlineDiff";
import { describePart, knownOf, baseOf, RAW_LIMIT } from "../src/screens/review/inline-diff";
import { parseLog } from "../src/screens/review/inline-labels";
import { ToastProvider } from "../src/shell/Toast";
import { parseRoute } from "../src/lib/router";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { createFake, PEOPLE, uid } from "../e2e/docs-fake.mjs";
import { createVersionsFake } from "../e2e/versions-fake.mjs";
import { createChangesFake } from "../e2e/changes-fake.mjs";
import { rng, doc, edit, partsOf } from "./inline-diff-gen";

const NOW = Date.now();
const docs = createFake({ now: () => NOW });
const vers = createVersionsFake({ docs, now: () => NOW });
const chg = createChangesFake({ docs, now: () => NOW });
const CPU = "documents/k-a/Hardware/cpu.md";
const fm = (t: string) => `---\ntitle: "ALPHA Upgrading the CPU"\n---\n${t}`;
const ref = uid(CPU);
type FileMode = "ok" | "500" | "404" | "drop" | "never" | "slow";
let fileMode: FileMode = "ok";
let releaseSlow: (() => void) | null = null;
let posts: { url: string; body: any }[] = [];
let whoNow: "alice" | "bob" = "alice";             // who the page is told is signed in (the person-guard tests switch it)
let switchAfterDecide = false;                      // after the first decide is answered, the person becomes bob

function stub() {
  posts = [];
  setFetcher(async (u, init) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (method === "POST") posts.push({ url: u, body });
    const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
    const path = u.split("?")[0];
    const me = PEOPLE[whoNow];
    if (path === "/workbench/workspace/whoami") return j({ subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (path === "/workbench/auth/me") return j({ mode: "forward-auth", kind: "user", subject_sub: me.sub });
    if (path === "/workbench/settings") return j({ settings: [] });
    if (path === "/workbench/documents/file" && method === "GET") {
      if (fileMode === "500") return j({ error: "internal" }, 500);
      if (fileMode === "404") return j({ error: "no such document" }, 404);
      if (fileMode === "drop") throw new TypeError("network down");
      if (fileMode === "never") return new Promise<Response>(() => {});
      if (fileMode === "slow") await new Promise<void>((r) => { releaseSlow = r; });
    }
    const c = chg.handle("alice", method, u, body ?? {});
    if (c) { if (switchAfterDecide && /\/decide$/.test(path)) whoNow = "bob"; return j(c.body, c.status); }
    const v = vers.handle("alice", method, u, body ?? {});
    if (v) return j(v.body, v.status);
    const r = docs.handle("alice", method, u, body ?? {});
    if (r) return j(r.body, r.status);
    return j({ error: "not found" }, 404);
  });
}
function commit(text: string) {
  const g = docs.handle("alice", "GET", `/workbench/documents/file?path=${encodeURIComponent(CPU)}`)!;
  const r = docs.handle("alice", "PUT", `/workbench/documents/file?path=${encodeURIComponent(CPU)}&commit=1`, { content: fm(text), if_match: g.body.hash })!;
  expect(r.status).toBe(200);
}
const renderReview = (id: string) => {
  const path = `/documents/d/${ref}/review/${id}`;
  window.history.pushState({}, "", path);
  return render(<ToastProvider><Review route={parseRoute(path)} params={{ ref, id }} subject="u-alice" whoAnswered /></ToastProvider>);
};
const ready = async () => { await waitFor(() => expect(screen.getByTestId("rev-parts")).toBeTruthy()); };
const part = (i: number) => screen.getByTestId("rev-part-" + i);
const aux = (el: Element) => { const c = el.cloneNode(true) as Element; c.querySelectorAll("[data-aux]").forEach((x) => x.remove()); return c.textContent ?? ""; };
const rebuildDom = (root: Element) => {
  let old = "", neu = "";
  for (const el of root.querySelectorAll("[data-seg]")) { const t = aux(el), k = el.getAttribute("data-seg"); if (k !== "ins") old += t; if (k !== "del") neu += t; }
  return { old, neu };
};
const SECTION = ["# Title", "", "Intro before the first section.", "", "## Power and cooling", "", "The 10980XE draws far more than the 7820X under all-core load [3].", "", "Second paragraph here.", "", "- item one", "- item two", ""].join("\n");

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); docs.reset(); vers.reset(); chg.reset(); fileMode = "ok"; releaseSlow = null; whoNow = "alice"; switchAfterDecide = false;
  window.localStorage.clear(); window.sessionStorage.clear(); window.history.pushState({}, "", "/");
  stub();
  commit(SECTION);
});
afterEach(() => { vi.restoreAllMocks(); });

// file lines: 1-3 front matter, so SECTION line n is file line n + 3
const plant = (parts: { start: number; old: string[]; neu: string[] }[], over: Record<string, unknown> = {}) =>
  chg.plant({ owner: "alice", path: CPU, title: "ALPHA inline", origin_kind: "chat", origin_class: "local", parts, ...over });

describe("sizes: 0, 1, a typical number and a large number of parts", () => {
  it("0 parts says so and draws no part", async () => {
    const c = plant([]);
    renderReview(c.id);
    await waitFor(() => expect(screen.getByTestId("rev-no-parts")).toBeTruthy());
    expect(screen.getByTestId("rev-no-parts").textContent).toMatch(/no parts/);
    expect(screen.queryAllByTestId(/^rev-part-/)).toHaveLength(0);
  });
  it("1 part: where, what, the sentence before, struck and inserted", async () => {
    const c = plant([{ start: 9, old: ["The 10980XE draws far more than the 7820X under all-core load [3]."], neu: ["Under all-core load the 10980XE draws about 165 W more than the 7820X [3][4]."] }]);
    renderReview(c.id);
    await ready();
    await waitFor(() => expect(screen.getByTestId("rev-where").textContent).toBe("§ Power and cooling · ¶1"));
    expect(screen.getByTestId("rev-what").textContent).toBe("changes text");
    expect(screen.getByTestId("rev-before").textContent).toContain("Power and cooling");
    expect(screen.getByTestId("rev-del").textContent).toContain("far more");
    expect(screen.getByTestId("rev-ins").textContent).toContain("165 W");
  });
  it("4 parts and 60 parts, one of them a 1,500-character sentence: every part is there, in order, with its own buttons", async () => {
    const long = "word ".repeat(300).trim() + ".";
    expect(long.length).toBeGreaterThan(1450);
    for (const n of [4, 60]) {
      cleanup(); chg.reset();
      const lines = Array.from({ length: n + 4 }, (_, i) => `Line ${i} is here.`);
      commit(lines.join("\n\n") + "\n");
      const c = plant(Array.from({ length: n }, (_, i) => ({ start: 3 + 2 * (i + 1), old: [`Line ${i + 1} is here.`], neu: [i === 1 ? long : `Line ${i + 1} is changed.`] })));
      renderReview(c.id);
      await ready();
      expect(screen.getAllByTestId(/^rev-part-\d+$/)).toHaveLength(n);
      expect(screen.getAllByTestId("rev-where")).toHaveLength(n);
      expect(within(part(1)).getByTestId("rev-ins").textContent).toContain(long);
      expect(within(part(n - 1)).getByTestId(`rev-accept-${n - 1}`)).toBeTruthy();
    }
  });
});

describe("struck and inserted are told apart by more than colour, for screen readers too", () => {
  it("del and ins elements, a spoken label, a sign, and the words that changed marked inside the pair", async () => {
    const c = plant([{ start: 9, old: ["The 10980XE draws far more than the 7820X under all-core load [3]."], neu: ["The 10980XE draws far less than the 7820X under light load [3]."] }]);
    renderReview(c.id);
    await ready();
    const d = screen.getByTestId("rev-diff");
    const del = d.querySelector("del")!;
    const ins = d.querySelector("ins")!;
    expect(del.querySelector(".rev-sr")!.textContent).toBe("Removed: ");
    expect(ins.querySelector(".rev-sr")!.textContent).toBe("Added: ");
    expect(del.querySelector(".rev-sign")!.textContent).toBe("−");
    expect(ins.querySelector(".rev-sign")!.textContent).toBe("+");
    expect(del.querySelector(".rev-sign")!.getAttribute("aria-hidden")).toBe("true");
    expect([...del.querySelectorAll("[data-hot]")].map((x) => x.textContent!.trim())).toEqual(["more", "all-core"]);
    expect([...ins.querySelectorAll("[data-hot]")].map((x) => x.textContent!.trim())).toEqual(["less", "light"]);
    expect(d.getAttribute("role")).toBe("group");
    expect(d.getAttribute("aria-label")).toBe("The change in part 1");
    expect(d.querySelectorAll(".rev-vis").length).toBe(0); // a reworded sentence is not littered with marks for its ordinary spaces
  });
});

describe("the document's words are text, never HTML", () => {
  it("markup, scripts and entities in old, new and context render as literal text", async () => {
    const evil = ["<img src=x onerror=alert(1)>", "<script>window.__x=1</script>", "</del><ins>forged</ins>", "&lt;b&gt; &amp; <b>bold</b>", "<a href=\"javascript:alert(1)\">x</a>"];
    commit(["Before <i>line</i> one.", ...evil.map((e) => "Old " + e), "After line."].join("\n") + "\n");
    const c = plant([{ start: 4, old: evil.map((e) => "Old " + e), neu: evil.map((e) => "New " + e) }]);
    renderReview(c.id);
    await ready();
    const d = screen.getByTestId("rev-diff");
    expect(d.querySelectorAll("img, script, a, b, i, iframe").length).toBe(0);
    expect(d.querySelectorAll("del").length).toBeGreaterThan(0);
    expect(d.querySelectorAll("ins").length).toBeGreaterThan(0);
    const back = rebuildDom(d);
    expect(back.old).toBe(evil.map((e) => "Old " + e).join("\n") + "\n");
    expect(back.neu).toBe(evil.map((e) => "New " + e).join("\n") + "\n");
    expect((window as any).__x).toBeUndefined();
  });
});

describe("FIDELITY in the DOM (property): the old and the new text are rebuilt in full from what is displayed", () => {
  it("120 generated changes, every part drawn by the component, whitespace-only and invisible-character edits included", () => {
    let n = 0;
    for (let seed = 1; seed <= 120; seed++) {
      const r = rng(seed * 7919);
      const base = doc(r, 3 + r.int(20));
      const proposed = edit(r, base);
      if (proposed === base) continue;
      const ps = partsOf(base, proposed);
      const k = knownOf(ps, baseOf(ps, base));
      for (const p of ps) {
        const v = describePart(p, k);
        const { container, unmount } = render(<InlineDiff v={v} n={p.index + 1} />);
        const back = rebuildDom(container);
        expect(back.old, `seed ${seed} part ${p.index} old`).toBe(p.oldText);
        expect(back.neu, `seed ${seed} part ${p.index} new`).toBe(p.newText);
        unmount();
        n++;
      }
    }
    expect(n).toBeGreaterThan(150);
  });
  it("whitespace-only and invisible-only changes are drawn as visible marks, not as two identical lines", () => {
    const cases: [string, string, RegExp][] = [["a b.\n", "a  b.\n", /·/], ["a b.\n", "a​b.\n", /U\+200B/], ["a b.\n", "a b.\n", /U\+00A0/], ["a.\n", "a.\t\n", /→/]];
    for (const [o, nw, mark] of cases) {
      const v = describePart({ index: 0, line: 1, oldText: o, newText: nw, before: "", after: "" }, knownOf([], null));
      const { container, unmount } = render(<InlineDiff v={v} n={1} />);
      const shown = [...container.querySelectorAll(".rev-vis")].map((x) => x.getAttribute("data-show")).join(" ");
      expect(shown, JSON.stringify([o, nw])).toMatch(mark);
      expect(container.querySelectorAll(".rev-vis[title]").length).toBeGreaterThan(0);
      expect(rebuildDom(container)).toEqual({ old: o, neu: nw });
      unmount();
    }
  });
  it("a part too large for prose is drawn raw, whole, and says so", () => {
    const big = "x ".repeat(RAW_LIMIT / 2 + 5) + "\n";
    const v = describePart({ index: 0, line: 1, oldText: big, newText: big + "tail\n", before: "", after: "" }, knownOf([], null));
    const { container } = render(<InlineDiff v={v} n={1} />);
    expect(container.querySelector("[data-testid=rev-raw]")!.textContent).toMatch(/Shown as raw text/);
    expect(rebuildDom(container)).toEqual({ old: big, neu: big + "tail\n" });
  });
});

describe("the document read that names where a part is: no answer can stop the review", () => {
  const PART = () => plant([{ start: 9, old: ["The 10980XE draws far more than the 7820X under all-core load [3]."], neu: ["The 10980XE draws less [3]."] }]);
  const expectReviewable = async (c: { id: string }) => {
    renderReview(c.id);
    await ready();
    expect(screen.getByTestId("rev-del")).toBeTruthy();
    expect(screen.queryAllByRole("status").map((x) => x.textContent).join(" ")).not.toMatch(/Loading|Reading/); // no spinner waits on the document read
    fireEvent.click(screen.getByTestId("rev-accept-0"));
    await waitFor(() => expect(part(0).getAttribute("data-decision")).toBe("accepted"));
    expect(posts.filter((p) => /\/decide$/.test(p.url)).map((p) => p.body.decision)).toEqual(["accepted"]);
  };
  it("fast: the heading and the paragraph number", async () => {
    renderReview(PART().id);
    await ready();
    await waitFor(() => expect(screen.getByTestId("rev-where").textContent).toBe("§ Power and cooling · ¶1"));
  });
  it("500, 404 and a dropped connection: the labels fall back to what the parts show; review and decisions work", async () => {
    for (const m of ["500", "404", "drop"] as const) {
      cleanup(); chg.reset(); posts = []; fileMode = m;
      const c = PART();
      await expectReviewable(c);
      expect(screen.getByTestId("rev-where").textContent, m).toBe("near line 10");
      expect(screen.getByTestId("rev-what").textContent, m).toBe("changes text");
    }
  });
  it("never answers: the part is on screen at once, labelled plainly (near line N), and nothing waits", async () => {
    fileMode = "never";
    await expectReviewable(PART());
    expect(screen.getByTestId("rev-where").textContent).toBe("near line 10");
  });
  it("a slow answer upgrades the labels in place and never replaces what was shown with less", async () => {
    fileMode = "slow";
    renderReview(PART().id);
    await ready();
    expect(screen.getByTestId("rev-where").textContent).toBe("near line 10");
    await waitFor(() => expect(releaseSlow).not.toBeNull());
    releaseSlow!();
    await waitFor(() => expect(screen.getByTestId("rev-where").textContent).toBe("§ Power and cooling · ¶1"));
  });
  it("a document that has moved on since the change was written is not used for the labels", async () => {
    // the part is a list item four lines under its heading (out of the three lines of context); the document then gets its heading renamed:
    // every part still sits where it said, but the text is no longer the text the change was written against, so the labels must not use it
    const c = plant([{ start: 14, old: ["- item two"], neu: ["- item two", "- item three"] }]);
    commit(SECTION.replace("## Power and cooling", "## Renamed since"));
    renderReview(c.id);
    await ready();
    await waitFor(() => expect(screen.getByTestId("rev-where").textContent).toBe("near line 15 · end of the document"));
    expect(document.body.textContent).not.toMatch(/Renamed since/);
    // and with the document as it was written (no move), the same part is named by its heading
    cleanup(); chg.reset(); commit(SECTION);
    const d = plant([{ start: 14, old: ["- item two"], neu: ["- item two", "- item three"] }]);
    renderReview(d.id);
    await ready();
    await waitFor(() => expect(screen.getByTestId("rev-where").textContent).toBe("§ Power and cooling · list · end of the document"));
  });
});

describe("Accept, Reject and Send back with a comment are keyed per part", () => {
  it("each button posts its own part's id; the comment goes with Send back", async () => {
    const c = plant([
      { start: 9, old: ["The 10980XE draws far more than the 7820X under all-core load [3]."], neu: ["The 10980XE draws less [3]."] },
      { start: 11, old: ["Second paragraph here."], neu: [] },
    ]);
    renderReview(c.id);
    await ready();
    const ids = (chg.all().find((x: any) => x.id === c.id) as any).parts.map((p: any) => p.id);
    fireEvent.click(screen.getByTestId("rev-reject-1"));
    await waitFor(() => expect(part(1).getAttribute("data-decision")).toBe("rejected"));
    fireEvent.click(screen.getByTestId("rev-sendback-0"));
    fireEvent.change(screen.getByTestId("rev-comment-text"), { target: { value: "needs a source" } });
    fireEvent.click(screen.getByTestId("rev-comment-send"));
    await waitFor(() => expect(part(0).getAttribute("data-decision")).toBe("sent_back"));
    const d = posts.filter((p) => /\/decide$/.test(p.url)).map((p) => p.body);
    expect(d).toEqual([{ part_id: ids[1], decision: "rejected" }, { part_id: ids[0], decision: "sent_back", comment: "needs a source" }]);
    expect(within(part(0)).getByTestId("rev-comment").getAttribute("data-sent")).toBe("");
  });
});

describe("what the screen says only when it knows (written against, conflicts, where a sent-back part goes)", () => {
  const ONE = [{ start: 9, old: ["The 10980XE draws far more than the 7820X under all-core load [3]."], neu: ["The 10980XE draws less [3]."] }];
  it("current and no conflicts: both said, from the change's own answer", async () => {
    renderReview(plant(ONE).id);
    await ready();
    await waitFor(() => expect(screen.getByTestId("rev-basedon").textContent).toMatch(/^written against v\d+ \(current\) \u00B7 no conflicts$/));
  });
  it("an overlapping change: 'no conflicts' is not said", async () => {
    const a = plant(ONE);
    plant(ONE, { title: "ALPHA other" });
    renderReview(a.id);
    await ready();
    await waitFor(() => expect(screen.getByTestId("rev-basedon").textContent).toMatch(/overlaps another open change/));
    expect(screen.getByTestId("rev-basedon").textContent).not.toMatch(/no conflicts/);
  });
  it("a document that has moved on: says so, never '(current)'", async () => {
    const c = plant(ONE);
    commit(SECTION + "\nAn extra line at the end.\n");
    renderReview(c.id);
    await ready();
    await waitFor(() => expect(screen.getByTestId("rev-basedon").textContent).toMatch(/the document is now v\d+/));
    expect(screen.getByTestId("rev-basedon").textContent).not.toMatch(/\(current\)/);
  });
  it("the note line: 'You:' is text; the destination is said only for an origin the screen knows", async () => {
    for (const [kind, dest] of [["chat", "sent back to Chat"], ["research", "sent back to the research run"], ["refine", "sent back to Refine"], ["mystery", ""]] as const) {
      cleanup(); chg.reset();
      const c = plant(ONE, { origin_kind: kind });
      renderReview(c.id);
      await ready();
      fireEvent.click(screen.getByTestId("rev-sendback-0"));
      fireEvent.change(screen.getByTestId("rev-comment-text"), { target: { value: "needs a source" } });
      fireEvent.click(screen.getByTestId("rev-comment-send"));
      await waitFor(() => expect(part(0).getAttribute("data-decision")).toBe("sent_back"));
      const t = within(part(0)).getByTestId("rev-comment").textContent!;
      expect(t, kind).toBe("You:needs a source" + dest);
    }
  });
  it("the three decision buttons read Accept / Reject / Send back with a comment", async () => {
    renderReview(plant(ONE).id);
    await ready();
    expect([...part(0).querySelectorAll(".rev-seg button")].map((b) => b.textContent)).toEqual(["Accept", "Reject", "Send back with a comment"]);
    // label in name (WCAG 2.5.3, axe label-content-name-mismatch): each accessible name contains the visible words
    for (const b of part(0).querySelectorAll(".rev-seg button")) expect(b.getAttribute("aria-label")!.toLowerCase()).toContain(b.textContent!.toLowerCase());
  });
  it("a sentence inserted after another: its leading space takes no room, and the text and the rebuild stay exact", () => {
    const v = describePart({ index: 0, line: 1, oldText: "Hello there.\n", newText: "Hello there. More to say.\n", before: "", after: "" }, knownOf([], null));
    const { container } = render(<InlineDiff v={v} n={1} />);
    const lead = container.querySelector("ins .rev-lead");
    expect(lead).toBeTruthy();
    expect(lead!.textContent).toBe(" ");
    expect(rebuildDom(container)).toEqual({ old: "Hello there.\n", neu: "Hello there. More to say.\n" });
  });
});

// ── round 3: what the tester's mutants showed was not pinned ──
const TWO = [
  { start: 9, old: ["The 10980XE draws far more than the 7820X under all-core load [3]."], neu: ["The 10980XE draws less [3]."] },
  { start: 14, old: ["- item two"], neu: ["- item two", "- item three"] },
];
describe("T2, T3: 'written against' says only what is true, in every state", () => {
  it("T2: a part that no longer fits is never 'no conflicts' (the document changed under it)", async () => {
    const c = plant(TWO.slice(0, 1));
    commit(SECTION.replace("The 10980XE draws far more than the 7820X under all-core load [3].", "A different first sentence entirely."));
    renderReview(c.id);
    await ready();
    await waitFor(() => expect(screen.getByTestId("rev-basedon").textContent).toMatch(/the document is now v\d+/));
    expect(screen.getByTestId("rev-nofit")).toBeTruthy();
    expect(screen.getByTestId("rev-basedon").textContent).toMatch(/a part no longer fits/);
    expect(screen.getByTestId("rev-basedon").textContent).not.toMatch(/no conflicts|\(current\)/);
  });
  it("T3: a discarded or a merged change says only what it was written against, never '(current)' or 'no conflicts'", async () => {
    const c = plant(TWO.slice(0, 1));
    expect(chg.handle("alice", "POST", `/workbench/documents/changes/${c.id}/discard`, {})!.status).toBe(200);
    renderReview(c.id);
    await ready();
    await waitFor(() => expect(screen.getByTestId("rev-basedon").textContent).toMatch(/^written against v\d+$/));
    cleanup();
    const d = plant(TWO.slice(0, 1));
    const part0 = (chg.all().find((x: any) => x.id === d.id) as any).parts[0].id;
    chg.handle("alice", "POST", `/workbench/documents/changes/${d.id}/decide`, { part_id: part0, decision: "accepted" });
    expect(chg.handle("alice", "POST", `/workbench/documents/changes/${d.id}/merge`, {})!.status).toBe(200);
    renderReview(d.id);
    await ready();
    await waitFor(() => expect(screen.getByTestId("rev-basedon").textContent).toMatch(/^written against v\d+$/));
  });
});

describe("T8, T18, T26: order of struck and inserted, each card its own labels, a comment that was not sent back", () => {
  it("T8: the struck text comes before the inserted text, and 'Removed:' before 'Added:'", () => {
    const v = describePart({ index: 0, line: 1, oldText: "Hello there.\n", newText: "Hello yonder.\n", before: "", after: "" }, knownOf([], null));
    const { container } = render(<InlineDiff v={v} n={1} />);
    const del = container.querySelector("del")!;
    const ins = container.querySelector("ins")!;
    expect(del.compareDocumentPosition(ins) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(del.textContent!.startsWith("Removed:")).toBe(true);
    expect(ins.textContent!.startsWith("Added:")).toBe(true);
  });
  it("T18: every card shows its OWN where and what", async () => {
    renderReview(plant(TWO).id);
    await ready();
    await waitFor(() => expect(within(part(0)).getByTestId("rev-where").textContent).toBe("§ Power and cooling · ¶1"));
    expect(within(part(0)).getByTestId("rev-what").textContent).toBe("changes text");
    expect(within(part(1)).getByTestId("rev-where").textContent).toBe("§ Power and cooling · list · end of the document");
    expect(within(part(1)).getByTestId("rev-what").textContent).toBe("adds text");
  });
  it("T26: a comment on a part that was NOT sent back says 'You:' and never 'sent back to ...'", async () => {
    const c = plant(TWO.slice(0, 1));
    const part0 = (chg.all().find((x: any) => x.id === c.id) as any).parts[0].id;
    expect(chg.handle("alice", "POST", `/workbench/documents/changes/${c.id}/decide`, { part_id: part0, decision: "accepted", comment: "looks fine" })!.status).toBe(200);
    renderReview(c.id);
    await ready();
    const note = within(part(0)).getByTestId("rev-comment");
    expect(note.textContent).toBe("You:looks fine");
    expect(within(part(0)).queryByTestId("rev-sent-to")).toBeNull();
  });
});

describe("T16, T35: one write at a time, and the person is checked again after a write", () => {
  it("T16: two decisions started in the same instant send ONE write (the guard, not only the disabled buttons)", async () => {
    renderReview(plant(TWO).id);
    await ready();
    const a = screen.getByTestId("rev-accept-0") as HTMLButtonElement;
    const b = screen.getByTestId("rev-reject-1") as HTMLButtonElement;
    await act(async () => { a.click(); b.click(); });
    await waitFor(() => expect(part(0).getAttribute("data-decision")).toBe("accepted"));
    expect(posts.filter((x) => /\/decide$/.test(x.url))).toHaveLength(1);
    expect(part(1).getAttribute("data-decision")).toBe("undecided");
  });
  it("T35: when the person changes while a write runs, the screen takes nothing of the answer", async () => {
    renderReview(plant(TWO).id);
    await ready();
    switchAfterDecide = true;
    fireEvent.click(screen.getByTestId("rev-accept-0"));
    await waitFor(() => expect(posts.filter((x) => /\/decide$/.test(x.url))).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 300));
    expect(part(0).getAttribute("data-decision")).toBe("undecided");   // the answer (accepted) was not adopted
  });
});

describe("indentation and whitespace that mean something are drawn", () => {
  const draw = (o: string, n: string) => {
    const v = describePart({ index: 0, line: 5, oldText: o, newText: n, before: "- parent\n", after: "" }, knownOf([], null));
    return render(<InlineDiff v={v} n={1} />);
  };
  it("a nested list item keeps its indentation: no zero-width lead, the spaces are in the block", () => {
    const { container } = draw("", "    - child\n");
    expect(container.querySelector(".rev-lead")).toBeNull();
    expect(container.querySelector("ins")!.textContent).toContain("    - child");
  });
  it("code indentation changed: both blocks keep their spaces, none is hidden", () => {
    const { container } = draw("  foo()\n", "    bar()\n");
    expect(container.querySelector(".rev-lead")).toBeNull();
    expect(aux(container.querySelector("del")!)).toBe("  foo()");
    expect(aux(container.querySelector("ins")!)).toBe("    bar()");
  });
  it("unchanged text that starts a line with one space of indentation keeps it too", () => {
    const { container } = draw(" A.\nB.\n", " A.\nC.\n");
    expect(container.querySelector(".rev-lead")).toBeNull();
  });
  it("an indentation-only change is drawn as marks (it is the difference)", () => {
    const { container } = draw("foo()\n", "  foo()\n");
    expect(container.querySelectorAll(".rev-vis").length).toBeGreaterThan(0);
  });
  it("only the single space between two sentences on a line takes no room", () => {
    const one = draw("Hello there.\n", "Hello there. More to say.\n");
    expect(one.container.querySelectorAll("ins .rev-lead")).toHaveLength(1);
    one.unmount();
    const two = draw("Hello there.\n", "Hello there.  More to say.\n");     // two spaces: not the separator
    expect(two.container.querySelector(".rev-lead")).toBeNull();
    two.unmount();
    const tab = draw("Hello there.\n", "Hello there.\tMore to say.\n");
    expect(tab.container.querySelector(".rev-lead")).toBeNull();
  });
});

describe("point 5: the head, the pill, the hint", () => {
  it("the decision is spoken (rev-sr), not drawn as a pill, and the right-hand summary counts every state", async () => {
    renderReview(plant(TWO).id);
    await ready();
    const d = within(part(0)).getByTestId("rev-decision");
    expect(d.className).toContain("rev-sr");
    expect(d.textContent).toBe("Decision: undecided");
    expect(screen.getByTestId("rev-pills").textContent).toMatch(/0 accepted.*0 rejected.*2 undecided.*0 sent back/);
  });
  it("the hint is the closest true sentence: the comment is kept with the part for whoever proposed the change", async () => {
    renderReview(plant(TWO).id);
    await ready();
    expect(screen.getByTestId("rev-hint").textContent).toBe("Choose Accept, Reject or Send back for each part. Send back asks for a comment and keeps it with that part for whoever proposed the change.");
  });
});

// ── round 4: the cost of a decision, the labels after a merge, the spoken decision word (U12) ──
describe("a decision does not recompute the labels (counted parses, not a timing)", () => {
  it("60 parts on a large document: one whole-document parse and small windows on opening; a decision parses NOTHING", async () => {
    const paras = Array.from({ length: 400 }, (_, i) => `Paragraph ${i} of the long document is a sentence long enough to matter, and so on and on.`);
    commit(paras.join("\n\n") + "\n");
    // file lines: 3 of front matter, then paragraph i on line 4 + 2i (1-based)
    const parts = Array.from({ length: 60 }, (_, i) => ({ start: 3 + 2 * (i * 6), old: [paras[i * 6]], neu: [paras[i * 6].replace(" is a ", " was a ")] }));
    const c = plant(parts);
    parseLog.length = 0;
    renderReview(c.id);
    await ready();
    await waitFor(() => expect(within(part(0)).getByTestId("rev-where").textContent).toMatch(/^Before any heading/));
    await waitFor(() => expect(within(part(59)).getByTestId("rev-where").textContent).toMatch(/^Before any heading · ¶\d+$/));
    const whole = parseLog.filter((n) => n > 20_000);
    expect(whole, "whole-document parses on opening").toHaveLength(1);
    expect(parseLog.length, "parses on opening").toBeLessThanOrEqual(1 + 2 * 60);
    const before = parseLog.length;
    fireEvent.click(screen.getByTestId("rev-accept-0"));
    await waitFor(() => expect(part(0).getAttribute("data-decision")).toBe("accepted"));
    fireEvent.click(screen.getByTestId("rev-reject-1"));
    await waitFor(() => expect(part(1).getAttribute("data-decision")).toBe("rejected"));
    expect(parseLog.length - before, "parses caused by two decisions").toBe(0);
  });
});

describe("the spoken decision word says the state of every part (U12)", () => {
  it("undecided, accepted, rejected, sent back", async () => {
    renderReview(plant(TWO).id);
    await ready();
    const word = (i: number) => within(part(i)).getByTestId("rev-decision").textContent;
    expect(word(0)).toBe("Decision: undecided");
    fireEvent.click(screen.getByTestId("rev-accept-0"));
    await waitFor(() => expect(word(0)).toBe("Decision: accepted"));
    fireEvent.click(screen.getByTestId("rev-reject-1"));
    await waitFor(() => expect(word(1)).toBe("Decision: rejected"));
    fireEvent.click(screen.getByTestId("rev-sendback-0"));
    fireEvent.change(screen.getByTestId("rev-comment-text"), { target: { value: "why" } });
    fireEvent.click(screen.getByTestId("rev-comment-send"));
    await waitFor(() => expect(word(0)).toBe("Decision: sent back"));
    fireEvent.click(screen.getByTestId("rev-reject-1"));   // pressed again: back to undecided
    await waitFor(() => expect(word(1)).toBe("Decision: undecided"));
  });
});

describe("after a merge the labels the change had are kept; a change first read when already closed has the plain ones (U11)", () => {
  it("merge in the page: where and what stay", async () => {
    const c = plant(TWO.slice(0, 1));
    renderReview(c.id);
    await ready();
    await waitFor(() => expect(within(part(0)).getByTestId("rev-where").textContent).toBe("§ Power and cooling · ¶1"));
    fireEvent.click(screen.getByTestId("rev-accept-all"));
    await waitFor(() => expect(part(0).getAttribute("data-decision")).toBe("accepted"));
    await waitFor(() => expect((screen.getByTestId("rev-merge") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("rev-merge"));
    await waitFor(() => expect(screen.getByTestId("rev-merged")).toBeTruthy());
    expect(within(part(0)).getByTestId("rev-where").textContent).toBe("§ Power and cooling · ¶1");
    expect(within(part(0)).getByTestId("rev-what").textContent).toBe("changes text");
  });
  it("a change first read when it is already merged: the plain place and words (the document's text is the merged text)", async () => {
    const c = plant(TWO.slice(0, 1));
    const part0 = (chg.all().find((x: any) => x.id === c.id) as any).parts[0].id;
    chg.handle("alice", "POST", `/workbench/documents/changes/${c.id}/decide`, { part_id: part0, decision: "accepted" });
    expect(chg.handle("alice", "POST", `/workbench/documents/changes/${c.id}/merge`, {})!.status).toBe(200);
    renderReview(c.id);
    await ready();
    await waitFor(() => expect(screen.getByTestId("rev-merged")).toBeTruthy());
    expect(within(part(0)).getByTestId("rev-where").textContent).toMatch(/^near line \d+/);
    expect(within(part(0)).getByTestId("rev-what").textContent).toBe("changes text");
  });
});

describe("U11: a discarded change (the document is still the base text) has the plain labels, not the text's", () => {
  it("a change first read when discarded", async () => {
    const c = plant(TWO.slice(0, 1));
    expect(chg.handle("alice", "POST", `/workbench/documents/changes/${c.id}/discard`, {})!.status).toBe(200);
    renderReview(c.id);
    await ready();
    await waitFor(() => expect(screen.getByTestId("rev-discarded")).toBeTruthy());
    await new Promise((r) => setTimeout(r, 200));
    expect(within(part(0)).getByTestId("rev-where").textContent).toMatch(/^near line \d+/);
    expect(within(part(0)).getByTestId("rev-what").textContent).toBe("changes text");
  });
});

describe("the line breaks that end a block are marks on its last line (no empty line under an added paragraph) and stay in the text", () => {
  it("an added paragraph followed by a blank line: two marks, no hidden break, nothing on a line of its own", () => {
    const NN = "\n\n";
    const v = describePart({ index: 0, line: 5, oldText: "", newText: "Boards throttle." + NN, before: "x" + "\n", after: "y" + "\n" }, knownOf([], null));
    const { container } = render(<InlineDiff v={v} n={1} />);
    expect(container.querySelector("ins .rev-eol")).toBeNull();
    expect([...container.querySelectorAll("ins .rev-br")].map((x) => x.getAttribute("data-show")).join("")).toBe("↵↵");
    expect(rebuildDom(container)).toEqual({ old: "", neu: "Boards throttle." + NN });
  });
});

describe("round 5: labels land on the right part in every batch (X9), the full heading is the title (X14)", () => {
  it("20 parts in 20 sections: every card names its own section, though the labels arrive in batches of six", async () => {
    const N = 20;
    const body: string[] = [];
    for (let i = 0; i < N; i++) body.push(`# S${i}`, "", `Para ${i} is here.`, "");
    commit(body.join("\n"));
    const parts = Array.from({ length: N }, (_, i) => ({ start: 4 * i + 5, old: [`Para ${i} is here.`], neu: [`Para ${i} was here.`] }));
    const c = plant(parts);
    renderReview(c.id);
    await ready();
    await waitFor(() => expect(within(part(N - 1)).getByTestId("rev-where").textContent).toMatch(/^§ S19 · ¶1/));
    for (let i = 0; i < N; i++) expect(within(part(i)).getByTestId("rev-where").textContent, `part ${i}`).toMatch(new RegExp(`^§ S${i} · ¶1( · end of the document)?$`));
  });
  it("a long heading is cut in the place but the title holds all of it", async () => {
    const long = "A heading that is far too long to be shown whole in the head of a card, so it is cut";
    commit(["# " + long, "", "Para one is here.", ""].join("\n"));
    const c = plant([{ start: 5, old: ["Para one is here."], neu: ["Para one was here."] }]);
    renderReview(c.id);
    await ready();
    await waitFor(() => expect(screen.getByTestId("rev-where").textContent).toMatch(/…/));
    const el = screen.getByTestId("rev-where");
    expect(el.textContent!.length).toBeLessThan(el.getAttribute("title")!.length);
    expect(el.getAttribute("title")).toMatch(new RegExp("^§ " + long + " · ¶1"));
  });
});

describe("round 5: a document that moves on while the screen is open takes the labels off the screen", () => {
  it("the place falls back to the plain one without a reload", async () => {
    const c = plant(TWO.slice(0, 1));
    renderReview(c.id);
    await ready();
    await waitFor(() => expect(within(part(0)).getByTestId("rev-where").textContent).toBe("§ Power and cooling · ¶1"));
    commit(SECTION.replace("## Power and cooling", "## Renamed since"));
    fireEvent.click(screen.getByTestId("rev-accept-0"));
    await waitFor(() => expect(part(0).getAttribute("data-decision")).toBe("accepted"));
    await waitFor(() => expect(within(part(0)).getByTestId("rev-where").textContent).toMatch(/^near line \d+/));
    expect(document.body.textContent).not.toMatch(/Power and cooling ·/);
  });
});

describe("round 5: the line before a change: a real heading without its marks, everything else as written", () => {
  const before = async (text: string, start: number, old: string[], neu: string[]) => {
    commit(text);
    const c = plant([{ start, old, neu }]);
    renderReview(c.id);
    await ready();
  };
  it("an ATX heading is shown as its text", async () => {
    await before(SECTION, 9, ["The 10980XE draws far more than the 7820X under all-core load [3]."], ["The 10980XE draws about 165 W more than the 7820X under all-core load [3]."]);
    await waitFor(() => expect(screen.getByTestId("rev-before").textContent).toMatch(/Power and cooling/));
    await waitFor(() => expect(screen.getByTestId("rev-before").textContent).not.toContain("#"));
  });
  it("a one-line setext heading is shown as its text, without the underline", async () => {
    const t = ["# Title", "", "Cooling notes", "-------------", "", "Para here.", ""].join("\n");
    await before(t, 8, ["Para here."], ["Para there."]);
    await waitFor(() => expect(screen.getByTestId("rev-before").textContent).toMatch(/Cooling notes/));
    await waitFor(() => expect(screen.getByTestId("rev-before").textContent).not.toContain("---"));
  });
  it("a two-line setext heading is shown as written (its underline)", async () => {
    const t = ["# Title", "", "Cooling notes", "and more", "-------------", "", "Para here.", ""].join("\n");
    await before(t, 9, ["Para here."], ["Para there."]);
    await waitFor(() => expect(within(part(0)).getByTestId("rev-where").textContent).toMatch(/^§|Before|near/));
    await new Promise((r) => setTimeout(r, 150));
    expect(screen.getByTestId("rev-before").textContent).toContain("-------------");
  });
  it("a '#' line inside a code block stays as written", async () => {
    const t = ["# Title", "", "```py", "# not a heading", "x = 1", "```", ""].join("\n");
    await before(t, 7, ["x = 1"], ["x = 2"]);
    await waitFor(() => expect(within(part(0)).getByTestId("rev-where").textContent).toMatch(/^§ Title/));
    expect(screen.getByTestId("rev-before").textContent).toContain("# not a heading");
  });
  it("a '#' line inside an HTML comment stays as written", async () => {
    const t = ["# Title", "", "<!--", "# not a heading", "inner words", "-->", "", "Para here.", ""].join("\n");
    await before(t, 7, ["inner words"], ["inner other"]);
    await waitFor(() => expect(within(part(0)).getByTestId("rev-where").textContent).toMatch(/^§ Title/));
    expect(screen.getByTestId("rev-before").textContent).toContain("# not a heading");   // a comment's inner line is no heading
  });
  it("without the document's text the line is as written", async () => {
    fileMode = "500";
    await before(SECTION, 9, ["The 10980XE draws far more than the 7820X under all-core load [3]."], ["The 10980XE draws about 165 W more than the 7820X under all-core load [3]."]);
    await waitFor(() => expect(screen.getByTestId("rev-where").textContent).toMatch(/^near line/));
    expect(screen.getByTestId("rev-before").textContent).toContain("## Power and cooling");
  });
});

describe("round 5: a decision draws no other part again (the 70 ms block)", () => {
  it("20 parts: after the labels have landed, two decisions redraw no diff", async () => {
    const N = 20;
    const body: string[] = [];
    for (let i = 0; i < N; i++) body.push(`# S${i}`, "", `Para ${i} is here.`, "");
    commit(body.join("\n"));
    const c = plant(Array.from({ length: N }, (_, i) => ({ start: 4 * i + 5, old: [`Para ${i} is here.`], neu: [`Para ${i} was here.`] })));
    renderReview(c.id);
    await ready();
    await waitFor(() => expect(within(part(N - 1)).getByTestId("rev-where").textContent).toMatch(/^§ S19/));
    await new Promise((r) => setTimeout(r, 100));
    const before = drawn.n;
    fireEvent.click(screen.getByTestId("rev-accept-0"));
    await waitFor(() => expect(part(0).getAttribute("data-decision")).toBe("accepted"));
    fireEvent.click(screen.getByTestId("rev-reject-1"));
    await waitFor(() => expect(part(1).getAttribute("data-decision")).toBe("rejected"));
    expect(drawn.n - before, "diffs drawn again by two decisions").toBe(0);
  });
});

describe("round 5: a setext heading inside a quote is no heading", () => {
  it("a setext heading inside a quote is shown as written", async () => {
    const t = ["# Title", "", "> Quoted head", "> -----", "", "Para here.", ""].join("\n");
    commit(t);
    const c = plant([{ start: 8, old: ["Para here."], neu: ["Para there."] }]);
    renderReview(c.id);
    await ready();
    await waitFor(() => expect(within(part(0)).getByTestId("rev-where").textContent).toMatch(/^§ Title/));
    await new Promise((r) => setTimeout(r, 150));
    expect(screen.getByTestId("rev-before").textContent).toContain("> -----");
  });
});
