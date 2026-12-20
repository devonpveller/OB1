// Library > Insights, part B (rwr-ins-ui-b): Drifting away, Next to your interests, What shifted, Your inlets vs your interests, Edges warming up,
// Make a radio, and the Settings > Library suggestions switch. The back end is the shared fake of the real routes (e2e/insights-fake.mjs, written to
// OB1 work/rwr-ins-api-b 43e0f1d2 and api-a); the library, saved and documents fakes answer the rest, so a title and a saved row are the real shapes.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { Insights } from "../src/screens/insights/Insights";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { createInsightsFake } from "../e2e/insights-fake.mjs";
import { createFake, PEOPLE } from "../e2e/docs-fake.mjs";
import { createLibraryFake, SRC } from "../e2e/library-fake.mjs";
import { createSavedFake } from "../e2e/saved-fake.mjs";
import { SUGGESTIONS_KEY, discoverHref, radioHref, researchHref, resumeHref } from "../src/screens/insights/insights-b-data";

type Person = "alice" | "bob";
const IDEA_A = "3f2a6c1e-0000-4000-8000-00000000000a";
const IDEA_B = "3f2a6c1e-0000-4000-8000-00000000000b";
const DOC_A = "d0c00000-0000-4000-8000-00000000000a";
const RUN_A = "a0a00000-0000-4000-8000-00000000000a";
const ins = createInsightsFake();
const docs = createFake();
const lib = createLibraryFake({ docs });
const saved = createSavedFake();
let who: Person;
let force412 = false; // rwr-callers-subject: every settings request answers 412 subject_changed (the session is someone else's)
let failPath: { frag: string; method?: string; count: number } | null = null; // the next N requests matching answer 500
let ideas: Record<Person, { id: string; title: string }[]>;
let afterFirst: { frag: string; method: string; fn: () => void } | null = null; // runs once, after the first matching request has been ANSWERED (the person changes mid-chain)

function wire() {
  setFetcher(async (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const j = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    const p = url.split("?")[0];
    if (failPath && failPath.count > 0 && p.includes(failPath.frag) && (!failPath.method || failPath.method === method)) { failPath.count--; return j(500, { error: "database says: relation attention_events does not exist" }); }
    if (force412 && p.startsWith("/workbench/settings")) return j(412, { error: "the signed-in person is not the one this page is for: nothing was read or changed", code: "subject_changed" });
    const me = PEOPLE[who];
    if (p === "/workbench/workspace/whoami") return j(200, { subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (p === "/workbench/auth/me") return j(200, { mode: "forward-auth", signed_in: true, kind: "user", subject_sub: me.sub, name: me.name });
    if (p === "/workbench/contract/sessions") return j(200, { sessions: [] });
    if (p === "/workbench/intake/jobs") return j(200, { jobs: [] });
    if (p === "/workbench/contract/cleanup/sources") return j(200, { sources: [], total: 0 });
    if (p === "/workbench/contract/cleanup/reopen-candidates") return j(200, { candidates: [] });
    if (p === "/workbench/contract/ideas") return j(200, { ideas: ideas[who].map((i) => ({ ...i, status: "new", summary: "", current_revision: 1, updated_at: "2026-12-01T00:00:00Z" })) });
    const r = ins.handle(who, method, url, body) ?? lib.handle(who, method, url, body) ?? saved.handle(me, method, url, body) ?? docs.handle(who, method, url, body);
    if (!r) return j(404, { error: `no fake for ${method} ${url}` });
    if (afterFirst && method === afterFirst.method && p.includes(afterFirst.frag)) { const f = afterFirst.fn; afterFirst = null; f(); }
    return j(r.status, r.body);
  });
}
const SUB = (w: Person) => PEOPLE[w].sub;
// alice: an idea that is drifting (a lot before, a little now), a document drifting, a scope drifting, and one rising topic
function plantAlice() {
  ins.setState("alice", "on");
  ins.plant("alice", `idea:${IDEA_A}`, "open", 8, 40); ins.plant("alice", `idea:${IDEA_A}`, "open", 1, 5);
  ins.plant("alice", `doc:${DOC_A}`, "open", 6, 38); ins.plant("alice", `doc:${DOC_A}`, "cite", 1, 12);
  ins.plant("alice", "scope:old-topic", "search", 5, 36); ins.plant("alice", "scope:old-topic", "search", 1, 20);
  ins.plant("alice", `run:${RUN_A}`, "research", 5, 35); ins.plant("alice", `run:${RUN_A}`, "discuss", 1, 3);
  ins.plant("alice", `source:${SRC(7)}`, "open", 9, 2); // rising: not drifting
  ins.setPlace("alice", `idea:${IDEA_A}`, { kind: "idea", id: IDEA_A });
  ins.setPlace("alice", `doc:${DOC_A}`, { kind: "doc", id: DOC_A });
  ins.setPlace("alice", `run:${RUN_A}`, { kind: "run", id: RUN_A });
  ins.setPlace("alice", `source:${SRC(7)}`, { kind: "source", id: SRC(7) });
}
function start(o: { person?: Person } = {}) {
  cleanup(); clearRequestLog(); resetState(); ins.reset(); docs.reset(); lib.reset(); saved.reset();
  who = o.person ?? "alice"; force412 = false; failPath = null; afterFirst = null;
  ideas = { alice: [{ id: IDEA_A, title: "ALPHA-IDEA cooling" }], bob: [{ id: IDEA_B, title: "BRAVO-IDEA gateways" }] };
  wire();
}
const mount = (subject: string | null, range: { from: number; to: number } | null = null) => render(<Insights subject={subject} range={range} />);
const urls = () => requestLog().map((r) => r.url);
const asked = (frag: string) => urls().filter((u) => u.includes(frag));
const DAY = 86_400_000;
const today = () => Math.floor(Date.now() / DAY);
const pair = (over: Record<string, unknown> = {}) => ({
  a: { topic: `idea:${IDEA_A}`, kind: "idea", rank: 1 }, b: { topic: `source:${SRC(2)}`, kind: "source", rank: 3 }, new_sources: 3, prior_sources: 1, opened_by_you: 2, saved_by_you: 0,
  source_ids: [SRC(3), SRC(4), SRC(5)], ...over,
});
afterEach(() => cleanup());

describe("nothing about the cards is read before the opt-in answer, or while tracking is off or paused", () => {
  for (const [label, setup] of [["first run", () => ins.setState("alice", "off", false)], ["off", () => ins.setState("alice", "off")], ["paused", () => ins.setState("alice", "paused")]] as const) {
    it(`${label}: no drifting, adjacent, warming, shifted or inlets read, and no settings read`, async () => {
      start(); plantAlice(); setup();
      mount(SUB("alice"));
      await waitFor(() => expect(screen.queryByTestId("ins-loading")).toBeNull());
      await screen.findByTestId(label === "first run" ? "ins-optin" : "ins-off");
      for (const r of ["/drifting", "/adjacent", "/warming", "/shifted", "/inlets"]) expect(asked(r)).toEqual([]);
      expect(asked("/workbench/settings")).toEqual([]);
      for (const id of ["ins-next", "ins-drift", "ins-shifted", "ins-inlets", "ins-warming"]) expect(screen.queryByTestId(id)).toBeNull();
      expect(document.body.textContent).not.toMatch(/ALPHA-IDEA/);
    });
  }
  it("with attention off or paused the inlets-vs-interests card is replaced by the muted line and a Settings link", async () => {
    for (const st of ["off", "paused"] as const) {
      start(); plantAlice(); ins.setState("alice", st);
      mount(SUB("alice"));
      const line = await screen.findByTestId("ins-inlets-off");
      expect(line.textContent).toMatch(new RegExp(`not compared with your interests while tracking is ${st}`));
      expect(within(line).getByRole("link").getAttribute("href")).toMatch(/^\/settings\?pane=user-attention-tracking/);
      expect(screen.queryByTestId("ins-inlets")).toBeNull();
      expect(asked("/inlets")).toEqual([]);
      cleanup();
    }
  });
});

describe("Drifting away: Pick it back up", () => {
  beforeEach(() => { start(); plantAlice(); });
  it("lists only falling topics, biggest fall first, each with where you left off, what is new since, and the comparison", async () => {
    ins.setNewSince("alice", `idea:${IDEA_A}`, { available: true, reason: null, new_sources: 3, new_claims: 2, contested_claims: 1, merged_claims: 0, updated_sources: null, updated_sources_reason: "not_recorded" });
    mount(SUB("alice"));
    await screen.findAllByTestId("ins-drift-row", {}, { timeout: 150000 });
    const rows = screen.getAllByTestId("ins-drift-row");
    const names = rows.map((r) => r.querySelector("strong")!.textContent);
    expect(names).toContain("ALPHA-IDEA cooling");
    expect(names.join("|")).not.toMatch(/A source/); // the rising source is not drifting
    expect(rows.length).toBe(4);
    const idea = rows.find((r) => r.textContent!.includes("ALPHA-IDEA"))!;
    expect(idea.textContent).toMatch(/Where you left off:\s*opened it [45] days ago/); // planted at 10:00 UTC five days back: 4 or 5 whole days, by the clock
    expect(idea.textContent).toMatch(/New since:\s*3 new sources · 2 new claims · 1 claim contested/);
    expect(idea.textContent).toMatch(/Compared with before:\s*1 point in this range, 8 points in the span before/);
    expect(within(idea).getByTestId("ins-drift-trend").textContent).toBe("down");
    expect(idea.textContent).not.toContain(IDEA_A); // the opaque reference is never printed
  });
  it("Resume where I left off opens the last idea, document, run or source it names; a topic with no place offers nothing to open", async () => {
    mount(SUB("alice"));
    await screen.findAllByTestId("ins-drift-row");
    const rowOf = (needle: string) => screen.getAllByTestId("ins-drift-row").find((r) => r.textContent!.includes(needle))!;
    expect(within(rowOf("ALPHA-IDEA")).getByTestId("ins-resume-link").getAttribute("href")).toBe(`/ideas?idea=${IDEA_A}`);
    expect(within(rowOf("A document")).getByTestId("ins-resume-link").getAttribute("href")).toBe(`/documents/d/${DOC_A}`);
    expect(within(rowOf("A research run")).getByTestId("ins-resume-link").getAttribute("href")).toBe(`/research?run=${RUN_A}`);
    const scope = rowOf("Old topic");
    expect(within(scope).queryByTestId("ins-resume-link")).toBeNull();
    expect(within(scope).getByTestId("ins-resume-none").textContent).toMatch(/nothing to reopen/);
    expect(within(scope).getByTestId("ins-drift-since").textContent).toMatch(/Nothing in the library can be compared for this kind of topic/);
    expect(resumeHref({ kind: "source", id: SRC(7) })).toBe(`/library?source=${SRC(7)}`);
    expect(resumeHref(null)).toBeNull();
    expect(resumeHref({ kind: "scope", id: "x" })).toBeNull();
  });
  it("See what's new opens that topic in Discover; Research what changed opens Start research with the document or source; both carry only references", async () => {
    mount(SUB("alice"));
    await screen.findAllByTestId("ins-drift-row");
    const doc = screen.getAllByTestId("ins-drift-row").find((r) => r.textContent!.includes("A document"))!;
    expect(within(doc).getByTestId("ins-drift-discover").getAttribute("href")).toBe(`/library?topic=${encodeURIComponent(`doc:${DOC_A}`)}`);
    expect(within(doc).getByTestId("ins-drift-research").getAttribute("href")).toBe(`/research/start?document=${DOC_A}`);
    const idea = screen.getAllByTestId("ins-drift-row").find((r) => r.textContent!.includes("ALPHA-IDEA"))!;
    expect(within(idea).getByTestId("ins-drift-research").getAttribute("href")).toBe("/research/start");
    expect(discoverHref("scope:old-topic")).toBe("/library?topic=scope%3Aold-topic");
    expect(researchHref(`source:${SRC(7)}`)).toBe(`/research/start?source=${SRC(7)}`);
    expect(researchHref("source:not-an-id")).toBe("/research/start");
    for (const a of document.querySelectorAll("a")) expect(a.getAttribute("href")).not.toMatch(/ALPHA|cooling/i);
  });
  it("the strip's range goes to the server (from, to) and the list is read again for a new range", async () => {
    const t = today();
    const view = mount(SUB("alice"), { from: t - 60, to: t - 30 });
    await screen.findByTestId("ins-drift");
    await waitFor(() => expect(asked("/drifting").length).toBeGreaterThan(0));
    expect(asked("/drifting")[0]).toMatch(/from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}&limit=5/);
    const n = asked("/drifting").length;
    view.rerender(<Insights subject={SUB("alice")} range={{ from: t - 10, to: t }} />);
    await waitFor(() => expect(asked("/drifting").length).toBeGreaterThan(n));
  });
  it("nothing drifting says so; a failed read is the R4 card and Retry reads again", async () => {
    start(); ins.setState("alice", "on"); ins.plant("alice", `idea:${IDEA_A}`, "open", 3, 1);
    mount(SUB("alice"));
    await screen.findByTestId("ins-drift-empty");
    cleanup(); start(); plantAlice();
    failPath = { frag: "/insights/drifting", count: 1 };
    mount(SUB("alice"));
    const card = await screen.findByTestId("ins-drift-failed");
    expect(card.textContent).toMatch(/What happened:.*could not be read/);
    expect(card.textContent).not.toMatch(/relation|database says/);
    fireEvent.click(within(card).getByRole("button", { name: /Retry/ }));
    await screen.findAllByTestId("ins-drift-row");
    expect(screen.queryByTestId("ins-drift-failed")).toBeNull();
  });
});

describe("Make a radio", () => {
  beforeEach(() => { start(); plantAlice(); });
  it("each tracked interest row links to Podcasts, Studio, with only the topic reference", async () => {
    mount(SUB("alice"));
    await screen.findByTestId("ins-heat");
    const rows = screen.getAllByTestId("ins-row");
    for (const r of rows) {
      const a = within(r).getByTestId("ins-radio");
      expect(a.textContent).toBe("Make a radio");
      expect(a.getAttribute("href")).toMatch(/^\/podcasts\?studio=radio&topic=[^&]+$/);
      expect(decodeURIComponent(a.getAttribute("href")!.split("topic=")[1])).toMatch(/^(idea|doc|scope|run|source):/);
      expect(a.getAttribute("href")).not.toMatch(/ALPHA|cooling|Old topic|document/i);
    }
    expect(radioHref(`idea:${IDEA_A}`)).toBe(`/podcasts?studio=radio&topic=${encodeURIComponent(`idea:${IDEA_A}`)}`);
  });
  it("a topic marked don't-track has no radio button", async () => {
    mount(SUB("alice"));
    await screen.findByTestId("ins-heat");
    const n = screen.getAllByTestId("ins-radio").length;
    fireEvent.click(within(screen.getAllByTestId("ins-row")[1]).getByTestId("ins-dont-track"));
    await waitFor(() => expect(screen.getAllByTestId("ins-radio").length).toBe(n - 1));
  });
});

describe("Next to your interests", () => {
  beforeEach(() => { start(); plantAlice(); ins.plantAdjacent("alice", { topic: `source:${SRC(1)}`, place: { kind: "source", id: SRC(1) }, interests: [`idea:${IDEA_A}`, `doc:${DOC_A}`], shared_claims: 3 }); });
  it("names the source from the library, says what it sits next to, and offers Explore in Discover and Research it", async () => {
    mount(SUB("alice"));
    const row = await screen.findByTestId("ins-next-row", {}, { timeout: 150000 }); // three chained reads: give them time under load
    await waitFor(() => expect(row.textContent).toMatch(/SRC-SHARED Source 1/));
    expect(row.textContent).toMatch(/Next to .* and .*; it grounds 3 claims of theirs/);
    expect(within(row).getByTestId("ins-next-discover").getAttribute("href")).toBe(`/library?topic=${encodeURIComponent(`source:${SRC(1)}`)}`);
    expect(within(row).getByTestId("ins-next-research").getAttribute("href")).toBe(`/research/start?source=${SRC(1)}`);
    expect(asked("/adjacent")[0]).toMatch(/limit=5/);
  });
  it("a failed read is the R4 card; none says so", async () => {
    failPath = { frag: "/insights/adjacent", count: 1 };
    mount(SUB("alice"));
    const card = await screen.findByTestId("ins-next-failed");
    fireEvent.click(within(card).getByRole("button", { name: /Retry/ }));
    await screen.findByTestId("ins-next-row");
    cleanup(); start(); plantAlice();
    mount(SUB("alice"));
    await screen.findByTestId("ins-next-empty");
  });
});

describe("Settings > Library: suggestions off hides Next to your interests and Edges warming up entirely", () => {
  beforeEach(() => { start(); plantAlice(); ins.plantWarming("alice", pair()); ins.plantAdjacent("alice", { topic: `source:${SRC(1)}`, place: { kind: "source", id: SRC(1) }, interests: [`idea:${IDEA_A}`], shared_claims: 1 }); });
  it("a server without the key (or a value of true) shows both; a value of false shows neither, reads neither, and says how to turn them on", async () => {
    mount(SUB("alice"));
    await screen.findByTestId("ins-warming");
    await screen.findByTestId("ins-next");
    expect(screen.getByTestId("ins-suggest-line").textContent).toMatch(/Turn suggestions off in Settings > Library/);
    expect(within(screen.getByTestId("ins-suggest-line")).getByRole("link").getAttribute("href")).toBe(`/settings?pane=library&row=${SUGGESTIONS_KEY}&from=library`);
    cleanup(); clearRequestLog();
    lib.plantAccount("alice", SUGGESTIONS_KEY, true);
    mount(SUB("alice"));
    await screen.findByTestId("ins-warming");
    cleanup(); clearRequestLog();
    lib.plantAccount("alice", SUGGESTIONS_KEY, false);
    mount(SUB("alice"));
    await screen.findByTestId("ins-shifted"); // the rest of the screen is there
    await waitFor(() => expect(screen.getByTestId("ins-suggest-line").textContent).toMatch(/Suggestions are off/));
    expect(screen.queryByTestId("ins-warming")).toBeNull();
    expect(screen.queryByTestId("ins-next")).toBeNull();
    expect(document.body.textContent).not.toMatch(/Edges warming up|Next to your interests|not explored yet/);
    expect(asked("/warming")).toEqual([]);
    expect(asked("/adjacent")).toEqual([]);
    expect(screen.getByTestId("ins-drift")).toBeTruthy(); // Drifting away is not a suggestion block
  });
  it("while the switch is unknown or cannot be read nothing is suggested, and the failure is the R4 card (Retry reads it again)", async () => {
    failPath = { frag: "/workbench/settings", method: "GET", count: 1 };
    mount(SUB("alice"));
    const card = await screen.findByTestId("ins-suggestions-failed");
    expect(card.textContent).toMatch(/could not be read, so suggestions are hidden/);
    expect(screen.queryByTestId("ins-warming")).toBeNull();
    expect(asked("/warming")).toEqual([]);
    fireEvent.click(within(card).getByRole("button", { name: /Retry/ }));
    await screen.findByTestId("ins-warming");
    expect(screen.queryByTestId("ins-suggestions-failed")).toBeNull();
  });
});

describe("rwr-callers-subject: the suggestions switch read answered 412 subject_changed is 'other'", () => {
  beforeEach(() => { start(); plantAlice(); });
  it("nothing is suggested and no failure card is drawn (no 'server is not answering', no naming of anyone); the rest of the screen is there; no suggestion is read", async () => {
    force412 = true;
    mount(SUB("alice"));
    await screen.findByTestId("ins-shifted");
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.queryByTestId("ins-suggestions-failed")).toBeNull();
    expect(document.body.textContent).not.toMatch(/could not be read, so suggestions are hidden|server is not answering|signed-in person|bob/i);
    expect(screen.queryByTestId("ins-warming")).toBeNull();
    expect(screen.queryByTestId("ins-next")).toBeNull();
    expect(asked("/warming")).toEqual([]);
    // a 412 is "not read" (null), never "known to be off" (false): the screen must not tell this person their suggestions are off
    expect(document.body.textContent).not.toMatch(/Suggestions are off/);
    expect(screen.getByTestId("ins-suggest-line").textContent).toMatch(/Suggested from your top interests/);
    expect(asked("/adjacent")).toEqual([]);
    expect(screen.getByTestId("ins-drift")).toBeTruthy();
  });
});

describe("What shifted, and Your inlets vs your interests", () => {
  beforeEach(() => { start(); plantAlice(); });
  it("What shifted lists the topics that moved and links to What's shifting; none says so", async () => {
    ins.plantShifted("alice", { rank: 1, topic: `idea:${IDEA_A}`, kind: "idea", overturned_claims: 3, updated_sources: 1, removed_sources: 0, flagged_by_you: 0, below_the_bar: 0, total: 4 });
    mount(SUB("alice"));
    const list = await screen.findByTestId("ins-shifted-list");
    expect(list.textContent).toMatch(/ALPHA-IDEA cooling:.*3 claims overturned, 1 source has a newer version\./);
    expect(screen.getByTestId("ins-shifted-link").getAttribute("href")).toBe("/removals");
    expect(asked("/shifted")[0]).toMatch(/days=30&limit=5/);
    cleanup(); start(); plantAlice();
    mount(SUB("alice"));
    expect((await screen.findByTestId("ins-shifted-none")).textContent).toMatch(/Nothing in your interests has shifted in the last 30 days/);
  });
  it("Inlets: the unfed top interests, 'N of M opened', a mailbox that cannot be counted, and the link to Imports", async () => {
    ins.setInlets("alice", {
      inlets: [
        { kind: "vault", connected_at: "2026-10-01T09:00:00.000Z", items: 62, opened: 0, rarely_opened: true, reason: null },
        { kind: "gmail", connected_at: "2026-10-01T09:00:00.000Z", items: null, opened: null, rarely_opened: null, reason: "not_countable" },
      ],
      interests: [{ rank: 1, topic: `idea:${IDEA_A}`, kind: "idea", fed_by: [], reason: null }, { rank: 2, topic: `scope:old-topic`, kind: "scope", fed_by: null, reason: "no_inlet_link" }, { rank: 3, topic: `doc:${DOC_A}`, kind: "doc", fed_by: ["vault"], reason: null }],
    });
    mount(SUB("alice"));
    const list = await screen.findByTestId("ins-inlets-list");
    expect(list.textContent).toMatch(/1 of your top interests has no inlet feeding it \(ALPHA-IDEA cooling\)/);
    expect(list.textContent).toMatch(/Your vault: 0 of 62 items opened in 8 weeks, so its items are rarely opened/);
    expect(list.textContent).toMatch(/Your mailbox: its items cannot be counted yet/);
    expect(screen.getByTestId("ins-inlets-link").getAttribute("href")).toBe("/imports");
    expect(asked("/inlets")[0]).toMatch(/weeks=8/);
  });
  it("a failed read of either is its own R4 card with Retry", async () => {
    failPath = { frag: "/insights/shifted", count: 1 };
    mount(SUB("alice"));
    fireEvent.click(within(await screen.findByTestId("ins-shifted-failed")).getByRole("button", { name: /Retry/ }));
    await screen.findByTestId("ins-shifted-none");
    cleanup(); start(); plantAlice();
    failPath = { frag: "/insights/inlets", count: 1 };
    mount(SUB("alice"));
    fireEvent.click(within(await screen.findByTestId("ins-inlets-failed")).getByRole("button", { name: /Retry/ }));
    await screen.findByTestId("ins-inlets-none");
  });
});

describe("Edges warming up: each action starts the right thing", () => {
  beforeEach(() => { start(); plantAlice(); });
  it("explains the pair with the counts (why) and offers Start an idea, Research it, Save for reading", async () => {
    ins.plantWarming("alice", pair());
    mount(SUB("alice"));
    const card = await screen.findByTestId("ins-pair", {}, { timeout: 150000 });
    await waitFor(() => expect(card.textContent).toMatch(/SRC-SHARED Source 2/), { timeout: 150000 });
    expect(card.textContent).toMatch(/ALPHA-IDEA cooling.* and .*are starting to link on their own: 3 new sources in the last 7 days connect them, against 1 before/);
    expect(within(card).getByTestId("ins-pair-why").textContent).toMatch(/You have opened 2 of the 3 so far\./);
    expect(asked("/warming")[0]).toMatch(/days=7&limit=3/);
  });
  it("Start an idea captures a private idea (POST /workbench/ideas) and says so, with a link to Ideas", async () => {
    ins.plantWarming("alice", pair());
    mount(SUB("alice"));
    const card = await screen.findByTestId("ins-pair", {}, { timeout: 150000 });
    await waitFor(() => expect(card.textContent).toMatch(/SRC-SHARED Source 2/), { timeout: 150000 });
    fireEvent.click(within(card).getByTestId("ins-pair-idea"));
    await within(card).findByTestId("ins-pair-note");
    const made = ins.ideasMade();
    expect(made.length).toBe(1);
    expect(made[0].person).toBe("alice");
    expect(made[0].summary).toMatch(/ALPHA-IDEA cooling and SRC-SHARED Source 2/);
    expect(within(card).getByTestId("ins-pair-note").textContent).toMatch(/An idea was started/);
    expect(within(within(card).getByTestId("ins-pair-note")).getByRole("link").getAttribute("href")).toBe("/ideas");
    const posts = requestLog().filter((r) => r.method === "POST" && r.url === "/workbench/ideas");
    expect(posts.length).toBe(1);
    expect(made[0].title).toBe("ALPHA-IDEA cooling and SRC-SHARED Source 2"); // the fake refuses any field but summary and title (idea_capture)
  });
  it("Research it opens the Start research dialog with the source (or document) of the pair; Save for reading saves each connecting source and links to Saved", async () => {
    ins.plantWarming("alice", pair());
    mount(SUB("alice"));
    const card = await screen.findByTestId("ins-pair");
    expect(within(card).getByTestId("ins-pair-research").getAttribute("href")).toBe(`/research/start?source=${SRC(2)}`);
    fireEvent.click(within(card).getByTestId("ins-pair-save"));
    await within(card).findByTestId("ins-pair-note");
    expect(within(card).getByTestId("ins-pair-note").textContent).toMatch(/3 sources saved for reading/);
    expect(within(within(card).getByTestId("ins-pair-note")).getByRole("link").getAttribute("href")).toBe("/library/saved");
    const rows = saved.rows().filter((r) => r.owner_sub === SUB("alice"));
    expect(rows.map((r) => r.item_id).sort()).toEqual([SRC(3), SRC(4), SRC(5)].sort());
    expect(new Set(rows.map((r) => r.kind))).toEqual(new Set(["reading"]));
  });
  it("each pair has its own note and its own failure; a failed action is the R4 card and Retry repeats THAT action only", async () => {
    ins.plantWarming("alice", pair());
    ins.plantWarming("alice", pair({ a: { topic: `doc:${DOC_A}`, kind: "doc", rank: 2 }, b: { topic: `source:${SRC(6)}`, kind: "source", rank: 4 }, source_ids: [SRC(8)], new_sources: 2 }));
    mount(SUB("alice"));
    await waitFor(() => expect(screen.getAllByTestId("ins-pair").length).toBe(2));
    const [one, two] = screen.getAllByTestId("ins-pair");
    failPath = { frag: "/workbench/ideas", method: "POST", count: 1 };
    fireEvent.click(within(one).getByTestId("ins-pair-idea"));
    const card = await within(one).findByTestId("ins-pair-failed");
    expect(card.textContent).toMatch(/What happened:.*did not go through/);
    expect(card.textContent).not.toMatch(/relation|database says/);
    expect(within(two).queryByTestId("ins-pair-failed")).toBeNull();
    expect(within(two).queryByTestId("ins-pair-note")).toBeNull();
    expect(ins.ideasMade().length).toBe(0);
    fireEvent.click(within(card).getByRole("button", { name: /Retry/ }));
    await within(one).findByTestId("ins-pair-note");
    expect(ins.ideasMade().length).toBe(1);
    expect(within(two).queryByTestId("ins-pair-note")).toBeNull();
    expect(within(one).queryByTestId("ins-pair-failed")).toBeNull();
    // the doc pair's Research it goes to the document
    expect(within(two).getByTestId("ins-pair-research").getAttribute("href")).toBe(`/research/start?document=${DOC_A}`);
  });
  it("no pair says so; a failed read is the R4 card", async () => {
    mount(SUB("alice"));
    await screen.findByTestId("ins-warming-none");
    cleanup(); start(); plantAlice();
    failPath = { frag: "/insights/warming", count: 1 };
    mount(SUB("alice"));
    fireEvent.click(within(await screen.findByTestId("ins-warming-failed")).getByRole("button", { name: /Retry/ }));
    await screen.findByTestId("ins-warming-none");
  });
});

describe("two identities, page hygiene and order", () => {
  it("bob never sees alice's drifting, suggestions, pairs, shifts or inlets; nothing of alice's notes survives the person changing", async () => {
    start(); plantAlice();
    ins.plantWarming("alice", pair()); ins.plantAdjacent("alice", { topic: `source:${SRC(1)}`, place: { kind: "source", id: SRC(1) }, interests: [`idea:${IDEA_A}`], shared_claims: 1 });
    ins.plantShifted("alice", { rank: 1, topic: `idea:${IDEA_A}`, kind: "idea", overturned_claims: 3, updated_sources: 0, removed_sources: 0, flagged_by_you: 0, below_the_bar: 0, total: 3 });
    ins.setState("bob", "on"); ins.plant("bob", `idea:${IDEA_B}`, "open", 6, 40); ins.plant("bob", `idea:${IDEA_B}`, "open", 1, 4); ins.setPlace("bob", `idea:${IDEA_B}`, { kind: "idea", id: IDEA_B });
    const view = mount(SUB("alice"));
    const card = await screen.findByTestId("ins-pair");
    fireEvent.click(within(card).getByTestId("ins-pair-idea"));
    await within(card).findByTestId("ins-pair-note");
    who = "bob";
    view.rerender(<Insights subject={SUB("bob")} range={null} />);
    await waitFor(() => expect(screen.getAllByTestId("ins-drift-row").length).toBe(1));
    const text = document.body.textContent!;
    expect(text).toMatch(/BRAVO-IDEA/);
    expect(text).not.toMatch(/ALPHA-IDEA|SRC-SHARED|old topic|A document/i);
    expect(screen.queryByTestId("ins-pair")).toBeNull();
    expect(screen.queryByTestId("ins-pair-note")).toBeNull();
    expect(screen.queryByTestId("ins-next-row")).toBeNull();
    expect(screen.queryByTestId("ins-shifted-list")).toBeNull();
    expect(within(screen.getByTestId("ins-drift-row")).getByTestId("ins-resume-link").getAttribute("href")).toBe(`/ideas?idea=${IDEA_B}`);
  });
  it("a place only the other person may open is not a link for this one (the server's answer is null: nothing to reopen)", async () => {
    start(); plantAlice(); ins.setState("bob", "on");
    ins.plant("bob", `idea:${IDEA_A}`, "open", 6, 40); ins.plant("bob", `idea:${IDEA_A}`, "open", 1, 4); // bob holds a reference to alice's idea; no place for him
    who = "bob";
    mount(SUB("bob"));
    const row = await screen.findByTestId("ins-drift-row");
    expect(within(row).queryByTestId("ins-resume-link")).toBeNull();
    expect(within(row).getByTestId("ins-drift-since").textContent).toMatch(/not something you can open from here/);
    expect(document.body.textContent).not.toMatch(/ALPHA-IDEA/);
  });
  it("no select or datalist; nothing private in the title or the browser's storage; the head and tabs sit above every card", async () => {
    start(); plantAlice(); ins.plantWarming("alice", pair());
    localStorage.clear();
    mount(SUB("alice"));
    await screen.findByTestId("ins-pair");
    expect(document.querySelector("select, datalist")).toBeNull();
    expect(document.title).not.toMatch(/ALPHA|SRC-SHARED/);
    expect(Object.keys(localStorage).filter((k) => k !== "workbench.theme")).toEqual([]);
    expect(Object.keys(sessionStorage)).toEqual([]);
    const head = screen.getByTestId("ins-tracked-btn");
    for (const id of ["ins-heat", "ins-drift", "ins-shifted", "ins-warming"]) expect(head.compareDocumentPosition(screen.getByTestId(id)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it("the fake of the routes refuses what the server refuses (so the client cannot lean on a permissive one)", () => {
    start();
    ins.setState("alice", "on");
    const g = (u: string) => ins.handle("alice", "GET", "/workbench/contract/attention/insights/" + u)!.status;
    expect([g("warming?days=0"), g("warming?days=29"), g("warming?days=7"), g("shifted?days=91"), g("shifted?days=90"), g("inlets?weeks=13"), g("inlets?weeks=12"), g("warming?days=x"), g("adjacent?limit=5")]).toEqual([400, 400, 200, 400, 200, 400, 200, 400, 200]);
  });
});

describe("fix round 1: a write never lands under the next person (the person changes mid-action, without a reload)", () => {
  const savedOf = (p: Person) => saved.rows().filter((r) => r.owner_sub === SUB(p)).map((r) => r.item_id);
  const bobArrives = () => { who = "bob"; resetState(); };
  beforeEach(() => { start(); plantAlice(); ins.plantWarming("alice", pair()); });
  it("Save for reading: the person changes after the first of three saves -> no further request, nothing on bob's list", async () => {
    mount(SUB("alice"));
    const card = await screen.findByTestId("ins-pair", {}, { timeout: 150000 });
    afterFirst = { frag: "/contract/saved", method: "POST", fn: bobArrives };
    clearRequestLog();
    fireEvent.click(within(card).getByTestId("ins-pair-save"));
    await waitFor(() => expect(requestLog().filter((r) => r.method === "POST" && r.url.includes("/contract/saved")).length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 400)); // the loop would have sent the other two by now
    expect(requestLog().filter((r) => r.method === "POST" && r.url.includes("/contract/saved")).length).toBe(1);
    expect(savedOf("alice").length).toBe(1);
    expect(savedOf("bob")).toEqual([]);
    expect(within(card).queryByTestId("ins-pair-note")).toBeNull(); // no "3 sources saved" for a person who is gone
  });
  it("Start an idea: a Retry after the person changed sends nothing (no idea under bob, none further under alice)", async () => {
    mount(SUB("alice"));
    const card = await screen.findByTestId("ins-pair", {}, { timeout: 150000 });
    failPath = { frag: "/workbench/ideas", method: "POST", count: 1 };
    fireEvent.click(within(card).getByTestId("ins-pair-idea"));
    const fail = await within(card).findByTestId("ins-pair-failed");
    bobArrives(); clearRequestLog();
    fireEvent.click(within(fail).getByRole("button", { name: /Retry/ }));
    await new Promise((r) => setTimeout(r, 300));
    expect(requestLog().filter((r) => r.method === "POST")).toEqual([]);
    expect(ins.ideasMade()).toEqual([]);
  });
  it("Save for reading: a Retry after the person changed sends nothing", async () => {
    mount(SUB("alice"));
    const card = await screen.findByTestId("ins-pair", {}, { timeout: 150000 });
    failPath = { frag: "/contract/saved", method: "POST", count: 1 };
    fireEvent.click(within(card).getByTestId("ins-pair-save"));
    const fail = await within(card).findByTestId("ins-pair-failed");
    bobArrives(); clearRequestLog();
    fireEvent.click(within(fail).getByRole("button", { name: /Retry/ }));
    await new Promise((r) => setTimeout(r, 300));
    expect(requestLog().filter((r) => r.method === "POST")).toEqual([]);
    expect(savedOf("alice")).toEqual([]);
    expect(savedOf("bob")).toEqual([]);
  });
  it("Don't track (and the first-run Switch on): a Retry after the person changed writes nothing", async () => {
    mount(SUB("alice"));
    await screen.findByTestId("ins-heat");
    failPath = { frag: "/attention/untracked", method: "PUT", count: 1 };
    fireEvent.click(within(screen.getAllByTestId("ins-row")[0]).getByTestId("ins-dont-track"));
    const fail = await screen.findByTestId("ins-change-failed");
    bobArrives(); clearRequestLog();
    fireEvent.click(within(fail).getByRole("button", { name: /Retry/ }));
    await new Promise((r) => setTimeout(r, 300));
    expect(requestLog().filter((r) => r.method !== "GET")).toEqual([]);
    expect(ins.untracked("alice")).toEqual([]);
    expect(ins.untracked("bob")).toEqual([]);
    cleanup(); start(); ins.setState("alice", "off", false);
    mount(SUB("alice"));
    await screen.findByTestId("ins-optin");
    failPath = { frag: "/attention/state", method: "PUT", count: 1 };
    fireEvent.click(screen.getByTestId("ins-switch-on"));
    const fail2 = await screen.findByTestId("ins-change-failed");
    bobArrives(); clearRequestLog();
    fireEvent.click(within(fail2).getByRole("button", { name: /Retry/ }));
    await new Promise((r) => setTimeout(r, 300));
    expect(requestLog().filter((r) => r.method !== "GET")).toEqual([]);
  });
  it("Research it, Resume, See what's new, Make a radio are links: they write nothing", async () => {
    mount(SUB("alice"));
    await screen.findByTestId("ins-pair", {}, { timeout: 150000 });
    clearRequestLog();
    for (const id of ["ins-pair-research", "ins-drift-discover", "ins-drift-research", "ins-radio"]) for (const a of screen.getAllByTestId(id)) expect(a.tagName).toBe("A");
    expect(requestLog().filter((r) => r.method !== "GET")).toEqual([]);
  });
  it("the fake's limit follows parseLimit: 0 or negative is the default, a fraction is cut, above the cap is the cap", () => {
    for (let i = 0; i < 7; i++) ins.plantAdjacent("alice", { topic: `source:${SRC(i + 1)}`, place: { kind: "source", id: SRC(i + 1) }, interests: [], shared_claims: 1 });
    const n = (q: string) => ins.handle("alice", "GET", "/workbench/contract/attention/insights/adjacent?" + q)!.body.suggestions.length;
    expect([n("limit=0"), n("limit=-3"), n("limit=2.9"), n("limit=99"), n("")]).toEqual([5, 5, 2, 7, 5]);
  });
});

describe("fix round 2: the SUBJECT is checked too - another person signed in with NO resetState (the epoch does not move)", () => {
  const savedOf = (p: Person) => saved.rows().filter((r) => r.owner_sub === SUB(p)).map((r) => r.item_id);
  const bobArrives = () => { who = "bob"; }; // the server now answers bob; nothing resets the shell state
  beforeEach(() => { start(); plantAlice(); ins.plantWarming("alice", pair()); });
  it("Save for reading: the person changes after the first of three saves -> no further request, nothing on bob's list", async () => {
    mount(SUB("alice"));
    const card = await screen.findByTestId("ins-pair", {}, { timeout: 150000 });
    afterFirst = { frag: "/contract/saved", method: "POST", fn: bobArrives };
    clearRequestLog();
    fireEvent.click(within(card).getByTestId("ins-pair-save"));
    await waitFor(() => expect(requestLog().filter((r) => r.method === "POST" && r.url.includes("/contract/saved")).length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 400)); // the loop would have sent the other two by now
    expect(requestLog().filter((r) => r.method === "POST" && r.url.includes("/contract/saved")).length).toBe(1);
    expect(savedOf("alice").length).toBe(1);
    expect(savedOf("bob")).toEqual([]);
    expect(within(card).queryByTestId("ins-pair-note")).toBeNull(); // no "3 sources saved" for a person who is gone
  });
  it("Start an idea: a Retry after the person changed sends nothing (no idea under bob, none further under alice)", async () => {
    mount(SUB("alice"));
    const card = await screen.findByTestId("ins-pair", {}, { timeout: 150000 });
    failPath = { frag: "/workbench/ideas", method: "POST", count: 1 };
    fireEvent.click(within(card).getByTestId("ins-pair-idea"));
    const fail = await within(card).findByTestId("ins-pair-failed");
    bobArrives(); clearRequestLog();
    fireEvent.click(within(fail).getByRole("button", { name: /Retry/ }));
    await new Promise((r) => setTimeout(r, 300));
    expect(requestLog().filter((r) => r.method === "POST")).toEqual([]);
    expect(ins.ideasMade()).toEqual([]);
  });
  it("Save for reading: a Retry after the person changed sends nothing", async () => {
    mount(SUB("alice"));
    const card = await screen.findByTestId("ins-pair", {}, { timeout: 150000 });
    failPath = { frag: "/contract/saved", method: "POST", count: 1 };
    fireEvent.click(within(card).getByTestId("ins-pair-save"));
    const fail = await within(card).findByTestId("ins-pair-failed");
    bobArrives(); clearRequestLog();
    fireEvent.click(within(fail).getByRole("button", { name: /Retry/ }));
    await new Promise((r) => setTimeout(r, 300));
    expect(requestLog().filter((r) => r.method === "POST")).toEqual([]);
    expect(savedOf("alice")).toEqual([]);
    expect(savedOf("bob")).toEqual([]);
  });
  it("Don't track (and the first-run Switch on): a Retry after the person changed writes nothing", async () => {
    mount(SUB("alice"));
    await screen.findByTestId("ins-heat");
    failPath = { frag: "/attention/untracked", method: "PUT", count: 1 };
    fireEvent.click(within(screen.getAllByTestId("ins-row")[0]).getByTestId("ins-dont-track"));
    const fail = await screen.findByTestId("ins-change-failed");
    bobArrives(); clearRequestLog();
    fireEvent.click(within(fail).getByRole("button", { name: /Retry/ }));
    await new Promise((r) => setTimeout(r, 300));
    expect(requestLog().filter((r) => r.method !== "GET")).toEqual([]);
    expect(ins.untracked("alice")).toEqual([]);
    expect(ins.untracked("bob")).toEqual([]);
    cleanup(); start(); ins.setState("alice", "off", false);
    mount(SUB("alice"));
    await screen.findByTestId("ins-optin");
    failPath = { frag: "/attention/state", method: "PUT", count: 1 };
    fireEvent.click(screen.getByTestId("ins-switch-on"));
    const fail2 = await screen.findByTestId("ins-change-failed");
    bobArrives(); clearRequestLog();
    fireEvent.click(within(fail2).getByRole("button", { name: /Retry/ }));
    await new Promise((r) => setTimeout(r, 300));
    expect(requestLog().filter((r) => r.method !== "GET")).toEqual([]);
  });
});

describe("fix round 3: a check that cannot be made is not a person change (R4: the card, usable buttons, Retry)", () => {
  const savedOf = (p: Person) => saved.rows().filter((r) => r.owner_sub === SUB(p)).map((r) => r.item_id);
  const WHOAMI = "/workbench/workspace/whoami";
  const down = () => { failPath = { frag: WHOAMI, method: "GET", count: 999 }; };
  const up = () => { failPath = null; };
  const CARD = /We could not confirm who is signed in, so nothing was changed/;
  beforeEach(() => { start(); plantAlice(); ins.plantWarming("alice", pair()); });
  it("Start an idea: whoami 500 -> the card (Retry, Show details, no server text), the button is usable, nothing written; Retry after it recovers succeeds", async () => {
    mount(SUB("alice"));
    const card = await screen.findByTestId("ins-pair", {}, { timeout: 150000 });
    down();
    fireEvent.click(within(card).getByTestId("ins-pair-idea"));
    const fail = await within(card).findByTestId("ins-pair-failed");
    expect(fail.textContent).toMatch(CARD);
    expect(fail.textContent).toMatch(/Retry/); expect(fail.textContent).toMatch(/Show details/);
    expect(fail.textContent).not.toMatch(/relation|database says/);
    expect((within(card).getByTestId("ins-pair-idea") as HTMLButtonElement).disabled).toBe(false);
    expect((within(card).getByTestId("ins-pair-save") as HTMLButtonElement).disabled).toBe(false);
    expect(ins.ideasMade()).toEqual([]);
    up();
    fireEvent.click(within(fail).getByRole("button", { name: /Retry/ }));
    await within(card).findByTestId("ins-pair-note");
    expect(ins.ideasMade().length).toBe(1);
  });
  it("Save for reading: whoami 500 -> the card, buttons usable, no POST; Retry after recovery saves all three for the same person", async () => {
    mount(SUB("alice"));
    const card = await screen.findByTestId("ins-pair", {}, { timeout: 150000 });
    down(); clearRequestLog();
    fireEvent.click(within(card).getByTestId("ins-pair-save"));
    const fail = await within(card).findByTestId("ins-pair-failed");
    expect(fail.textContent).toMatch(CARD);
    expect((within(card).getByTestId("ins-pair-save") as HTMLButtonElement).disabled).toBe(false);
    expect(requestLog().filter((r) => r.method === "POST")).toEqual([]);
    expect(savedOf("alice")).toEqual([]);
    up();
    fireEvent.click(within(fail).getByRole("button", { name: /Retry/ }));
    await within(card).findByTestId("ins-pair-note", {}, { timeout: 150000 });
    expect(savedOf("alice").length).toBe(3);
    expect(savedOf("bob")).toEqual([]);
  });
  it("Save for reading: whoami fails AFTER the first save -> the loop stops with the card (1 saved), Retry finishes for the same person", async () => {
    mount(SUB("alice"));
    const card = await screen.findByTestId("ins-pair", {}, { timeout: 150000 });
    afterFirst = { frag: "/contract/saved", method: "POST", fn: down };
    fireEvent.click(within(card).getByTestId("ins-pair-save"));
    const fail = await within(card).findByTestId("ins-pair-failed", {}, { timeout: 150000 });
    expect(fail.textContent).toMatch(CARD);
    expect(savedOf("alice").length).toBe(1);
    up();
    fireEvent.click(within(fail).getByRole("button", { name: /Retry/ }));
    await within(card).findByTestId("ins-pair-note", {}, { timeout: 150000 });
    expect(savedOf("alice").length).toBeGreaterThanOrEqual(3);
  });
  it("Don't track and the first-run Switch on: whoami 500 -> the card, the buttons usable, nothing written; Retry after recovery writes", async () => {
    mount(SUB("alice"));
    await screen.findByTestId("ins-heat");
    down(); clearRequestLog();
    fireEvent.click(within(screen.getAllByTestId("ins-row")[0]).getByTestId("ins-dont-track"));
    const fail = await screen.findByTestId("ins-change-failed");
    expect(fail.textContent).toMatch(CARD); expect(fail.textContent).toMatch(/Show details/);
    expect((within(screen.getAllByTestId("ins-row")[0]).getByTestId("ins-dont-track") as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId("ins-head-pause") as HTMLButtonElement).disabled).toBe(false);
    expect(requestLog().filter((r) => r.method !== "GET")).toEqual([]);
    up();
    fireEvent.click(within(fail).getByRole("button", { name: /Retry/ }));
    await waitFor(() => expect(ins.untracked("alice").length).toBe(1));
    cleanup(); start(); ins.setState("alice", "off", false);
    mount(SUB("alice"));
    await screen.findByTestId("ins-optin");
    down(); clearRequestLog();
    fireEvent.click(screen.getByTestId("ins-switch-on"));
    const fail2 = await screen.findByTestId("ins-change-failed");
    expect(fail2.textContent).toMatch(CARD);
    expect((screen.getByTestId("ins-switch-on") as HTMLButtonElement).disabled).toBe(false);
    expect(requestLog().filter((r) => r.method !== "GET")).toEqual([]);
    up();
    fireEvent.click(within(fail2).getByRole("button", { name: /Retry/ }));
    await screen.findByTestId("ins-heat");
  });
  it("the epoch moves while the SUBJECT stays the same (resetState for the same person): the loop stops, and a Retry sends nothing", async () => {
    mount(SUB("alice"));
    const card = await screen.findByTestId("ins-pair", {}, { timeout: 150000 });
    afterFirst = { frag: "/contract/saved", method: "POST", fn: () => resetState() };
    clearRequestLog();
    fireEvent.click(within(card).getByTestId("ins-pair-save"));
    await waitFor(() => expect(requestLog().filter((r) => r.method === "POST" && r.url.includes("/contract/saved")).length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 400));
    expect(requestLog().filter((r) => r.method === "POST" && r.url.includes("/contract/saved")).length).toBe(1);
    expect(savedOf("alice").length).toBe(1);
    expect(within(card).queryByTestId("ins-pair-note")).toBeNull();
  });
});
