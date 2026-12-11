// Saved (rwr-saved): the Saved tab and the Save buttons. The back end is the shared fake of the real routes (e2e/saved-fake.mjs); the e2e
// stub drives the same one. One describe per acceptance line of the anchor.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { Saved } from "../src/screens/saved/Saved";
import { SaveButtons } from "../src/components/saved/SaveButtons";
import { ToastProvider } from "../src/shell/Toast";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { PEOPLE } from "../e2e/docs-fake.mjs";
import { createSavedFake, SRC, SRC_HIDDEN, SRC_PRIVATE_A, CLAIM, CLAIM_PRIVATE_A, REF, PRIVATE_MARKER } from "../e2e/saved-fake.mjs";

type Person = "alice" | "bob";
let who: Person = "alice";
const fake = createSavedFake();
let seen: { method: string; url: string; body: any; who: Person }[] = [];
let down = false;

function wire() {
  seen = [];
  setFetcher(async (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    seen.push({ method, url, body, who });
    const me = PEOPLE[who];
    const j = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    if (url.split("?")[0] === "/workbench/workspace/whoami") return j(200, { subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (down && method === "GET" && url.includes("/saved")) return j(500, { error: "database says: relation saved_items does not exist" });
    const r = fake.handle(me, method, url, body);
    return r ? j(r.status, r.body) : j(404, { error: "no fake" });
  });
}
const alice = PEOPLE.alice, bob = PEOPLE.bob;
const post = (p: typeof alice, item_kind: string, item_id: string, kind = "reading") => fake.handle(p, "POST", "/workbench/contract/saved", { item_kind, item_id, kind })!;
const ui = (subject: string | null) => <ToastProvider><Saved subject={subject} /></ToastProvider>;
const rows = () => Array.from(document.querySelectorAll<HTMLElement>('[data-testid="saved-row"]'));
const ready = () => waitFor(() => expect(screen.getByTestId("saved").getAttribute("data-ready")).toBe("true"));
const rowFor = (id: string) => rows().find((r) => r.getAttribute("data-saved-id") === id)!;

beforeEach(() => { who = "alice"; fake.reset(); clearRequestLog(); resetState(); down = false; wire(); try { localStorage.clear(); sessionStorage.clear(); } catch { /* no storage */ } });
afterEach(() => { cleanup(); });

describe("the Saved tab: the reading list with its unread count, favourites grouped by topic", () => {
  it("lists what the person saved, unread first, with the count; favourites sit under their topics, topic-less last", async () => {
    post(alice, "source", SRC(1)); post(alice, "claim", CLAIM(1)); post(alice, "source", SRC(2), "favourite"); post(alice, "source", SRC(3), "favourite");
    const r = post(alice, "reference", REF(1)).body;
    fake.handle(alice, "PATCH", `/workbench/contract/saved/${r.id}`, { read: true });
    render(ui(alice.sub)); await ready();
    await waitFor(() => expect(screen.getByTestId("saved-unread").textContent).toBe("2 unread of 3"));
    const reading = within(screen.getByTestId("saved-reading-list")).getAllByTestId("saved-row");
    expect(reading.map((x) => x.getAttribute("data-read"))).toEqual(["false", "false", "true"]); // unread first
    await waitFor(() => expect(screen.getByTestId("saved-reading").textContent).toMatch(/SAVED-SRC Alpha source/));
    await waitFor(() => expect(screen.getByTestId("saved-reading").textContent).toMatch(/SAVED-CLAIM Alpha claim text/));
    const groups = screen.getAllByTestId("saved-group").map((g) => g.getAttribute("data-topic"));
    expect(groups).toEqual(["Topic A", "Topic B", ""]); // alphabetical, the group with no topic last
    await waitFor(() => expect(within(screen.getAllByTestId("saved-group")[0]).getByRole("heading", { level: 3 }).textContent).toBe("Topic A"));
    await waitFor(() => expect(within(screen.getAllByTestId("saved-group")[2]).getByRole("heading", { level: 3 }).textContent).toBe("No topic"));
    await waitFor(() => expect(screen.getByTestId("saved-favs-count").textContent).toBe("2 favourites"));
  });
  it("says plainly when there is nothing, and when the list cannot be read (a fixed sentence, never the server's text)", async () => {
    render(ui(alice.sub)); await ready();
    await waitFor(() => expect(screen.getByTestId("saved-reading-empty")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("saved-favs-empty")).toBeTruthy());
    cleanup(); down = true;
    render(ui(alice.sub));
    await screen.findByTestId("saved-error");
    expect(document.body.textContent).not.toMatch(/relation|database says/);
    down = false;
    fireEvent.click(screen.getByTestId("saved-retry"));
    await ready();
  });
});

describe("saved items never drop off", () => {
  it("40 other saves and any amount of opening later, every saved item is still listed (the total says how many there are)", async () => {
    const mine: string[] = [];
    for (let i = 1; i <= 14; i++) mine.push(post(alice, "source", SRC(i)).body.id);
    for (let i = 0; i < 30; i++) { post(bob, "source", SRC(1 + (i % 12))); fake.handle(alice, "GET", "/workbench/contract/saved/of-item?item_kind=source&item_id=" + SRC(1), undefined); }
    render(ui(alice.sub)); await ready();
    await waitFor(() => expect(rows().map((r) => r.getAttribute("data-saved-id")).sort()).toEqual([...mine].sort()));
    await waitFor(() => expect(screen.getByTestId("saved-unread").textContent).toBe("14 unread of 14"));
  });
  it("a source that was later hidden, and one that was erased, stay listed and show their state and reason, never their title", async () => {
    const h = post(alice, "source", SRC_HIDDEN).body.id, e = post(alice, "source", SRC(1)).body.id, ok = post(alice, "source", SRC(2)).body.id;
    fake.erase(SRC(1));
    render(ui(alice.sub)); await ready();
    await waitFor(() => expect(rows()).toHaveLength(3));
    const hr = rowFor(h), er = rowFor(e);
    expect(hr.getAttribute("data-state")).toBe("suppressed");
    await waitFor(() => expect(within(hr).getByTestId("saved-state").textContent).toMatch(/hidden/));
    await waitFor(() => expect(within(hr).getByTestId("saved-state").textContent).toMatch(/Reason: wrong source/));
    expect(hr.textContent).not.toMatch(/SAVED-SRC Hidden/);
    expect(er.getAttribute("data-state")).toBe("erased");
    await waitFor(() => expect(within(er).getByTestId("saved-state").textContent).toMatch(/erased.*Reason: debunked/));
    expect(er.textContent).not.toMatch(/SAVED-SRC Alpha/);
    expect(rowFor(ok).textContent).toMatch(/SAVED-SRC Beta/);
    // later still: an active one is hidden under the open page; the next read shows it, it does not vanish
    fake.hide(SRC(2), "retracted later");
    cleanup(); render(ui(alice.sub)); await ready();
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(rowFor(ok).getAttribute("data-state")).toBe("suppressed");
    expect(rowFor(ok).textContent).not.toMatch(/SAVED-SRC Beta/);
    expect(rowFor(ok).textContent).toMatch(/retracted later/);
  });
  it("a retracted claim shows its state, not its words", async () => {
    const c = post(alice, "claim", CLAIM(1)).body.id;
    fake.retractClaim(CLAIM(1));
    render(ui(alice.sub)); await ready();
    expect(rowFor(c).getAttribute("data-state")).toBe("retracted");
    expect(rowFor(c).textContent).not.toMatch(/SAVED-CLAIM Alpha/);
  });
});

describe("two identities: another person's saved items are invisible", () => {
  it("bob sees none of alice's list, counts or favourites, and no title of hers is on bob's page", async () => {
    post(alice, "source", SRC(1)); post(alice, "source", SRC(2), "favourite"); post(alice, "claim", CLAIM_PRIVATE_A, "favourite"); post(alice, "source", SRC_PRIVATE_A);
    who = "bob";
    render(ui(bob.sub)); await ready();
    expect(rows()).toEqual([]);
    await waitFor(() => expect(screen.getByTestId("saved-unread").textContent).toBe("0 unread of 0"));
    await waitFor(() => expect(screen.getByTestId("saved-favs-count").textContent).toBe("0 favourites"));
    expect(document.body.textContent).not.toMatch(/SAVED-|SAVED-PRIVATE|Private mail/);
    expect(seen.every((r) => r.who === "bob")).toBe(true);
  });
  it("the person changes on the page (no reload): the old person's list, confirmation and notes are gone with the old tree, and the new person's is read afresh", async () => {
    const a = post(alice, "source", SRC(1)).body.id; post(alice, "source", SRC(2));
    const view = render(ui(alice.sub)); await ready();
    fireEvent.click(within(rowFor(a)).getByTestId("saved-remove"));
    await waitFor(() => expect(screen.getByTestId("saved-confirm").getAttribute("data-target")).toBe(a));
    who = "bob"; post(bob, "source", SRC(3));
    view.rerender(ui(bob.sub));
    await waitFor(() => expect(screen.getByTestId("saved-unread").textContent).toBe("1 unread of 1"));
    expect(screen.queryByTestId("saved-confirm")).toBeNull();
    expect(document.body.textContent).not.toMatch(/SAVED-SRC Alpha|SAVED-SRC Beta/);
    await waitFor(() => expect(document.body.textContent).toMatch(/SAVED-SRC Gamma/));
  });
  it("a claim from alice's PRIVATE report: alice sees it marked private to her; bob cannot save it, and is told the same as for a missing item", async () => {
    post(alice, "claim", CLAIM_PRIVATE_A, "favourite");
    render(ui(alice.sub)); await ready();
    await waitFor(() => expect(screen.getByTestId("saved-private").textContent).toBe("private to you"));
    await waitFor(() => expect(document.body.textContent).toContain(PRIVATE_MARKER));
    cleanup(); who = "bob";
    render(<ToastProvider><SaveButtons item={{ kind: "claim", id: CLAIM_PRIVATE_A }} subject={bob.sub} /></ToastProvider>);
    await waitFor(() => expect((screen.getByTestId("save-fav") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("save-fav"));
    await screen.findByTestId("save-problem");
    const same = screen.getByTestId("save-problem").textContent;
    cleanup();
    render(<ToastProvider><SaveButtons item={{ kind: "claim", id: "c3000000-0000-4000-8000-0000000000aa" }} subject={bob.sub} /></ToastProvider>);
    await waitFor(() => expect((screen.getByTestId("save-fav") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("save-fav"));
    await screen.findByTestId("save-problem");
    await waitFor(() => expect(screen.getByTestId("save-problem").textContent).toBe(same));
    expect(document.body.textContent).not.toContain(PRIVATE_MARKER);
    expect(fake.rows().filter((r) => r.owner_sub === bob.sub)).toEqual([]);
  });
});

describe("mark read and take off Saved", () => {
  it("mark read moves the unread count; mark unread moves it back", async () => {
    const a = post(alice, "source", SRC(1)).body.id; post(alice, "source", SRC(2));
    render(ui(alice.sub)); await ready();
    fireEvent.click(within(rowFor(a)).getByTestId("saved-mark"));
    await waitFor(() => expect(screen.getByTestId("saved-unread").textContent).toBe("1 unread of 2"));
    expect(seen.filter((r) => r.method === "PATCH").map((r) => r.body)).toEqual([{ read: true }]);
    fireEvent.click(within(rowFor(a)).getByTestId("saved-mark"));
    await waitFor(() => expect(screen.getByTestId("saved-unread").textContent).toBe("2 unread of 2"));
  });
  it("the confirmation is keyed to ITS row: asking about another row moves it, Cancel sends nothing, Yes takes off exactly that one", async () => {
    const a = post(alice, "source", SRC(1)).body.id, b = post(alice, "source", SRC(2)).body.id;
    render(ui(alice.sub)); await ready();
    fireEvent.click(within(rowFor(a)).getByTestId("saved-remove"));
    await waitFor(() => expect(within(rowFor(a)).getByTestId("saved-confirm").getAttribute("data-target")).toBe(a));
    expect(within(rowFor(b)).queryByTestId("saved-confirm")).toBeNull();
    await waitFor(() => expect((within(rowFor(b)).getByTestId("saved-remove") as HTMLButtonElement).disabled).toBe(true)); // one question at a time
    fireEvent.click(within(rowFor(a)).getByTestId("saved-confirm-no"));
    expect(screen.queryByTestId("saved-confirm")).toBeNull();
    expect(seen.filter((r) => r.method === "DELETE")).toEqual([]);
    fireEvent.click(within(rowFor(b)).getByTestId("saved-remove"));
    await waitFor(() => expect(within(rowFor(b)).getByTestId("saved-confirm").getAttribute("data-target")).toBe(b));
    fireEvent.click(within(rowFor(b)).getByTestId("saved-confirm-yes"));
    await waitFor(() => expect(rows()).toHaveLength(1));
    await waitFor(() => expect(rows()[0].getAttribute("data-saved-id")).toBe(a));
    expect(seen.filter((r) => r.method === "DELETE").map((r) => r.url)).toEqual([`/workbench/contract/saved/${b}`]);
  });
  it("a title is on the page only: not in the page title, the address or the browser's storage", async () => {
    const before = document.title;
    post(alice, "source", SRC(1)); post(alice, "claim", CLAIM(1), "favourite");
    render(ui(alice.sub)); await ready();
    await waitFor(() => expect(document.title).toBe(before));
    expect(window.location.href).not.toMatch(/SAVED/);
    expect(JSON.stringify({ ...localStorage })).not.toMatch(/SAVED/);
    expect(JSON.stringify({ ...sessionStorage })).not.toMatch(/SAVED/);
  });
  it("cloud and local: every request is a saved route (or whoami); nothing is sent to any model", async () => {
    post(alice, "source", SRC(1));
    render(ui(alice.sub)); await ready();
    fireEvent.click(screen.getByTestId("saved-mark"));
    await waitFor(() => expect(screen.getByTestId("saved-unread").textContent).toBe("0 unread of 1"));
    for (const r of seen) expect(r.url, r.method + " " + r.url).toMatch(/^\/workbench\/(contract\/saved(\/|\?|$)|workspace\/whoami)/);
  });
});

describe("the Save buttons", () => {
  const btns = (item: { kind: "source" | "claim" | "reference"; id: string }, subject: string | null = alice.sub) =>
    <ToastProvider><SaveButtons item={item} subject={subject} /></ToastProvider>;
  const on = (t: string) => screen.getByTestId(t).getAttribute("aria-pressed");
  it("offer nothing until the shell knows who is signed in", () => {
    render(btns({ kind: "source", id: SRC(1) }, null));
    expect(screen.queryByTestId("save-buttons")).toBeNull();
  });
  it("show the server's answer for THIS item, save for reading and favourite independently, and take each off again", async () => {
    post(alice, "source", SRC(1), "favourite");
    render(btns({ kind: "source", id: SRC(1) }));
    await waitFor(() => expect(screen.getByTestId("save-buttons").getAttribute("data-ready")).toBe("true"));
    expect([on("save-fav"), on("save-reading")]).toEqual(["true", "false"]);
    fireEvent.click(screen.getByTestId("save-reading"));
    await waitFor(() => expect(on("save-reading")).toBe("true"));
    await waitFor(() => expect(screen.getByTestId("save-said").textContent).toBe("Saved for reading."));
    expect(fake.rows().filter((r) => r.owner_sub === alice.sub).map((r) => r.kind).sort()).toEqual(["favourite", "reading"]);
    fireEvent.click(screen.getByTestId("save-fav"));
    await waitFor(() => expect(on("save-fav")).toBe("false"));
    expect(fake.rows().map((r) => r.kind)).toEqual(["reading"]);
    await waitFor(() => expect(screen.getByTestId("save-see").getAttribute("href")).toBe("/library/saved"));
  });
  it("work for a claim and a reference too, and sends only the reference (kind and id), never a title", async () => {
    render(btns({ kind: "reference", id: REF(1) }));
    await waitFor(() => expect((screen.getByTestId("save-reading") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("save-reading"));
    await waitFor(() => expect(on("save-reading")).toBe("true"));
    expect(seen.filter((r) => r.method === "POST").map((r) => r.body)).toEqual([{ item_kind: "reference", item_id: REF(1), kind: "reading" }]);
  });
  it("a different item, or a different person, starts clean: the old answer and message are dropped", async () => {
    post(alice, "source", SRC(1));
    const v = render(btns({ kind: "source", id: SRC(1) }));
    await waitFor(() => expect(on("save-reading")).toBe("true"));
    v.rerender(btns({ kind: "source", id: SRC(2) }));
    await waitFor(() => expect(on("save-reading")).toBe("false"));
    who = "bob"; v.rerender(btns({ kind: "source", id: SRC(1) }, bob.sub));
    await waitFor(() => expect(screen.getByTestId("save-buttons").getAttribute("data-ready")).toBe("true"));
    expect(on("save-reading")).toBe("false"); // bob has not saved it, whatever alice did
  });
  it("is sent only when the person who mounted the buttons is still the one signed in", async () => {
    render(btns({ kind: "source", id: SRC(1) }));
    await waitFor(() => expect((screen.getByTestId("save-reading") as HTMLButtonElement).disabled).toBe(false));
    who = "bob"; // the shell has not noticed yet, but whoami already answers bob
    fireEvent.click(screen.getByTestId("save-reading"));
    await screen.findByTestId("save-problem");
    expect(seen.filter((r) => r.method === "POST")).toEqual([]);
  });
  it("a failed read says so (a fixed sentence) and offers a retry instead of a guess", async () => {
    down = true;
    render(btns({ kind: "source", id: SRC(1) }));
    await screen.findByTestId("save-read-failed");
    expect(document.body.textContent).not.toMatch(/relation|database says/);
    expect(screen.queryByTestId("save-reading")).toBeNull();
    down = false;
    fireEvent.click(screen.getByTestId("save-retry"));
    await waitFor(() => expect(screen.getByTestId("save-reading")).toBeTruthy());
  });
});

describe("house rules for the new files", () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? files(join(dir, n)) : [join(dir, n)]));
  const mine = [...files("src/screens/saved"), ...files("src/components/saved")].filter((f) => /\.(tsx?|css)$/.test(f));
  it("no drop-down list or datalist, and nothing written to the browser's storage or the page title", () => {
    expect(mine.length).toBeGreaterThan(4);
    for (const f of mine.filter((x) => /\.tsx?$/.test(x))) {
      const t = readFileSync(f, "utf8");
      expect(t, f).not.toMatch(/<select|<datalist/);
      expect(t, f).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.title/);
    }
  });
  it("nothing of the new tab may import a model, chat or cloud route", () => {
    for (const f of mine.filter((x) => /\.tsx?$/.test(x))) expect(readFileSync(f, "utf8"), f).not.toMatch(/chat|completion|\/v1\/|llm/i);
  });
});
