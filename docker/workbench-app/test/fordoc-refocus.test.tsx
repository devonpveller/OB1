// rwr-fordoc-refocus: For my document draws the document's real topics and pages by their connections, and a click re-focuses on the node.
// Fixtures of VARYING size (0, 1, 3, 7, 12 and 15 topics; 1 to 10 cited items each). Same back end as test/fordoc.test.tsx (the shared fakes).
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { App } from "../src/App";
import { ForDocument } from "../src/screens/library/ForDocument";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { titles } from "../src/lib/recent";
import { createFake, PEOPLE } from "../e2e/docs-fake.mjs";
import { createGapsFake } from "../e2e/gaps-fake.mjs";
import { createLibraryFake } from "../e2e/library-fake.mjs";

const NOW = Date.now();
const docs = createFake({ now: () => NOW });
const gaps = createGapsFake({ ownsDocument: (w, p) => docs.db().docs.get(p)?.owner === w.sub, isListed: (_w, p) => docs.db().docs.has(p), now: () => NOW });
const lib = createLibraryFake({ docs, now: () => NOW });
const CPU = "documents/k-a/Hardware/cpu.md";
const A = PEOPLE.alice, B = PEOPLE.bob;
const sid = (i: number, j: number) => `c0de0000-0000-4000-8000-${String(i).padStart(6, "0")}${String(j).padStart(6, "0")}`;
let who: "alice" | "bob" = "alice";
let seen: { method: string; url: string }[] = [];
let holdClaims: Promise<void> | null = null;
let failClaims = false;

type Shape = { cited: number; near: number }[];
const hub = (slug: string, title: string, links: { kind: string; id: string }[]) => ({ centre: { slug, title, page_class: "entity", in_degree: 3, lifecycle: null }, seeds: links.map((l) => "content/source/" + l.id), links, sources: 4, thin: false, contested: false, contested_claims: [], why: [] });
function plant(shape: Shape) {
  const hubs = shape.map((s, i) => {
    const links = Array.from({ length: s.cited }, (_, j) => ({ kind: "source", id: sid(i, j) }));
    links.forEach((l, j) => gaps.plantSourceTitle(l.id, `Source ${i}.${j}`, A.sub));
    gaps.plantPage({ id: "pages/t" + i, title: "Topic " + i, links: Array.from({ length: s.near }, (_, m) => `pages/t${i}-n${m}`) });
    for (let m = 0; m < s.near; m++) gaps.plantPage({ id: `pages/t${i}-n${m}`, title: `Near ${i}.${m}`, links: [] });
    return hub("pages/t" + i, "Topic " + i, links);
  });
  gaps.plantHubs(A, CPU, hubs);
}
function wire() {
  setFetcher(async (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    seen.push({ method, url });
    const j = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    const p = url.split("?")[0];
    const me = PEOPLE[who];
    if (p === "/workbench/workspace/whoami") return j(200, { subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (p === "/workbench/auth/me") return j(200, { mode: "forward-auth", signed_in: true, kind: "user", subject_sub: me.sub, name: me.name });
    if (p === "/workbench/intake/jobs") return j(200, { jobs: [] });
    if (p === "/workbench/contract/cleanup/sources") return j(200, { sources: [], total: 0 });
    if (p === "/workbench/contract/cleanup/reopen-candidates") return j(200, { candidates: [] });
    if (p === "/workbench/contract/claims") { if (holdClaims) await holdClaims; if (failClaims) return j(500, { error: "HOSTILE-CLAIMS" }); }
    const g = gaps.handle(me, method, url, body ?? {});
    if (g) return j(g.status, g.body);
    if (p === "/workbench/contract/sessions") return j(200, { sessions: [] });
    const r = lib.handle(who, method, url, body) ?? docs.handle(who, method, url, body);
    if (!r) return j(404, { error: `no fake for ${method} ${url}` });
    return j(r.status, r.body);
  });
}
async function boot(shape: Shape, far: 1 | 2 = 1, pre?: () => void) {
  cleanup(); clearRequestLog(); resetState(); titles.clear();
  lib.reset(); docs.reset(); gaps.reset(); who = "alice"; seen = []; holdClaims = null; failClaims = false;
  window.localStorage.clear(); window.sessionStorage.clear();
  plant(shape);
  lib.plantAccount("alice", "ui.locked_document", CPU); lib.plantAccount("alice", "library.how_far_out", far);
  pre?.();
  window.history.pushState({}, "", "/library/for-document");
  wire();
  render(<App />);
  if (shape.length === 0) await screen.findByTestId("fd-empty");
  else await waitFor(() => expect(screen.getByTestId("fd").getAttribute("data-ready")).toBe("true"));
}
const nodes = (kind?: string) => Array.from(document.querySelectorAll<HTMLElement>('[data-testid="fd-node"]')).filter((n) => !kind || n.getAttribute("data-kind") === kind);
const edges = (cls?: string) => Array.from(document.querySelectorAll<SVGElement>('[data-testid="fd-edge"]')).filter((n) => !cls || n.getAttribute("data-edge") === cls);
const pos = (n: HTMLElement) => { const c = n.querySelector("circle,rect")!; return `${n.getAttribute("data-key")}@${c.getAttribute("x") ?? ""}/${c.getAttribute("cx") ?? ""}/${c.getAttribute("y") ?? ""}/${c.getAttribute("cy") ?? ""}`; };
const nodeNamed = (t: string) => nodes().find((n) => n.getAttribute("aria-label")!.startsWith(t))!;
afterEach(() => { cleanup(); });
beforeEach(() => { who = "alice"; });

describe("acceptance 1: the picture follows the data (topics 0, 1, 3, 7, 12, 15)", () => {
  for (const n of [0, 1, 3, 7, 12, 15]) {
    it(`${n} topics with 1 to 4 cited items each: ${Math.min(n, 12)} topic nodes, the cited nodes the data has, ${Math.max(0, n - 12)} counted not drawn`, async () => {
      const shape: Shape = Array.from({ length: n }, (_, i) => ({ cited: (i % 4) + 1, near: 0 }));
      await boot(shape);
      if (n === 0) { expect(screen.queryByTestId("fd-graph")).toBeNull(); return; }
      expect(nodes("topic")).toHaveLength(Math.min(n, 12));
      // the cited items of the topics DRAWN (cited items under a topic beyond the cap are not drawn)
      expect(nodes("cited")).toHaveLength(shape.slice(0, 12).reduce((s, x) => s + x.cited, 0));
      expect(screen.getByTestId("fd-count").textContent).toMatch(new RegExp(n > 12 ? `${n - 12} more not drawn` : `^${n} ${n === 1 ? "topic" : "topics"}`));
      // each topic has one grey 'belongs to' line per cited item and each cited item one amber line from the document
      expect(edges("cites")).toHaveLength(nodes("cited").length);
      expect(edges("belongs")).toHaveLength(nodes("cited").length);
    });
  }
  it("two documents with different cited counts under the same topics are different pictures (not a fixed + shape)", async () => {
    await boot([{ cited: 1, near: 0 }, { cited: 1, near: 0 }, { cited: 1, near: 0 }, { cited: 1, near: 0 }]);
    const a = nodes().map((n) => pos(n)).join();
    await boot([{ cited: 6, near: 0 }, { cited: 2, near: 0 }, { cited: 9, near: 0 }, { cited: 3, near: 0 }]);
    expect(nodes("cited")).toHaveLength(20);
    expect(nodes().map((n) => pos(n)).join()).not.toBe(a);
  });
  it("2 steps: the near pages the data has are drawn next to their topic (1 step draws none), nothing past 2 steps", async () => {
    await boot([{ cited: 2, near: 5 }, { cited: 1, near: 1 }, { cited: 3, near: 0 }], 2);
    await waitFor(() => expect(nodes("near")).toHaveLength(6));
    expect(edges("link")).toHaveLength(6);
    expect(Math.max(...nodes().map((n) => Number(n.getAttribute("data-hop"))))).toBe(2);
  });
});

describe("acceptance 2: a click re-focuses on the node, non-neighbours dim, typed lines between visible items", () => {
  const shape: Shape = [{ cited: 3, near: 2 }, { cited: 1, near: 0 }, { cited: 5, near: 4 }];
  it("nothing is dimmed until a node is picked; picking a cited item dims everything except it and its topic, and the panel lists its topic", async () => {
    await boot(shape, 2);
    await waitFor(() => expect(nodes("near")).toHaveLength(6));
    expect(nodes().filter((n) => n.getAttribute("data-dim") === "true")).toHaveLength(0);
    fireEvent.click(nodeNamed("Source 0.1"));
    const lit = nodes().filter((n) => n.getAttribute("data-dim") === "false").map((n) => n.getAttribute("aria-label")!.split(" (")[0]).sort();
    expect(lit).toEqual(["Source 0.1", "Topic 0"]);
    expect(nodes().filter((n) => n.getAttribute("data-dim") === "true")).toHaveLength(nodes().length - 2);
    const list = within(screen.getByTestId("fd-nbrs")).getAllByTestId("fd-nbr");
    expect(list.map((b) => b.textContent)).toEqual(["Topic 0 topic"]);
    // the lines that do not touch it are dimmed; the ones that do are not
    for (const e of edges()) expect(e.classList.contains("fd-dim"), e.getAttribute("data-from") + ">" + e.getAttribute("data-to")).toBe(e.getAttribute("data-from") !== "cited:source:" + sid(0, 1) && e.getAttribute("data-to") !== "cited:source:" + sid(0, 1));
  });
  it("picking a topic lights its cited items and near pages, and a different topic lights a different set (the focus is the data's, not a constant)", async () => {
    await boot(shape, 2);
    await waitFor(() => expect(nodes("near")).toHaveLength(6));
    const litOf = () => nodes().filter((n) => n.getAttribute("data-dim") === "false").length;
    fireEvent.click(nodeNamed("Topic 0")); expect(litOf()).toBe(1 + 3 + 2);
    fireEvent.click(nodeNamed("Topic 1")); expect(litOf()).toBe(1 + 1 + 0);
    fireEvent.click(nodeNamed("Topic 2")); expect(litOf()).toBe(1 + 5 + 4);
  });
  it("a row in the panel re-focuses on that item; the trail grows, a crumb goes back, 'Your document' clears the focus", async () => {
    await boot(shape, 2);
    await waitFor(() => expect(nodes("near")).toHaveLength(6));
    fireEvent.click(nodeNamed("Topic 2"));
    expect(within(screen.getByTestId("fd-nbrs")).getAllByTestId("fd-nbr")).toHaveLength(9);
    fireEvent.click(within(screen.getByTestId("fd-nbrs")).getAllByTestId("fd-nbr").find((b) => /Near 2\.1/.test(b.textContent!))!);
    expect(screen.getByTestId("fd-detail").textContent).toMatch(/Near 2\.1/);
    expect(screen.getAllByTestId("fd-trail-step").map((b) => b.textContent)).toEqual(["Topic: Topic 2", "Page: Near 2.1"]);
    expect(nodes().filter((n) => n.getAttribute("data-dim") === "false")).toHaveLength(2);
    fireEvent.click(screen.getAllByTestId("fd-trail-step")[0]);
    expect(screen.getAllByTestId("fd-trail-step")).toHaveLength(1);
    expect(nodes().filter((n) => n.getAttribute("data-dim") === "false")).toHaveLength(10);
    fireEvent.click(screen.getByTestId("fd-trail-home"));
    expect(screen.queryByTestId("fd-trail")).toBeNull();
    expect(nodes().filter((n) => n.getAttribute("data-dim") === "true")).toHaveLength(0);
    expect(screen.getByTestId("fd-pick")).toBeTruthy();
  });
  it("the trail keeps to its one reserved row: only the last two steps are shown (earlier ones fold into an ellipsis) and a shown crumb still steps back", async () => {
    await boot(shape, 2);
    await waitFor(() => expect(nodes("near")).toHaveLength(6));
    fireEvent.click(nodeNamed("Topic 2"));
    fireEvent.click(within(screen.getByTestId("fd-nbrs")).getAllByTestId("fd-nbr").find((b) => /Near 2\.1/.test(b.textContent!))!);
    fireEvent.click(within(screen.getByTestId("fd-nbrs")).getAllByTestId("fd-nbr")[0]); // back to its topic: Topic 2 is in the trail already (it steps back)
    fireEvent.click(nodeNamed("Topic 0"));
    fireEvent.click(nodeNamed("Source 0.0"));
    const steps = screen.getAllByTestId("fd-trail-step");
    expect(steps).toHaveLength(2);
    expect(steps.map((b) => b.textContent)).toEqual(["Topic: Topic 0", "Cited: Source 0.0"]);
    expect(screen.getByTestId("fd-trail").textContent).toContain("…");
    fireEvent.click(steps[0]);
    expect(screen.getAllByTestId("fd-trail-step").map((b) => b.textContent)).toEqual(["Topic: Topic 2", "Topic: Topic 0"].slice(-2));
  });
  it("still 1 or 2 steps: at 1 step the focus lists no near pages, and nothing beyond 2 steps is ever read (depth stays 1)", async () => {
    await boot(shape, 1);
    fireEvent.click(nodeNamed("Topic 0"));
    expect(within(screen.getByTestId("fd-nbrs")).getAllByTestId("fd-nbr")).toHaveLength(3);
    expect(seen.filter((r) => /contract\/neighbours/.test(r.url))).toHaveLength(0);
    expect(screen.getByTestId("fd-detail").textContent).toMatch(/within 1 step/);
  });
  it("a typed line: two cited sources on one claim, one contradicting, draw a red dashed line between them when one is picked, and only then", async () => {
    await boot([{ cited: 3, near: 0 }], 1, () => {
      lib.plantPages([0, 1, 2].map((j) => ({ slug: "content/source/" + sid(0, j), title: `Source 0.${j}`, page_class: "source", links: [] })));
      lib.plantClaim("cl-1", "A claim"); lib.plantEdge("cl-1", sid(0, 0), "states"); lib.plantEdge("cl-1", sid(0, 1), "contradicts"); lib.plantEdge("cl-1", sid(0, 2), "corroborates");
    });
    expect(edges("contradicts")).toHaveLength(0);
    fireEvent.click(nodeNamed("Source 0.0"));
    await waitFor(() => expect(edges("contradicts")).toHaveLength(1));
    const e = edges("contradicts")[0];
    expect([e.getAttribute("data-from"), e.getAttribute("data-to")]).toEqual(["cited:source:" + sid(0, 0), "cited:source:" + sid(0, 1)]);
    expect(e.getAttribute("data-kind")).toBe("claim");
    expect(edges("same")).toHaveLength(1);
    const rows = within(screen.getByTestId("fd-nbrs")).getAllByTestId("fd-nbr");
    expect(rows.map((r) => r.textContent).sort()).toEqual(["Source 0.1 contradicts", "Source 0.2 same claim, supports", "Topic 0 topic"].sort());
    expect(document.body.textContent).not.toMatch(/A claim/); // the claim's own words are never drawn
    expect(seen.filter((r) => /contract\/claims/.test(r.url))).toHaveLength(1);
    fireEvent.click(nodeNamed("Source 0.2")); fireEvent.click(nodeNamed("Source 0.0"));
    expect(seen.filter((r) => r.url.includes("contract/claims?source_id=" + sid(0, 0)))).toHaveLength(1); // read once per item
  });
  it("a failed claims read says one fixed sentence, never the server's words, and draws no typed line", async () => {
    await boot([{ cited: 2, near: 0 }], 1, () => { failClaims = true; });
    fireEvent.click(nodeNamed("Source 0.0"));
    await waitFor(() => expect(screen.getByTestId("fd-typed-err")).toBeTruthy());
    expect(document.body.textContent).not.toMatch(/HOSTILE/);
    expect(edges("contradicts")).toHaveLength(0);
    expect(within(screen.getByTestId("fd-nbrs")).getAllByTestId("fd-nbr")).toHaveLength(1); // its topic is still listed
  });
  it("R4: the failed claims read says what happened, that nothing changed, and offers Try again, which reads once more and draws the lines", async () => {
    await boot([{ cited: 2, near: 0 }], 1, () => {
      failClaims = true;
      lib.plantPages([0, 1].map((j) => ({ slug: "content/source/" + sid(0, j), title: `Source 0.${j}`, page_class: "source", links: [] })));
      lib.plantClaim("cl-1", "A claim"); lib.plantEdge("cl-1", sid(0, 0), "states"); lib.plantEdge("cl-1", sid(0, 1), "contradicts");
    });
    fireEvent.click(nodeNamed("Source 0.0"));
    await waitFor(() => expect(screen.getByTestId("fd-typed-err").textContent).toMatch(/Nothing was changed/));
    failClaims = false;
    fireEvent.click(screen.getByTestId("fd-typed-retry"));
    await waitFor(() => expect(edges("contradicts")).toHaveLength(1));
    expect(screen.queryByTestId("fd-typed-err")).toBeNull();
    expect(seen.filter((r) => /contract\/claims/.test(r.url))).toHaveLength(2);
  });
  it("the topics are soft clouds (one per topic, behind the lines, not clickable), cited items are 16 px dots with the amber ring, a topic dot is 30 px", async () => {
    await boot([{ cited: 2, near: 1 }, { cited: 1, near: 0 }, { cited: 9, near: 0 }], 2);
    const clouds = Array.from(document.querySelectorAll('[data-testid="fd-cloud"]'));
    expect(clouds).toHaveLength(3);
    const r = clouds.map((c) => Number(c.getAttribute("r")));
    expect(r[0]).toBeGreaterThan(r[1]); expect(r[2]).toBeGreaterThan(r[0]);
    expect(clouds.every((c) => /^url\(#fd-cloud-[012]\)$/.test(c.getAttribute("fill")!))).toBe(true);
    expect(clouds.every((c) => c.closest("g")!.getAttribute("pointer-events") === "none")).toBe(true);
    expect(nodes("cited").every((n) => n.querySelector("circle")!.getAttribute("r") === "8")).toBe(true);
    expect(nodes("topic").every((n) => n.querySelector("circle")!.getAttribute("r") === "15")).toBe(true);
  });
  it("a claims answer that comes back after the person changed is dropped (bob never sees alice's lines)", async () => {
    await boot([{ cited: 2, near: 0 }], 1, () => {
      lib.plantPages([0, 1].map((j) => ({ slug: "content/source/" + sid(0, j), title: `Source 0.${j}`, page_class: "source", links: [] })));
      lib.plantClaim("cl-1", "A claim"); lib.plantEdge("cl-1", sid(0, 0), "states"); lib.plantEdge("cl-1", sid(0, 1), "contradicts");
    });
    cleanup();
    const view = render(<ForDocument subject={A.sub} whoAnswered />);
    await screen.findAllByTestId("fd-node");
    let release!: () => void; holdClaims = new Promise<void>((r) => { release = r; });
    fireEvent.click(nodeNamed("Source 0.0"));
    await waitFor(() => expect(seen.some((r) => /contract\/claims/.test(r.url))).toBe(true));
    who = "bob";
    view.rerender(<ForDocument subject={B.sub} whoAnswered />);
    release();
    await waitFor(() => expect(screen.queryByTestId("fd-reading")).toBeNull());
    expect(edges("contradicts")).toHaveLength(0);
    expect(document.body.textContent).not.toMatch(/Source 0|Topic 0/);
  });
});

describe("the key and the picture's box", () => {
  it("the key names every line style the canvas has, in its words", async () => {
    await boot([{ cited: 2, near: 1 }], 2);
    const words = within(screen.getByTestId("fd-keys")).getAllByRole("listitem").map((l) => l.textContent);
    expect(words).toEqual(["cited by your document", "supports", "contradicts", "same claim", "gap between two topics", "belongs to or links (a link between pages has no type)"]);
  });
  it("12 topics of 10 cited items and 8 near pages: every node inside the picture, the picture is one box, no scroll box in it", async () => {
    await boot(Array.from({ length: 12 }, () => ({ cited: 10, near: 8 })), 2);
    await waitFor(() => expect(nodes("near").length).toBeGreaterThan(0));
    const svg = screen.getByTestId("fd-graph");
    expect(svg.getAttribute("viewBox")).toBe("0 0 820 660");
    for (const n of nodes()) { const c = n.querySelector("circle,rect")!; const x = Number(c.getAttribute("cx") ?? c.getAttribute("x")), y = Number(c.getAttribute("cy") ?? c.getAttribute("y")); expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(820); expect(y).toBeGreaterThanOrEqual(0); expect(y).toBeLessThanOrEqual(660); }
  });
});
