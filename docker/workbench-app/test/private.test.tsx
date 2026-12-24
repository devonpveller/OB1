// "Only me" (rwr-lib-private): the Library's private tab and the Research screen's private jobs, over the owner-scoped routes
// /workbench/contract/private/* (rw-owner-private-view). The back end is e2e/private-fake.mjs - the one the e2e stub serves too -
// which applies the rules of the real routes (cursor paging on `next`, newest first with ties, page caps, the empty answer for anyone
// who is not the owner, no-store). Planted marks: PRIV-ALICE is in every private text of alice's, PRIV-BOB in bob's; "admin" is a
// signed-in person who owns nothing (a non-owner admin: the route answers him empty).
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { navigate } from "../src/lib/router";
import { resetState } from "../src/lib/state";
import { titles } from "../src/lib/recent";
import { createFake, PEOPLE } from "../e2e/docs-fake.mjs";
import { createLibraryFake, SRC, SRC_PRIVATE_A, PRIVATE_MARKER } from "../e2e/library-fake.mjs";
import { createRunsFake } from "../e2e/runs-fake.mjs";
import { createPrivateFake, PRIV_MARK, BOB_MARK, PRIV_CLAIM_MIXED, PRIV_CLAIM_PRIVATE, PRIV_JOBS, PRIV_POD, SHARED_GROUNDING, CLAIM_ID, JOB_ID, MSRC_ID } from "../e2e/private-fake.mjs";
import { snippetParts, readAll, PAGE, LIST_PAGE, type Page } from "../src/screens/library/private-data";

type Person = "alice" | "bob" | "admin";
const SUBS: Record<Person, string> = { alice: PEOPLE.alice.sub, bob: PEOPLE.bob.sub, admin: "u-admin" };
const docs = createFake();
const lib = createLibraryFake({ docs });
const runs = createRunsFake();
const priv = createPrivateFake();
let who: Person;
let seen: { method: string; url: string; cache: RequestCache | undefined; who: Person }[];
let override: ((url: string) => Promise<Response> | Response | null) | null = null;

const j = (status: number, b: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json", ...headers } });
function wire() {
  setFetcher(async (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    seen.push({ method, url, cache: init?.cache, who });
    const o = override?.(url);
    if (o) return o;
    const p = url.split("?")[0];
    const sub = SUBS[who];
    if (p === "/workbench/workspace/whoami") return j(200, { subject_sub: sub, actor_sub: sub, name: who });
    if (p === "/workbench/auth/me") return j(200, { mode: "forward-auth", signed_in: true, kind: "user", subject_sub: sub, name: who });
    if (p === "/workbench/contract/sessions") return j(200, { sessions: [] });
    if (p === "/workbench/intake/jobs") return j(200, { jobs: [] });
    if (p === "/workbench/contract/cleanup/sources") return j(200, { sources: [], total: 0 });
    if (p === "/workbench/contract/cleanup/reopen-candidates") return j(200, { candidates: [] });
    const pv = priv.handle(who, method, url);
    if (pv) return j(pv.status, pv.body, pv.headers);
    if (who === "admin") return j(404, { error: "not found" });
    const r = lib.handle(who, method, url, body) ?? docs.handle(who, method, url, body) ?? runs.handle(method, url, body, sub);
    if (!r) return j(404, { error: `no fake for ${method} ${url}` });
    return j((r as { status: number }).status, (r as { body: unknown }).body);
  });
}
async function boot(path: string, as: Person = "alice") {
  cleanup(); clearRequestLog(); resetState(); titles.clear();
  lib.reset(); docs.reset(); priv.reset(); who = as; seen = []; override = null;
  window.localStorage.clear(); window.sessionStorage.clear();
  window.history.pushState({}, "", path);
  wire();
  render(<App />);
}
const T = (id: string) => screen.getByTestId(id);
const Q = (id: string) => screen.queryByTestId(id);
const claimsDone = () => waitFor(() => expect(T("priv-claims").getAttribute("data-state")).toBe("ok"), { timeout: 150000 });
const claimIds = () => screen.queryAllByTestId("priv-claim").map((e) => e.getAttribute("data-id")!);
const pageText = () => document.body.textContent ?? "";
const privReads = () => seen.filter((r) => r.url.startsWith("/workbench/contract/private/"));
const claimPages = () => privReads().filter((r) => /\/private\/claims\?/.test(r.url));
const bootTab = async (as: Person = "alice") => { await boot("/library/private", as); await claimsDone(); };
const by = (arr: string[]) => [...new Set(arr)];

beforeEach(() => { override = null; });
afterEach(() => { cleanup(); override = null; });

describe("the tab", () => {
  it("is the 'Only me' chip of Saved (the tab is gone, rwr-lib-saved-fid; its old address opens it), with the heading 'Who can see it: only me'", async () => {
    await bootTab();
    const tabs = within(T("library-tabs")).getAllByRole("link").map((a) => a.textContent);
    expect(tabs).toEqual(["Discover", "For my document", "Saved", "Insights"]);
    expect(T("tab-saved").getAttribute("aria-current")).toBe("page");
    expect(T("saved-who-me").getAttribute("aria-pressed")).toBe("true");
    expect(T("priv-title").textContent).toBe("Who can see it: only me");
    expect(Q("panel-coming")).toBeNull();
    await waitFor(() => expect(document.title).toBe("Library - Research workbench"));
  });
  it("uses a radio group and a search box, never a <select> or <datalist> (that is the picker's alone)", async () => {
    await bootTab();
    expect(document.querySelector("select, datalist")).toBeNull();
    expect(within(T("private-tab")).getAllByRole("radiogroup").length).toBe(2); // the time strip above has its own (This week / This month / Custom)
  });
});

describe("paging: every private claim, across pages, each once", () => {
  it("alice sees all of her planted claims; the page walks `next` to its end", async () => {
    await bootTab();
    const want = priv.ownerRows("alice").claims;
    expect(want.length).toBe(PRIV_CLAIM_PRIVATE + PRIV_CLAIM_MIXED + 1);
    expect(want.length).toBeGreaterThan(2 * PAGE); // beyond one page, beyond two
    const got = claimIds();
    expect(got.length).toBe(want.length);
    expect(new Set(got).size).toBe(got.length); // each once
    expect([...got].sort()).toEqual([...want].sort()); // none missing
    const pages = claimPages();
    expect(pages.length).toBe(Math.ceil(want.length / PAGE));
    expect(pages[0].url).not.toMatch(/before=/);
    expect(pages.slice(1).every((r) => /before=[A-Za-z0-9_-]{20,}/.test(r.url))).toBe(true);
    expect(by(pages.map((r) => /limit=(\d+)/.exec(r.url)![1]))).toEqual([String(PAGE)]);
    expect(Q("priv-claims-partial")).toBeNull();
  });
  it("a list that is an exact multiple of the page ends on the empty last page (next is set on a full page)", async () => {
    await boot("/library/private");
    priv.dropAll("alice"); priv.plantClaims("alice", 2 * PAGE);
    cleanup(); await boot("/library/private"); priv.dropAll("alice"); priv.plantClaims("alice", 2 * PAGE);
    cleanup(); clearRequestLog(); seen = []; render(<App />); await claimsDone();
    await waitFor(() => expect(claimIds().length).toBe(2 * PAGE));
    await waitFor(() => expect(claimPages().length).toBe(3));
  });
  it("rows that share one timestamp across a page boundary are neither lost nor doubled", async () => {
    await bootTab(); // the fake plants seven rows per timestamp; 100 is not a multiple of 7
    const got = claimIds();
    expect(new Set(got).size).toBe(priv.ownerRows("alice").claims.length);
  });
  it("a server that repeats its cursor ends the read, and the screen says it did not read to the end", async () => {
    await boot("/library/private");
    let n = 0;
    override = (url) => {
      if (!/\/private\/claims\?/.test(url)) return null;
      n++;
      const r = priv.handle("alice", "GET", url.replace(/before=[^&]*&?/, ""))!; // always page one, always the same cursor
      return j(r.status, r.body);
    };
    cleanup(); clearRequestLog(); seen = []; render(<App />);
    await waitFor(() => expect(T("priv-claims").getAttribute("data-state")).toBe("ok"), { timeout: 150000 });
    expect(n).toBeLessThanOrEqual(3);
    await waitFor(() => expect(claimIds().length).toBe(PAGE)); // the one page, each once
    expect(T("priv-claims-partial").textContent).toMatch(/not read to the end/);
  });
  it("a page that fails keeps the rows read so far, says so, and offers a retry; it is never shown as empty", async () => {
    await boot("/library/private");
    let calls = 0;
    override = (url) => (/\/private\/claims\?/.test(url) && ++calls === 2 ? j(500, { error: "down" }) : null);
    cleanup(); clearRequestLog(); seen = []; render(<App />);
    await waitFor(() => expect(T("priv-claims").getAttribute("data-state")).toBe("failed"), { timeout: 150000 });
    expect(T("priv-claims-failed").textContent).toMatch(/could not be read/);
    expect(Q("priv-claims-empty")).toBeNull();
    override = null;
    fireEvent.click(within(T("priv-claims-failed")).getByRole("button", { name: "Try again" }));
    await claimsDone();
    await waitFor(() => expect(claimIds().length).toBe(priv.ownerRows("alice").claims.length));
  });
  it("a 200 that is not the route's shape is a failed read, not an empty list", async () => {
    await boot("/library/private");
    override = (url) => (/\/private\/claims\?/.test(url) ? j(200, { claims: [] }) : null);
    cleanup(); clearRequestLog(); seen = []; render(<App />);
    await waitFor(() => expect(T("priv-claims").getAttribute("data-state")).toBe("failed"), { timeout: 150000 });
    expect(Q("priv-claims-empty")).toBeNull();
  });
  it("a FULL page whose `next` is missing, or is not a string, is not the end: the screen says it did not read to the end (claims and jobs)", async () => {
    for (const [what, fix] of [["missing", (b: any) => { delete b.next; }], ["a number", (b: any) => { b.next = 42; }], ["undefined-like false", (b: any) => { b.next = false; }]] as const) {
      await boot("/library/private");
      override = (url) => {
        if (!/\/private\/claims\?/.test(url)) return null;
        const r = priv.handle("alice", "GET", url)!; fix(r.body);
        return j(r.status, r.body);
      };
      cleanup(); clearRequestLog(); seen = []; render(<App />);
      await waitFor(() => expect(T("priv-claims").getAttribute("data-state")).toBe("ok"), { timeout: 150000 });
      await waitFor(() => expect(claimIds().length, what).toBe(PAGE));
      expect(T("priv-claims-partial").textContent, what).toMatch(/not read to the end/);
      await waitFor(() => expect(claimPages().length, what).toBe(1));
    }
    await boot("/research");
    override = (url) => {
      if (!/private\/jobs\?/.test(url)) return null;
      const r = priv.handle("alice", "GET", url)!; delete r.body.next;
      return j(r.status, r.body);
    };
    cleanup(); clearRequestLog(); seen = []; render(<App />);
    await waitFor(() => expect(T("private-jobs").getAttribute("data-state")).toBe("ok"), { timeout: 150000 });
    await waitFor(() => expect(screen.getAllByTestId("pj-job").length).toBe(PAGE));
    expect(T("pj-partial").textContent).toMatch(/not read to the end/);
  });
  it("readAll itself: each id once, stops on null, stops on a repeated cursor", async () => {
    const mk = (ids: string[], next: string | null): Page<{ id: string }> => ({ rows: ids.map((id) => ({ id })), next, signIn: false });
    const seq = [mk(["a", "b"], "c1"), mk(["b", "c"], "c2"), mk(["d"], null)];
    let i = 0;
    const r = await readAll(async () => seq[i++], () => {}, () => true);
    expect(r.rows.map((x) => x.id)).toEqual(["a", "b", "c", "d"]);
    expect(r.complete).toBe(true);
    let k = 0;
    const loop = await readAll(async () => mk([String(k++)], "same"), () => {}, () => true);
    expect(loop.complete).toBe(false);
    expect(loop.rows.length).toBe(2);
    const stopped = await readAll(async () => mk(["x"], "n"), () => {}, () => false);
    expect(stopped.rows.length).toBe(0); // nothing is kept once the read is no longer live
    expect(stopped.complete).toBe(false);
  });
});

describe("the filters", () => {
  it("the kind filter shows only private claims, or only the shared claims that carry my private link; each carries its marker", async () => {
    await bootTab();
    fireEvent.click(T("priv-kind-mixed"));
    await waitFor(() => expect(T("priv-claims").getAttribute("data-state")).toBe("ok"));
    await waitFor(() => expect(claimIds().length).toBe(PRIV_CLAIM_MIXED));
    await waitFor(() => expect(screen.getAllByTestId("priv-claim").every((e) => e.getAttribute("data-kind") === "mixed")).toBe(true));
    await waitFor(() => expect(screen.getAllByTestId("priv-marker")[0].textContent).toMatch(/Mixed/));
    await waitFor(() => expect(screen.getAllByTestId("priv-shared")[0].textContent).toContain(SHARED_GROUNDING));
    fireEvent.click(T("priv-kind-private"));
    await waitFor(() => expect(claimIds().length).toBe(PRIV_CLAIM_PRIVATE + 1));
    await waitFor(() => expect(screen.getAllByTestId("priv-claim").every((e) => e.getAttribute("data-kind") === "private")).toBe(true));
    await waitFor(() => expect(screen.getAllByTestId("priv-marker")[0].textContent).toMatch(/Private: only me/));
  });
  it("a word filter is searched on the server and the rows of the old filter are gone at once", async () => {
    await bootTab();
    fireEvent.change(T("priv-claim-q"), { target: { value: "claim 7:" } });
    fireEvent.click(T("priv-claim-go"));
    await waitFor(() => expect(claimIds().length).toBeGreaterThan(0));
    await claimsDone();
    await waitFor(() => expect(screen.getAllByTestId("priv-claim-text").every((e) => /claim 7:/.test(e.textContent!))).toBe(true));
    fireEvent.change(T("priv-claim-q"), { target: { value: "no such words anywhere" } });
    fireEvent.click(T("priv-claim-go"));
    await waitFor(() => expect(Q("priv-claims-empty")).not.toBeNull());
    expect(claimIds().length).toBe(0);
    expect(T("priv-claims-empty").textContent).toMatch(/has those words/);
  });
  it("an answer that arrives after the filter changed is dropped (rows of the old filter never show under the new one)", async () => {
    await boot("/library/private");
    let release: () => void = () => {};
    const held = new Promise<void>((r) => { release = r; });
    let first = true;
    override = (url) => {
      if (!/\/private\/claims\?/.test(url) || /kind=mixed/.test(url) || !first) return null;
      first = false;
      return held.then(() => { const r = priv.handle("alice", "GET", url)!; return j(r.status, r.body); });
    };
    cleanup(); clearRequestLog(); seen = []; render(<App />);
    await screen.findByTestId("priv-kind-mixed");
    fireEvent.click(T("priv-kind-mixed"));
    await waitFor(() => expect(claimIds().length).toBe(PRIV_CLAIM_MIXED));
    release();
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    await claimsDone();
    await waitFor(() => expect(screen.getAllByTestId("priv-claim").every((e) => e.getAttribute("data-kind") === "mixed")).toBe(true));
    await waitFor(() => expect(claimIds().length).toBe(PRIV_CLAIM_MIXED));
  });
});

describe("what a private row offers", () => {
  it("shows its marker, its private sources (opened in the one-source screen) and nothing to cite, add, save or share", async () => {
    await bootTab();
    await waitFor(() => expect(within(T("priv-claims")).getAllByTestId("priv-marker").length).toBe(claimIds().length)); // the claims section (the sources section has its own markers)
    const first = screen.getAllByTestId("priv-claim")[0];
    const names = [...first.querySelectorAll("button, a")].map((e) => e.textContent!.toLowerCase());
    expect(names.filter((n) => /cite|add|save|share|publish|send|copy/.test(n))).toEqual([]);
    const tab = T("private-tab");
    const controls = [...tab.querySelectorAll("button, a")].map((e) => (e.textContent ?? "").toLowerCase());
    expect(controls.filter((n) => /\b(cite|add to|save|share|publish)\b/.test(n))).toEqual([]);
    const link = screen.getAllByTestId("priv-open-source")[0] as HTMLAnchorElement;
    expect(link.getAttribute("href")).toMatch(/^\/library\?source=[0-9a-f-]{36}&from=private$/);
  });
  it("the private-report claim is in alice's list, marked private", async () => {
    await bootTab();
    const row = screen.getAllByTestId("priv-claim").find((e) => e.textContent!.includes(PRIVATE_MARKER))!;
    expect(row.getAttribute("data-kind")).toBe("private");
    await waitFor(() => expect(within(row).getByTestId("priv-marker").textContent).toBe("Private: only me"));
  });
  it("opening a private source from here shows the marker on the one-source screen, opened from 'Only me', with no cite", async () => {
    await bootTab();
    const row = screen.getAllByTestId("priv-claim").find((e) => e.textContent!.includes(PRIVATE_MARKER))!;
    const href = (within(row).getByTestId("priv-open-source") as HTMLAnchorElement).getAttribute("href")!;
    expect(href).toContain(SRC_PRIVATE_A);
    act(() => navigate(href));
    await waitFor(() => expect(T("source").getAttribute("data-ready")).toBe("true"), { timeout: 150000 });
    expect(T("source-private-marker").textContent).toBe("Private: only me");
    expect(T("head-opened").textContent).toBe("Only me");
    expect(T("head-kind").textContent).toMatch(/private/);
    expect(Q("cite-section")).toBeNull();
    expect((T("item-add") as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect(document.title).toBe("Library - Research workbench"));
    expect(document.title).not.toMatch(/PRIVATE|inbox/);
  });
});

describe("nothing private is offered to save (V6 landing fix 2, integration review F1)", () => {
  const savedAsked = () => seen.filter((r) => r.url.includes("/contract/saved")).map((r) => r.url);
  it("the owner's private source: no Save buttons while the reader loads, none once it says private, and its saved state is never asked", async () => {
    // boot() with the reader of the private source held back until released, so the "still loading" window can be looked at
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    let held = true;
    cleanup(); clearRequestLog(); resetState(); titles.clear();
    lib.reset(); docs.reset(); priv.reset(); who = "alice"; seen = [];
    window.localStorage.clear(); window.sessionStorage.clear();
    window.history.pushState({}, "", `/library?source=${SRC_PRIVATE_A}&from=private`);
    wire();
    override = (url) => {
      if (!held || !url.includes(`/sources/${SRC_PRIVATE_A}/reader`)) return null;
      return gate.then(() => {
        held = false;
        const r = lib.handle("alice", "GET", url, undefined) as { status: number; body: unknown } | null;
        return r ? j(r.status, r.body) : j(404, { error: "no fake" });
      });
    };
    render(<App />);
    await waitFor(() => expect(T("source").getAttribute("data-ready")).toBe("false"));
    await act(async () => { await new Promise((r) => setTimeout(r, 100)); });
    expect(Q("save-buttons"), "no Save buttons while the reader is still loading").toBeNull();
    expect(savedAsked()).toEqual([]);
    await act(async () => { release(); await gate; });
    await waitFor(() => expect(T("source").getAttribute("data-ready")).toBe("true"), { timeout: 150000 });
    expect(T("source-private-marker").textContent).toBe("Private: only me");
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(Q("save-buttons"), "no Save buttons on the owner's private source").toBeNull();
    expect(savedAsked(), "its saved state was never asked").toEqual([]);
  });
  it("a shared source (the control): the Save buttons appear once the reader has answered", async () => {
    await boot(`/library?source=${SRC(1)}`);
    await waitFor(() => expect(T("source").getAttribute("data-ready")).toBe("true"), { timeout: 150000 });
    await waitFor(() => expect(Q("save-buttons")).not.toBeNull());
  });
});

describe("the fake follows the real routes (the tester's drift list)", () => {
  const get = (url: string, person = "alice", method = "GET") => priv.handle(person, method, "/workbench/contract/private/" + url)!;
  const hits = (q: string, extra = "") => get(`sources?q=${encodeURIComponent(q)}${extra}`).body.hits as { source_id: string; idx: number; snippet: string; kind: string }[];
  it("text search: whole words, any order, title counts, no prefix", () => {
    expect(hits("invoi").length).toBe(0); // no prefix match
    expect(hits("quarter").length).toBe(0);
    expect(hits("invoice quarterly", "&kind=podcast&limit=50").length).toBe(PRIV_POD); // any order
    expect(hits("ice numb").length).toBe(0); // not a substring
    expect(hits("podcast 7 quarterly").length).toBe(1); // words only in the TITLE and the chunk together
    expect(hits("episode 7 quarterly", "&kind=podcast").length).toBe(1);
  });
  it("snippets: at most 30 words, a marker pair per matched word, none when only the title matched", () => {
    const h = hits("quarterly invoice", "&kind=podcast")[0];
    expect((h.snippet.match(/<<HL>>/g) ?? []).length).toBe(2);
    expect((h.snippet.match(/<<\/HL>>/g) ?? []).length).toBe(2);
    const title = hits("podcast alice", "&kind=podcast")[0]; // only in the title
    expect(title.snippet).not.toMatch(/<<HL>>/);
    expect(title.snippet.split(/\s+/).length).toBeLessThanOrEqual(30);
  });
  it("a moved source with no chunk is searched on its own body and answers idx -1; a source can be of kind other", () => {
    const h = hits("gasket lorry");
    expect(h.length).toBe(1);
    expect(h[0].idx).toBe(-1);
    expect(h[0].kind).toBe("other");
    expect(h[0].snippet).toMatch(/<<HL>>gasket<<\/HL>>/);
    expect(hits("gasket lorry", "&kind=email").length).toBe(0);
  });
  it("hits are ordered by rank, then newest, then id, then idx", () => {
    const h = hits("mail 3 quarterly");
    expect(h.map((x) => x.idx)).toEqual([0, 1]);
    const all = hits("quarterly invoice", "&limit=50");
    expect(all.length).toBe(50);
  });
  it("a limit that is not 1 to 4 digits is a 400; a service is the seam's 403; a non-GET is the framework's 404; the claims q is trimmed", () => {
    for (const u of ["claims?limit=abc", "jobs?limit=-1", "sources?q=ab&limit=1.5", "claims?limit="]) expect(get(u).status, u).toBe(400);
    expect(get("claims?limit=0").status).toBe(200); // clamped to 1, as the route does
    expect(get("claims", "service").status).toBe(403);
    expect(get("claims", "alice", "POST").status).toBe(404);
    expect(get("claims", "alice", "POST").headers).toBeUndefined();
    expect(get("claims?q=%20%20claim%207%3A%20").body.claims.length).toBeGreaterThan(0);
  });
});

describe("moved email and podcast sources: searched inside the private view", () => {
  const listDone = () => waitFor(() => expect(T("priv-sources").getAttribute("data-state")).toBe("ok"), { timeout: 150000 });
  const search = async (words: string, kind?: string) => {
    fireEvent.change(T("priv-src-q"), { target: { value: words } });
    if (kind) fireEvent.click(T("priv-src-kind-" + kind));
    fireEvent.click(T("priv-src-go"));
    await waitFor(() => expect(T("priv-sources").getAttribute("data-state")).toBe("ok"), { timeout: 150000 });
  };
  it("a one-character query cannot be sent (no search request is made; the list is not a search)", async () => {
    await bootTab();
    await listDone();
    fireEvent.change(T("priv-src-q"), { target: { value: "a" } });
    expect((T("priv-src-go") as HTMLButtonElement).disabled).toBe(true);
    expect(T("priv-src-short")).toBeTruthy();
    expect(privReads().filter((r) => /private\/sources\?/.test(r.url)).length).toBe(0);
  });
  it("finds emails and podcasts by their words, one row per source (a source matching in two parts is one row), best matches capped", async () => {
    await bootTab();
    await search("quarterly invoice");
    const rows = screen.getAllByTestId("priv-src");
    expect(rows.length).toBeLessThanOrEqual(50);
    const ids = rows.map((r) => r.getAttribute("data-id")!);
    expect(new Set(ids).size).toBe(ids.length); // each source once
    expect(T("priv-src-cap").textContent).toMatch(/best matches/);
    await waitFor(() => expect(rows.every((r) => within(r).getByTestId("priv-marker").textContent === "Private: only me")).toBe(true));
    await search("invoice total", "email");
    const two = screen.getAllByTestId("priv-src");
    expect(two.length).toBe(5);
    expect(two.every((r) => r.getAttribute("data-kind") === "email")).toBe(true);
    // the title counts in the search, so both parts of one email match; the server answers a row per part, the page one row per source
    await search("mail 3 quarterly", "email");
    const mail = screen.getAllByTestId("priv-src");
    expect(mail.length).toBe(1);
    await waitFor(() => expect(within(mail[0]).getAllByTestId("priv-snippet").length).toBe(2));
    await search("talks about", "podcast");
    await waitFor(() => expect(screen.getAllByTestId("priv-src").every((r) => r.getAttribute("data-kind") === "podcast")).toBe(true));
    const asked = privReads().filter((r) => /private\/sources\?/.test(r.url)).map((r) => r.url);
    expect(asked.every((u) => /mode=text/.test(u) && /limit=50/.test(u))).toBe(true); // text search only: no embedding, no model
    expect(asked.some((u) => /semantic/.test(u))).toBe(false);
  });
  it("a snippet's markers mark the words and everything else is text (nothing is read as markup)", () => {
    const parts = snippetParts("a <img src=x onerror=alert(1)> <<HL>>word<</HL>> b");
    expect(parts).toEqual([{ text: "a <img src=x onerror=alert(1)> ", hit: false }, { text: "word", hit: true }, { text: " b", hit: false }]);
  });
  it("a moved source opens in the one-source screen as the owner's private source", async () => {
    await bootTab();
    await search("courier");
    const row = screen.getAllByTestId("priv-src").find((r) => r.getAttribute("data-id") === SRC_PRIVATE_A)!;
    await waitFor(() => expect(within(row).getByTestId("priv-snippet").querySelector("mark")!.textContent!.toLowerCase()).toBe("courier"));
    act(() => navigate((within(row).getByTestId("priv-open-source") as HTMLAnchorElement).getAttribute("href")!));
    await waitFor(() => expect(T("source").getAttribute("data-ready")).toBe("true"), { timeout: 150000 });
    expect(T("reader").textContent).toContain("PRIVATE-NOTE-BODY");
  });
  it("a failed or unavailable search says so and is never shown as 'nothing matches'", async () => {
    await bootTab();
    override = () => null;
    override = (url) => (/private\/sources\?/.test(url) ? j(503, { error: "search is not available" }) : null);
    fireEvent.change(T("priv-src-q"), { target: { value: "invoice" } });
    fireEvent.click(T("priv-src-go"));
    await waitFor(() => expect(T("priv-sources").getAttribute("data-state")).toBe("failed"));
    expect(T("priv-src-failed").textContent).toMatch(/not available/);
    expect(Q("priv-src-empty")).toBeNull();
  });
});

describe("moved sources: the list (rw-private-sources-list), page by page, newest first, no search needed", () => {
  const listDone = () => waitFor(() => expect(T("priv-sources").getAttribute("data-state")).toBe("ok"), { timeout: 150000 });
  const rowIds = () => screen.queryAllByTestId("priv-src").map((e) => e.getAttribute("data-id")!);
  const listReads = () => privReads().filter((r) => /private\/sources\/list/.test(r.url));
  const more = () => Q("priv-src-more") as HTMLButtonElement | null;
  const plant = async (person: Person, k: number, o?: { tie?: number; kind?: string }) => {
    await boot("/library/private", person); priv.dropAll(person); priv.plantSources(person, k, o);
    cleanup(); clearRequestLog(); seen = []; render(<App />); await listDone();
  };
  it("alice's 120 sources: the first page shows with the tab, with no search typed; Load more walks the cursor to its end; each source once, newest first", async () => {
    await plant("alice", 120, { tie: 7 }); // seven rows per created_at: a page boundary falls inside a tie
    await waitFor(() => expect(rowIds().length).toBe(LIST_PAGE));
    await waitFor(() => expect(listReads().length).toBe(1));
    await waitFor(() => expect(listReads()[0].url).toMatch(/limit=50/));
    expect(listReads()[0].url).not.toMatch(/before=/);
    expect(privReads().filter((r) => /private\/sources\?/.test(r.url)).length).toBe(0); // no search was needed
    expect(more()!.disabled).toBe(false);
    fireEvent.click(more()!);
    await waitFor(() => expect(rowIds().length).toBe(2 * LIST_PAGE), { timeout: 150000 });
    await waitFor(() => expect(listReads().length).toBe(2));
    await waitFor(() => expect(listReads()[1].url).toMatch(/before=[A-Za-z0-9_-]{20,}/));
    fireEvent.click(more()!);
    await waitFor(() => expect(rowIds().length).toBe(120), { timeout: 150000 });
    await waitFor(() => expect(more()).toBeNull()); // a short last page: next is null, so there is nothing more to ask for
    const ids = rowIds();
    expect(new Set(ids).size).toBe(120);
    expect([...ids].sort()).toEqual([...priv.ownerRows("alice").sources].sort());
    const created = screen.getAllByTestId("priv-src").map((r) => r.textContent!.match(/\d{4}-\d\d-\d\d/)?.[0] ?? "");
    expect([...created].sort().reverse()).toEqual(created); // newest first (by day; the server's order is the exact one)
    await waitFor(() => expect(listReads().length).toBe(3));
    expect(Q("priv-src-partial")).toBeNull();
  });
  it("a list that is an exact multiple of the page ends on an empty last page: Load more is gone, nothing is repeated", async () => {
    await plant("alice", 2 * LIST_PAGE); // the fake's own sources are dropped first: exactly 100
    await waitFor(() => expect(rowIds().length).toBe(LIST_PAGE));
    fireEvent.click(more()!);
    await waitFor(() => expect(rowIds().length).toBe(2 * LIST_PAGE), { timeout: 150000 });
    expect(more()).not.toBeNull(); // the server cannot know yet: a full page carries a cursor
    fireEvent.click(more()!);
    await waitFor(() => expect(more()).toBeNull(), { timeout: 150000 });
    await waitFor(() => expect(rowIds().length).toBe(2 * LIST_PAGE));
    expect(new Set(rowIds()).size).toBe(2 * LIST_PAGE);
  });
  it("shows a row with its marker, kind, day, title (opened in the one-source screen) and a snippet; offers nothing to cite or share", async () => {
    await bootTab();
    await listDone();
    const row = screen.getAllByTestId("priv-src")[0];
    await waitFor(() => expect(within(row).getByTestId("priv-marker").textContent).toBe("Private: only me"));
    await waitFor(() => expect((within(row).getByTestId("priv-open-source") as HTMLAnchorElement).getAttribute("href")).toMatch(/^\/library\?source=[^&]+&from=private$/));
    await waitFor(() => expect(within(row).getByTestId("priv-snippet").textContent!.length).toBeGreaterThan(3));
    expect(within(row).queryByRole("button")).toBeNull();
  });
  it("the page shows no count of the sources it has not loaded (no number of sources, no total, no 'more')", async () => {
    await plant("alice", 120);
    const t = T("priv-sources").textContent!;
    expect(t).not.toMatch(/\b(120|70|71)\b/);
    expect(t).not.toMatch(/\b\d+\s+(sources?|emails?|podcasts?|more|left|remaining|results?)\b/i);
    expect(t).not.toMatch(/\bof\s+\d+/i);
  });
  it("the kind filter reloads the list from its first page, asks the server for that kind and shows only it", async () => {
    await plant("alice", 120);
    fireEvent.click(T("priv-src-kind-email"));
    await waitFor(() => expect(listReads().some((r) => /kind=email/.test(r.url) && !/before=/.test(r.url))).toBe(true), { timeout: 150000 });
    await listDone();
    await waitFor(() => expect(rowIds().length).toBe(LIST_PAGE));
    await waitFor(() => expect(screen.getAllByTestId("priv-src").every((r) => r.getAttribute("data-kind") === "email")).toBe(true));
    fireEvent.click(T("priv-src-kind-podcast"));
    await waitFor(() => expect(screen.getAllByTestId("priv-src").every((r) => r.getAttribute("data-kind") === "podcast")).toBe(true), { timeout: 150000 });
  });
  it("the search box still works: it replaces the list with the matches, and Back to my list returns to the list", async () => {
    await bootTab();
    await listDone();
    const listIds = rowIds();
    fireEvent.change(T("priv-src-q"), { target: { value: "courier" } });
    fireEvent.click(T("priv-src-go"));
    await waitFor(() => expect(Q("priv-src-clear")).not.toBeNull());
    await waitFor(() => expect(rowIds()).toEqual([SRC_PRIVATE_A]), { timeout: 150000 });
    expect(Q("priv-src-more")).toBeNull();
    fireEvent.click(T("priv-src-clear"));
    await waitFor(() => expect(rowIds()).toEqual(listIds), { timeout: 150000 });
  });
  it("a person with none, and a non-owner, read the same plain 'Nothing here.' with nothing else (no count, no error, no load-more)", async () => {
    await bootTab("admin");
    await listDone();
    const adminText = T("priv-sources").textContent;
    expect(rowIds().length).toBe(0);
    expect(adminText).toContain("Nothing here.");
    expect(more()).toBeNull();
    expect(Q("priv-src-failed")).toBeNull();
    expect(pageText()).not.toContain(PRIV_MARK);
    await boot("/library/private", "alice");
    priv.dropAll("alice");
    cleanup(); clearRequestLog(); seen = []; render(<App />); await listDone();
    expect(T("priv-sources").textContent).toBe(adminText);
  });
  it("bob sees his own one source and none of alice's", async () => {
    await bootTab("bob");
    await listDone();
    await waitFor(() => expect(rowIds()).toEqual(priv.ownerRows("bob").sources));
    expect(pageText()).not.toContain(PRIV_MARK);
  });
  it("a failed first read says so and offers a retry (never 'Nothing here.'); a failed Load more keeps the rows and offers its own retry", async () => {
    await boot("/library/private");
    priv.setSources("alice", 120);
    let fail = true;
    cleanup(); clearRequestLog(); seen = [];
    override = (url) => (fail && /private\/sources\/list/.test(url) ? j(500, { error: "x" }) : null);
    render(<App />);
    await waitFor(() => expect(T("priv-sources").getAttribute("data-state")).toBe("failed"), { timeout: 150000 });
    expect(T("priv-src-failed").textContent).toMatch(/could not be read/);
    expect(Q("priv-src-empty")).toBeNull();
    fail = false;
    fireEvent.click(within(T("priv-src-failed")).getByRole("button"));
    await listDone();
    await waitFor(() => expect(rowIds().length).toBe(LIST_PAGE));
    fail = true;
    fireEvent.click(more()!);
    await waitFor(() => expect(Q("priv-src-more-failed")).not.toBeNull(), { timeout: 150000 });
    await waitFor(() => expect(rowIds().length).toBe(LIST_PAGE));
    fail = false;
    fireEvent.click(within(T("priv-src-more-failed")).getByRole("button"));
    await waitFor(() => expect(rowIds().length).toBe(2 * LIST_PAGE), { timeout: 150000 });
  });
  it("a 200 that is not the route's shape is a failed read, not an empty list; a missing cursor is said, not taken for the end", async () => {
    await boot("/library/private");
    cleanup(); clearRequestLog(); seen = [];
    override = (url) => (/private\/sources\/list/.test(url) ? j(200, { private: true, nope: [] }) : null);
    render(<App />);
    await waitFor(() => expect(T("priv-sources").getAttribute("data-state")).toBe("failed"), { timeout: 150000 });
    override = (url) => (/private\/sources\/list/.test(url) ? j(200, { private: true, sources: [{ id: MSRC_ID(1), title: "t", kind: "email", created_at: "2026-01-01T00:00:00.000Z", snippet: "s" }] }) : null);
    fireEvent.click(within(T("priv-src-failed")).getByRole("button"));
    await listDone();
    expect(Q("priv-src-partial")).not.toBeNull();
  });
  it("a server that hands back the cursor it was given ends the read (no loop), and the screen says it may be longer", async () => {
    await plant("alice", 120);
    let first: string | null = null;
    override = (url) => {
      if (!/private\/sources\/list/.test(url)) return null;
      const b = /before=([^&]+)/.exec(url)?.[1] ?? null;
      if (b === null) return null;
      first = first ?? b;
      return j(200, { private: true, sources: [], next: b });
    };
    fireEvent.click(more()!);
    await waitFor(() => expect(Q("priv-src-partial")).not.toBeNull(), { timeout: 150000 });
    expect(more()).toBeNull();
  });
  it("when another person arrives with no reload, the first person's list is gone and a late answer is dropped", async () => {
    await bootTab("alice");
    await listDone();
    await waitFor(() => expect(pageText()).toContain(PRIV_MARK));
    who = "bob";
    act(() => resetState());
    await waitFor(() => expect(pageText()).not.toContain(PRIV_MARK), { timeout: 150000 });
    await waitFor(() => expect(rowIds().every((id) => priv.ownerRows("bob").sources.includes(id))).toBe(true), { timeout: 150000 });
    expect(pageText()).not.toContain(PRIV_MARK);
  });
  it("nothing of the list is kept in the browser, put in the title or the address; every list read asks for no-store; no request names a person", async () => {
    await plant("alice", 120);
    fireEvent.click(more()!);
    await waitFor(() => expect(rowIds().length).toBe(2 * LIST_PAGE), { timeout: 150000 });
    await waitFor(() => expect(listReads().every((r) => r.cache === "no-store" && r.method === "GET")).toBe(true));
    await waitFor(() => expect(listReads().every((r) => !/[?&](sub|owner|user|subject|actor|as)=/i.test(r.url))).toBe(true));
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
    await waitFor(() => expect(document.title).toBe("Library - Research workbench"));
    expect(window.location.search).toBe("");
    expect(document.querySelector("main select, main datalist")).toBeNull();
  });
  it("B1: while another kind loads, the rows of the old kind are gone at once (never shown under the new kind)", async () => {
    await plant("alice", 120);
    await waitFor(() => expect(rowIds().length).toBe(LIST_PAGE));
    let release: (r: Response) => void = () => {};
    let held = "";
    override = (url) => (/private\/sources\/list\?.*kind=email/.test(url) ? new Promise<Response>((res) => { release = res; held = url; }) : null);
    fireEvent.click(T("priv-src-kind-email"));
    await waitFor(() => expect(T("priv-sources").getAttribute("data-state")).toBe("loading"), { timeout: 150000 });
    expect(rowIds().length).toBe(0);
    await waitFor(() => expect(held).not.toBe("")); // rw-app-gate-under-load: the request reaches the override after the loading state is drawn, on a slow host
    override = null;
    const r = priv.handle("alice", "GET", held)!;
    release(j(r.status, r.body, r.headers));
    await listDone();
    await waitFor(() => expect(screen.getAllByTestId("priv-src").every((x) => x.getAttribute("data-kind") === "email")).toBe(true));
  });
  it("B3: when sign-in is on and the caller is not signed in, the list says to sign in (and not 'Nothing here.')", async () => {
    await boot("/library/private");
    const sf = createPrivateFake({ signIn: true });
    override = (url) => { const r = sf.handle("admin", "GET", url); return r ? j(r.status, r.body, r.headers) : null; };
    cleanup(); clearRequestLog(); seen = []; render(<App />); await listDone();
    expect(T("priv-signin-src").textContent).toMatch(/Sign in/);
    expect(Q("priv-src-empty")).toBeNull();
    expect(rowIds().length).toBe(0);
  });
  it("B6: a Load more that answers after the kind was switched appends nothing of the old kind", async () => {
    await plant("alice", 120);
    let release: (r: Response) => void = () => {};
    let held = "";
    override = (url) => (/private\/sources\/list\?.*before=/.test(url) && !/kind=/.test(url) ? new Promise<Response>((res) => { release = res; held = url; }) : null);
    fireEvent.click(more()!);
    await waitFor(() => expect(held).not.toBe(""), { timeout: 150000 });
    fireEvent.click(T("priv-src-kind-email"));
    await waitFor(() => expect(listReads().some((r) => /kind=email/.test(r.url))).toBe(true), { timeout: 150000 });
    await listDone();
    const r = priv.handle("alice", "GET", held)!; // the older answer, of the old kind (every kind), now arrives
    release(j(r.status, r.body, r.headers));
    await new Promise((res) => setTimeout(res, 300));
    await waitFor(() => expect(screen.getAllByTestId("priv-src").every((x) => x.getAttribute("data-kind") === "email")).toBe(true));
    await waitFor(() => expect(rowIds().length).toBe(LIST_PAGE));
  });
  it("the fake keeps the real route's rules: kind=all includes other, limit 1-4 digits else 400, a limit above 200 is clamped, a bad cursor is the first page, a non-owner is the empty page", () => {
    priv.reset();
    const R = "/workbench/contract/private/sources/list";
    const rows = (who: string, q = "") => priv.handle(who, "GET", R + q)!;
    const all = rows("alice", "?limit=200");
    expect(all.status).toBe(200);
    expect(all.body.sources.some((s: { kind: string }) => s.kind === "other")).toBe(true);
    expect(rows("alice", "?kind=email&limit=200").body.sources.every((s: { kind: string }) => s.kind === "email")).toBe(true);
    expect(rows("alice", "?limit=abc").status).toBe(400);
    expect(rows("alice", "?limit=0").body.sources.length).toBe(50);
    expect(rows("alice", "?limit=9999").body.sources.length).toBe(priv.ownerRows("alice").sources.length);
    expect(rows("alice", "?before=zzz&limit=3").body.sources.length).toBe(3);
    expect(Object.keys(rows("alice", "?limit=3").body).sort()).toEqual(["next", "private", "sources"]);
    expect(rows("admin").body).toEqual({ private: true, sources: [], next: null });
    expect(rows("service").status).toBe(403);
    expect(rows("alice").headers!["cache-control"]).toBe("no-store, private");
  });
});

describe("two identities, and a non-owner admin: nothing of the owner's, no count, no clue", () => {
  it("bob sees his own three claims and none of alice's, in the list, in the page text and in the answers he got", async () => {
    await bootTab("bob");
    await waitFor(() => expect(claimIds().length).toBe(3));
    await waitFor(() => expect(pageText()).toContain(BOB_MARK));
    expect(pageText()).not.toContain(PRIV_MARK);
    expect(pageText()).not.toContain(PRIVATE_MARKER);
    await waitFor(() => expect(claimIds().every((id) => priv.ownerRows("bob").claims.includes(id))).toBe(true));
  });
  it("a non-owner admin sees the one plain 'Nothing here.' an owner with nothing sees: no count, no total, no badge, no error", async () => {
    await bootTab("admin");
    expect(claimIds().length).toBe(0);
    const adminText = T("priv-claims").textContent;
    expect(adminText).toContain("Nothing here.");
    expect(pageText()).not.toContain(PRIV_MARK);
    expect(pageText()).not.toContain(BOB_MARK);
    expect(Q("priv-claims-failed")).toBeNull();
    expect(Q("priv-signin")).toBeNull();
    expect(adminText).not.toMatch(/\d/); // no number anywhere in the section
    // an owner with no private claims at all sees exactly the same section
    await boot("/library/private", "alice");
    priv.dropAll("alice");
    cleanup(); clearRequestLog(); seen = []; render(<App />); await claimsDone();
    expect(T("priv-claims").textContent).toBe(adminText);
  });
  it("the same for the sources: a non-owner's search answers 'Nothing matches', exactly as an owner's search with no match", async () => {
    await bootTab("admin");
    fireEvent.change(T("priv-src-q"), { target: { value: "quarterly invoice" } });
    fireEvent.click(T("priv-src-go"));
    await waitFor(() => expect(T("priv-sources").getAttribute("data-state")).toBe("ok"));
    const adminText = T("priv-sources").textContent;
    expect(screen.queryAllByTestId("priv-src").length).toBe(0);
    expect(adminText).toContain("Nothing matches those words.");
    await bootTab("alice");
    fireEvent.change(T("priv-src-q"), { target: { value: "zzzz no such words zzzz" } });
    fireEvent.click(T("priv-src-go"));
    await waitFor(() => expect(T("priv-sources").getAttribute("data-state")).toBe("ok"));
    expect(T("priv-sources").textContent).toBe(adminText);
  });
  it("no request names a person: no sub, owner or user parameter, no body, only GETs of /private/", async () => {
    await bootTab();
    await waitFor(() => expect(privReads().length).toBeGreaterThan(0));
    for (const r of privReads()) {
      expect(r.method).toBe("GET");
      expect(r.url).not.toMatch(/[?&](sub|owner|user|subject|actor|as)=/i);
      expect(r.url).not.toContain(SUBS.alice);
    }
    expect(seen.filter((r) => r.method !== "GET" && /private/.test(r.url))).toEqual([]);
  });
  it("when another person arrives with no reload, nothing of the first person's rows is left and a late answer is dropped", async () => {
    await bootTab("alice");
    await waitFor(() => expect(pageText()).toContain(PRIV_MARK));
    who = "bob";
    act(() => resetState()); // the shell does exactly this when another person is signed in
    await waitFor(() => expect(pageText()).not.toContain(PRIV_MARK), { timeout: 150000 });
    await waitFor(() => expect(Q("priv-claims") === null || T("priv-claims").getAttribute("data-state") === "ok").toBe(true), { timeout: 150000 });
    await waitFor(() => expect(claimIds().every((id) => priv.ownerRows("bob").claims.includes(id))).toBe(true));
    expect(pageText()).not.toContain(PRIV_MARK);
  });
  it("when sign-in is on and the caller is not signed in, the empty answer says to sign in (nothing about rows)", async () => {
    await boot("/library/private");
    const sf = createPrivateFake({ signIn: true });
    override = (url) => { const r = sf.handle("admin", "GET", url); return r ? j(r.status, r.body, r.headers) : null; };
    cleanup(); clearRequestLog(); seen = []; render(<App />); await claimsDone();
    expect(T("priv-signin").textContent).toMatch(/Sign in/);
    expect(Q("priv-claims-empty")).toBeNull();
    expect(claimIds().length).toBe(0);
  });
});

describe("nothing private is kept in the browser", () => {
  it("no storage, no cache: every private read asks for no-store; every answer says no-store; no storage entry holds private text", async () => {
    await bootTab();
    fireEvent.change(T("priv-src-q"), { target: { value: "courier" } });
    fireEvent.click(T("priv-src-go"));
    await waitFor(() => expect(T("priv-sources").getAttribute("data-state")).toBe("ok"));
    await waitFor(() => expect(privReads().every((r) => r.cache === "no-store")).toBe(true));
    const probe = priv.handle("alice", "GET", "/workbench/contract/private/claims?limit=1")!;
    expect(probe.headers!["cache-control"]).toBe("no-store, private");
    const stored = [...Array(localStorage.length).keys()].map((i) => localStorage.key(i)! + "=" + localStorage.getItem(localStorage.key(i)!)).concat(
      [...Array(sessionStorage.length).keys()].map((i) => sessionStorage.key(i)! + "=" + sessionStorage.getItem(sessionStorage.key(i)!)));
    expect(stored.join("\n")).not.toMatch(/PRIV-|PRIVATE-|courier/);
    await waitFor(() => expect(document.title).toBe("Library - Research workbench"));
    expect(window.location.search).toBe("");
  });
  it("the tab's own code stores nothing and puts nothing in the title (a source guard)", async () => {
    const { readFileSync } = await import("node:fs");
    for (const f of ["src/screens/library/PrivateTab.tsx", "src/screens/library/private-data.ts", "src/screens/research/PrivateJobs.tsx"]) {
      const src = readFileSync(f, "utf8").replace(/\/\/[^\n]*/g, "");
      expect(src, f).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.title|serviceWorker|caches\./);
    }
  });
});

describe("Research: my private research jobs", () => {
  const jobsDone = () => waitFor(() => expect(T("private-jobs").getAttribute("data-state")).toBe("ok"), { timeout: 150000 });
  const jobIds = () => screen.queryAllByTestId("pj-job").map((e) => e.getAttribute("data-id")!);
  const bootResearch = async (as: Person = "alice") => { await boot("/research", as); await jobsDone(); };
  it("alice sees every seeded job across pages, each once, with the question she asked", async () => {
    await bootResearch();
    const want = priv.ownerRows("alice").jobs;
    expect(want.length).toBe(PRIV_JOBS);
    expect(want.length).toBeGreaterThan(PAGE);
    const got = jobIds();
    expect(new Set(got).size).toBe(got.length);
    expect([...got].sort()).toEqual([...want].sort());
    expect(seen.filter((r) => /private\/jobs\?/.test(r.url)).length).toBe(Math.ceil(want.length / PAGE));
    await waitFor(() => expect(screen.getAllByTestId("pj-query")[0].textContent).toMatch(/PRIV-ALICE job/));
    await waitFor(() => expect(screen.getAllByTestId("pj-marker").length).toBe(want.length));
    for (const r of privReads()) { // no request names a person: only GETs, no subject, owner or user parameter
      expect(r.method).toBe("GET");
      expect(r.url).not.toMatch(/[?&](sub|owner|user|subject|actor|as)=/i);
      expect(r.url).not.toContain(SUBS.alice);
    }
  });
  it("a job's own text (question, error, result, progress) is read only when opened, and closes", async () => {
    await bootResearch();
    expect(seen.some((r) => /private\/jobs\/[0-9a-f-]{36}/.test(r.url))).toBe(false);
    const row = screen.getAllByTestId("pj-job").find((e) => e.getAttribute("data-id") === JOB_ID(9))!; // i % 9 === 0: an error job
    fireEvent.click(within(row).getByTestId("pj-toggle"));
    await waitFor(() => expect(within(row).getByTestId("pj-text")).toBeTruthy());
    await waitFor(() => expect(within(row).getByTestId("pj-error").textContent).toMatch(/PRIV-ALICE error text 9/));
    await waitFor(() => expect(within(row).getByTestId("pj-result").textContent).toMatch(/PRIV-ALICE result text 9/));
    await waitFor(() => expect(within(row).getByTestId("pj-progress").textContent).toMatch(/synthesis/));
    fireEvent.click(within(row).getByTestId("pj-toggle"));
    expect(within(row).queryByTestId("pj-text")).toBeNull();
    await waitFor(() => expect(privReads().every((r) => r.cache === "no-store")).toBe(true));
  });
  it("bob sees his own three jobs only; a non-owner admin sees the plain 'Nothing here.' with no count", async () => {
    await bootResearch("bob");
    await waitFor(() => expect(jobIds().length).toBe(3));
    expect(pageText()).not.toContain(PRIV_MARK);
    await bootResearch("admin");
    expect(jobIds().length).toBe(0);
    const t = T("private-jobs").textContent!;
    expect(t).toContain("Nothing here.");
    expect(pageText()).not.toContain(PRIV_MARK);
    expect(pageText()).not.toContain(BOB_MARK);
    expect(T("pj-empty").textContent).not.toMatch(/\d/);
  });
  it("another person's job text is the same 'not available' as a missing one", async () => {
    await bootResearch("bob");
    const r = priv.handle("bob", "GET", `/workbench/contract/private/jobs/${JOB_ID(1)}`)!; // alice's job
    const missing = priv.handle("bob", "GET", `/workbench/contract/private/jobs/${JOB_ID(999999)}`)!;
    expect(r.status).toBe(404);
    expect(r.body).toEqual(missing.body);
    const a = priv.handle("admin", "GET", `/workbench/contract/private/jobs/${JOB_ID(1)}`)!;
    expect(a.status).toBe(404);
    expect(JSON.stringify(a.body)).not.toContain(PRIV_MARK);
  });
  it("nothing is stored and the title stays the screen's", async () => {
    await bootResearch();
    expect(localStorage.length + sessionStorage.length).toBe(0);
    expect(document.title).not.toMatch(/PRIV/);
  });
  it("a failed read is said, not shown as empty", async () => {
    await boot("/research");
    override = (url) => (/private\/jobs\?/.test(url) ? j(500, { error: "down" }) : null);
    cleanup(); clearRequestLog(); seen = []; render(<App />);
    await waitFor(() => expect(T("private-jobs").getAttribute("data-state")).toBe("failed"), { timeout: 150000 });
    expect(T("pj-failed").textContent).toMatch(/could not be read/);
    expect(Q("pj-empty")).toBeNull();
  });
});

// keep the ids referenced so a rename in the fake fails here
void [CLAIM_ID, SUBS];
