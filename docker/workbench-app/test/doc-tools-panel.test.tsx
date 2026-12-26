// The tool panel of an open document (rwr-doc-tools-panel, V13 fidelity): canvas v95, project/Document.dc.html. A vertical
// "In this doc" list of seven tools (References n queued, Find sources, Coverage n open, Topics, History n changes, Details,
// Export) beside a panel with a title, a "this document" tag and a blurb. Against the shared fakes the e2e stub runs:
// documents + references + gaps (e2e/refs-fake.mjs, which serves the gaps routes) and changes (e2e/changes-fake.mjs).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { App } from "../src/App";
import { InThisDoc, DOC_TABS, badgeText, TOOL_KEY } from "../src/screens/document-editor/InThisDoc";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { uid } from "../e2e/docs-fake.mjs";
import { createChangesFake } from "../e2e/changes-fake.mjs";
import { CPU, createRefsFake, PEOPLE, S_NEW } from "../e2e/refs-fake.mjs";

const fake = createRefsFake({ now: () => Date.now() });
const chg = createChangesFake({ docs: fake as any, now: () => Date.now() });
const MARK = "PRIVATE-TOOLS-TITLE-5521";
const href = (p: string) => "/documents/d/" + uid(p);
const ORDER = ["References", "Find sources", "Coverage", "Topics", "History", "Details", "Export"];

// hold: the first read of the To place queue is answered with what the queue held THEN, but only after `hold.release()` (a slow first read)
function stub(hold?: { used: boolean; p: Promise<void> }) {
  setFetcher(async (u, init) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
    const path = u.split("?")[0];
    const me = PEOPLE.alice;
    if (path === "/workbench/workspace/whoami") return j({ subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (path === "/workbench/auth/me") return j({ mode: "forward-auth", kind: "user", subject_sub: me.sub });
    if (path === "/workbench/settings") return j({ settings: [] });
    if (path === "/workbench/documents/changes") { const c = chg.handle("alice", method, u); return j(c!.body, c!.status); }
    if (hold && !hold.used && method === "GET" && path === "/workbench/contract/documents/pending-refs") {
      hold.used = true;
      const late = fake.handle("alice", method, u, body ?? {});
      await hold.p;
      return j(late!.body, late!.status);
    }
    const r = fake.handle("alice", method, u, body ?? {});
    if (r) return j(r.body, r.status);
    if (path === "/workbench/contract/sessions") return j({ sessions: [] });
    if (path === "/workbench/intake/jobs") return j({ jobs: [] });
    if (path === "/workbench/contract/cleanup/sources") return j({ sources: [], total: 0 });
    if (path === "/workbench/contract/cleanup/reopen-candidates") return j({ candidates: [] });
    return j({ error: "not found" }, 404);
  });
}
// n queued cites, n open gaps and n open changes on the one document (planted straight into the fakes)
function plantCounts(q: number, g: number, c: number) {
  const st = fake.state();
  st.pending.clear();
  for (let i = 0; i < q; i++) {
    const rid = `9e${String(i).padStart(6, "0")}-0000-4000-8000-${String(i).padStart(12, "0")}`;
    st.pending.set(rid, { id: rid, owner: "u-alice", path: CPU, source_id: S_NEW, claim_id: null, section: "", quote: "", added_from: "source", created_at: new Date(Date.now() + i * 1000).toISOString() });
  }
  for (let i = 0; i < g; i++) fake.handle("alice", "POST", "/workbench/contract/gaps", { path: CPU, text: `ALPHA gap number ${i}`, origin: "user" });
  for (let i = 0; i < c; i++) chg.plant("alice", { path: CPU, title: `ALPHA change ${i}`, kind: "chat" });
}
const openDoc = async () => {
  window.history.pushState({}, "", href(CPU) + (window.location.search || ""));
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("doc-editor").querySelector(".cm-content")).toBeTruthy());
  await waitFor(() => expect(screen.getByTestId("doc-version").textContent).toMatch(/^v\d/));
};
const badge = (id: string) => screen.queryByTestId(`dbadge-${id}`)?.textContent ?? null;

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); fake.reset(); chg.reset();
  window.localStorage.clear(); window.sessionStorage.clear();
  window.history.pushState({}, "", "/");
  stub();
});
afterEach(() => { vi.restoreAllMocks(); });

describe("the list: exactly the artboard's seven tools, in its order", () => {
  it("names seven tools in the canvas order (References, Find sources, Coverage, Topics, History, Details, Export)", async () => {
    await openDoc();
    const aside = screen.getByLabelText("Document tools");
    expect(aside.tagName).toBe("ASIDE");
    expect(within(aside).getByText("In this doc")).toBeTruthy();
    const tabs = within(aside).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent!.replace(/\s*\d+\+?\s*(queued|open|changes?)$/, ""))).toEqual(ORDER);
    expect(DOC_TABS.map((t) => t.label)).toEqual(ORDER);
    expect(within(aside).getByRole("tablist").getAttribute("aria-orientation")).toBe("vertical");
  });
  it("has no Refine tab and no 'not built yet' text anywhere in the tool area", async () => {
    await openDoc();
    const aside = screen.getByLabelText("Document tools");
    expect(within(aside).queryByRole("tab", { name: /refine/i })).toBeNull();
    expect(screen.queryByTestId("dtab-refine")).toBeNull();
    for (const t of within(aside).getAllByRole("tab")) {
      fireEvent.click(t);
      expect(aside.textContent).not.toMatch(/not built yet/i);
    }
  });
  it("no dead link to Refine is left in the app source (the tab id, its placeholder text)", () => {
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(d + "/" + e.name) : /\.(tsx?|css)$/.test(e.name) ? [d + "/" + e.name] : []));
    const hits = walk("src").filter((f) => /["']refine["']\s*[,|}\]]|dtab-refine|is not built yet\./.test(readFileSync(f, "utf8").split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n")));
    // changes-data / review-data name Refine as the ORIGIN of a change (a word), not a tab; only the strip's own ids matter here
    expect(hits.filter((f) => /document-editor\/(InThisDoc|DocEditor|DetailsTab)/.test(f))).toEqual([]);
  });
});

describe("the panel header: title, 'this document' tag and blurb above the body, for every tool", () => {
  it("each of the seven shows its own title, the tag and a blurb, then its body", async () => {
    await openDoc();
    const aside = screen.getByLabelText("Document tools");
    for (const [i, name] of ORDER.entries()) {
      fireEvent.click(within(aside).getAllByRole("tab")[i]);
      const head = await screen.findByTestId("dhead");
      expect(within(head).getByRole("heading").textContent).toBe(name);
      expect(within(head).getByText("this document")).toBeTruthy();
      expect(screen.getByTestId("dhead-blurb").textContent!.length).toBeGreaterThan(40);
      const panel = within(aside).getByRole("tabpanel");
      // the header comes before the body in the page
      expect(head.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });
  it("copies the canvas words for the blurbs", () => {
    const by = Object.fromEntries(DOC_TABS.map((t) => [t.id, t.will]));
    expect(by.references).toBe("Cites you gathered from anywhere wait here until you place each one where it belongs. Click a title to open the source at its section. Lock this document (top right) so cites from Search and the Library land here.");
    expect(by.find).toBe("Searches the topics this document touches, leaving out what it already cites. Results stay under the box.");
    expect(by.coverage).toBe("What this document still needs. Tick gaps, then research them together as one run, or press Research it on one. Covered gaps rotate out by themselves.");
    expect(by.topics).toBe("Topics this document touches through its sources, and nearby topics those sources connect to. To check a sentence of yours, highlight it and choose Ground this: the library is searched first.");
    expect(by.history).toBe("Like git: every change is a commit, snapshots are named versions, and changes suggested by chat, research or Refine (the highlight toolbar) wait for you to review and merge. Nothing is ever overwritten: restoring or merging always makes a new version.");
    expect(by.details).toBe("Facts about this document, worked out from its text and what it cites. Click any line to go to the place it comes from.");
    expect(by.export).toBe("Every export records the version it came from, so you can re-export that version later without touching the current text.");
  });
});

describe("References ends without a search box; Find sources holds it", () => {
  it("the References panel has no search field or Find button; Find sources has them and they still search", async () => {
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("refs-tab")).toBeTruthy());
    expect(screen.queryByTestId("find-q")).toBeNull();
    expect(screen.queryByTestId("find-go")).toBeNull();
    fireEvent.click(screen.getByTestId("dtab-find"));
    await waitFor(() => expect(screen.getByTestId("find-q")).toBeTruthy());
    expect(screen.queryByTestId("cited-list")).toBeNull();
    fireEvent.change(screen.getByTestId("find-q"), { target: { value: "ALPHA" } });
    fireEvent.click(screen.getByTestId("find-go"));
    await waitFor(() => expect(screen.getByTestId("find-results")).toBeTruthy());
    expect(within(screen.getByTestId("find-results")).getAllByTestId("find-row").length).toBeGreaterThan(0);
  });
  it("a tool you leave is closed: results and an open confirm do not wait for you in the tool you left, but the search words are kept for the document (rwr-doc-find-tool, R3: moved from 'the draft is gone')", async () => {
    plantCounts(2, 0, 0);
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("toplace-list")).toBeTruthy());
    const ref = within(screen.getByTestId("toplace-list")).getAllByTestId("toplace-row")[0].getAttribute("data-id")!;
    fireEvent.click(screen.getByTestId(`toplace-remove-${ref}`));
    await waitFor(() => expect(screen.getByTestId(`confirm-${ref}`)).toBeTruthy());
    fireEvent.click(screen.getByTestId("dtab-find"));
    fireEvent.change(await screen.findByTestId("find-q"), { target: { value: "ALPHA-DRAFT" } });
    fireEvent.click(screen.getByTestId("dtab-references"));
    await waitFor(() => expect(screen.getByTestId("toplace-list")).toBeTruthy());
    expect(screen.queryByTestId(`confirm-${ref}`)).toBeNull();
    fireEvent.click(screen.getByTestId("dtab-find"));
    expect((await screen.findByTestId("find-q") as HTMLInputElement).value).toBe("ALPHA-DRAFT"); // kept per document, no longer a draft that is lost
    expect(screen.queryByTestId(`confirm-${ref}`)).toBeNull();
  });
});

describe("the badges read the real numbers (0, 1, typical, large)", () => {
  it("formats: the number at 0 too (the canvas shows '0 queued'), up to 99, '99+' beyond, nothing only while unknown", () => {
    expect([0, 1, 4, 7, 99, 100, 250].map(badgeText)).toEqual(["0", "1", "4", "7", "99", "99+", "99+"]);
    expect(badgeText(null)).toBeNull();
    expect(badgeText(undefined)).toBeNull();
  });
  const SIZES: [string, number, number, number, string[]][] = [
    ["none", 0, 0, 0, ["0", "0", "0"]],
    ["one", 1, 1, 1, ["1", "1", "1"]],
    ["typical", 6, 4, 2, ["6", "4", "2"]],
    ["seven", 7, 7, 7, ["7", "7", "7"]],
    ["99", 99, 99, 99, ["99", "99", "99"]],
    ["100", 100, 100, 100, ["99+", "99+", "99+"]],
  ];
  for (const [name, q, g, c, want] of SIZES) {
    it(`${name}: ${q} queued, ${g} open gaps, ${c} open changes`, async () => {
      plantCounts(q, g, c);
      await openDoc();
      await waitFor(() => expect(badge("coverage")).toBe(want[1]));
      await waitFor(() => expect(badge("history")).toBe(want[2]));
      await waitFor(() => expect(badge("references")).toBe(want[0]));
      // the word after the number, as the canvas has it: "n queued", "n open", "n changes"
      expect(screen.getByTestId("dtab-references").textContent).toMatch(new RegExp(`${want[0].replace("+", "\\+")} queued$`));
      expect(screen.getByTestId("dtab-coverage").textContent).toMatch(new RegExp(`${want[1].replace("+", "\\+")} open$`));
      expect(screen.getByTestId("dtab-history").textContent).toMatch(c === 1 ? /1 change$/ : new RegExp(`${want[2].replace("+", "\\+")} changes$`));
      expect(screen.queryByTestId("dbadge-find")).toBeNull();
      expect(screen.queryByTestId("dbadge-details")).toBeNull();
    });
  }
  it("the References number follows the queue when a cite is removed from To place (not only on first load)", async () => {
    plantCounts(3, 0, 0);
    await openDoc();
    await waitFor(() => expect(badge("references")).toBe("3"));
    await waitFor(() => expect(screen.getByTestId("toplace-list")).toBeTruthy());
    fireEvent.click(screen.getAllByText("Remove")[0]);
    fireEvent.click(await screen.findByTestId("confirm-yes"));
    await waitFor(() => expect(badge("references")).toBe("2"));
  });
});

describe("the choice of tool is kept per document, per person, and survives a reload", () => {
  it("choosing a tool puts it in the address of this document; opening that address again opens the same tool", async () => {
    await openDoc();
    fireEvent.click(screen.getByTestId("dtab-history"));
    await waitFor(() => expect(window.location.search).toBe(`?${TOOL_KEY}=history`));
    expect(window.location.pathname).toBe(href(CPU));
    cleanup();
    render(<App />); // a reload: same address
    await waitFor(() => expect(screen.getByTestId("dtab-history").getAttribute("aria-selected")).toBe("true"));
    expect(screen.getByTestId("dhead").textContent).toMatch(/History/);
  });
  it("an unknown or stale tool in the address falls back to References", async () => {
    window.history.pushState({}, "", href(CPU) + `?${TOOL_KEY}=refine`);
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("doc-editor").querySelector(".cm-content")).toBeTruthy());
    expect(screen.getByTestId("dtab-references").getAttribute("aria-selected")).toBe("true");
  });
});

describe("house rules", () => {
  it("a private title is nowhere in the page title or in browser storage", async () => {
    const d = fake.db().docs.get(CPU)!;
    d.title = MARK;
    await openDoc();
    for (const t of ORDER) fireEvent.click(screen.getByRole("tab", { name: new RegExp("^" + t) }));
    expect(document.title).not.toMatch(MARK);
    expect(JSON.stringify({ ...window.localStorage })).not.toMatch(MARK);
    expect(JSON.stringify({ ...window.sessionStorage })).not.toMatch(MARK);
    expect(window.location.search).not.toMatch(MARK);
  });
  it("no select or datalist in the tool area on any of the seven tools", async () => {
    await openDoc();
    const aside = screen.getByLabelText("Document tools");
    for (const t of within(aside).getAllByRole("tab")) { fireEvent.click(t); expect(aside.querySelector("select, datalist")).toBeNull(); }
  });
  it("source scan: no <select> or <datalist> in the document-editor screens", () => {
    for (const f of readdirSync("src/screens/document-editor")) expect(readFileSync("src/screens/document-editor/" + f, "utf8")).not.toMatch(/<select[\s>]|<datalist[\s>]/);
  });
  it("the styles hold the 440 px aside and the vertical list, and keep the panel inside at 400 px", () => {
    const css = readFileSync("src/styles.css", "utf8");
    expect(css).toMatch(/\.doc-cols\s*\{[^}]*440px/);
    expect(css).toMatch(/\.doc-tools-list\s*\{[^}]*flex-direction:\s*column/);
    expect(css).toMatch(/@media \(max-width: 1000px\)[\s\S]*?\.doc-side\s*\{[^}]*flex-direction:\s*column/);
    expect(css).toMatch(/\.doc-tools-main\s*\{[^}]*min-width:\s*0/);
  });
  it("the strip is keyboard-driven: Arrow Up/Down (vertical list), Home and End move between the seven tools, one tab stop", () => {
    render(<InThisDoc />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.length).toBe(7);
    expect(tabs.filter((t) => t.tabIndex === 0).length).toBe(1);
    tabs[0].focus();
    fireEvent.keyDown(tabs[0], { key: "ArrowDown" });
    expect(document.activeElement).toBe(tabs[1]);
    fireEvent.keyDown(tabs[1], { key: "End" });
    expect(document.activeElement).toBe(tabs[6]);
    fireEvent.keyDown(tabs[6], { key: "ArrowDown" });
    expect(document.activeElement).toBe(tabs[0]);
    fireEvent.keyDown(tabs[0], { key: "ArrowUp" });
    expect(document.activeElement).toBe(tabs[6]);
  });
});

describe("the tabs are linked to their panel (aria-controls)", () => {
  it("every tab names the panel it controls; the open tab's panel is that element, and is labelled by the tab", async () => {
    await openDoc();
    const aside = screen.getByLabelText("Document tools");
    for (const t of within(aside).getAllByRole("tab")) {
      fireEvent.click(t);
      const id = t.getAttribute("aria-controls");
      expect(id, `${t.textContent} names its panel`).toBeTruthy();
      const panel = within(aside).getByRole("tabpanel");
      expect(panel.id).toBe(id);
      expect(panel.getAttribute("aria-labelledby")).toBe(t.id);
    }
  });
});

describe("a late first read of the queue never overwrites a newer count", () => {
  it("References 3 queued, one removed (2), then the slow first read (3) lands: the number stays 2", async () => {
    plantCounts(3, 0, 0);
    let release!: () => void;
    const hold = { used: false, p: new Promise<void>((r) => { release = r; }) };
    stub(hold);
    // open on Details so the only read of the queue at open is the editor's own (the first, held one)
    window.history.pushState({}, "", href(CPU) + `?${TOOL_KEY}=details`);
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("doc-editor").querySelector(".cm-content")).toBeTruthy());
    expect(hold.used).toBe(true);
    fireEvent.click(screen.getByTestId("dtab-references"));
    await waitFor(() => expect(badge("references")).toBe("3"));
    await waitFor(() => expect(screen.getByTestId("toplace-list")).toBeTruthy());
    fireEvent.click(screen.getAllByText("Remove")[0]);
    fireEvent.click(await screen.findByTestId("confirm-yes"));
    await waitFor(() => expect(badge("references")).toBe("2"));
    release();
    await new Promise((r) => setTimeout(r, 60));
    expect(badge("references")).toBe("2");
  });
});

// the colours and the frame of canvas v116 (project/Document.dc.html), read from the style sheets with var() resolved through the light tokens
describe("the tool area matches the canvas: colours, frame, label, rows", () => {
  const css = readFileSync("src/styles.css", "utf8");
  const tokens = readFileSync("src/theme/tokens.css", "utf8");
  const light = Object.fromEntries([...tokens.split("@media")[0].matchAll(/--([\w-]+):\s*(#[0-9a-f]{3,8})\s*;/gi)].map((m) => [m[1], m[2].toLowerCase()]));
  const rule = (sel: string) => {
    const i = css.indexOf("\n" + sel + " {");
    const m = i < 0 ? null : css.slice(i).match(/\{([^}]*)\}/);
    expect(m, `a rule for ${sel}`).toBeTruthy();
    return Object.fromEntries(m![1].split(";").map((d) => d.trim()).filter(Boolean).map((d) => [d.slice(0, d.indexOf(":")).trim(), d.slice(d.indexOf(":") + 1).trim()]));
  };
  const colour = (v: string) => (v ?? "").replace(/var\(--([\w-]+)\)/g, (_, n) => light[n] ?? `?${n}`).match(/#[0-9a-f]{6}/i)?.[0].toLowerCase();
  it("list column #fffaf0, selected tool #fbf1df, panel header #fffcf6, hairlines #f0e2c4", () => {
    const wrap = rule(".doc-tools-list-wrap");
    expect(colour(wrap.background)).toBe("#fffaf0");
    expect(colour(wrap["border-right"])).toBe("#f0e2c4");
    expect(colour(rule(".doc-tools-list .tool.toolon").background)).toBe("#fbf1df");
    const head = rule(".doc-tool-head");
    expect(colour(head.background)).toBe("#fffcf6");
    expect(colour(head["border-bottom"])).toBe("#f0e2c4");
  });
  it("the three new tokens have a dark twin in both dark blocks", () => {
    for (const n of ["tool-list", "tool-head", "tool-hair"]) expect((tokens.match(new RegExp("--" + n + ":", "g")) ?? []).length).toBe(3);
  });
  it("the aside is a flat pane with a left border only, not a rounded card", () => {
    const side = rule(".doc-side");
    expect(side["border-left"]).toMatch(/^1px solid var\(--line\)$/);
    expect(side.border).toBe("0");
    expect(side["border-radius"]).toBe("0");
  });
  it("the label holds one line, words are not broken mid-word, rows are not forced taller than the canvas's 32 px", () => {
    expect(rule(".doc-tools-list-wrap > .doc-tools-lab")["white-space"]).toBe("nowrap");
    const tool = rule(".doc-tools-list .tool");
    expect(tool["overflow-wrap"]).toBeUndefined();
    expect(tool["word-break"]).toBeUndefined();
    expect(tool["min-height"]).toBeUndefined();
    expect(tool["min-width"]).toBe("min-content"); // a bold word wider than the 64 px stays whole: the pill grows instead of the word breaking
  });
});

// THE FIDELITY BAR, source side (fix round 2): the same table the lab reads from the browser (e2e/editor.e2e.mjs, "fidelity bar"), here read from
// styles.css where jsdom cannot resolve a layout. Expected values are the canvas v116 artboard's (project/Document.dc.html lines 36-48 and 164-176).
describe("the fidelity bar: every box and type property of the tool area equals the canvas", () => {
  const css = readFileSync("src/styles.css", "utf8");
  const decls = (sel: string) => {
    const i = css.indexOf("\n" + sel + " {");
    expect(i, `a rule for ${sel}`).toBeGreaterThanOrEqual(0);
    const body = css.slice(i).match(/\{([^}]*)\}/)![1];
    return Object.fromEntries(body.split(";").map((d) => d.trim()).filter(Boolean).map((d) => [d.slice(0, d.indexOf(":")).trim(), d.slice(d.indexOf(":") + 1).trim()]));
  };
  const BAR: [string, Record<string, string>][] = [
    [".doc-cols", { "grid-template-columns": "minmax(0, 1fr) 440px" }],
    [".doc-tools-list-wrap", { width: "76px", padding: "10px 0", gap: "2px", "align-items": "center", "flex-direction": "column", "border-right": "1px solid var(--tool-hair)", background: "var(--tool-list)" }],
    [".doc-tools-lab", { "font-size": "11px", "letter-spacing": "0.08em", "text-transform": "uppercase", color: "var(--amber-text)", "text-align": "center" }],
    [".doc-tools-list-wrap > .doc-tools-lab", { "font-size": "9px", "white-space": "nowrap" }],
    [".doc-tools-list .tool", { width: "64px", padding: "8px 0", "border-radius": "8px", gap: "2px", "font-size": "11px", color: "var(--amber-text)", "flex-direction": "column", "align-items": "center", "text-align": "center" }],
    [".doc-tools-list .tool.toolon", { background: "var(--amber-soft)", "font-weight": "600" }],
    [".doc-tools-list .tool .count", { "font-size": "12px", color: "var(--muted)", margin: "0" }],
    [".doc-tool-head", { padding: "14px 16px 12px", gap: "8px", "border-bottom": "1px solid var(--tool-hair)", background: "var(--tool-head)", "flex-direction": "column" }],
    [".doc-tool-title", { gap: "8px", "align-items": "baseline" }],
    [".doc-tool-title h2", { "font-size": "15px", "font-weight": "600" }],
    [".doc-tool-tag", { "font-size": "11px" }],
    [".doc-side", { "border-left": "1px solid var(--line)", "border-radius": "0", border: "0" }],
  ];
  for (const [sel, want] of BAR) {
    it(`${sel} holds ${Object.keys(want).join(", ")}`, () => {
      const d = decls(sel);
      for (const [k, v] of Object.entries(want)) expect(d[k], `${sel} { ${k} }`).toBe(v);
    });
  }
  it("the header keeps the canvas's always-present empty buttons row: a zero-height item after the blurb, so one more 8px gap (header 8px taller than its content)", () => {
    const i = css.indexOf("\n.doc-tool-head::after {");
    expect(i, "a ::after rule on the panel header").toBeGreaterThanOrEqual(0);
    expect(css.slice(i).match(/\{([^}]*)\}/)![1].replace(/\s/g, "")).toBe('content:"";');
    expect(decls(".doc-tool-head").gap).toBe("8px");
    expect(decls(".doc-tool-head").padding).toBe("14px 16px 12px");
  });
  it("the gap between tool rows is 2px", () => {
    expect(decls(".doc-tools-list").gap).toBe("2px");
    expect(decls(".doc-tools-list")["flex-direction"]).toBe("column");
  });
  it("type: nothing in the tool area sets its own line-height, font-family or letter-spacing (the canvas inherits 1.45 and the sans face); the count may wrap", () => {
    expect(decls("body")["line-height"]).toBe("1.45");
    expect(decls("body")["font-family"]).toBe("var(--font-sans)");
    for (const sel of [".doc-tools-list .tool", ".doc-tools-list .tool.toolon", ".doc-tools-list .tool .count", ".doc-tool-head", ".doc-tool-title", ".doc-tool-title h2", ".doc-tool-head p", ".doc-tools-list-wrap", ".doc-tools-main"]) {
      const d = decls(sel);
      for (const k of ["line-height", "font-family", "letter-spacing", "text-transform"]) expect(d[k], `${sel} { ${k} }`).toBeUndefined();
      if (sel !== ".doc-tools-list .tool .count") expect(d["white-space"], `${sel} { white-space }`).toBeUndefined();
    }
    // the shared .count is nowrap; on the canvas the count in a tool is plain text that wraps ("99+ queued" on two lines)
    expect(decls(".doc-tools-list .tool .count")["white-space"]).toBe("normal");
    expect(decls(".doc-tools-list .tool").font).toBe("inherit");
    // the count's own face is the mono of the shared .count rule (canvas .count); it is not overridden here
    expect(decls(".count")["font-family"]).toBe("var(--font-mono)");
  });
  it("the label's padding below is 6px, the tag is pushed right, the blurb is the 12px muted meta text", () => {
    expect(decls(".doc-tools-list-wrap > .doc-tools-lab").padding).toMatch(/^0 \d+px 6px$/);
    expect(decls(".doc-tool-tag")["margin-left"]).toBe("auto");
    expect(decls(".meta")["font-size"]).toBe("12px");
    expect(decls(".meta").color).toBe("var(--muted)");
  });
});
