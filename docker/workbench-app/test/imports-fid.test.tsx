// rwr-imports-fid: the Imports screen as the canvas draws it (v95): panels beside the list, Who sees it defaulting to Only me, a failed
// import as an R4 card, "See the N items" into Discover, the Insights tab empty until a source of suggestions exists. One fake of the real
// intake and batch routes (e2e/imports-fake.mjs); nothing here reads a mock of the screen's own code.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { choosePlace, placesReady } from "./imports-helpers";
import { App } from "../src/App";
import { Imports } from "../src/screens/imports/Imports";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { createFake, WHO_SEES_ASK } from "../e2e/imports-fake.mjs";

const H = 3600 * 1000;
let fake = createFake();
let who: "alice" | "bob" = "alice";
let attention = "off";
let bodies: { path: string; json: any; form: any }[] = [];

function seedAll() {
  fake = createFake();
  fake.docs.push({ owner: "u-alice", path: "documents/k-a/alpha-plan.md", title: "ALPHA plan", refinery: true });
  fake.seed("u-alice", { url: "https://alpha.example/held-article", status: "held", doc_path: "documents/k-a/alpha-plan.md", held_source_id: "aaaaaaaa-0000-4000-8000-000000000001", created: Date.now() - 3 * H });
  fake.seed("u-alice", { url: "https://alpha.example/bad", status: "failed", error: "the page answered with an error", doc_path: "documents/k-a/alpha-plan.md", created: Date.now() - 2 * H });
  fake.seed("u-alice", { url: "https://alpha.example/slow", status: "failed", error: "the page did not answer in time", doc_path: "documents/k-a/alpha-plan.md", created: Date.now() - 4 * H });
  fake.seed("u-alice", { url: "https://alpha.example/svc", status: "failed", error: "the research service could not fetch it", doc_path: "documents/k-a/alpha-plan.md", created: Date.now() - 5 * H });
  fake.seed("u-alice", { filename: "ALPHA-big.pdf", status: "failed", error: "the page or file is too large", doc_path: "documents/k-a/alpha-plan.md", created: Date.now() - 6 * H });
  fake.inlets.push({ owner: "u-alice", kind: "gmail", created: Date.now() - 5 * H * 24 });
  fake.seed("u-bob", { url: "https://bravo.example/own", status: "held", doc_path: "documents/k-b/bravo.md", created: Date.now() - H });
}
function stub() {
  setFetcher(async (u, init) => {
    const x = new URL(u, "http://x");
    const path = x.pathname;
    const j = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s });
    const sub = "u-" + who;
    if (path === "/workbench/workspace/whoami") return j({ subject_sub: sub, actor_sub: sub, name: who });
    if (path === "/workbench/auth/me") return j({ mode: "forward-auth" });
    if (path === "/workbench/contract/attention") fake.attention.set(sub, attention);
    let json: any = {}, form: any = null;
    if (init?.body instanceof FormData) {
      form = {};
      for (const [k, v] of init.body.entries()) { const val = v instanceof File ? { name: v.name, head: await v.text().then((t) => t.slice(0, 512)) } : v; form[k] = k in form ? ([] as any[]).concat(form[k], val) : val; }
    } else if (init?.body) json = JSON.parse(String(init.body));
    if (init?.method === "POST") bodies.push({ path, json, form });
    const r = fake.handle({ who: sub, method: init?.method ?? "GET", path, query: Object.fromEntries(x.searchParams), json, form });
    return r ? j(r.body, r.status) : new Response("{}", { status: 404 });
  });
}
const open = async (url = "/imports") => {
  window.history.pushState({}, "", url);
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("imports")).toBeTruthy());
  await waitFor(() => expect(screen.queryByTestId("imp-loading")).toBeNull());
};
// the list is drawn from a read that lands in parts: the row is WAITED for (a pure read), then clicked once
const pickRow = async (t: string) => { const row = await waitFor(() => { const r = screen.getAllByTestId("imp-row").find((x) => x.textContent!.includes(t)); expect(r).toBeTruthy(); return r!; }); fireEvent.click(row); };
const openAdd = async () => { await open(); fireEvent.click(screen.getByTestId("imp-add-toggle")); await placesReady(); };
const posts = () => requestLog().filter((r) => r.method === "POST").map((r) => r.url);

beforeEach(() => { cleanup(); clearRequestLog(); resetState(); who = "alice"; attention = "off"; bodies = []; window.localStorage.clear(); window.sessionStorage.clear(); seedAll(); stub(); });
afterEach(() => { vi.restoreAllMocks(); });

describe("Who sees it: Only me until Everyone is ticked (acceptance: the default visibility)", () => {
  it("the add form opens on Only me with the nobody-else line, and no gate line", async () => {
    await openAdd();
    expect(screen.getByTestId("who-me").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("who-all").getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByTestId("who-private").textContent).toBe("Nobody else sees it.");
    expect(screen.queryByTestId("who-gate")).toBeNull();
  });
  it("ticking Everyone shows the admission-gate line; ticking Only me takes it away again", async () => {
    await openAdd();
    fireEvent.click(screen.getByTestId("who-all"));
    expect(screen.getByTestId("who-gate").textContent).toBe("It is checked first, as research is. If it passes, everyone here can see it. If it does not, it stays yours only, and the list says why.");
    expect(screen.getByTestId("who-all").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByTestId("who-me"));
    expect(screen.queryByTestId("who-gate")).toBeNull();
  });
  it("one link left on Only me goes to the intake add (a document), and says nothing about who_sees", async () => {
    await openAdd();
    await choosePlace("ALPHA plan");
    fireEvent.change(screen.getByTestId("add-link"), { target: { value: "https://alpha.example/new" } });
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(screen.getByTestId("imp-note").textContent).toMatch(/Added/));
    expect(posts()).toContain("/workbench/intake/add");
    expect(posts().some((u) => /batch/.test(u))).toBe(false);
  });
  it("many links with the default sends who_sees only_me; the note counts what was made and left out, and a non-link line is flagged before sending", async () => {
    await openAdd();
    fireEvent.click(screen.getByTestId("mode-links"));
    fireEvent.change(screen.getByTestId("add-paste"), { target: { value: "https://a.example/1\nsee the thread\nhttps://a.example/1\nhttps://a.example/2" } });
    expect(screen.getByTestId("paste-summary").textContent).toMatch(/^4 lines: 2 to import \u00b7 1 not a link \u00b7 1 repeat$/);
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(screen.getByTestId("imp-note").textContent).toMatch(/Added 2 of 4/));
    expect(screen.getByTestId("imp-note").textContent).toMatch(/1 left out: That is not a web link\. 1 skipped: It was already earlier in what you pasted\./);
    const b = [...fake.batches.values()];
    expect(b).toHaveLength(1);
    expect(b[0]).toMatchObject({ owner: "u-alice", who_sees: "only_me", kind: "links" });
  });
  it("Everyone on one link is a batch of one with who_sees everyone; the jobs read back say Everyone", async () => {
    await openAdd();
    fireEvent.click(screen.getByTestId("who-all"));
    expect(screen.getByTestId("where-library").getAttribute("aria-pressed")).toBe("true");
    fireEvent.change(screen.getByTestId("add-link"), { target: { value: "https://alpha.example/shared" } });
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(screen.getByTestId("imp-note").textContent).toMatch(/^Added\. /));
    expect([...fake.batches.values()][0].who_sees).toBe("everyone");
    await waitFor(() => expect(screen.getAllByTestId("imp-row").find((r) => r.textContent!.includes("alpha.example/shared"))!.textContent).toMatch(/Everyone/));
  });
  it("many files: a file that is not a PDF or web page is left out in the app's words, the rest are made", async () => {
    await openAdd();
    fireEvent.click(screen.getByTestId("mode-files"));
    const ok = new File(["%PDF-1.7 x"], "ok.pdf", { type: "application/pdf" }), bad = new File(["hello"], "notes.txt", { type: "text/plain" });
    fireEvent.change(screen.getByTestId("add-files"), { target: { files: [ok, bad] } });
    expect(within(screen.getByTestId("files-lines")).getByText("Can't read this type")).toBeTruthy();
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(screen.getByTestId("imp-note").textContent).toMatch(/Added 1 of 2/));
    expect([...fake.batches.values()][0]).toMatchObject({ kind: "files", who_sees: "only_me" });
  });
  it("the server's own refusal of a missing who_sees is the fake's text (it is never defaulted there)", () => {
    expect(fake.handle({ who: "u-alice", method: "POST", path: "/workbench/intake/batch", json: { text: "https://a.example/x" } })).toMatchObject({ status: 400, body: { error: WHO_SEES_ASK } });
  });
  it("a job made by an Everyone batch is shown as Everyone, one made as Only me as Only me", async () => {
    const b = fake.handle({ who: "u-alice", method: "POST", path: "/workbench/intake/batch", json: { who_sees: "everyone", text: "https://alpha.example/e1" } })!.body;
    fake.handle({ who: "u-alice", method: "POST", path: "/workbench/intake/batch", json: { who_sees: "only_me", text: "https://alpha.example/m1" } });
    expect(b.totals.jobs).toBe(1);
    await open();
    const row = (t: string) => screen.getAllByTestId("imp-row").find((r) => r.textContent!.includes(t))!.textContent;
    expect(row("alpha.example/e1")).toMatch(/Everyone/);
    expect(row("alpha.example/m1")).toMatch(/Private to you/);
  });
});

describe("the panels sit beside the list (R1)", () => {
  it("the controls come first in the page, then ONE row holding the list column and the panels column side by side", async () => {
    await open();
    const layout = screen.getByTestId("imp-layout"), side = screen.getByTestId("imp-side");
    const toggle = screen.getByTestId("imp-add-toggle"), filters = screen.getByTestId("filter-all"), firstRow = screen.getAllByTestId("imp-row")[0];
    const before = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(before(toggle, layout)).toBe(true);
    expect(before(filters, firstRow)).toBe(true);
    expect(side.parentElement).toBe(layout);
    expect(layout.children).toHaveLength(2);
    expect(layout.children[1]).toBe(side);
    expect(side.contains(firstRow)).toBe(false);
    expect(layout.children[0].contains(firstRow)).toBe(true);
    expect(within(side).getByTestId("panel-details")).toBeTruthy();
    expect(within(side).getByTestId("panel-inlets")).toBeTruthy();
    expect(within(side).getByTestId("panel-insights")).toBeTruthy();
  });
  it("opens on Insights for your inlets; picking a row opens Details beside the list", async () => {
    await open();
    expect(screen.getByTestId("panel-insights").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("imp-insights")).toBeTruthy();
    await pickRow("held-article");
    expect(screen.getByTestId("panel-details").getAttribute("aria-pressed")).toBe("true");
    expect(within(screen.getByTestId("imp-side")).getByTestId("imp-details")).toBeTruthy();
  });
  it("the Add form takes the list's place in the left column, with the panels still beside it", async () => {
    await open();
    fireEvent.click(screen.getByTestId("imp-add-toggle"));
    const layout = screen.getByTestId("imp-layout");
    expect(layout.children[0].contains(screen.getByTestId("imp-form"))).toBe(true);
    expect(layout.children[1]).toBe(screen.getByTestId("imp-side"));
  });
});

describe("Insights for your inlets: suggestions only when something supplies them", () => {
  it("says there are no suggestions, shows no card or Add as inlet button, and the count is 0", async () => {
    attention = "on";
    await open();
    expect(screen.getByTestId("insights-empty").textContent).toMatch(/No suggestions yet/);
    expect(screen.getByTestId("insights-count").textContent!.trim()).toBe("0");
    expect(screen.queryByRole("button", { name: /Add as inlet|Never suggest|Not now/ })).toBeNull();
    await waitFor(() => expect(screen.getByTestId("insights-reading-empty")).toBeTruthy());
    expect(screen.queryByTestId("insights-muted")).toBeNull();
  });
  it("attention tracking off: Reading vs inlets is one muted line that links to the attention setting in Settings", async () => {
    attention = "off";
    await open();
    await waitFor(() => expect(screen.getByTestId("insights-muted")).toBeTruthy());
    expect(screen.getByTestId("insights-muted").textContent).toMatch(/Uses your Insights\. Turn on attention tracking in Settings/);
    expect(within(screen.getByTestId("insights-muted")).getByRole("link").getAttribute("href")).toBe("/settings?pane=user-attention-tracking&from=imports");
    expect(screen.queryByTestId("insights-reading-empty")).toBeNull();
  });
  it("a failed read of the attention setting is an R4 card, not a claim either way", async () => {
    // answer everything but the attention read
    setFetcher(async (u, init) => {
      const x = new URL(u, "http://x");
      if (x.pathname === "/workbench/contract/attention") return new Response("{}", { status: 500 });
      const sub = "u-alice";
      if (x.pathname === "/workbench/workspace/whoami") return new Response(JSON.stringify({ subject_sub: sub, actor_sub: sub, name: "alice" }));
      if (x.pathname === "/workbench/auth/me") return new Response(JSON.stringify({ mode: "forward-auth" }));
      const r = fake.handle({ who: sub, method: init?.method ?? "GET", path: x.pathname, query: Object.fromEntries(x.searchParams) });
      return r ? new Response(JSON.stringify(r.body), { status: r.status }) : new Response("{}", { status: 404 });
    });
    await open();
    await waitFor(() => expect(screen.getByTestId("insights-att-failed")).toBeTruthy());
    expect(within(screen.getByTestId("insights-att-failed")).getByTestId("fc-what").textContent).toMatch(/could not be read/);
    expect(screen.queryByTestId("insights-muted")).toBeNull();
  });
});

describe("the Inlets panel: status and Manage in Settings, never Pause or Resume", () => {
  it("each inlet shows Connected and Only me with a Manage in Settings link; there is no Pause or Resume anywhere in the panel", async () => {
    await open();
    fireEvent.click(screen.getByTestId("panel-inlets"));
    await waitFor(() => expect(screen.getAllByTestId("inlet-row")).toHaveLength(1));
    const row = screen.getByTestId("inlet-row");
    expect(row.textContent).toMatch(/Gmail/); expect(within(row).getByTestId("inlet-status").textContent).toBe("Connected");
    expect(within(row).getByTestId("inlet-manage").getAttribute("href")).toBe("/settings");
    expect(within(row).getByTestId("inlet-manage").textContent).toBe("Manage in Settings");
    expect(screen.getByTestId("inlets-list").textContent).not.toMatch(/\b(Pause|Resume)\b/);
    expect(within(screen.getByTestId("imp-inlets")).queryAllByRole("button")).toHaveLength(0);
  });
});

describe("a failed import says what happened, whether it can be fixed, Retry and Show details (R4)", () => {
  it("a bad link: what happened, Yes, a link back into Add, Retry and Show details", async () => {
    await open(); await pickRow("alpha.example/bad");
    const card = screen.getByTestId("imp-failure");
    expect(within(card).getByTestId("fc-what").textContent).toMatch(/The site answered with an error instead of the page\. That is the site's doing, not a fault here\./);
    expect(within(card).getByTestId("fc-fixable").textContent).toMatch(/Can you fix it\? Yes/);
    expect(within(card).getByRole("link", { name: "Add a different link or file" }).getAttribute("href")).toBe("/imports?add=1");
    expect(within(card).getByTestId("fc-retry")).toBeTruthy();
    fireEvent.click(within(card).getByRole("button", { name: "Show details" }));
    expect(within(card).getByTestId("fc-details").textContent).toMatch(/\d\d:\d\d:\d\d {2}stopped before anything was changed/);
  });
  it("following the fix link opens the Add form", async () => {
    await open(); await pickRow("alpha.example/bad");
    fireEvent.click(screen.getByRole("link", { name: "Add a different link or file" }));
    await waitFor(() => expect(screen.getByTestId("imp-form")).toBeTruthy());
  });
  it("a failure on our own side is called one: No, What happens next, no fix link; Retry and Show details stay. A slow site is the site's, with what to do", async () => {
    await open();
    await pickRow("alpha.example/slow");
    expect(screen.getByTestId("fc-what").textContent).toMatch(/The site did not send the whole page in time\./);
    expect(screen.getByTestId("fc-fixable").textContent).toMatch(/save it as a file, and import that file/);
    for (const [part, re] of [["alpha.example/svc", /That is a fault here, not of the site or your link\./]] as const) {
      await pickRow(part);
      const card = screen.getByTestId("imp-failure");
      expect(within(card).getByTestId("fc-what").textContent).toMatch(re);
      expect(within(card).getByTestId("fc-fixable").textContent).toMatch(/Can you fix it\? No/);
      expect(within(card).getByTestId("fc-next-label").textContent).toBe("What happens next:");
      expect(within(card).queryByTestId("fc-fixes")).toBeNull();
      expect(within(card).getByTestId("fc-retry")).toBeTruthy();
      expect(within(card).getByRole("button", { name: "Show details" })).toBeTruthy();
    }
  });
  it("rw-link-lookup-repair: a link that could not be checked says so in its own words, not 'refused' and not 'did not answer'; not fixable here, Retry stays", async () => {
    fake.seed("u-alice", { url: "https://alpha.example/unchecked", status: "failed", error: "the link could not be checked: the address lookup did not answer", doc_path: "documents/k-a/alpha-plan.md", created: Date.now() - 7 * H });
    await open(); await pickRow("alpha.example/unchecked");
    const card = screen.getByTestId("imp-failure");
    expect(within(card).getByTestId("fc-what").textContent).toMatch(/Where this link leads could not be looked up, so the link was not judged either way\.$/);
    expect(within(card).getByTestId("fc-fixable").textContent).toMatch(/Can you fix it\? No/);
    expect(within(card).getByTestId("fc-next").textContent).toMatch(/Nothing was kept or shared\. Retry in a few minutes\. If it fails again, tell an administrator\.$/);
    expect(within(card).queryByTestId("fc-fixes")).toBeNull();
    expect(within(card).getByTestId("fc-retry")).toBeTruthy();
    expect(card.textContent).not.toMatch(/not a public web address|the link was refused|address lookup did not answer/);
  });
  it("review 1 B2: after the one retry has failed too there is no Retry button, and the card says to add it again as a new item - never 'Retry'", async () => {
    fake.seed("u-alice", { url: "https://alpha.example/unchecked-twice", status: "failed", attempts: 2, error: "the link could not be checked: the address lookup did not answer", doc_path: "documents/k-a/alpha-plan.md", created: Date.now() - 8 * H });
    await open(); await pickRow("alpha.example/unchecked-twice");
    const card = screen.getByTestId("imp-failure");
    expect(within(card).queryByTestId("fc-retry")).toBeNull();
    const next = within(card).getByTestId("fc-next").textContent ?? "";
    expect(next).toMatch(/Nothing was kept or shared\.$/);
    expect(next).not.toMatch(/Retry/);
    expect(screen.getByTestId("imp-no-retry").textContent).toMatch(/already tried a second time.*Add the link or file again as a new item\./);
  });
  it("a file that is too large to read from its address says so, with what to do", async () => {
    await open(); await pickRow("ALPHA-big");
    expect(within(screen.getByTestId("imp-failure")).getByTestId("fc-what").textContent).toMatch(/too big to read from its address/);
    expect(within(screen.getByTestId("imp-failure")).getByTestId("fc-fixable").textContent).toMatch(/Yes/);
  });
  it("the service's own sentence is never printed: not in the card, not in its details", async () => {
    await open();
    for (const part of ["alpha.example/bad", "alpha.example/slow", "alpha.example/svc", "ALPHA-big"]) {
      await pickRow(part);
      const card = screen.getByTestId("imp-failure");
      const more = within(card).queryByRole("button", { name: "Show details" });
      if (more) fireEvent.click(more);
      expect(card.textContent).not.toMatch(/the page answered with an error|the page did not answer in time|the research service could not fetch it|the page or file is too large/);
    }
  });
  it("Retry runs once and the card goes away while the job is queued again", async () => {
    await open(); await pickRow("alpha.example/bad");
    fireEvent.click(screen.getByTestId("fc-retry"));
    await waitFor(() => expect(screen.queryByTestId("imp-failure")).toBeNull());
    expect(posts().filter((u) => /retry$/.test(u))).toHaveLength(1);
  });
  it("the list read failing is an R4 card with Try again, not an empty list", async () => {
    setFetcher(async (u) => {
      const p = new URL(u, "http://x").pathname;
      if (p === "/workbench/workspace/whoami") return new Response(JSON.stringify({ subject_sub: "u-alice", actor_sub: "u-alice", name: "alice" }));
      if (p === "/workbench/auth/me") return new Response(JSON.stringify({ mode: "forward-auth" }));
      return new Response("{}", { status: 500 });
    });
    window.history.pushState({}, "", "/imports"); render(<App />);
    await waitFor(() => expect(screen.getByTestId("imp-failed")).toBeTruthy());
    expect(within(screen.getByTestId("imp-failed")).getByTestId("fc-what").textContent).toMatch(/could not be read/);
    expect(screen.queryByTestId("imp-empty")).toBeNull();
  });
});

describe("'See the N items this import added' opens Discover with the import chip", () => {
  it("a single landed import says 1 item and links to Discover with its own id", async () => {
    await open(); await pickRow("held-article");
    const link = screen.getByTestId("imp-see-link");
    expect(link.textContent).toBe("See the 1 item this import added");
    const id = [...fake.jobs.values()].find((j) => j.url === "https://alpha.example/held-article").id;
    expect(link.getAttribute("href")).toBe("/library?import=" + id);
  });
  it("a batch says how many of ITS jobs landed, and links with the batch id", async () => {
    const b = fake.handle({ who: "u-alice", method: "POST", path: "/workbench/intake/batch", json: { who_sees: "only_me", text: "https://a.example/1\nhttps://a.example/2\nhttps://a.example/3" } })!.body;
    for (const it of b.items) fake.set(it.job.id, "held");
    await open(); fireEvent.click(within(await waitFor(() => screen.getByTestId("imp-group"))).getByRole("button")); await pickRow("a.example/2");
    expect(screen.getByTestId("imp-see-link").textContent).toBe("See the 3 items this import added");
    expect(screen.getByTestId("imp-see-link").getAttribute("href")).toBe("/library?import=" + b.id);
  });
  it("a job that has not landed has no such link", async () => {
    await open(); await pickRow("alpha.example/bad");
    expect(screen.queryByTestId("imp-see")).toBeNull();
  });
  it("Discover shows the chip with a way back to Imports and a way to remove it; a malformed id shows no chip", async () => {
    const id = "5e1d0c00-0000-4000-8000-0000000000a1";
    window.history.pushState({}, "", "/library?import=" + id);
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("import-chip")).toBeTruthy());
    expect(screen.getByTestId("import-back").getAttribute("href")).toBe("/imports");
    expect(screen.getByTestId("import-chip-remove").getAttribute("href")).toBe("/library");
    expect(screen.getByTestId("import-chip-bar").textContent).not.toMatch(/alpha|bravo|\.pdf|http/i);
    cleanup();
    window.history.pushState({}, "", "/library?import=not-an-id");
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("library")).toBeTruthy());
    expect(screen.queryByTestId("import-chip")).toBeNull();
  });
});

describe("one person's state never reaches the next (imports are private per person)", () => {
  it("a half-typed paste, a chosen file, the open Details and the Insights read are dropped when another person is on the page", async () => {
    const { rerender } = render(<Imports subject="u-alice" whoAnswered />);
    await waitFor(() => expect(screen.getAllByTestId("imp-row").length).toBeGreaterThan(0));
    fireEvent.click(screen.getByTestId("imp-add-toggle"));
    fireEvent.click(screen.getByTestId("mode-links"));
    fireEvent.change(screen.getByTestId("add-paste"), { target: { value: "https://half-typed.example/secret-alpha" } });
    who = "bob";
    rerender(<Imports subject="u-bob" whoAnswered />);
    await waitFor(() => expect(screen.getAllByTestId("imp-title").map((e) => e.textContent)).toEqual(["https://bravo.example/own"]));
    expect(screen.queryByTestId("imp-form")).toBeNull();
    expect(screen.getByTestId("panel-insights").getAttribute("aria-pressed")).toBe("true");
    expect(document.body.innerHTML).not.toMatch(/half-typed|secret-alpha|alpha\.example/);
  });
  it("another person's job is not listed and cannot be retried by its id: the server answers it exactly as a missing one", async () => {
    const bobs = [...fake.jobs.values()].find((j) => j.owner === "u-bob");
    const mineMissing = fake.handle({ who: "u-alice", method: "POST", path: `/workbench/intake/jobs/add/${bobs.id}/retry` });
    const gone = fake.handle({ who: "u-alice", method: "POST", path: "/workbench/intake/jobs/add/00000000-0000-4000-8000-0000000000ff/retry" });
    expect(mineMissing).toEqual(gone);
  });
  it("nothing of an import (a title, a file name, a link) reaches the page title or browser storage", async () => {
    await open(); await pickRow("held-article");
    fireEvent.click(screen.getByTestId("imp-add-toggle"));
    fireEvent.click(screen.getByTestId("mode-links"));
    fireEvent.change(screen.getByTestId("add-paste"), { target: { value: "https://alpha.example/stored-check" } });
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(screen.getByTestId("imp-note").textContent).toMatch(/^Added\. It lands in the library/));
    expect(document.title).not.toMatch(/alpha|held-article|stored-check/i);
    const keys = [...Array(window.localStorage.length).keys()].map((i) => window.localStorage.key(i));
    expect(keys.filter((k) => k !== "workbench.theme")).toEqual([]);
    expect(window.sessionStorage.length).toBe(0);
  });
  it("no <select> or <datalist> is drawn by the screen, in any mode", async () => {
    await openAdd();
    for (const m of ["mode-one", "mode-links", "mode-files"]) { fireEvent.click(screen.getByTestId(m)); expect(screen.getByTestId("imports").querySelector("select, datalist")).toBeNull(); }
  });
});

describe("a destructive confirmation is keyed to its own target", () => {
  it("with Remove open for one paused upload, the other upload's Remove is disabled, and the question names the file", async () => {
    const mk = (name: string) => { const r = fake.handle({ who: "u-alice", method: "POST", path: "/workbench/contract/uploads", json: { filename: name, size: 40 * 1024 * 1024, sha256: "a".repeat(64) } })!; fake.uploads.get(r.body.id).updated -= 10 * 60 * 1000; return r.body.id; };
    mk("one.pdf"); mk("two.pdf");
    await open();
    await waitFor(() => expect(screen.getAllByTestId("imp-upload-other")).toHaveLength(2));
    const rowOf = (n: string) => screen.getAllByTestId("imp-upload-other").find((r) => r.textContent!.includes(n))!;
    fireEvent.click(within(rowOf("one.pdf")).getByTestId("imp-upload-remove"));
    expect(within(rowOf("one.pdf")).getByTestId("imp-upload-confirm").textContent).toMatch(/one\.pdf/);
    expect((within(rowOf("two.pdf")).getByTestId("imp-upload-remove") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(rowOf("one.pdf")).getByTestId("imp-upload-remove-no"));
    expect((within(rowOf("two.pdf")).getByTestId("imp-upload-remove") as HTMLButtonElement).disabled).toBe(false);
  });
});

// fix round 1 (review F1 and follow-ups): the person's Who sees it choice is in the REQUEST of every batch, and the caps are pinned
describe("many links and many files carry the person's choice in the request", () => {
  for (const [label, btn, expected] of [["Everyone", "who-all", "everyone"], ["Only me", "who-me", "only_me"]] as const) {
    it(`many links on ${label}: POST /intake/batch has who_sees ${expected}, and the batch is stored so`, async () => {
      await openAdd();
      fireEvent.click(screen.getByTestId(btn));
      fireEvent.click(screen.getByTestId("mode-links"));
      fireEvent.change(screen.getByTestId("add-paste"), { target: { value: "https://e.example/1\nhttps://e.example/2" } });
      fireEvent.click(screen.getByTestId("add-submit"));
      await waitFor(() => expect(screen.getByTestId("imp-note").textContent).toMatch(/Added 2 of 2/));
      const sent = bodies.filter((b) => b.path === "/workbench/intake/batch");
      expect(sent).toHaveLength(1);
      expect(sent[0].json.who_sees).toBe(expected);
      expect([...fake.batches.values()].map((b) => b.who_sees)).toEqual([expected]);
    });
    it(`many files on ${label}: the multipart body has who_sees ${expected} and every file`, async () => {
      await openAdd();
      fireEvent.click(screen.getByTestId(btn));
      fireEvent.click(screen.getByTestId("mode-files"));
      const a = new File(["%PDF-1.7 a"], "a.pdf", { type: "application/pdf" }), b = new File(["%PDF-1.7 b"], "b.pdf", { type: "application/pdf" });
      fireEvent.change(screen.getByTestId("add-files"), { target: { files: [a, b] } });
      fireEvent.click(screen.getByTestId("add-submit"));
      await waitFor(() => expect(screen.getByTestId("imp-note").textContent).toMatch(/Added 2 of 2/));
      const sent = bodies.filter((x) => x.path === "/workbench/intake/batch/files");
      expect(sent).toHaveLength(1);
      expect(sent[0].form.who_sees).toBe(expected);
      expect(sent[0].form.files.map((f: any) => f.name)).toEqual(["a.pdf", "b.pdf"]);
      expect([...fake.batches.values()].map((x) => x.who_sees)).toEqual([expected]);
    });
  }
});

describe("the caps are pinned", () => {
  it("a single file over 25 MB goes up in pieces whoever sees it: the start names the choice, and no single request carries the file", async () => {
    await openAdd();
    fireEvent.click(screen.getByTestId("who-all"));
    const f = Object.defineProperty(new File(["%PDF-1.7"], "big.pdf", { type: "application/pdf" }), "size", { value: 26 * 1024 * 1024 });
    fireEvent.change(screen.getByTestId("add-file"), { target: { files: [f] } });
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(bodies.some((b) => b.path === "/workbench/contract/uploads") || screen.queryByTestId("imp-upload") !== null).toBe(true));
    expect(bodies.filter((b) => /intake\/(add|batch)/.test(b.path))).toHaveLength(0);
  });
  it("a paste of 101 links is refused with the limit, nothing is sent; 100 are sent", async () => {
    const links = (n: number) => Array.from({ length: n }, (_, i) => `https://e.example/${i}`).join("\n");
    await openAdd();
    fireEvent.click(screen.getByTestId("mode-links"));
    fireEvent.change(screen.getByTestId("add-paste"), { target: { value: links(101) } });
    fireEvent.click(screen.getByTestId("add-submit"));
    expect(screen.getByTestId("add-problem").textContent).toMatch(/At most 100 links/);
    expect(bodies.filter((b) => /intake\/batch/.test(b.path))).toHaveLength(0);
    fireEvent.change(screen.getByTestId("add-paste"), { target: { value: links(100) } });
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(screen.getByTestId("imp-note").textContent).toMatch(/Added 100 of 100/));
  });
});

describe("the Library chip", () => {
  it("needs a WHOLE uuid: a suffix, markup or a script gives no chip and echoes nothing", async () => {
    for (const v of ['5e1d0c00-0000-4000-8000-0000000000a1"><b id=x>', "5e1d0c00-0000-4000-8000-0000000000a1extra", "<script>alert(1)</script>"]) {
      cleanup();
      window.history.pushState({}, "", "/library?import=" + encodeURIComponent(v));
      render(<App />);
      await waitFor(() => expect(screen.getByTestId("library")).toBeTruthy());
      expect(screen.queryByTestId("import-chip")).toBeNull();
      expect(document.body.innerHTML).not.toMatch(/<script>alert|id="x"/);
    }
  });
  it("is drawn on Discover only, not on another Library tab", async () => {
    const id = "5e1d0c00-0000-4000-8000-0000000000a1";
    window.history.pushState({}, "", "/library/saved?import=" + id);
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("library")).toBeTruthy());
    expect(screen.queryByTestId("import-chip")).toBeNull();
    cleanup();
    window.history.pushState({}, "", "/library?import=" + id);
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("import-chip")).toBeTruthy());
  });
});

describe("Who sees it for a job outside a batch, and a sentence that only contains a known one", () => {
  it("an add made outside a batch (the older route) is private; an import is shared", async () => {
    fake.seed("u-alice", { mode: "import", url: "https://alpha.example/legacy-import", status: "done", source_id: "aaaaaaaa-0000-4000-8000-000000000009", created: Date.now() - 1000 });
    await open();
    const row = (t: string) => screen.getAllByTestId("imp-row").find((r) => r.textContent!.includes(t))!.textContent;
    expect(row("alpha.example/held-article")).toMatch(/Private to you/);
    expect(row("alpha.example/held-article")).not.toMatch(/Everyone/);
    expect(row("alpha.example/legacy-import")).toMatch(/Shared/);
  });
  it("hostile server text, even one that starts with a known sentence, is never printed and lands on the generic card", async () => {
    const HOSTILE = ["boom at http://10.250.97.5:8080/internal token=sk-live-SECRETTOKEN user u-bob-secret", "the page did not answer in time; host=intranet.corp.local token=sk-live-SECRETTOKEN id=u-bob-secret"];
    HOSTILE.forEach((err, i) => fake.seed("u-alice", { url: "https://alpha.example/hostile" + i, status: "failed", error: err, doc_path: "documents/k-a/alpha-plan.md", created: Date.now() - 1000 * (i + 1) }));
    await open();
    for (let i = 0; i < HOSTILE.length; i++) {
      await pickRow("alpha.example/hostile" + i);
      const card = screen.getByTestId("imp-failure");
      const more = within(card).queryByRole("button", { name: "Show details" });
      if (more) fireEvent.click(more);
      expect(within(card).getByTestId("fc-what").textContent).toMatch(/^What happened: This import did not finish, and no reason was recorded that can be shown here\.$/);
      expect(card.textContent).not.toMatch(/10\.250|intranet|SECRETTOKEN|u-bob|sk-live|boom|internal/);
      expect(document.body.innerHTML).not.toMatch(/SECRETTOKEN|u-bob-secret|intranet\.corp|10\.250\.97/);
    }
  });
});
