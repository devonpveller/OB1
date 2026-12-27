// useKeptQuery (rwr-r3-memory, R3): the last query and the recent queries of every search box, kept for the person ON THE SERVER and nowhere in
// the browser. A fake of the workbench's settings routes (one store per identity, versioned PUT, the registry's own caps as 400s), a harness box
// for each of the seven boxes, and the cases the anchor names: a reload and a second browser show the same query, the locked document's slot
// and the general slot do not mix, the x keeps the chips and a chip brings the query back, a change of person without a reload and a sign-out
// clear the copy in memory, invalid and oversized values never go out (and the server refuses them the same way), and a storage dump holds
// only workbench.theme.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, act, waitFor } from "@testing-library/react";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState, setLockedDocumentSaved, getLockedDocument } from "../src/lib/state";
import {
  KEPT_BOXES, MAX_LEN, MAX_RECENT, MAX_SLOTS, clearQuery, keepQuery, keepable, keptKey, keptOf, keptSettled, loadKept, markUsed, peekCached, rememberCached, resetKept, useKeptQuery, currentSlot,
  type KeptBox,
} from "../src/lib/kept-query";
import { KeptBox as KeptBoxView } from "../src/components/kept/KeptBox";
import { fakeServer, problem } from "./kept-fake";
import { isKeptActAs, setKeptActAs } from "../src/lib/kept-query";
import { setPageSubject } from "../src/lib/page-subject";

let server = fakeServer();
const settle = async () => { await act(async () => { await Promise.all(KEPT_BOXES.map((b) => keptSettled(b))); await new Promise((r) => setTimeout(r, 0)); }); };

// a box for the hook: an input, the x, the line and the chips (the shared KeptBox), plus the results when a fetcher is given
function Harness({ box, fetcher }: { box: KeptBox; fetcher?: (q: string) => Promise<string[]> }) {
  const kept = useKeptQuery<string[]>(box, { debounceMs: 5, fetcher });
  return (
    <div>
      <KeptBoxView kept={kept} label="Search" testid="k" />
      <span data-testid="slot">{kept.slot}</span>
      <span data-testid="ready">{String(kept.ready)}</span>
      <span data-testid="stale">{String(kept.stale)}</span>
      <ul data-testid="results">{(kept.results ?? []).map((r) => <li key={r}>{r}</li>)}</ul>
    </div>
  );
}
const input = () => screen.getByTestId("k-input") as HTMLInputElement;
const type = async (text: string) => { fireEvent.change(input(), { target: { value: text } }); await settle(); await act(async () => { await new Promise((r) => setTimeout(r, 25)); }); await settle(); };
// a reload: the page's memory is gone, the server is not
const reload = () => { cleanup(); resetKept(); };

beforeEach(() => {
  setKeptActAs(false);
  server = fakeServer();
  setFetcher(server.fetcher);
  resetState();
  clearRequestLog();
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => { cleanup(); });

describe("what can be kept", () => {
  it("keeps a plain query, trims it, and cuts one over 80 characters", () => {
    expect(keepable("  x299 vrm thermals ")).toBe("x299 vrm thermals");
    expect(keepable("a".repeat(120))).toBe("a".repeat(MAX_LEN));
    expect(keepable("monkey key ghp tokens")).toBe("monkey key ghp tokens");
  });
  it("does not keep an empty query, a credential shape, a control character or an invisible one", () => {
    for (const bad of ["", "   ", "sk-live-abc123", "see ghp_abcdef", "Bearer abcdef", "eyJhbGciOi", "bell\u0007", "two\nlines", "zero​width", "‮evil", "c1\u0085"]) {
      expect(keepable(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe("a box keeps its last query on the server", () => {
  it("typing keeps the query after it rests; a reload shows it at once, and so does a second browser", async () => {
    render(<Harness box="ctrl_k" />);
    await settle();
    expect(screen.getByTestId("ready").textContent).toBe("true");
    await type("x299 vrm thermals");
    expect(server.stored("ctrl_k")).toEqual({ slots: { general: { q: "x299 vrm thermals", recent: ["x299 vrm thermals"] } } });
    reload();
    render(<Harness box="ctrl_k" />);
    await waitFor(() => expect(input().value).toBe("x299 vrm thermals"));
    // a second browser: a page with no memory at all, the same account
    cleanup(); resetKept();
    render(<Harness box="ctrl_k" />);
    await waitFor(() => expect(input().value).toBe("x299 vrm thermals"));
    expect(screen.getByTestId("k-line").textContent).toMatch(/^Kept from last time for no locked document/);
  });

  it("each of the seven boxes keeps its own query across a reload, and none shows another's", async () => {
    for (const [i, box] of KEPT_BOXES.entries()) {
      render(<Harness box={box} />);
      await settle();
      await type(`query for ${box} ${i}`);
      cleanup();
    }
    for (const box of KEPT_BOXES) expect(server.stored(box)!.slots.general.q).toBe(`query for ${box} ${KEPT_BOXES.indexOf(box)}`);
    reload();
    for (const [i, box] of KEPT_BOXES.entries()) {
      render(<Harness box={box} />);
      await waitFor(() => expect(input().value).toBe(`query for ${box} ${i}`));
      cleanup();
    }
  });

  it("the locked document's slot and the general slot do not mix, and each comes back with its own recent searches", async () => {
    server.mine().set(keptKey("ctrl_k"), { version: 1, value: { slots: { general: { q: "general query", recent: ["general query"] }, "documents/a/Plan.md": { q: "plan query", recent: ["plan query", "older plan"] } } } });
    render(<Harness box="ctrl_k" />);
    await waitFor(() => expect(input().value).toBe("general query"));
    expect(screen.getByTestId("slot").textContent).toBe("general");
    await act(async () => { await setLockedDocumentSaved({ id: "documents/a/Plan.md", title: "Plan" }); });
    await waitFor(() => expect(input().value).toBe("plan query"));
    expect(screen.getByTestId("slot").textContent).toBe("documents/a/Plan.md");
    expect(screen.getByTestId("k-line").textContent).toContain("Plan");
    // typing in the document's slot does not touch the general one
    await type("plan two");
    expect(server.stored("ctrl_k")!.slots["documents/a/Plan.md"].q).toBe("plan two");
    expect(server.stored("ctrl_k")!.slots.general).toEqual({ q: "general query", recent: ["general query"] });
    // unlock: the general slot is back
    await act(async () => { await setLockedDocumentSaved(null); });
    await waitFor(() => expect(input().value).toBe("general query"));
  });

  it("the x clears the box and keeps the recent chips; a chip brings the query back", async () => {
    server.mine().set(keptKey("library"), { version: 1, value: { slots: { general: { q: "x299 vrm thermals", recent: ["x299 vrm thermals", "10980xe power draw", "cooler clearance"] } } } });
    render(<Harness box="library" />);
    await waitFor(() => expect(input().value).toBe("x299 vrm thermals"));
    expect(screen.queryAllByTestId("k-chip").length).toBe(0); // the chips are offered once the box is cleared (Search.dc.html, Cleared state)
    fireEvent.click(screen.getByTestId("k-x"));
    await settle();
    expect(input().value).toBe("");
    expect(screen.getByTestId("k-line").textContent).toMatch(/^Cleared\./);
    expect(server.stored("library")).toEqual({ slots: { general: { q: "", recent: ["x299 vrm thermals", "10980xe power draw", "cooler clearance"] } } });
    expect(screen.getAllByTestId("k-chip").map((c) => c.textContent)).toEqual(["x299 vrm thermals", "10980xe power draw", "cooler clearance"]);
    // a reload keeps the cleared box AND its chips
    reload();
    render(<Harness box="library" />);
    await waitFor(() => expect(screen.getAllByTestId("k-chip").length).toBe(3));
    expect(input().value).toBe("");
    fireEvent.click(screen.getAllByTestId("k-chip")[1]);
    await settle();
    expect(input().value).toBe("10980xe power draw");
    expect(server.stored("library")!.slots.general.q).toBe("10980xe power draw");
    expect(server.stored("library")!.slots.general.recent[0]).toBe("10980xe power draw");
  });

  it("at most five recent queries, newest first, each once however it is cased", async () => {
    render(<Harness box="documents" />);
    await settle();
    for (const q of ["one", "two", "three", "four", "five", "six", "THREE"]) await type(q);
    expect(server.stored("documents")!.slots.general.recent).toEqual(["THREE", "six", "five", "four", "two"]);
    expect(server.stored("documents")!.slots.general.recent.length).toBeLessThanOrEqual(MAX_RECENT);
  });

  it("more than four slots are never sent: the one in use stays and the whole value is accepted", async () => {
    for (const p of ["a", "b", "c", "d", "e"]) {
      await act(async () => { await setLockedDocumentSaved({ id: `documents/x/${p}.md`, title: p }); });
      await act(async () => { await keepQuery("podcasts", currentSlot(), `query ${p}`); });
    }
    await settle();
    const slots = Object.keys(server.stored("podcasts")!.slots);
    expect(slots.length).toBeLessThanOrEqual(MAX_SLOTS);
    expect(slots).toContain("documents/x/e.md");
    expect(server.puts("podcasts").every((r) => problem(r.body.value) === null)).toBe(true);
  });
});

describe("invalid and oversized values", () => {
  it("a credential-shaped or invisible query is used by the box but never sent", async () => {
    render(<Harness box="imports" />);
    await settle();
    await type("sk-live-abcdef123456");
    expect(input().value).toBe("sk-live-abcdef123456");
    await type("zero​width");
    expect(server.puts("imports").length).toBe(0);
    expect(JSON.stringify(server.seen)).not.toContain("sk-live");
  });
  it("a typed query over 80 characters is stored cut to 80 (the input stops at 80 too)", async () => {
    render(<Harness box="imports" />);
    await settle();
    expect(input().maxLength).toBe(MAX_LEN);
    await type("z".repeat(200));
    expect(server.stored("imports")!.slots.general.q).toBe("z".repeat(MAX_LEN));
  });
  it("the server refuses what the app mirror would never send (the same caps), and a refusal does not break the box", async () => {
    // a write the mirror lets through but the server refuses: the box keeps working in memory
    const orig = server.fetcher;
    setFetcher(async (url, init) => (init?.method === "PUT" ? new Response(JSON.stringify({ error: "ui.kept_query.runs: a query is at most 80 characters" }), { status: 400 }) : orig(url, init)));
    render(<Harness box="runs" />);
    await settle();
    await type("still shown");
    expect(input().value).toBe("still shown");
    expect(screen.getByTestId("k-line").textContent).toMatch(/^Kept from last time/);
  });
  it("a value another build wrote that the caps refuse is read safely, never thrown", async () => {
    server.mine().set(keptKey("runs"), { version: 3, value: { slots: { general: { q: "x".repeat(300), recent: Array.from({ length: 9 }, (_, i) => `r${i}`) }, "bad slot": { q: "q", recent: [] }, "documents/a.md": 5 } } });
    render(<Harness box="runs" />);
    await waitFor(() => expect(screen.getByTestId("ready").textContent).toBe("true"));
    expect(input().value.length).toBeLessThanOrEqual(MAX_LEN);
    expect(keptOf("runs", "general").recent.length).toBeLessThanOrEqual(MAX_RECENT);
    expect(Object.keys(keptOf("runs", "bad slot")).length).toBe(2); // an unknown slot reads as empty
  });
  it("the account being down leaves the box working in memory and saying nothing", async () => {
    server.down = 503;
    render(<Harness box="shifting" />);
    await settle();
    await type("offline query");
    expect(input().value).toBe("offline query");
  });
});

describe("a change of person, sign-out and the browser's storage", () => {
  it("a change of signed-in person WITHOUT a reload drops the copy: the new person sees nothing, and the old person's queued write never goes out", async () => {
    render(<Harness box="ctrl_k" />);
    await settle();
    await type("alice private words");
    expect(input().value).toBe("alice private words");
    // alice types again, then the person changes before the write goes out
    fireEvent.change(input(), { target: { value: "alice second thought" } });
    server.as("bob");
    act(() => { resetState(); });
    await settle();
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    await settle();
    await waitFor(() => expect(input().value).toBe(""));
    expect(JSON.stringify(server.mine("bob").get(keptKey("ctrl_k")) ?? null)).not.toContain("alice");
    expect(server.seen.filter((r) => r.who === "bob" && r.method === "PUT").length).toBe(0);
    expect(document.body.textContent).not.toContain("alice");
    // bob types: only bob's store changes
    await type("bob words");
    expect(server.stored("ctrl_k", "bob")!.slots.general.q).toBe("bob words");
    expect(server.stored("ctrl_k", "alice")!.slots.general.q).toBe("alice private words");
  });
  it("a write queued behind another when the person changes never goes out - not as the old person, not as the new one", async () => {
    await loadKept();
    const orig = server.fetcher;
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    let blocked = 0;
    setFetcher(async (url, init) => {
      const r = await orig(url, init); // the server has it, as alice
      if (init?.method === "PUT" && blocked++ === 0) await gate; // ... but the answer is held: the write is in flight
      return r;
    });
    const first = keepQuery("library", "general", "alice one");
    const second = keepQuery("library", "general", "alice two"); // queued behind the first
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    server.as("bob");
    act(() => { resetState(); });
    await act(async () => { release(); await first; await second; });
    await settle();
    const puts = server.seen.filter((r) => r.method === "PUT");
    expect(puts.map((r) => r.who)).toEqual(["alice"]); // only the one already on the wire, as alice; the one queued behind it never went
    expect(server.stored("library", "alice")!.slots.general.q).toMatch(/^alice /);
    expect(server.stored("library", "bob")).toBeUndefined();
    expect(keptOf("library", "general")).toEqual({ q: "", recent: [] });
  });
  it("sign-out (the page's copy reset, nothing written) empties the box and the cached results", async () => {
    const fetcher = async (q: string) => [`result for ${q}`];
    render(<Harness box="shifting" fetcher={fetcher} />);
    await settle();
    await type("results please");
    await waitFor(() => expect(screen.getByTestId("results").textContent).toContain("result for results please"));
    const before = server.seen.filter((r) => r.method !== "GET").length;
    act(() => { resetState(); });
    await settle();
    expect(input().value).toBe("");
    expect(screen.getByTestId("results").textContent).toBe("");
    expect(keptOf("shifting", "general")).toEqual({ q: "", recent: [] });
    expect(server.seen.filter((r) => r.method !== "GET").length).toBe(before); // resetting writes nothing (not even a null)
  });
  it("a screen that knows its person drops a copy read for someone else", async () => {
    server.mine().set(keptKey("runs"), { version: 1, value: { slots: { general: { q: "alice", recent: ["alice"] } } } });
    const { syncKeptSubject } = await import("../src/lib/kept-query");
    syncKeptSubject("u-alice");
    await act(async () => { await loadKept(); });
    expect(keptOf("runs", "general").q).toBe("alice");
    syncKeptSubject("u-bob");
    expect(keptOf("runs", "general").q).toBe("");
  });
  it("nothing is written to localStorage, sessionStorage or a cookie: a storage dump after use holds only workbench.theme", async () => {
    window.localStorage.setItem("workbench.theme", "dark");
    for (const box of KEPT_BOXES) {
      render(<Harness box={box} fetcher={async (q) => [q]} />);
      await settle();
      await type(`private words in ${box}`);
      fireEvent.click(screen.getByTestId("k-x"));
      await settle();
      cleanup();
    }
    const dump = { local: Object.keys(window.localStorage), session: Object.keys(window.sessionStorage), cookie: document.cookie };
    expect(dump).toEqual({ local: ["workbench.theme"], session: [], cookie: "" });
    expect(JSON.stringify([...Array(window.localStorage.length).keys()].map((i) => window.localStorage.getItem(window.localStorage.key(i)!)))).not.toContain("private words");
  });
});

describe("results: shown from memory at once, refreshed in the background, never stored", () => {
  it("reopening a box shows the cached results of the kept query immediately (stale), then the fresh ones", async () => {
    let n = 0;
    const gate: { release?: () => void } = {};
    const fetcher = (q: string) => {
      n++;
      if (n === 1) return Promise.resolve([`first ${q}`]);
      return new Promise<string[]>((res) => { gate.release = () => res([`fresh ${q}`]); });
    };
    const first = render(<Harness box="library" fetcher={fetcher} />);
    await settle();
    await type("vrm");
    await waitFor(() => expect(screen.getByTestId("results").textContent).toBe("first vrm"));
    first.unmount();
    render(<Harness box="library" fetcher={fetcher} />);
    // the second open: the kept query and the old results are on screen before the refresh has answered
    expect(input().value).toBe("vrm");
    expect(screen.getByTestId("results").textContent).toBe("first vrm");
    await waitFor(() => expect(screen.getByTestId("stale").textContent).toBe("true"));
    await act(async () => { gate.release?.(); });
    await waitFor(() => expect(screen.getByTestId("results").textContent).toBe("fresh vrm"));
    expect(screen.getByTestId("stale").textContent).toBe("false");
    // results never reached the server: nothing but queries in any request
    expect(JSON.stringify(server.seen)).not.toMatch(/first vrm|fresh vrm/);
  });
  it("after a reload the kept query is searched again (the results are not stored anywhere)", async () => {
    let calls = 0;
    const fetcher = async (q: string) => { calls++; return [`found ${q}`]; };
    render(<Harness box="documents" fetcher={fetcher} />);
    await settle();
    await type("again");
    await waitFor(() => expect(screen.getByTestId("results").textContent).toBe("found again"));
    reload();
    calls = 0;
    render(<Harness box="documents" fetcher={fetcher} />);
    await waitFor(() => expect(screen.getByTestId("results").textContent).toBe("found again"));
    expect(calls).toBe(1);
  });
});

describe("the hook can be driven without React", () => {
  it("keepQuery / clearQuery write the same values the box does", async () => {
    await loadKept();
    await keepQuery("shifting", "general", "a query");
    await clearQuery("shifting", "general");
    expect(server.stored("shifting")).toEqual({ slots: { general: { q: "", recent: ["a query"] } } });
    expect(getLockedDocument()).toBeNull();
    expect(requestLog().every((r) => !/localStorage/.test(String(r)))).toBe(true);
    clearRequestLog();
  });
});

describe("act-as: an admin acting as a person neither reads nor writes that person's kept queries (Case 11)", () => {
  const alice = { slots: { general: { q: "ALICE-PRIVATE-WORDS", recent: ["ALICE-PRIVATE-WORDS"] } } };
  it("with the shell's flag set, every box starts empty, reads nothing from the account (even from a server that would answer) and shows none of alice's text", async () => {
    server.mine("alice").set(keptKey("ctrl_k"), { value: alice, version: 1 });
    setKeptActAs(true);
    render(<Harness box="ctrl_k" />);
    await settle();
    expect(screen.getByTestId("ready").textContent).toBe("true");
    expect(input().value).toBe("");
    expect(document.body.textContent).not.toContain("ALICE-PRIVATE");
    expect(server.seen.filter((r) => r.url.startsWith("/workbench/settings")).length).toBe(0); // not even a read of the list
    expect(keptOf("ctrl_k", "general")).toEqual({ q: "", recent: [] });
  });
  it("typing under act-as is shown but never written: no PUT is sent, alice's recent chips are untouched", async () => {
    server.mine("alice").set(keptKey("library"), { value: alice, version: 1 });
    setKeptActAs(true);
    render(<Harness box="library" />);
    await settle();
    await type("the admin's own words");
    expect(input().value).toBe("the admin's own words");
    expect(server.puts("library").length).toBe(0);
    expect(server.stored("library", "alice")).toEqual(alice);
    await act(async () => { await keepQuery("library", "general", "more admin words"); await clearQuery("library", "general"); });
    expect(server.puts("library").length).toBe(0);
  });
  it("the server's own refusal (403 on a kept write) stops further writes even if the shell never said so", async () => {
    server.acting = true; // the server knows; the flag is not set yet (the /auth/me answer has not come)
    render(<Harness box="documents" />);
    await settle();
    expect(input().value).toBe(""); // the withheld list: nothing to show
    await type("first");
    expect(server.puts("documents").length).toBe(1); // refused 403 ...
    expect(isKeptActAs()).toBe(true);
    await type("second");
    expect(server.puts("documents").length).toBe(1); // ... and nothing more is sent
  });
  it("the shell sets the flag from /auth/me (impersonating) and clears it when the admin stops", async () => {
    const { loadShellData } = await import("../src/lib/shell-data");
    const me = (imp: unknown) => setFetcher(async (u) => new Response(JSON.stringify(u.startsWith("/workbench/auth/me") ? { kind: "user", impersonating: imp } : {}), { status: 200 }));
    me({ sub: "u-alice", name: "Alice", reason: "support", since: "t", until: null });
    await loadShellData(() => {});
    expect(isKeptActAs()).toBe(true);
    me(null);
    await loadShellData(() => {});
    expect(isKeptActAs()).toBe(false);
  });
});

describe("the guards the tester pinned (fix round 1: MT1 and MT2)", () => {
  it("MT1: the previous person's settings read, still on the wire when the person changes, never fills the new person's copy", async () => {
    server.mine("alice").set(keptKey("ctrl_k"), { value: { slots: { general: { q: "ALICE-MARKER-Q", recent: ["ALICE-MARKER-Q"] } } }, version: 1 });
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    const orig = server.fetcher;
    let held = 0;
    setFetcher(async (url, init) => {
      const r = await orig(url, init); // answered for alice
      if ((init?.method ?? "GET") === "GET" && held++ === 0) await gate; // ... but the answer is held on the wire
      return r;
    });
    const p = loadKept();
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    server.as("bob");
    server.down = 503; // bob's own read fails: only alice's late answer could fill the copy
    act(() => { resetState(); });
    render(<Harness box="ctrl_k" />);
    await act(async () => { release(); await p; });
    await settle();
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(keptOf("ctrl_k", "general").q).not.toContain("ALICE");
    expect(document.body.innerHTML).not.toContain("ALICE-MARKER-Q");
  });
  it("MT2: the previous person's cached results are never shown to the next person who asks the same words", async () => {
    let resolveBob: (v: string[]) => void = () => {};
    const { unmount } = render(<Harness box="podcasts" fetcher={async (q) => [`ALICE-RESULT for ${q}`]} />);
    await settle();
    fireEvent.change(input(), { target: { value: "shared words" } });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    await settle();
    await waitFor(() => expect(document.body.innerHTML).toContain("ALICE-RESULT"));
    unmount();
    server.as("bob");
    act(() => { resetState(); });
    server.mine("bob").set(keptKey("podcasts"), { value: { slots: { general: { q: "shared words", recent: ["shared words"] } } }, version: 1 });
    render(<Harness box="podcasts" fetcher={() => new Promise<string[]>((r) => { resolveBob = r; })} />);
    await settle();
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(document.body.innerHTML).not.toContain("ALICE-RESULT");
    await act(async () => { resolveBob(["BOB-RESULT"]); await new Promise((r) => setTimeout(r, 5)); });
    expect(document.body.innerHTML).toContain("BOB-RESULT");
  });
});

// rwr-doc-find-tool round 3: a kept query is one person's typed text. Before each write the hook asks the server who is signed in; a page that has not yet
// noticed a new person sends none of the first one's words, in any of the boxes.
describe("another person signed in before the page noticed", () => {
  const sent: { method: string; url: string }[] = [];
  let who: string | null = "u-bob";
  const wire = () => {
    sent.length = 0;
    setFetcher(async (u, init) => {
      sent.push({ method: init?.method ?? "GET", url: u });
      if (u === "/workbench/workspace/whoami") return who === null ? new Response("{}", { status: 500 }) : new Response(JSON.stringify({ subject_sub: who }), { status: 200 });
      return new Response(JSON.stringify({ version: 1 }), { status: 200 });
    });
  };
  afterEach(() => { setPageSubject(null); });
  it.each(KEPT_BOXES.map((b) => [b] as const))("%s: nothing is written and the copy is dropped", async (box) => {
    resetKept(); setPageSubject("u-alice"); who = "u-bob"; wire();
    expect(await keepQuery(box, "general", "alice words")).toBe(false);
    expect(sent.filter((r) => r.method !== "GET")).toEqual([]);
    expect(keptOf(box, "general").q).toBe("");
  });
  it("who is signed in cannot be read: nothing is written, the page keeps what was typed", async () => {
    resetKept(); setPageSubject("u-alice"); who = null; wire();
    expect(await keepQuery("documents", "general", "alice words")).toBe(false);
    expect(sent.filter((r) => r.method !== "GET")).toEqual([]);
    expect(keptOf("documents", "general").q).toBe("alice words");
  });
  it("the session changes between the question and the write: the server's 412 is taken as not saved", async () => {
    resetKept(); setPageSubject("u-alice");
    setFetcher(async (u) => u === "/workbench/workspace/whoami" ? new Response(JSON.stringify({ subject_sub: "u-alice" }), { status: 200 }) : new Response(JSON.stringify({ error: "subject_changed" }), { status: 412 }));
    expect(await keepQuery("documents", "general", "alice words")).toBe(false);
  });
  it("the same person: written once, after the question", async () => {
    resetKept(); setPageSubject("u-alice"); who = "u-alice"; wire();
    expect(await keepQuery("documents", "general", "alice words")).toBe(true);
    expect(sent.map((r) => r.method)).toEqual(["GET", "PUT"]);
  });
});

// Review 1: the order of use is the Find sources box's alone, and a conflict never takes words from either side.
describe("the order of use and the other boxes", () => {
  const body = () => server.seen.filter((r) => r.method === "PUT").at(-1)!.body.value;
  it.each(KEPT_BOXES.filter((b) => b !== "find").map((b) => [b] as const))("%s sends the same bytes as before: no use counter", async (box) => {
    await keepQuery(box, "documents/d.md", "one"); await keepQuery(box, "general", "two"); await keepQuery(box, "documents/d.md", "one");
    expect(JSON.stringify(body())).toBe(JSON.stringify({ slots: { general: { q: "two", recent: ["two"] }, "documents/d.md": { q: "one", recent: ["one"] } } }));
    expect(server.seen.filter((r) => r.method === "PUT").length).toBe(2);
    expect(await markUsed(box, "general")).toBe(false);
  });
  it("find: the same words kept again after another slot was used count as a use", async () => {
    await keepQuery("find", "documents/a.md", "one"); await keepQuery("find", "documents/b.md", "two"); await keepQuery("find", "documents/a.md", "one");
    const s = server.stored("find")!.slots as any;
    expect(s["documents/a.md"].u).toBeGreaterThan(s["documents/b.md"].u);
  });
  const seed = (box: KeptBox, slots: Record<string, unknown>) => server.mine().set(keptKey(box), { version: 1, value: { slots } });
  const kq = (q: string, u?: number) => ({ q, recent: [q], ...(u === undefined ? {} : { u }) });
  it("find: two slots with the same counter are neither the one used last: using one is written", async () => {
    seed("find", { "documents/a": kq("a", 5), "documents/b": kq("b", 5) });
    await loadKept(); await markUsed("find", "documents/a");
    expect(server.puts("find").length).toBe(1);
  });
  it("find: the slot being written is never the one dropped, even with no counter and four counted others", async () => {
    seed("find", { "documents/old": kq("old"), "documents/b": kq("b", 1), "documents/c": kq("c", 2), "documents/d": kq("d", 3) });
    await loadKept();
    await keepQuery("find", "documents/e", "e");
    await clearQuery("find", "documents/old");
    expect(Object.keys(server.stored("find")!.slots)).toContain("documents/old");
  });
  it("a box with no counter: the same words kept again count as a use when a fifth slot drops one", async () => {
    for (const x of ["a", "b", "c", "d"]) await keepQuery("ctrl_k", "documents/" + x, x);
    await keepQuery("ctrl_k", "documents/a", "a");
    await keepQuery("ctrl_k", "documents/e", "e");
    expect(Object.keys(server.stored("ctrl_k")!.slots).sort()).toEqual(["documents/a", "documents/c", "documents/d", "documents/e"]);
  });
  it("find: a copy that kept its own unsaved change is not what the use is judged on", async () => {
    seed("find", { "documents/a": kq("a", 1), "documents/b": kq("b", 2) });
    await loadKept();
    setFetcher(async (u, init) => { if (init?.method === "PUT") throw new TypeError("network"); return server.fetcher(u, init); });
    await keepQuery("find", "documents/a", "a2"); // not saved: the page keeps its own copy, where a is the one used last
    setFetcher(server.fetcher);
    server.mine().set(keptKey("find"), { version: 2, value: { slots: { "documents/a": kq("a", 1), "documents/b": kq("b", 7) } } });
    void loadKept(); await markUsed("find", "documents/a");
    const s = server.stored("find")!.slots as any;
    expect(s["documents/a"].u).toBeGreaterThan(s["documents/b"].u);
  });
  it("find: a slot the awaited read found dropped is put back on the screen as well as on the account", async () => {
    seed("find", { general: kq("mine", 1) });
    render(<Harness box="find" />);
    await settle();
    expect(input().value).toBe("mine");
    server.mine().set(keptKey("find"), { version: 2, value: { slots: { "documents/x": kq("x", 9) } } });
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const before = env.IS_REACT_ACT_ENVIRONMENT;
    env.IS_REACT_ACT_ENVIRONMENT = false; // React renders when a browser would, not when act() flushes
    try {
      void loadKept(); await markUsed("find", "general");
      await waitFor(() => expect(input().value).toBe("mine"));
    } finally { env.IS_REACT_ACT_ENVIRONMENT = before; }
    expect(Object.keys(server.stored("find")!.slots)).toContain("general");
  });
  it("find: what the other tab kept for a slot is shown once a conflict has read it", async () => {
    render(<Harness box="find" />);
    await settle();
    await act(async () => { await keepQuery("find", "general", "mine"); });
    expect(input().value).toBe("mine");
    const row = server.mine().get(keptKey("find")) as any;
    server.mine().set(keptKey("find"), { value: { slots: { general: { q: "theirs", recent: ["theirs"], u: 2 } } }, version: row.version + 1 });
    await act(async () => { await keepQuery("find", "documents/b.md", "elsewhere"); });
    expect(input().value).toBe("theirs");
  });
  it("find: a second write still queued when the first is refused as stale keeps its words", async () => {
    await keepQuery("find", "documents/x.md", "x");
    const row = server.mine().get(keptKey("find"))!;
    server.mine().set(keptKey("find"), { value: { slots: { "documents/x.md": { q: "x", recent: ["x"], u: 1 }, "documents/other-tab.md": { q: "theirs", recent: ["theirs"], u: 2 } } }, version: row.version + 1 });
    const one = keepQuery("find", "documents/a.md", "first");
    const two = keepQuery("find", "documents/b.md", "second");
    await one; await two;
    const slots = server.stored("find")!.slots;
    expect([slots["documents/a.md"]?.q, slots["documents/b.md"]?.q, slots["documents/other-tab.md"]?.q, slots["documents/x.md"]?.q]).toEqual(["first", "second", "theirs", "x"]);
  });
});

// Round 4: what happens between the question "who is signed in" and its answer. The answer is held, the page changes, and then it arrives.
describe("the page changes while who is signed in is being asked", () => {
  let release!: (who: string) => void;
  let asked = 0;
  const sent: string[] = [];
  const fetched: string[] = [];
  const fetcher = async (q: string) => { fetched.push(q); return [q]; };
  const wire = () => {
    asked = 0; sent.length = 0; fetched.length = 0;
    const answer = new Promise<string>((r) => { release = r; });
    setFetcher(async (u, init) => {
      const method = init?.method ?? "GET";
      if (u === "/workbench/workspace/whoami") { asked++; return new Response(JSON.stringify({ subject_sub: await answer }), { status: 200 }); }
      if (method !== "GET") sent.push(`${method} ${u}`);
      return server.fetcher(u, init);
    });
  };
  const answer = async (who: string) => { await act(async () => { release(who); for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); }); };
  const asking = () => waitFor(() => expect(asked).toBeGreaterThan(0));
  afterEach(() => { setPageSubject(null); });
  // a box with a kept query and a fetcher: opening it asks who is there before it fetches
  const open = async () => {
    server.mine().set(keptKey("documents"), { value: { slots: { general: { q: "alice words", recent: [] } } }, version: 1 });
    setPageSubject("u-alice"); wire();
    render(<Harness box="documents" fetcher={fetcher} />);
    await asking();
  };

  it("a kept write: the page's state is reset, and the words are not written", async () => {
    setPageSubject("u-alice"); wire();
    const done = keepQuery("documents", "general", "old page words");
    await asking();
    act(() => { resetState(); });
    await answer("u-alice");
    expect(await done).toBe(false);
    expect(sent).toEqual([]);
  });
  it("a fetch: another person is there, and the words are not fetched with", async () => {
    await open();
    await answer("u-bob");
    expect(fetched).toEqual([]);
  });
  it("a fetch: who is signed in cannot be read, and the words are not fetched with", async () => {
    await open();
    await answer("");
    expect(fetched).toEqual([]);
  });
  it("a fetch: the page's state is reset, and the words are not fetched with", async () => {
    await open();
    act(() => { resetState(); });
    await answer("u-alice");
    expect(fetched).toEqual([]);
  });
  it("a fetch: a late 'another person' about the old page does not drop what the new page holds", async () => {
    await open();
    act(() => { resetState(); });
    rememberCached("documents", "list", ["the new page's list"]);
    await answer("u-bob");
    expect(peekCached("documents", "list")).toEqual(["the new page's list"]);
  });
});
