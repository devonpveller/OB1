// Where the shared About dialog is opened from (rwr-pod-about): an idea (Ideas), a document (the writing surface: the highlight and the section it is in),
// a finished research run (Research) and an address (/podcasts?about=<kind>:<id>, which the Listen side panel's link and a report's link use).
// Each is checked against the screen's own fake back end; the podcasts routes (preview, teams, requests) are the Podcasts fake's, the same module the lab serves.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, act } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { App } from "../src/App";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { aboutHref, aboutSearch } from "../src/screens/podcasts/podcasts-data";
import { createFake as createIdeas } from "../e2e/ideas-fake.mjs";
import { createFake as createDocs, PEOPLE, uid } from "../e2e/docs-fake.mjs";
import { createRunsFake } from "../e2e/runs-fake.mjs";
import { createPrivateFake } from "../e2e/private-fake.mjs";
import { createFake as createPod } from "../e2e/podcasts-fake.mjs";

const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
let sent: { method: string; url: string; body: any }[] = [];
const previews = () => sent.filter((s) => s.url.endsWith("/podcasts/inputs-preview"));
const makes = () => sent.filter((s) => s.method === "POST" && s.url.endsWith("/podcasts/requests"));
const POD = /^\/workbench\/contract\/(podcasts|teams)/;

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); sent = [];
  document.documentElement.removeAttribute("data-theme");
  window.localStorage.clear(); window.sessionStorage.clear();
  window.history.pushState({}, "", "/");
});
afterEach(() => cleanup());

describe("Ideas: Discuss it as a podcast", () => {
  it("opens the dialog for the open idea, by its id, with its name; closing puts focus back on the button", async () => {
    const ideas = createIdeas();
    const pod = createPod();
    const A = ideas.people.alice.sub;
    const id = ideas.addIdea(A, { title: "Plan the CPU upgrade", summary: "move to a top part", status: "researched", created: ideas.iso(ideas.D), revisions: ["move to a top part"], jobs: [null], document: null, podcasts: [], user_sources: [], revAt: [ideas.iso(ideas.D)] });
    pod.seed.idea(pod.people.alice.sub, { id, title: "Plan the CPU upgrade" });
    const cid = pod.seed.claim(id, pod.people.alice.sub, { text: "A claim of the idea" });
    pod.seed.team(pod.people.alice.sub, { name: "Morning team" });
    setFetcher(async (u, init) => {
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      sent.push({ method, url: u, body });
      if (POD.test(u.split("?")[0])) { const a = pod.handle(method, u, body, "alice"); return j(a.body, a.status); }
      const a = ideas.handle(method, u, body, "alice");
      return j(a.body, a.status);
    });
    window.history.pushState({}, "", "/ideas");
    render(<App />);
    const btn = await screen.findByTestId("act-podcast");
    expect(btn.textContent).toBe("Discuss it as a podcast");
    btn.focus();
    fireEvent.click(btn);
    await screen.findByTestId("goes-count");
    expect(screen.getByTestId("about-name").textContent).toContain("Plan the CPU upgrade");
    expect(previews()[0].body).toEqual({ from: { kind: "idea", id }, options: { scope: "this" } });
    fireEvent.click(screen.getByTestId("tick-claim"));
    await waitFor(() => expect(previews()).toHaveLength(2));
    await waitFor(() => expect(screen.queryByTestId("goes-loading")).toBeNull());
    fireEvent.click(screen.getByTestId("about-make"));
    await waitFor(() => expect(makes()).toHaveLength(1));
    expect(makes()[0].body.options.chosen).toEqual([{ type: "claim", id: cid }]);
    await waitFor(() => expect(screen.queryByTestId("about-dialog")).toBeNull());
    expect(screen.getByTestId("toasts").textContent).toContain("It appears under Podcasts › In progress.");
    await waitFor(() => expect(document.activeElement).toBe(btn)); // rw-app-gate-under-load: the dialog gives the focus back when it is taken down (an effect cleanup, after the commit waitFor saw): wait for the focus itself
  });
});

describe("the writing surface: Discuss as a podcast", () => {
  it("takes the selected words and the section heading above the cursor when it opens", async () => {
    const docs = createDocs({ now: () => Date.now() });
    docs.reset();
    const pod = createPod();
    const CPU = "documents/k-a/Hardware/cpu.md";
    pod.seed.document(pod.people.alice.sub, { path: CPU, title: "ALPHA Upgrading the CPU", body: "ALPHA body of the CPU plan.\nSecond line.\n## Power\nlast words go here" });
    pod.seed.team(pod.people.alice.sub, { name: "Morning team" });
    const me = PEOPLE.alice;
    setFetcher(async (u, init) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      sent.push({ method, url: u, body });
      const path = u.split("?")[0];
      if (POD.test(path)) { const a = pod.handle(method, u, body, "alice"); return j(a.body, a.status); }
      if (path === "/workbench/workspace/whoami") return j({ subject_sub: me.sub, actor_sub: me.sub, name: me.name });
      if (path === "/workbench/auth/me") return j({ mode: "forward-auth", kind: "user", subject_sub: me.sub });
      if (path === "/workbench/settings") return j({ settings: [] });
      if (path === "/workbench/contract/documents/pending-refs") return j({ path: "", pending_refs: [], total: 0 });
      if (path === "/workbench/documents/references") return j({ path: "", style: "ieee", references: [], listed: [] });
      const r = docs.handle("alice", method, u, body ?? {});
      if (r) return j(r.body, r.status);
      if (path === "/workbench/contract/sessions") return j({ sessions: [] });
      if (path === "/workbench/intake/jobs") return j({ jobs: [] });
      if (path === "/workbench/contract/cleanup/sources") return j({ sources: [], total: 0 });
      if (path === "/workbench/contract/cleanup/reopen-candidates") return j({ candidates: [] });
      return j({ error: "not found" }, 404);
    });
    window.history.pushState({}, "", "/documents/d/" + uid(CPU));
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("doc-editor").querySelector(".cm-content")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("doc-version").textContent).toMatch(/^v\d/));
    const view = () => EditorView.findFromDOM(screen.getByTestId("doc-editor").querySelector(".cm-editor") as HTMLElement)!;
    const end = view().state.doc.length;
    act(() => { view().dispatch({ changes: { from: end, insert: "\n## Power\nlast words go here" } }); });
    const at = view().state.doc.toString().indexOf("last words");
    act(() => { view().dispatch({ selection: { anchor: at, head: at + "last words".length } }); });
    await waitFor(() => expect(screen.getByTestId("sel-bar").textContent).toMatch(/10 characters selected/));
    fireEvent.click(screen.getByTestId("podcast-this"));
    await screen.findByTestId("goes-count");
    expect(screen.getByTestId("scope-highlight")).toHaveProperty("checked", true);
    expect(previews()[0].body).toEqual({ from: { kind: "document", id: CPU }, options: { scope: "highlight", passage: "last words" } });
    fireEvent.click(screen.getByTestId("scope-section"));
    await waitFor(() => expect(previews()).toHaveLength(2));
    expect(previews()[1].body.options).toEqual({ scope: "section", passage: "Power" });
    await waitFor(() => expect(screen.getByTestId("goes-count")).toBeTruthy());
    // the dialog keeps nothing in the page title or the browser
    expect(document.title).not.toMatch(/ALPHA|Upgrading/);
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
  });
  it("typed since the last save and refused: the dialog says to save first (the editor passes unsaved)", async () => {
    const docs = createDocs({ now: () => Date.now() });
    docs.reset();
    const pod = createPod();
    const CPU = "documents/k-a/Hardware/cpu.md";
    pod.seed.document(pod.people.alice.sub, { path: CPU, title: "ALPHA Upgrading the CPU", body: "ALPHA body of the CPU plan.\nSecond line.\n## Power\nlast words go here" });
    pod.seed.team(pod.people.alice.sub, { name: "Morning team" });
    const me = PEOPLE.alice;
    setFetcher(async (u, init) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      sent.push({ method, url: u, body });
      const path = u.split("?")[0];
      if (POD.test(path)) { const a = pod.handle(method, u, body, "alice"); return j(a.body, a.status); }
      if (path === "/workbench/workspace/whoami") return j({ subject_sub: me.sub, actor_sub: me.sub, name: me.name });
      if (path === "/workbench/auth/me") return j({ mode: "forward-auth", kind: "user", subject_sub: me.sub });
      if (path === "/workbench/settings") return j({ settings: [] });
      if (path === "/workbench/contract/documents/pending-refs") return j({ path: "", pending_refs: [], total: 0 });
      if (path === "/workbench/documents/references") return j({ path: "", style: "ieee", references: [], listed: [] });
      const r = docs.handle("alice", method, u, body ?? {});
      if (r) return j(r.body, r.status);
      if (path === "/workbench/contract/sessions") return j({ sessions: [] });
      if (path === "/workbench/intake/jobs") return j({ jobs: [] });
      if (path === "/workbench/contract/cleanup/sources") return j({ sources: [], total: 0 });
      if (path === "/workbench/contract/cleanup/reopen-candidates") return j({ candidates: [] });
      return j({ error: "not found" }, 404);
    });
    window.history.pushState({}, "", "/documents/d/" + uid(CPU));
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("doc-editor").querySelector(".cm-content")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("doc-version").textContent).toMatch(/^v\d/));
    const view = () => EditorView.findFromDOM(screen.getByTestId("doc-editor").querySelector(".cm-editor") as HTMLElement)!;
    const end = view().state.doc.length;
    act(() => { view().dispatch({ changes: { from: end, insert: "\n## Power\nbrand new words" } }); });
    const at = view().state.doc.toString().indexOf("brand new words");
    act(() => { view().dispatch({ selection: { anchor: at, head: at + "brand new words".length } }); });
    await waitFor(() => expect(screen.getByTestId("sel-bar").textContent).toMatch(/15 characters selected/));
    fireEvent.click(screen.getByTestId("podcast-this"));
    expect((await screen.findByTestId("goes-failed-said")).textContent).toBe("Save the document first, then choose this scope again.");
    expect(previews()[0].body.options).toEqual({ scope: "highlight", passage: "brand new words" });
    expect(screen.getByTestId("about-dialog")).toBeTruthy();
  });
});

describe("Research: Discuss it as a podcast", () => {
  it("is offered for a finished run, and opens the dialog for that run", async () => {
    const runs = createRunsFake();
    const priv = createPrivateFake();
    priv.reset(); priv.dropAll("alice");
    const pod = createPod();
    const runId = runs.addRun({ owner: "u-alice", question: "ALPHA how do the sensors compare?", topic: "sensors", status: "done", report: "ALPHA-REPORT", sources: [], claims: [], nodes: [] }).id;
    const live = runs.addRun({ owner: "u-alice", question: "ALPHA live question", topic: "power", status: "running", created: Date.now() - 600_000, step: "step-7" }).id;
    pod.seed.run(pod.people.alice.sub, { id: runId, question: "ALPHA how do the sensors compare?" });
    pod.seed.team(pod.people.alice.sub, { name: "Morning team" });
    setFetcher(async (u, init) => {
      const url = new URL(u, "http://x");
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      sent.push({ method, url: u, body });
      const p = url.pathname;
      if (POD.test(p)) { const a = pod.handle(method, u, body, "alice"); return j(a.body, a.status); }
      if (p === "/workbench/workspace/whoami") return j({ subject_sub: "u-alice", actor_sub: "u-alice", name: "alice" });
      if (p === "/workbench/auth/me") return j({ mode: "forward-auth" });
      if (p === "/workbench/settings") return j({ admin: false, settings: [] });
      const pv = priv.handle("alice", method, u);
      if (pv) return j(pv.body, pv.status);
      const a = runs.handle(method, u, body, "u-alice");
      if (a && !a.stream) return j(a.body, a.status);
      if (a?.stream) return new Response("", { status: 200, headers: { "content-type": "text/event-stream" } });
      return j({}, 404);
    });
    window.history.pushState({}, "", "/research");
    render(<App />);
    await screen.findByTestId("runs-list", undefined, { timeout: 150000 });
    const rows = () => screen.queryAllByTestId("run-row");
    const finished = await waitFor(() => { const r = rows().find((x) => x.textContent!.includes("sensors compare")); expect(r).toBeTruthy(); return r!; });
    fireEvent.click(finished);
    const btn = await screen.findByTestId("act-podcast");
    fireEvent.click(btn);
    await screen.findByTestId("goes-count");
    expect(previews()[0].body).toEqual({ from: { kind: "run", id: runId }, options: { scope: "all" } });
    fireEvent.click(screen.getByTestId("about-cancel"));
    // a run that is still running has no Discuss button
    fireEvent.click(rows().find((x) => x.textContent!.includes("live question"))!);
    await waitFor(() => expect(screen.getByTestId("run-title").textContent).toMatch(/live question/));
    expect(screen.queryByTestId("act-podcast")).toBeNull();
    expect(live).toBeTruthy();
  });
});

describe("the address /podcasts?about=<kind>:<id>", () => {
  it("names an idea, a run or a report by its id and nothing else", () => {
    const id = "a1000000-0000-4000-8000-000000000001";
    expect(aboutSearch(`?about=idea:${id}`)).toEqual({ kind: "idea", id });
    expect(aboutSearch(`?about=run:${id}`)).toEqual({ kind: "run", id });
    expect(aboutSearch(`?about=report:${id}`)).toEqual({ kind: "report", id });
    for (const bad of ["", "?about=", `?about=document:${id}`, `?about=topic:${id}`, "?about=idea:documents/k-a/x.md", "?about=idea:Plan the upgrade", `?about=idea:${id}x`, `?about=discussion:${id}`]) expect(aboutSearch(bad), bad).toBeNull();
    expect(aboutHref("idea", id)).toBe(`/podcasts?about=idea:${id}`);
  });
  it("opens the dialog on the Podcasts screen with the thing's own name, and a request made from it lists under In progress", async () => {
    const pod = createPod();
    const A = pod.people.alice.sub;
    const id = pod.seed.idea(A, { title: "ALPHA the idea" });
    pod.seed.team(A, { name: "Morning team" });
    setFetcher(async (u, init) => {
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      sent.push({ method, url: u, body });
      const a = pod.handle(method, u, body, "alice");
      return j(a.body ?? {}, a.status);
    });
    window.history.pushState({}, "", aboutHref("idea", id));
    render(<App />);
    await screen.findByTestId("goes-count");
    expect(screen.getByTestId("about-name").textContent).toContain("ALPHA the idea");
    await waitFor(() => expect(screen.getByTestId("about-make")).toHaveProperty("disabled", false));
    await waitFor(() => expect(screen.getByTestId("being-made").textContent).toContain("In progress (0)")); // the list was read before the request is made
    fireEvent.click(screen.getByTestId("about-make"));
    await waitFor(() => expect(makes()).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId("about-dialog")).toBeNull());
    await waitFor(() => expect(screen.getByTestId("being-made").textContent).toContain("In progress (1)"));
    expect(screen.getByTestId("making-row").textContent).toContain("ALPHA the idea");
  });
  it("closing it takes ?about= out of the address, so a reload or the next person does not open it again", async () => {
    const pod = createPod();
    const A = pod.people.alice.sub;
    const id = pod.seed.idea(A, { title: "ALPHA the idea" });
    pod.seed.team(A, { name: "Morning team" });
    setFetcher(async (u, init) => {
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      const a = pod.handle(method, u, body, "alice");
      return j(a.body ?? {}, a.status);
    });
    window.history.pushState({}, "", aboutHref("idea", id) + "&x=1");
    render(<App />);
    await screen.findByTestId("goes-count");
    fireEvent.click(screen.getByTestId("about-cancel"));
    await waitFor(() => expect(screen.queryByTestId("about-dialog")).toBeNull());
    expect(window.location.search).toBe("?x=1");
    expect(window.location.pathname).toBe("/podcasts");
  });
});

describe("round 5: the writing surface sends only what the server will accept", () => {
  const TEXT = "The quick brown fox jumps over the lazy dog.\n\n## Notes\nfirst notes\n\n## Power\nthe power words here\n\n## Notes\nsecond notes here";
  async function writing(): Promise<() => EditorView> {
    const docs = createDocs({ now: () => Date.now() });
    docs.reset();
    const pod = createPod();
    const P = "documents/k-a/Hardware/cpu.md";
    pod.seed.document(pod.people.alice.sub, { path: P, title: "ALPHA Upgrading the CPU", body: TEXT });
    pod.seed.team(pod.people.alice.sub, { name: "Morning team" });
    const me = PEOPLE.alice;
    setFetcher(async (u, init) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      sent.push({ method, url: u, body });
      const path = u.split("?")[0];
      if (POD.test(path)) { const a = pod.handle(method, u, body, "alice"); return j(a.body, a.status); }
      if (path === "/workbench/workspace/whoami") return j({ subject_sub: me.sub, actor_sub: me.sub, name: me.name });
      if (path === "/workbench/auth/me") return j({ mode: "forward-auth", kind: "user", subject_sub: me.sub });
      if (path === "/workbench/settings") return j({ settings: [] });
      if (path === "/workbench/contract/documents/pending-refs") return j({ path: "", pending_refs: [], total: 0 });
      if (path === "/workbench/documents/references") return j({ path: "", style: "ieee", references: [], listed: [] });
      const r = docs.handle("alice", method, u, body ?? {});
      if (r) return j(r.body, r.status);
      if (path === "/workbench/contract/sessions") return j({ sessions: [] });
      if (path === "/workbench/intake/jobs") return j({ jobs: [] });
      if (path === "/workbench/contract/cleanup/sources") return j({ sources: [], total: 0 });
      if (path === "/workbench/contract/cleanup/reopen-candidates") return j({ candidates: [] });
      return j({ error: "not found" }, 404);
    });
    window.history.pushState({}, "", "/documents/d/" + uid(P));
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("doc-editor").querySelector(".cm-content")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("doc-version").textContent).toMatch(/^v\d/));
    const view = () => EditorView.findFromDOM(screen.getByTestId("doc-editor").querySelector(".cm-editor") as HTMLElement)!;
    act(() => { view().dispatch({ changes: { from: 0, to: view().state.doc.length, insert: TEXT } }); });
    return view;
  }
  const select = async (view: () => EditorView, from: number, to: number) => {
    act(() => { view().dispatch({ selection: { anchor: from, head: to } }); });
    await waitFor(() => expect(screen.getByTestId("sel-bar").textContent).toMatch(/characters selected/));
  };
  it.each([["uick brown", "quick brown"], ["lazy dog", "lazy dog."], ["dog", "dog."], ["The qu", "The quick"]])("a selection of %j (part of a word, or stopping before the full stop) is sent as %j, and the server's rule takes it", async (picked, sentAs) => {
    const view = await writing();
    const at = TEXT.indexOf(picked);
    await select(view, at, at + picked.length);
    fireEvent.click(screen.getByTestId("podcast-this"));
    await screen.findByTestId("goes-count");
    expect(previews()[0].body.options).toEqual({ scope: "highlight", passage: sentAs });
    expect(screen.queryByTestId("goes-failed-said")).toBeNull();
  });
  it("in the second of two '## Notes' sections 'This section' is off with its reason, and no section is asked for; in a heading that occurs once it is on", async () => {
    const view = await writing();
    const at = TEXT.lastIndexOf("second notes");
    act(() => { view().dispatch({ selection: { anchor: at } }); });
    fireEvent.click(screen.getByTestId("podcast-this"));
    await screen.findByTestId("goes-count");
    expect(screen.getByTestId("scope-section")).toHaveProperty("disabled", true);
    expect(screen.getByTestId("about-scopes").textContent).toContain("This heading cannot be told from another section");
    expect(previews().every((p) => p.body.options.scope !== "section")).toBe(true);
    fireEvent.click(screen.getByTestId("about-close"));
    await waitFor(() => expect(screen.queryByTestId("about-dialog")).toBeNull());
    const p = TEXT.indexOf("power words");
    act(() => { view().dispatch({ selection: { anchor: p } }); });
    fireEvent.click(screen.getByTestId("podcast-this"));
    await screen.findByTestId("goes-count");
    expect(screen.getByTestId("scope-section")).toHaveProperty("disabled", false);
  });
});

describe("round 6: a '#tag' heading is not offered as This section", () => {
  it("the cursor under '## #tag' with a '## tag' elsewhere: This section is off, so the server cannot use the other one", async () => {
    const T = "intro words\n\n## #tag\nunder the hash tag\n\n## tag\nunder the plain tag";
    const docs = createDocs({ now: () => Date.now() });
    docs.reset();
    const pod = createPod();
    const P = "documents/k-a/Hardware/cpu.md";
    pod.seed.document(pod.people.alice.sub, { path: P, title: "ALPHA Upgrading the CPU", body: T });
    pod.seed.team(pod.people.alice.sub, { name: "Morning team" });
    const me = PEOPLE.alice;
    setFetcher(async (u, init) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      sent.push({ method, url: u, body });
      const path = u.split("?")[0];
      if (POD.test(path)) { const a = pod.handle(method, u, body, "alice"); return j(a.body, a.status); }
      if (path === "/workbench/workspace/whoami") return j({ subject_sub: me.sub, actor_sub: me.sub, name: me.name });
      if (path === "/workbench/auth/me") return j({ mode: "forward-auth", kind: "user", subject_sub: me.sub });
      if (path === "/workbench/settings") return j({ settings: [] });
      if (path === "/workbench/contract/documents/pending-refs") return j({ path: "", pending_refs: [], total: 0 });
      if (path === "/workbench/documents/references") return j({ path: "", style: "ieee", references: [], listed: [] });
      const r = docs.handle("alice", method, u, body ?? {});
      if (r) return j(r.body, r.status);
      if (path === "/workbench/contract/sessions") return j({ sessions: [] });
      if (path === "/workbench/intake/jobs") return j({ jobs: [] });
      if (path === "/workbench/contract/cleanup/sources") return j({ sources: [], total: 0 });
      if (path === "/workbench/contract/cleanup/reopen-candidates") return j({ candidates: [] });
      return j({ error: "not found" }, 404);
    });
    window.history.pushState({}, "", "/documents/d/" + uid(P));
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("doc-editor").querySelector(".cm-content")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("doc-version").textContent).toMatch(/^v\d/));
    const view = EditorView.findFromDOM(screen.getByTestId("doc-editor").querySelector(".cm-editor") as HTMLElement)!;
    act(() => { view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: T } }); });
    act(() => { view.dispatch({ selection: { anchor: T.indexOf("under the hash") } }); });
    fireEvent.click(screen.getByTestId("podcast-this"));
    await screen.findByTestId("goes-count");
    expect(screen.getByTestId("scope-section")).toHaveProperty("disabled", true);
    expect(previews().every((p) => p.body.options.scope !== "section")).toBe(true);
  });
});

// rwr-pod-about-save, fix round 1 (tester probes P-B and P-C): the editor says "unsaved" only while it holds text the server has not been given, asked when the refusal is shown
describe("the writing surface: save-first is said only while something is unsaved", () => {
  const SAVE_FIRST = "Save the document first, then choose this scope again.";
  const KEEP = "That scope cannot be used with this text. Choose another scope.";
  const CPU = "documents/k-a/Hardware/cpu.md";
  const BODY = "ALPHA body of the CPU plan.\nSecond line.\n## Power\nlast words go here";
  let slowPut = 0;
  let slowPreview = 0;
  afterEach(() => { slowPut = 0; slowPreview = 0; });
  function setup(podBody: string) {
    const docs = createDocs({ now: () => Date.now() });
    docs.reset();
    const pod = createPod();
    pod.seed.document(pod.people.alice.sub, { path: CPU, title: "ALPHA Upgrading the CPU", body: podBody });
    pod.seed.team(pod.people.alice.sub, { name: "Morning team" });
    const me = PEOPLE.alice;
    setFetcher(async (u, init) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      sent.push({ method, url: u, body });
      const path = u.split("?")[0];
      if (slowPut && method === "PUT" && path === "/workbench/documents/file") await new Promise((res) => setTimeout(res, slowPut));
      if (POD.test(path)) { const a = pod.handle(method, u, body, "alice"); if (slowPreview && path.endsWith("/inputs-preview")) await new Promise((res) => setTimeout(res, slowPreview)); return j(a.body, a.status); }
      if (path === "/workbench/workspace/whoami") return j({ subject_sub: me.sub, actor_sub: me.sub, name: me.name });
      if (path === "/workbench/auth/me") return j({ mode: "forward-auth", kind: "user", subject_sub: me.sub });
      if (path === "/workbench/settings") return j({ settings: [] });
      if (path === "/workbench/contract/documents/pending-refs") return j({ path: "", pending_refs: [], total: 0 });
      if (path === "/workbench/documents/references") return j({ path: "", style: "ieee", references: [], listed: [] });
      const r = docs.handle("alice", method, u, body ?? {});
      if (r) return j(r.body, r.status);
      if (path === "/workbench/contract/sessions") return j({ sessions: [] });
      if (path === "/workbench/intake/jobs") return j({ jobs: [] });
      if (path === "/workbench/contract/cleanup/sources") return j({ sources: [], total: 0 });
      if (path === "/workbench/contract/cleanup/reopen-candidates") return j({ candidates: [] });
      return j({ error: "not found" }, 404);
    });
  }
  async function openEditor() {
    window.history.pushState({}, "", "/documents/d/" + uid(CPU));
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("doc-editor").querySelector(".cm-content")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("doc-version").textContent).toMatch(/^v\d/));
    return () => EditorView.findFromDOM(screen.getByTestId("doc-editor").querySelector(".cm-editor") as HTMLElement)!;
  }
  it("nothing unsaved and the server refuses the highlight: the old sentence, not save-first", async () => {
    setup("ALPHA body of the CPU plan.\n## Power\nlast words go here"); // the server's file lacks 'Second line'
    const view = await openEditor();
    expect(screen.getByTestId("doc-version").getAttribute("data-save")).not.toBe("dirty");
    const at = view().state.doc.toString().indexOf("Second line");
    act(() => { view().dispatch({ selection: { anchor: at, head: at + "Second line".length } }); });
    await waitFor(() => expect(screen.getByTestId("sel-bar").textContent).toMatch(/11 characters selected/));
    fireEvent.click(screen.getByTestId("podcast-this"));
    expect((await screen.findByTestId("goes-failed-said")).textContent).toBe(KEEP);
    expect(previews()[0].body.options).toEqual({ scope: "highlight", passage: "Second line." });
  });
  it("unsaved at open, the autosave lands, the server still refuses: the old sentence (the flag is read when the refusal shows)", async () => {
    setup(BODY); // the server never gets the new words: stands for a refusal with another cause after the save
    const view = await openEditor();
    const end = view().state.doc.length;
    act(() => { view().dispatch({ changes: { from: end, insert: "\nbrand new words" } }); });
    const at = view().state.doc.toString().indexOf("brand new words");
    act(() => { view().dispatch({ selection: { anchor: at, head: at + "brand new words".length } }); });
    fireEvent.click(screen.getByTestId("podcast-this"));
    expect((await screen.findByTestId("goes-failed-said")).textContent).toBe(SAVE_FIRST);
    await waitFor(() => expect(screen.getByTestId("doc-version").getAttribute("data-save")).toBe("saved"), { timeout: 6000 });
    fireEvent.click(screen.getByTestId("scope-whole"));
    await screen.findByTestId("goes-count");
    fireEvent.click(screen.getByTestId("scope-highlight"));
    await waitFor(() => expect(previews().length).toBe(3));
    expect((await screen.findByTestId("goes-failed-said")).textContent).toBe(KEEP);
  }, 20000);
  it("P-D: unsaved at open, the autosave lands and the person does nothing: the refusal on screen keeps saying to save first", async () => {
    setup(BODY);
    const view = await openEditor();
    const end = view().state.doc.length;
    act(() => { view().dispatch({ changes: { from: end, insert: "\nbrand new words" } }); });
    const at = view().state.doc.toString().indexOf("brand new words");
    act(() => { view().dispatch({ selection: { anchor: at, head: at + "brand new words".length } }); });
    fireEvent.click(screen.getByTestId("podcast-this"));
    expect((await screen.findByTestId("goes-failed-said")).textContent).toBe(SAVE_FIRST);
    const n = previews().length;
    await waitFor(() => expect(screen.getByTestId("doc-version").getAttribute("data-save")).toBe("saved"), { timeout: 6000 });
    await new Promise((r) => setTimeout(r, 300));
    expect(previews().length).toBe(n); // nothing was asked again
    expect(screen.getByTestId("goes-failed-said").textContent).toBe(SAVE_FIRST);
  }, 20000);
  it("P-E: the refusal shown while the save is still in flight (status saving, text not yet written) says to save first", async () => {
    setup(BODY);
    slowPut = 4000;
    const view = await openEditor();
    const end = view().state.doc.length;
    act(() => { view().dispatch({ changes: { from: end, insert: "\nbrand new words" } }); });
    await waitFor(() => expect(screen.getByTestId("doc-version").getAttribute("data-save")).toBe("saving"), { timeout: 4000 });
    const at = view().state.doc.toString().indexOf("brand new words");
    act(() => { view().dispatch({ selection: { anchor: at, head: at + "brand new words".length } }); });
    fireEvent.click(screen.getByTestId("podcast-this"));
    const said = (await screen.findByTestId("goes-failed-said")).textContent;
    expect(screen.getByTestId("doc-version").getAttribute("data-save")).toBe("saving");
    expect(said).toBe(SAVE_FIRST);
  }, 20000);
  it("P-F: the preview is SENT while unsaved, the autosave lands while the answer is on its way, then the refusal arrives: save-first (the flag belongs to the request)", async () => {
    setup(BODY);
    slowPreview = 3500;
    const view = await openEditor();
    const end = view().state.doc.length;
    act(() => { view().dispatch({ changes: { from: end, insert: "\nbrand new words" } }); });
    const at = view().state.doc.toString().indexOf("brand new words");
    act(() => { view().dispatch({ selection: { anchor: at, head: at + "brand new words".length } }); });
    fireEvent.click(screen.getByTestId("podcast-this"));
    await waitFor(() => expect(previews().length).toBe(1));
    await waitFor(() => expect(screen.getByTestId("doc-version").getAttribute("data-save")).toBe("saved"), { timeout: 3000 });
    expect((await screen.findByTestId("goes-failed-said", {}, { timeout: 6000 })).textContent).toBe(SAVE_FIRST);
  }, 20000);
});
