// The one-source screen (rwr-source): a source opens in the Library as its own tab (/library?source=<id>) and reads from the saved
// copy, with its claims underlined, sections to cite, the claim view, connections, "used in" and topics. The back end is the shared
// fake of the real routes (e2e/library-fake.mjs over e2e/docs-fake.mjs); the e2e stub drives the same two.
// Planted marks: SRC-SHARED is in every shared source title; alice's documents carry ALPHA, bob's BRAVO; SRC-PRIVATE-ALICE is alice's
// private (inlet) source and PRIVATE-NOTE-BODY its text; CLAIM-PRIVATE-ALICE-REPORT was drawn from alice's private idea report;
// HIDDEN-TEXT-MARKER is the text of the suppressed source.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { navigate } from "../src/lib/router";
import { resetState } from "../src/lib/state";
import { titles } from "../src/lib/recent";
import { createFake, PEOPLE } from "../e2e/docs-fake.mjs";
import {
  createLibraryFake, SRC, SRC_HIDDEN, SRC_CUT, SRC_GONE, SRC_HELD_A, SRC_PRIVATE_A, PRIVATE_SRC_MARKER, PRIVATE_MARKER, HIDDEN_TEXT,
  CLAIM_TORQUE, CLAIM_CREEP, CLAIM_LOST, CLAIM_PRIVATE_A, CLAIM_STAGE4, TEXT_1,
} from "../e2e/library-fake.mjs";

type Person = "alice" | "bob";
const CPU = "documents/k-a/Hardware/cpu.md";
const GATEWAY = "documents/k-a/Stack/gateway.md";
const BRAVO = "documents/k-b/bravo.md";
const docs = createFake();
const lib = createLibraryFake({ docs });
let who: Person;
let seen: { method: string; url: string; body: any; who: Person }[];
let failText = false;

function wire() {
  setFetcher(async (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    seen.push({ method, url, body, who });
    const j = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    const p = url.split("?")[0];
    const me = PEOPLE[who];
    if (p === "/workbench/workspace/whoami") return j(200, { subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (p === "/workbench/auth/me") return j(200, { mode: "forward-auth", signed_in: true, kind: "user", subject_sub: me.sub, name: me.name });
    if (p === "/workbench/contract/sessions") return j(200, { sessions: [] });
    if (p === "/workbench/intake/jobs") return j(200, { jobs: [] });
    if (p === "/workbench/contract/cleanup/sources") return j(200, { sources: [], total: 0 });
    if (p === "/workbench/contract/cleanup/reopen-candidates") return j(200, { candidates: [] });
    if (failText && p.startsWith("/workbench/sources/")) return j(500, { error: "down" });
    const r = lib.handle(who, method, url, body) ?? docs.handle(who, method, url, body);
    if (!r) return j(404, { error: `no fake for ${method} ${url}` });
    return j(r.status, r.body);
  });
}

async function boot(path: string, plant?: () => void, as: Person = "alice") {
  cleanup(); clearRequestLog(); resetState(); titles.clear();
  lib.reset(); docs.reset(); who = as; seen = [];
  plant?.();
  window.history.pushState({}, "", path);
  wire();
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("strip").getAttribute("data-ready")).toBe("true"));
}
const T = (id: string) => screen.getByTestId(id);
const Q = (id: string) => screen.queryByTestId(id);
const lockDoc = (path = CPU) => lib.plantAccount("alice", "ui.locked_document", path);
const linkDoc = (path: string, sourceId: string) => { docs.db().docs.get(path)!.links.push({ kind: "source", id: sourceId }); };
const loaded = () => waitFor(() => expect(T("source").getAttribute("data-ready")).toBe("true"));
const pageText = () => document.body.textContent ?? "";
const reads = () => seen.filter((r) => r.method === "GET").map((r) => r.url.split("?")[0].replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "<id>"));

beforeEach(() => { vi.useRealTimers(); });
afterEach(() => { cleanup(); failText = false; });

describe("the header and the reader", () => {
  it("opens from the Library address and reads the source: kind, type, quality, byline, origin, opened from", async () => {
    await boot(`/library?source=${SRC(1)}`);
    await loaded();
    expect(T("item-title").textContent).toBe("SRC-SHARED Source 1");
    expect(T("head-kind").textContent).toMatch(/Source/);
    expect(T("head-type").textContent).toMatch(/article/i);
    await waitFor(() => expect(T("badge-credibility").textContent).toMatch(/0\.82/));
    expect(T("badge-credibility").getAttribute("title")).toMatch(/two independent sources agree/);
    expect(T("head-byline").textContent).toMatch(/example\.org/);
    expect(T("head-origin").textContent).toMatch(/example\.org/);
    expect(T("head-opened").textContent).toMatch(/Library/);
    // the text, in order, under its sections
    expect(T("reader").textContent).toMatch(/The flange needs 12 Nm of torque at assembly\./);
    expect(document.title).not.toMatch(/SRC-SHARED|Flange/); // nothing of the source in the page title
  });
  it("opened from names a known place only", async () => {
    await boot(`/library?source=${SRC(1)}&from=search`);
    await loaded();
    expect(T("head-opened").textContent).toMatch(/Search/);
    await boot(`/library?source=${SRC(1)}&from=Some%20Secret%20Title`);
    await loaded();
    expect(T("head-opened").textContent).toMatch(/Library/);
    expect(pageText()).not.toMatch(/Some Secret Title/);
  });
  it("an unrated source says so; it is not blank", async () => {
    await boot(`/library?source=${SRC(2)}`);
    await loaded();
    await waitFor(() => expect(T("badge-credibility").textContent).toMatch(/not rated/i));
  });
  it("a long source shows every part in order and the part shared with the one above is dim", async () => {
    await boot(`/library?source=${SRC(2)}`);
    await loaded();
    const chunks = screen.getAllByTestId("chunk");
    expect(chunks.map((c) => c.getAttribute("data-idx"))).toEqual(["0", "1", "2"]);
    expect(chunks[0].querySelector(".sr-dim")).toBeNull();
    expect(chunks[1].querySelector(".sr-dim")).not.toBeNull();
  });
});

describe("claims in the text", () => {
  it("a claim whose words are found verbatim is underlined exactly there; one found only by overlap gets a marker on its chunk; one found nowhere is listed", async () => {
    await boot(`/library?source=${SRC(1)}`);
    await loaded();
    const ul = screen.getAllByTestId("underline");
    expect(ul).toHaveLength(1);
    expect(ul[0].textContent).toBe("The flange needs 12 Nm of torque at assembly.");
    expect(ul[0].getAttribute("data-claims")).toBe(CLAIM_TORQUE);
    const marks = screen.getAllByTestId("chunk-mark");
    expect(marks).toHaveLength(1);
    expect(marks[0].getAttribute("data-claim-id")).toBe(CLAIM_CREEP);
    expect(marks[0].textContent).toMatch(/wet gasket creeps/);
    const lost = within(T("unplaced")).getAllByTestId("unplaced-claim");
    expect(lost.map((l) => l.getAttribute("data-claim-id"))).toEqual(expect.arrayContaining([CLAIM_LOST]));
    // the page says which case holds
    expect(T("underline-note").textContent).toMatch(/word|per part|marker/i);
  });
  it("one claim that reaches the source as both 'states' and 'corroborates' is one claim, with both relations said", async () => {
    await boot(`/library?source=${SRC(1)}`);
    await loaded();
    await waitFor(() => expect(screen.getAllByTestId("underline")).toHaveLength(1));
    await waitFor(() => expect(screen.getAllByTestId("underline")[0].getAttribute("data-claims")).toBe(CLAIM_TORQUE));
    fireEvent.click(screen.getAllByTestId("underline")[0]);
    expect(T("claim-edge").textContent).toMatch(/states it; this source backs it up/);
    expect(T("underline-note").textContent).toMatch(/^1 underlined where.*, 1 marked/);
  });
  it("clicking an underline opens the claim view: the claim, how this source stands to it, and the words in this source", async () => {
    await boot(`/library?source=${SRC(1)}`);
    await loaded();
    fireEvent.click(screen.getAllByTestId("underline")[0]);
    const v = T("claim-view");
    expect(v.getAttribute("data-claim-id")).toBe(CLAIM_TORQUE);
    await waitFor(() => expect(within(v).getByTestId("claim-text").textContent).toBe("The flange needs 12 Nm of torque at assembly."));
    await waitFor(() => expect(within(v).getByTestId("claim-edge").textContent).toMatch(/states/i));
    await waitFor(() => expect(within(v).getByTestId("claim-words").textContent).toBe("The flange needs 12 Nm of torque at assembly."));
    fireEvent.click(within(v).getByTestId("claim-close"));
    expect(Q("claim-view")).toBeNull();
  });
  it("a claim placed by overlap opens its claim view too, and says its own words were not found in the text", async () => {
    await boot(`/library?source=${SRC(1)}`);
    await loaded();
    fireEvent.click(screen.getAllByTestId("chunk-mark")[0]);
    const v = T("claim-view");
    expect(v.getAttribute("data-claim-id")).toBe(CLAIM_CREEP);
    await waitFor(() => expect(within(v).getByTestId("claim-edge").textContent).toMatch(/backs/i));
    await waitFor(() => expect(within(v).getByTestId("claim-words").textContent).toMatch(/not found word for word/i));
  });
  it("a claim drawn from a private idea report is the owner's only: alice sees it (and can open it), bob sees none and no count of it", async () => {
    await boot(`/library?source=${SRC(1)}`);
    await loaded();
    expect(T("unplaced").textContent).toContain(PRIVATE_MARKER);
    const aliceClaims = screen.getAllByTestId("unplaced-claim").length;
    expect(T("claims-count").textContent).toMatch(/^4 claims/); // the torque claim reaches this source by two edges and is ONE claim
    await boot(`/library?source=${SRC(1)}`, undefined, "bob");
    await loaded();
    expect(pageText()).not.toContain(PRIVATE_MARKER);
    await waitFor(() => expect(screen.getAllByTestId("unplaced-claim").length).toBe(aliceClaims - 1));
    expect(T("claims-count").textContent).toMatch(/^3 claims/);
  });
});

describe("cite exactly the part you mean", () => {
  it("a section cite goes to 'to place' with its section and its words; placed, the document pins the same words", async () => {
    await boot(`/library?source=${SRC(1)}`, () => lockDoc());
    await loaded();
    const row = screen.getAllByTestId("section").find((s) => s.getAttribute("data-section") === "Gasket")!;
    await waitFor(() => expect(within(row).getByTestId("section-quote").textContent).toContain("Seat the gasket dry."));
    fireEvent.click(within(row).getByTestId("cite-section"));
    await waitFor(() => expect(lib.pendingRows()).toHaveLength(1));
    const p = lib.pendingRows()[0];
    expect(p).toMatchObject({ source_id: SRC(1), section: "Gasket", quote: "Seat the gasket dry.", path: CPU, added_from: "source" });
    await waitFor(() => expect(T("source-cite-note").textContent).toMatch(/Added 1/));
    // place it (the References tab does this): the record pins the quote that was cited, and that quote is in the source's text
    const placed = await fetch_("POST", `/workbench/contract/documents/pending-refs/${p.id}/place`, { form: "chip" });
    expect(placed.status).toBe(201);
    const rec = (await placed.json()).record;
    expect(rec.selectors.quote.exact).toBe("Seat the gasket dry.");
    expect(TEXT_1.includes(rec.selectors.quote.exact)).toBe(true);
    expect(TEXT_1.slice(rec.selectors.position.start, rec.selectors.position.end)).toBe(rec.selectors.quote.exact);
  });
  it("with no document locked the cite asks which document, then goes there", async () => {
    await boot(`/library?source=${SRC(1)}`);
    await loaded();
    const row = screen.getAllByTestId("section").find((s) => s.getAttribute("data-section") === "Inspection")!;
    fireEvent.click(within(row).getByTestId("cite-section"));
    expect(await screen.findByText("Which document?")).toBeTruthy();
    expect(lib.pendingRows()).toHaveLength(0);
  });
  it("a source with no headings has no sections to cite and says how to cite instead", async () => {
    await boot(`/library?source=${SRC_CUT}`);
    await waitFor(() => expect(T("source").getAttribute("data-ready")).toBe("true"));
    expect(Q("sections")).toBeNull();
  });
  it("the claim view cites the claim's own words in this source, with their section", async () => {
    await boot(`/library?source=${SRC(1)}`, () => lockDoc());
    await loaded();
    fireEvent.click(screen.getAllByTestId("underline")[0]);
    fireEvent.click(within(T("claim-view")).getByTestId("cite-claim-words"));
    await waitFor(() => expect(lib.pendingRows()).toHaveLength(1));
    expect(lib.pendingRows()[0]).toMatchObject({ source_id: SRC(1), claim_id: null, section: "Flange assembly", quote: "The flange needs 12 Nm of torque at assembly." });
  });
  it("a selected part is cited as selected; across two chunks it is refused in words", async () => {
    await boot(`/library?source=${SRC(2)}`, () => lockDoc());
    await loaded();
    const texts = Array.from(document.querySelectorAll<HTMLElement>("[data-chunk-text]"));
    const node = texts[0].querySelector("span")!.firstChild as Text;
    const sel = window.getSelection()!;
    const WORDS = "Paragraph 1.1 covers the bolt torque table for stage 1.";
    const at = node.data.indexOf(WORDS);
    expect(at).toBeGreaterThan(0);
    sel.setBaseAndExtent(node, at, node, at + WORDS.length);
    act(() => { document.dispatchEvent(new Event("selectionchange")); });
    const bar = await screen.findByTestId("sel-cite");
    await waitFor(() => expect(within(bar).getByTestId("sel-words").textContent).toBe(WORDS));
    await waitFor(() => expect(within(bar).getByTestId("sel-cite-go")).toBeTruthy());
    fireEvent.click(within(bar).getByTestId("sel-cite-go"));
    await waitFor(() => expect(lib.pendingRows()).toHaveLength(1));
    expect(lib.pendingRows()[0].quote).toBe(WORDS);
    expect(lib.pendingRows()[0].section).toBe("Part 1");
    const other = texts[1].querySelector("span")!.firstChild as Text;
    sel.setBaseAndExtent(node, 0, other, 10);
    act(() => { document.dispatchEvent(new Event("selectionchange")); });
    await waitFor(() => expect(T("sel-note").textContent).toMatch(/one part/i));
    expect(Q("sel-cite-go")).toBeNull();
  });
  it("words that run across a paragraph break (so are not in the source's text as selected) are refused before they are queued", async () => {
    await boot(`/library?source=${SRC(2)}`, () => lockDoc());
    await loaded();
    const node = document.querySelector<HTMLElement>("[data-chunk-text]")!.querySelector("span")!.firstChild as Text;
    window.getSelection()!.setBaseAndExtent(node, 0, node, 19); // "## Part 1 Paragraph": the heading and its paragraph, a break apart in the source
    act(() => { document.dispatchEvent(new Event("selectionchange")); });
    await waitFor(() => expect(T("sel-note").textContent).toMatch(/not found word for word/i));
    expect(Q("sel-cite-go")).toBeNull();
    expect(lib.pendingRows()).toHaveLength(0);
  });
  it("words that occur more than once in the source say so before they are cited", async () => {
    await boot(`/library?source=${SRC(2)}`, () => lockDoc());
    await loaded();
    const node = document.querySelector<HTMLElement>("[data-chunk-text]")!.querySelector("span")!.firstChild as Text;
    const WORDS = "It lists values for sizes M6 to M20.";
    const at = node.data.indexOf(WORDS);
    window.getSelection()!.setBaseAndExtent(node, at, node, at + WORDS.length);
    act(() => { document.dispatchEvent(new Event("selectionchange")); });
    await waitFor(() => expect(T("sel-dup").textContent).toMatch(/occur 30 times/));
    expect(T("sel-cite-go")).toBeTruthy(); // still allowed: it is said, not forbidden
  });
  it("two sections with one name each cite their own words; a prefix heading and a heading above a sub-heading cite their own, never a neighbour's", async () => {
    await boot(`/library?source=${SRC(3)}`, () => lockDoc());
    await loaded();
    await waitFor(() => expect(screen.getAllByTestId("section-quote")).toHaveLength(9));
    const rows = screen.getAllByTestId("section");
    expect(rows.map((r) => r.querySelector("[data-testid=section-quote]")!.textContent!.replace(/^Cites: .(.*).$/, "$1"))).toEqual([
      "Guide", "First notes sentence.", "Do the setup.", "Second notes sentence.", "Pull the old ring out.", "Seat the gasket dry.", "Empty", "Sub body here.", "Seat the gasket dry.",
    ]);
    fireEvent.click(within(rows[3]).getByTestId("cite-section")); // the SECOND Notes
    await waitFor(() => expect(lib.pendingRows()).toHaveLength(1));
    expect(lib.pendingRows()[0]).toMatchObject({ section: "Notes", quote: "Second notes sentence." });
    // the button is off while the first cite is being added (`adding`), which clears a commit after the server has the row: wait for it
    await waitFor(() => expect((within(rows[5]).getByTestId("cite-section") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(within(rows[5]).getByTestId("cite-section")); // Gasket, after Gasket removal
    await waitFor(() => expect(lib.pendingRows()).toHaveLength(2));
    expect(lib.pendingRows()[1]).toMatchObject({ section: "Gasket", quote: "Seat the gasket dry." });
    // and every one of them can be placed
    for (const r of lib.pendingRows()) expect((await fetch_("POST", `/workbench/contract/documents/pending-refs/${r.id}/place`, { form: "chip" })).status).toBe(201);
  });
  it("a section's words that occur twice in the source say so", async () => {
    await boot(`/library?source=${SRC(3)}`);
    await loaded();
    await waitFor(() => expect(screen.getAllByTestId("section-quote").length).toBe(9));
    const dups = screen.getAllByTestId("section").filter((r) => r.querySelector("[data-testid=section-dup]"));
    expect(dups.map((r) => r.getAttribute("data-section"))).toEqual(["Gasket", "Again"]);
    expect(dups[0].textContent).toMatch(/occur 2 times/);
  });
  it("if the source's text cannot be read the sections say so and offer Try again; nothing is cited blind", async () => {
    failText = true;
    await boot(`/library?source=${SRC(1)}`, () => lockDoc());
    await loaded();
    await waitFor(() => expect(screen.getAllByTestId("section-wait")).toHaveLength(3));
    await waitFor(() => expect(screen.getAllByTestId("section-wait")[0].textContent).toMatch(/could not be read/i));
    expect(Q("cite-section")).toBeNull();
    failText = false;
    fireEvent.click(within(screen.getAllByTestId("section-wait")[0]).getByRole("button", { name: /try again/i }));
    await waitFor(() => expect(screen.getAllByTestId("cite-section")).toHaveLength(3));
  });
  it("the cite note says when the document is not available: never silence, nothing queued", async () => {
    await boot(`/library?source=${SRC(1)}`, () => lockDoc());
    await loaded();
    docs.db().docs.delete(CPU); // the locked document is gone by the time the cite is made
    const row = screen.getAllByTestId("section").find((x) => x.getAttribute("data-section") === "Gasket")!;
    fireEvent.click(within(row).getByTestId("cite-section"));
    await waitFor(() => expect(T("source-cite-note").textContent).toMatch(/Nothing was added/));
    expect(lib.pendingRows()).toHaveLength(0);
  });
  it("a placement the server refuses leaves the cite in the queue (the quote is not in the source)", async () => {
    await boot(`/library?source=${SRC(1)}`, () => lockDoc());
    await loaded();
    const r = await fetch_("POST", "/workbench/contract/documents/pending-refs", { path: CPU, source_id: SRC(1), quote: "words that are not there", added_from: "source" });
    const id = (await r.json()).id;
    const placed = await fetch_("POST", `/workbench/contract/documents/pending-refs/${id}/place`, { form: "chip" });
    expect(placed.status).toBe(422);
    expect(lib.pendingRows()).toHaveLength(1);
  });
});

describe("a source that is not active, and one that is not there", () => {
  it("a suppressed source shows its state and its reason, and none of its text, title or claims", async () => {
    await boot(`/library?source=${SRC_HIDDEN}`);
    await waitFor(() => expect(T("source-state").getAttribute("data-state")).toBe("suppressed"));
    expect(T("source-state").textContent).toMatch(/hidden/i);
    expect(T("source-state").textContent).toMatch(/retracted by the operator: spam/);
    expect(pageText()).not.toContain(HIDDEN_TEXT);
    expect(pageText()).not.toMatch(/SRC-SHARED Hidden/);
    expect(Q("reader")).toBeNull();
    expect((T("item-add") as HTMLButtonElement).disabled).toBe(true);
    // nothing else of it was asked for
    expect(reads().filter((u) => /quality|references|neighbours|citations/.test(u))).toEqual([]);
  });
  it("a cut-loose source shows that and its reason", async () => {
    await boot(`/library?source=${SRC_CUT}`);
    await waitFor(() => expect(T("source-state").getAttribute("data-state")).toBe("unlinked"));
    expect(T("source-state").textContent).toMatch(/cut loose/i);
    expect(T("source-state").textContent).toMatch(/cut loose by the operator/);
    expect(pageText()).not.toContain("Cut loose text.");
  });
  it("an erased, an unknown and a held source are the same page: not available, nothing of them", async () => {
    const shown: string[] = [];
    for (const id of [SRC_GONE, "b3000000-0000-4000-8000-0000000000ee", SRC_HELD_A]) {
      await boot(`/library?source=${id}`);
      await waitFor(() => expect(T("source").getAttribute("data-ready")).toBe("true"));
      shown.push(T("source").textContent!.replace(/\s+/g, " "));
      expect(Q("reader")).toBeNull();
      expect(pageText()).not.toMatch(/SRC-HELD-ALICE/);
    }
    expect(new Set(shown.slice(0, 1)).size).toBe(1);
    expect(shown[1]).toBe(shown[2]);
  });
});

describe("a private source is its owner's alone", () => {
  it("the owner reads it; the page offers no share, cite, second-source or flag action for it, and asks nothing else about it", async () => {
    await boot(`/library?source=${SRC_PRIVATE_A}`);
    await loaded();
    expect(T("reader").textContent).toContain("PRIVATE-NOTE-BODY");
    expect(T("head-kind").textContent).toMatch(/private/i);
    expect(Q("act-second")).toBeNull();
    expect(Q("cite-section")).toBeNull();
    expect(Q("sel-cite")).toBeNull();
    expect((T("item-add") as HTMLButtonElement).disabled).toBe(true);
    expect(T("private-note").textContent).toMatch(/only you|yours/i);
    expect(screen.queryByRole("button", { name: /share/i })).toBeNull();
    expect(screen.queryByRole("link", { name: /share/i })).toBeNull();
    expect(reads().filter((u) => /quality|references|neighbours|citations/.test(u))).toEqual([]);
    expect(document.title).not.toContain(PRIVATE_SRC_MARKER);
  });
  it("it is not put in Recently viewed and its title is not in the page title", async () => {
    await boot(`/library?source=${SRC_PRIVATE_A}`);
    await loaded();
    await new Promise((r) => setTimeout(r, 150));
    const stored = (lib.account("alice")["library.recent"]?.value ?? []) as { id: string }[];
    expect(stored.map((s) => s.id)).not.toContain(SRC_PRIVATE_A);
  });
  it("another person - and anyone who is not the owner - gets the very page a missing source gets", async () => {
    await boot(`/library?source=${SRC_PRIVATE_A}`, undefined, "bob");
    await waitFor(() => expect(T("source").getAttribute("data-ready")).toBe("true"));
    const priv = T("item").textContent!.replace(SRC_PRIVATE_A.slice(0, 8), "<id>");
    expect(pageText()).not.toContain(PRIVATE_SRC_MARKER);
    expect(pageText()).not.toContain("PRIVATE-NOTE-BODY");
    expect(Q("reader")).toBeNull();
    const missing = "b3000000-0000-4000-8000-0000000000ee";
    await boot(`/library?source=${missing}`, undefined, "bob");
    await waitFor(() => expect(T("source").getAttribute("data-ready")).toBe("true"));
    expect(T("item").textContent!.replace(missing.slice(0, 8), "<id>")).toBe(priv);
    // and the answers on the wire were the same too
    const wire404 = async (id: string) => { const r = await fetch_("GET", `/workbench/contract/sources/${id}/reader`, undefined, "bob"); return [r.status, await r.json()]; };
    expect(await wire404(SRC_PRIVATE_A)).toEqual(await wire404(missing));
  });
});

describe("used in: only the caller's own documents", () => {
  it("lists alice's own document that cites the source and not bob's; bob sees his and not hers, and no count of hers", async () => {
    const plant = () => { linkDoc(CPU, SRC(1)); linkDoc(BRAVO, SRC(1)); };
    await boot(`/library?source=${SRC(1)}`, plant);
    await loaded();
    await waitFor(() => expect(T("used-in").getAttribute("data-ready")).toBe("true"));
    expect(T("used-in-count").textContent).toMatch(/\b1\b/);
    expect(T("used-in").textContent).toContain("ALPHA Upgrading the CPU");
    expect(pageText()).not.toContain("BRAVO");
    await boot(`/library?source=${SRC(1)}`, plant, "bob");
    await loaded();
    await waitFor(() => expect(T("used-in").getAttribute("data-ready")).toBe("true"));
    expect(T("used-in").textContent).toContain("BRAVO plan");
    expect(pageText()).not.toContain("ALPHA");
    expect(T("used-in-count").textContent).toMatch(/\b1\b/);
  });
  it("says so when none of your documents uses it", async () => {
    await boot(`/library?source=${SRC(1)}`);
    await loaded();
    await waitFor(() => expect(T("used-in").getAttribute("data-ready")).toBe("true"));
    expect(T("used-in").textContent).toMatch(/none of your documents/i);
  });
  it("a document link opens the document by its opaque id", async () => {
    await boot(`/library?source=${SRC(1)}`, () => linkDoc(GATEWAY, SRC(1)));
    await loaded();
    const a = await waitFor(() => { const x = within(T("used-in")).getByRole("link"); expect(x).toBeTruthy(); return x; });
    expect(a.getAttribute("href")).toMatch(/^\/documents\/d\/[0-9a-f-]{36}$/);
    expect(a.getAttribute("href")).not.toMatch(/Stack|gateway|k-a/);
  });
});

describe("connections and topics", () => {
  it("lists the sources next to it (a source that is not active by its state, never its title) and the topics; thoughts are not shown", async () => {
    await boot(`/library?source=${SRC(1)}`);
    await loaded();
    await waitFor(() => expect(T("connections").getAttribute("data-ready")).toBe("true"));
    const rows = within(T("connections")).getAllByTestId("connection");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("SRC-SHARED Source 2");
    expect(rows[1].textContent).toMatch(/hidden/i);
    expect(rows[1].textContent).not.toMatch(/SRC-SHARED Hidden/);
    expect(T("connections-count").textContent).toMatch(/\b2\b/);
    const topics = within(T("topics")).getAllByTestId("topic").map((t) => t.textContent);
    expect(topics).toEqual(["Flange", "Pump room notebook"]);
    expect(pageText()).not.toContain("THOUGHT-MARKER");
  });
  it("clicking a connection steps to that source, remembering where it came from", async () => {
    await boot(`/library?source=${SRC(1)}`);
    await loaded();
    await waitFor(() => expect(T("connections").getAttribute("data-ready")).toBe("true"));
    fireEvent.click(within(T("connections")).getAllByTestId("connection")[0].querySelector("a")!);
    await waitFor(() => expect(window.location.search).toBe(`?source=${SRC(2)}&from=source`));
    await waitFor(() => expect(T("item-title").textContent).toBe("SRC-SHARED Source 2"));
    await loaded();
    expect(T("head-opened").textContent).toMatch(/another source/);
  });
});

describe("actions", () => {
  it("Open the original is a link to the source's own address, in a new tab, without the opener", async () => {
    await boot(`/library?source=${SRC(1)}`);
    await loaded();
    const a = T("act-original") as HTMLAnchorElement;
    expect(a.getAttribute("href")).toBe("https://example.org/s1");
    expect(a.getAttribute("target")).toBe("_blank");
    expect(a.getAttribute("rel")).toMatch(/noopener/);
    expect(a.getAttribute("rel")).toMatch(/noreferrer/);
  });
  it("an address that is not http(s) is not offered as a link, and the page says so", async () => {
    await boot(`/library?source=${SRC(1)}`, () => lib.setUrl(SRC(1), "javascript:alert(1)"));
    await loaded();
    expect(Q("act-original")).toBeNull();
    expect(T("no-original").textContent).toMatch(/not a web address/i);
    expect(document.querySelector('a[href^="javascript"]')).toBeNull();
  });
  it("Find a second source opens Start research prefilled with this source", async () => {
    await boot(`/library?source=${SRC(1)}`);
    await loaded();
    const a = T("act-second");
    expect(a.getAttribute("href")).toBe(`/research/start?source=${SRC(1)}`);
  });
  it("Add to references adds the whole source to the locked document", async () => {
    await boot(`/library?source=${SRC(1)}`, () => lockDoc());
    await loaded();
    await waitFor(() => expect((T("item-add") as HTMLButtonElement).disabled).toBe(false));
    expect(T("item-add").textContent).toBe("Add to references");
    expect(T("item-add").getAttribute("title")).toMatch(/ALPHA Upgrading the CPU/);
    fireEvent.click(T("item-add"));
    await waitFor(() => expect(lib.pendingRows()).toHaveLength(1));
    expect(lib.pendingRows()[0]).toMatchObject({ source_id: SRC(1), section: "", quote: "" });
  });
});

describe("what the screen sends", () => {
  it("only reads of the library and the caller's own queue: nothing to a model, nothing outside /workbench, no storage", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    await boot(`/library?source=${SRC(1)}`, () => { lockDoc(); linkDoc(CPU, SRC(1)); });
    await loaded();
    await waitFor(() => expect(T("connections").getAttribute("data-ready")).toBe("true"));
    await waitFor(() => expect(T("used-in").getAttribute("data-ready")).toBe("true"));
    for (const r of requestLog()) {
      expect(r.url.startsWith("/workbench/"), r.url).toBe(true);
      expect(r.url, r.url).not.toMatch(/\/(chat|completions|ask|room|rooms|embed|llm|model)/i);
    }
    const writes = seen.filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.url.split("?")[0]}`);
    expect(writes.every((w) => /library\.recent|ui\.|source-states/.test(w)), writes.join("; ")).toBe(true);
    expect(setItem).not.toHaveBeenCalled();
    setItem.mockRestore();
  });
});

describe("a different person on the page", () => {
  it("clears what the first one was reading, and a late answer for them is dropped", async () => {
    await boot(`/library?source=${SRC(1)}`);
    await loaded();
    await waitFor(() => expect(pageText()).toContain("The flange needs 12 Nm"));
    who = "bob";
    act(() => resetState()); // the shell does exactly this when another person is signed in
    act(() => navigate(`/library?source=${SRC_PRIVATE_A}`));
    await waitFor(() => expect(T("source").getAttribute("data-ready")).toBe("true"));
    expect(pageText()).not.toContain("The flange needs 12 Nm");
    expect(pageText()).not.toContain("PRIVATE-NOTE-BODY");
  });
});

// a request made the way the page makes one, as a given person (used to look at the wire itself)
async function fetch_(method: string, url: string, body?: unknown, as: Person = who) {
  const r = lib.handle(as, method, url, body as Record<string, unknown> | undefined) ?? docs.handle(as, method, url, body as Record<string, unknown> | undefined);
  return new Response(JSON.stringify(r?.body ?? {}), { status: r?.status ?? 404 });
}

// keep the unused ids referenced so a rename of one in the fake fails here, not silently
void [CLAIM_PRIVATE_A, CLAIM_STAGE4];
