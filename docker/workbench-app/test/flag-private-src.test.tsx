// rw-flag-private-src: the document editor's source drawer never offers "Flag this source" for a source that is private to the person.
// One describe per acceptance line of the anchor. The back end is the shared fake documents back end (e2e/docs-fake.mjs: its reader route
// answers `private: false` for a shared source, `private: true` to the owner of a private one and ONE 404 to everyone else, as
// routes/source_reader.ts does) next to the shared fake of the flags routes (e2e/flags-fake.mjs, which copies the real route and repo code).
// Enforcement layers: the drawer HIDES the button (this file); the SERVER refuses a flag on a private id on its own (repo/flags.ts createFlag
// looks the item up in public.sources only, and checkFrom does the same for a source origin; a private source lives in inlet_private_sources):
// the hostile cases below drive the real request through the fake that copies that code.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor, within, act } from "@testing-library/react";
import { ToastProvider } from "../src/shell/Toast";
import { SourceDrawer } from "../src/screens/document-editor/SourceDrawer";
import { flagItem } from "../src/components/flag/flag-data";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { createFake, PEOPLE, REF_A, REF_C, REF_P, SRC_A, PRIV_SRC, PRIV_TITLE } from "../e2e/docs-fake.mjs";
import { createFlagsFake } from "../e2e/flags-fake.mjs";

const NOW = Date.now();
const docs = createFake({ now: () => NOW });
const CPU = "documents/k-a/Hardware/cpu.md";
let who: "alice" | "bob" = "alice";
const flags = createFlagsFake({ now: () => NOW, ownsDocument: (w: { sub: string }, p: string) => docs.db().docs.get(p)?.owner === w.sub });
let sent: { method: string; url: string; body: any; who: string }[] = [];
// what the reader answers for an id, overriding the fake (a missing `private`, a failure, a held answer)
let readerOverride: ((id: string) => Response | Promise<Response>) | null = null;
// what the reference read answers for a source id, overriding the fake (a hostile answer that wrongly serves a private source)
let refOverride: ((id: string) => Record<string, unknown> | null) | null = null;

const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
// rw-app-gate-under-load: how many fake answers are still owed, and how late the reader answers (0 = at once). A check that something is NOT
// shown waits for `landed()` (every request answered, the reads the drawer makes after an answer sent and answered too), never for a fixed time.
let inflight = 0;
let generation = 0; // bumped by every beforeEach: an answer owed to an earlier test must not change this test's count
let readerDelay = 0;
let savedHold: Promise<void> | null = null; // the saved-state read (it draws the save buttons) is not answered until the test resolves this
let lateMs = 0; // every answer but whoami comes this late (the drawer's own reads and the save buttons' reads draw after the body)
const stub = () => {
  sent = [];
  setFetcher(async (u, init) => { const g = generation; inflight++; try { return await answer(u, init); } finally { if (g === generation) inflight--; } });
};
async function answer(u: string, init?: any): Promise<Response> {
  {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    sent.push({ method, url: u, body, who });
    const path = u.split("?")[0];
    const me = PEOPLE[who];
    let m = /^\/workbench\/contract\/references\/([^/]+)$/.exec(path);
    if (m && refOverride) { const o = refOverride(m[1]); if (o) return j(o); }
    m = /^\/workbench\/contract\/sources\/([^/]+)\/reader$/.exec(path);
    if (m && readerDelay) await new Promise((r) => setTimeout(r, readerDelay));
    if (m && readerOverride) return readerOverride(m[1]);
    if (m === null && /^\/workbench\/contract\/references\/[^/]+$/.test(path)) {
      // a plain source id answers with the source only (no record), as for a [[source:...]] link
      const id = path.split("/").pop()!;
      if (id === SRC_A) return j({ id, kind: "source", state: "active", version: 1, record: null, held: null, source: { title: "SRC-ALPHA Socket guide", url: null, excerpt: "an excerpt" } });
    }
    if (path === "/workbench/workspace/whoami") return j({ subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (path === "/workbench/auth/me") return j({ mode: "forward-auth", kind: "user", subject_sub: me.sub });
    if (path === "/workbench/settings") return j({ settings: [] });
    if (lateMs && path !== "/workbench/workspace/whoami") await new Promise((r) => setTimeout(r, lateMs));
    if (savedHold && path === "/workbench/contract/saved/of-item") await savedHold;
    const f = flags.handle(me, method, u, body ?? {});
    if (f) return j(f.body, f.status);
    const r = docs.handle(who, method, u, body ?? {});
    if (r) return j(r.body, r.status);
    return j({ error: "not found" }, 404);
  }
}
beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); docs.reset(); flags.reset(); flags.setAdmins([]);
  who = "alice"; readerOverride = null; refOverride = null; generation++; inflight = 0; readerDelay = 0; lateMs = 0; savedHold = null;
  window.localStorage.clear(); window.sessionStorage.clear();
  window.history.pushState({}, "", "/");
  stub();
});
afterEach(() => { vi.restoreAllMocks(); });

// the drawer for a source id as a person; the reference read serves it as a plain source (the hostile shape: a private source whose
// reference answer looks shared), the reader is what names its privacy
const asShared = (id: string, title = "SRC-ALPHA Socket guide") => (rid: string) => rid === id
  ? { id, kind: "source", state: "active", version: 1, record: null, held: null, source: { title, url: null, excerpt: "an excerpt" } } : null;
const mount = (id: string, subject = "u-alice") => render(
  <ToastProvider><SourceDrawer target={{ kind: "source", id, n: 0 }} docPath={CPU} subject={subject} onClose={() => {}} /></ToastProvider>);
const settle = async () => { await waitFor(() => expect(screen.getByTestId("drawer-body")).toBeTruthy()); };
// the drawer has asked for the privacy of the source (the reader read was sent, unless the reference read already answered it) and every answer has come back and been drawn
const landed = async (readerAsked = true) => {
  await waitFor(() => { if (readerAsked) expect(sent.some((x) => /\/reader/.test(x.url))).toBe(true); expect(inflight).toBe(0); });
  for (let i = 0, seen = -1; i < 20 && seen !== sent.length; i++) { seen = sent.length; await act(async () => {}); await waitFor(() => expect(inflight).toBe(0)); }
};
const flagButtons = () => screen.queryAllByRole("button").filter((b) => /flag/i.test(b.textContent ?? "") || /flag/i.test(b.getAttribute("aria-label") ?? ""));
const buttonNames = () => within(screen.getByTestId("source-drawer")).getAllByRole("button").map((b) => b.textContent);
const noFlagOfferedFor = (name: RegExp) => {
  expect(screen.queryByRole("button", { name })).toBeNull();
  expect(screen.queryByText(name)).toBeNull();
  expect(document.querySelector("[data-testid=flag-open]")).toBeNull();
};

describe("acceptance 1+2: a private source gets no Flag this source; a shared source gets it; a held source is as before", () => {
  it("private source (the reference read serves it, the reader says private): no button, no focusable control of that name", async () => {
    refOverride = asShared(PRIV_SRC, "a private title");
    mount(PRIV_SRC); await settle();
    // give any late read time to land: the drawer body stays without a flag
    await landed();
    noFlagOfferedFor(/flag this source/i);
    expect(screen.queryByTestId("drawer-flags")).toBeNull();
    expect(flagButtons()).toHaveLength(0);
  });
  it("shared source: the button is present, exactly one, named Flag this source", async () => {
    mount(SRC_A); await settle();
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Flag this source" })).toHaveLength(1));
  });
  it("held source: unchanged from the base (no flag buttons, no privacy read of a held source)", async () => {
    window.history.pushState({}, "", "/");
    render(<ToastProvider><SourceDrawer target={{ kind: "reference", id: REF_C, n: 1 }} docPath={CPU} subject="u-alice" onClose={() => {}} /></ToastProvider>);
    await settle();
    expect(screen.queryByTestId("drawer-flags")).toBeNull();
    expect(sent.some((s) => s.url.includes("/reader"))).toBe(false);
  });
  it("no other drawer control changes: the buttons of a private drawer are those of a shared one minus the flag", async () => {
    mount(SRC_A); await settle();
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Flag this source" })).toHaveLength(1));
    await landed(); // the saves and the flags read by the drawer draw after the flag does: take the buttons when everything owed has landed
    const shared = buttonNames();
    cleanup();
    refOverride = asShared(PRIV_SRC);
    mount(PRIV_SRC); await settle();
    await landed();
    // rw-flags-tests-r2: the private drawer also has no source save (this fake's saved read fails, so that control shows as "Try again")
    expect(buttonNames()).toEqual(shared.filter((n) => n !== "Flag this source" && n !== "Try again"));
  });
});

describe("rw-app-gate-under-load: the same checks when every answer but whoami is slow", () => {
  // These two failed on the base when the drawer's other reads were 300 ms late: the checks waited a fixed 50 ms for them.
  it("no other drawer control changes, with the saves and the flags read late", async () => {
    lateMs = 300;
    let answerSaved!: () => void;
    savedHold = new Promise<void>((r) => { answerSaved = r; });
    mount(SRC_A); await settle();
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Flag this source" })).toHaveLength(1));
    answerSaved(); // the flag is drawn, the save buttons are not: only the wait below gets them in
    await landed();
    const shared = buttonNames();
    cleanup();
    refOverride = asShared(PRIV_SRC);
    mount(PRIV_SRC); await settle(); await landed();
    expect(buttonNames()).toEqual(shared.filter((n) => n !== "Flag this source" && n !== "Try again"));
  });
  it("bob (the reader answers 404 for him) gets no source save and no source flag, with every answer late", async () => {
    lateMs = 300; who = "bob";
    render(<ToastProvider><SourceDrawer target={{ kind: "reference", id: REF_P, n: 1 }} docPath="documents/k-b/bravo.md" subject="u-bob" onClose={() => {}} /></ToastProvider>);
    await settle(); await landed();
    expect(screen.queryByRole("button", { name: /flag this source/i })).toBeNull();
    expect(document.querySelector("[data-item-kind=source]")).toBeNull();
    expect(document.body.textContent).not.toContain(PRIV_TITLE);
  });
});

describe("acceptance 2 (record form): a reference record into alice's private source", () => {
  it("the owner sees the reference flag only: no source flag, and the private title is nowhere", async () => {
    render(<ToastProvider><SourceDrawer target={{ kind: "reference", id: REF_P, n: 1 }} docPath={CPU} subject="u-alice" onClose={() => {}} /></ToastProvider>);
    await settle(); await landed();
    expect(within(screen.getByTestId("drawer-flags")).getAllByTestId("flag-open").map((b) => b.textContent)).toEqual(["Flag this reference"]);
    expect(screen.queryByRole("button", { name: /flag this source/i })).toBeNull();
    expect(document.querySelector("[data-item-kind=source]")).toBeNull();
    expect(document.body.textContent).not.toContain(PRIV_TITLE);
  });
  it("bob (the reader answers 404 for him) gets no source flag either", async () => {
    who = "bob";
    render(<ToastProvider><SourceDrawer target={{ kind: "reference", id: REF_P, n: 1 }} docPath="documents/k-b/bravo.md" subject="u-bob" onClose={() => {}} /></ToastProvider>);
    await settle(); await landed();
    expect(screen.queryByRole("button", { name: /flag this source/i })).toBeNull();
    expect(document.querySelector("[data-item-kind=source]")).toBeNull();
    expect(document.body.textContent).not.toContain(PRIV_TITLE);
  });
});

describe("acceptance 3: two identities, and a person change without a reload", () => {
  it("alice opens her own private source: no flag; bob opens a shared source of his document: the flag is offered", async () => {
    refOverride = asShared(PRIV_SRC);
    mount(PRIV_SRC); await settle(); await landed();
    noFlagOfferedFor(/flag this source/i);
    cleanup(); refOverride = null; who = "bob";
    mount(SRC_A, "u-bob"); await settle();
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Flag this source" })).toHaveLength(1));
  });
  it("epoch: the person changes with a state reset while the privacy read is in flight: the late answer shows nothing, the drawer re-reads", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    let first = true;
    readerOverride = async (id) => {
      const mine = first; first = false;
      if (mine) await gate; // alice's read: slow, and she says "shared"
      return j({ source_id: id, state: "active", state_detail: {}, lifecycle: "active", revision: 1, private: !mine, title: "t", url: null, sections: [], chunks: [], unplaced_claims: [] });
    };
    refOverride = asShared(SRC_A);
    const r = mount(SRC_A);
    await waitFor(() => expect(sent.some((s) => s.url.includes("/reader"))).toBe(true));
    who = "bob";
    act(() => resetState());                // a different person on the page: a new epoch (the shell does this)
    r.rerender(<ToastProvider><SourceDrawer target={{ kind: "source", id: SRC_A, n: 0 }} docPath={CPU} subject="u-bob" onClose={() => {}} /></ToastProvider>);
    await waitFor(() => expect(sent.filter((s) => s.url.includes("/reader")).length).toBeGreaterThanOrEqual(2)); // re-read for bob
    await settle();
    release();
    await landed();
    noFlagOfferedFor(/flag this source/i); // bob's answer said private; alice's late "shared" changed nothing
  });
  it("the subject changes WITHOUT a state reset: the earlier person's answer is dropped and the drawer re-reads for the new one", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    let first = true;
    readerOverride = async (id) => {
      const mine = first; first = false;
      if (mine) await gate;
      return j({ source_id: id, state: "active", state_detail: {}, lifecycle: "active", revision: 1, private: !mine, title: "t", url: null, sections: [], chunks: [], unplaced_claims: [] });
    };
    refOverride = asShared(SRC_A);
    const r = mount(SRC_A, "u-alice");
    await waitFor(() => expect(sent.some((s) => s.url.includes("/reader"))).toBe(true));
    who = "bob";
    r.rerender(<ToastProvider><SourceDrawer target={{ kind: "source", id: SRC_A, n: 0 }} docPath={CPU} subject="u-bob" onClose={() => {}} /></ToastProvider>);
    await waitFor(() => expect(sent.filter((s) => s.url.includes("/reader")).length).toBe(2));
    await settle();
    release();
    await landed();
    noFlagOfferedFor(/flag this source/i);
  });
});

describe("acceptance 4: when the privacy is not known the button is not offered", () => {
  const body = (over: Record<string, unknown>) => (id: string) => j({ source_id: id, state: "active", state_detail: {}, lifecycle: "active", revision: 1, private: false, title: "t", url: null, sections: [], chunks: [], unplaced_claims: [], ...over });
  it("the reader answer has no private field", async () => {
    refOverride = asShared(SRC_A);
    readerOverride = (id) => { const b = JSON.parse(JSON.stringify({ source_id: id, state: "active", chunks: [], sections: [], unplaced_claims: [] })); return j(b); };
    mount(SRC_A); await settle(); await landed();
    noFlagOfferedFor(/flag this source/i);
  });
  it("the private field is not a boolean (a string 'false')", async () => {
    refOverride = asShared(SRC_A); readerOverride = body({ private: "false" });
    mount(SRC_A); await settle(); await landed();
    noFlagOfferedFor(/flag this source/i);
  });
  it("the reader fails (500) or says 404", async () => {
    refOverride = asShared(SRC_A);
    readerOverride = () => j({ error: "database says: relation does not exist" }, 500);
    mount(SRC_A); await settle(); await landed();
    noFlagOfferedFor(/flag this source/i);
    cleanup();
    readerOverride = () => j({ error: "no source with this id" }, 404);
    mount(SRC_A); await settle(); await landed();
    noFlagOfferedFor(/flag this source/i);
  });
  it("the reference read itself says private: no button even when the reader says shared", async () => {
    refOverride = (id) => ({ id, kind: "source", state: "active", version: 1, record: null, held: null, source: { title: "t", url: null, excerpt: "e", private: true } });
    mount(SRC_A); await settle(); await landed(false); // the reference read already says private: the reader is never asked
    noFlagOfferedFor(/flag this source/i);
  });
});

describe("hostile: a forged or direct private source id is neither flaggable nor does it leak its title", () => {
  it("bob opens alice's private source id: one 'not available' answer, no title, no flag, no privacy answer shown", async () => {
    who = "bob";
    mount(PRIV_SRC, "u-bob");
    await waitFor(() => expect(screen.getByTestId("drawer-missing")).toBeTruthy());
    expect(document.body.textContent).not.toContain(PRIV_TITLE);
    expect(document.body.textContent).not.toMatch(/PRIVATE-TITLE-MARKER/);
    noFlagOfferedFor(/flag/i);
  });
  it("bob's drawer for the id when a (wrong) reference answer serves a title: the reader's 404 still keeps the flag off", async () => {
    who = "bob";
    refOverride = asShared(PRIV_SRC, "served title");
    mount(PRIV_SRC, "u-bob"); await settle(); await landed();
    noFlagOfferedFor(/flag this source/i);
    expect(sent.filter((s) => s.method !== "GET")).toHaveLength(0);
  });
  it("the server layer: POSTing a flag for the private id directly (as owner or not) is refused as a missing source and records nothing", async () => {
    for (const w of ["alice", "bob"] as const) {
      who = w;
      const out = await flagItem({ kind: "source", id: PRIV_SRC }, "other", "", { kind: "document", ref: w === "alice" ? CPU : "documents/k-b/bravo.md" });
      expect(out.kind).toBe("gone");
    }
    const viaSource = await flagItem({ kind: "claim", id: "c1000000-0000-4000-8000-0000000000a1" }, "other", "", { kind: "source", ref: PRIV_SRC });
    expect(viaSource.kind).not.toBe("flagged"); // a private id is not an origin either
    expect(flags.rows()).toHaveLength(0);
  });
  it("a reference record (REF_A) whose source is shared still offers its source flag (the guard is not over-broad)", async () => {
    render(<ToastProvider><SourceDrawer target={{ kind: "reference", id: REF_A, n: 1 }} docPath={CPU} subject="u-alice" onClose={() => {}} /></ToastProvider>);
    await settle();
    await waitFor(() => expect(within(screen.getByTestId("drawer-flags")).getAllByTestId("flag-open").map((b) => b.textContent)).toEqual(["Flag this reference", "Flag this source"]));
  });
});

// rw-flags-tests-r2 (B): the drawer of a source the reader says is private shows a label, never the title, and offers no "Save this source".
// The hostile case: the reference read serves the private id with the title text below as if it were shared; only the reader names the privacy.
describe("rw-flags-tests-r2: a private source's drawer shows a label, not its title, and offers no save for the source", () => {
  const HOSTILE = "PRIVATE-TITLE-XYZ";
  const hasSourceSave = () => screen.queryByText("This source") !== null;
  it("private (reader: private true): the heading is the label, the hostile title is nowhere in the DOM text, no 'This source' save", async () => {
    refOverride = asShared(PRIV_SRC, HOSTILE);
    mount(PRIV_SRC); await settle(); await landed();
    expect(screen.getByTestId("drawer-title").textContent).toBe("Private source");
    expect(document.body.textContent).not.toContain(HOSTILE);
    expect(hasSourceSave()).toBe(false);
    noFlagOfferedFor(/flag this source/i);
  });
  it("shared: the title and the 'This source' save are still shown", async () => {
    refOverride = asShared(SRC_A, HOSTILE);
    mount(SRC_A); await settle();
    await waitFor(() => expect(screen.getByTestId("drawer-title").textContent).toBe(HOSTILE));
    expect(hasSourceSave()).toBe(true);
  });
  it("the label also holds for a reference whose own read says private: true", async () => {
    refOverride = (id) => id === PRIV_SRC ? { id, kind: "source", private: true, state: "active", version: 1, record: null, held: null, source: { title: HOSTILE, url: null, excerpt: "e" } } : null;
    mount(PRIV_SRC); await settle();
    expect(screen.getByTestId("drawer-title").textContent).toBe("Private source");
    expect(document.body.textContent).not.toContain(HOSTILE);
  });
  it("privacy not known (reader fails): the title is not claimed private and no flag is offered (unchanged)", async () => {
    refOverride = asShared(SRC_A, HOSTILE);
    readerOverride = () => j({ error: "x" }, 500);
    mount(SRC_A); await settle(); await landed();
    noFlagOfferedFor(/flag this source/i);
  });
});
