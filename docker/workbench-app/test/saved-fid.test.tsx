// rwr-lib-saved-fid: the Saved tab as the canvas draws it (Library.dc.html, state "Saved"): "Take off Saved" removes at once with an undo
// toast (no confirm), a "Who can see it: Everyone / Only me" chip filter that replaces the Only me tab, and the failure's own words.
// The back end is the shared fake of the real routes (e2e/saved-fake.mjs).
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, configure } from "@testing-library/react";
import { Saved } from "../src/screens/saved/Saved";
import { SaveButtons } from "../src/components/saved/SaveButtons";
import { ToastProvider } from "../src/shell/Toast";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { PEOPLE } from "../e2e/docs-fake.mjs";
import { createSavedFake, SRC, SRC_PRIVATE_A, CLAIM, CLAIM_PRIVATE_A, PRIVATE_MARKER } from "../e2e/saved-fake.mjs";

configure({ asyncUtilTimeout: 5000 });
type Person = "alice" | "bob";
let who: Person = "alice";
const fake = createSavedFake();
let seen: { method: string; url: string; body: any; who: Person }[] = [];
let down: number | null = null;

function wire() {
  seen = [];
  setFetcher(async (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    seen.push({ method, url, body, who });
    const me = PEOPLE[who];
    const j = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    if (url.split("?")[0] === "/workbench/workspace/whoami") return j(200, { subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (down !== null && method === "GET" && url.includes("/saved")) return j(down, { error: "database says: relation saved_items does not exist" });
    if (url.startsWith("/workbench/contract/private/")) return j(200, { items: [], next: null });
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

beforeEach(() => { who = "alice"; fake.reset(); clearRequestLog(); resetState(); down = null; wire(); try { localStorage.clear(); sessionStorage.clear(); } catch { /* no storage */ } });
afterEach(() => { cleanup(); });

describe("Take off Saved: removes at once, an undo toast, no confirm", () => {
  it("one press removes the row (no confirmation is asked) and a toast offers Undo", async () => {
    const a = post(alice, "source", SRC(1)).body.id; post(alice, "source", SRC(2));
    render(ui(alice.sub)); await ready();
    fireEvent.click(within(rowFor(a)).getByTestId("saved-remove"));
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(screen.queryByTestId("saved-confirm")).toBeNull();
    expect(document.querySelector('[role="group"][aria-label="Confirm taking off Saved"]')).toBeNull();
    expect(seen.filter((r) => r.method === "DELETE").map((r) => r.url)).toEqual([`/workbench/contract/saved/${a}`]);
    expect(screen.getByTestId("toast").textContent).toMatch(/Taken off Saved/);
    expect(screen.getByTestId("toast-undo")).toBeTruthy();
  });
  it("Undo puts the item back on the list (the same item, still unread or read as it was)", async () => {
    const a = post(alice, "source", SRC(1)).body.id; post(alice, "source", SRC(2));
    fake.handle(alice, "PATCH", `/workbench/contract/saved/${a}`, { read: true });
    render(ui(alice.sub)); await ready();
    fireEvent.click(within(rowFor(a)).getByTestId("saved-remove"));
    await waitFor(() => expect(rows()).toHaveLength(1));
    fireEvent.click(screen.getByTestId("toast-undo"));
    await waitFor(() => expect(rows()).toHaveLength(2));
    const back = rows().find((r) => /SAVED-SRC Alpha/.test(r.textContent ?? ""))!;
    expect(back.getAttribute("data-read")).toBe("true");
    expect(seen.filter((r) => r.method === "POST").map((r) => r.body)).toContainEqual({ item_kind: "source", item_id: SRC(1), kind: "reading" });
    expect(screen.queryByTestId("toast-undo")).toBeNull();
  });
  it("a favourite is taken off the same way and Undo brings it back under its topic", async () => {
    const f = post(alice, "source", SRC(1), "favourite").body.id;
    render(ui(alice.sub)); await ready();
    fireEvent.click(within(rowFor(f)).getByTestId("saved-remove"));
    await waitFor(() => expect(rows()).toHaveLength(0));
    fireEvent.click(screen.getByTestId("toast-undo"));
    await waitFor(() => expect(screen.getAllByTestId("saved-group")).toHaveLength(1));
    expect(rows()[0].getAttribute("data-kind")).toBe("favourite");
  });
  it("while a take-off is in flight every other Take off Saved is off (one at a time)", async () => {
    const a = post(alice, "source", SRC(1)).body.id; const b = post(alice, "source", SRC(2)).body.id;
    render(ui(alice.sub)); await ready();
    fireEvent.click(within(rowFor(a)).getByTestId("saved-remove"));
    expect((within(rowFor(b)).getByTestId("saved-remove") as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect(rows()).toHaveLength(1));
  });
  it("the Save button on a source or claim is 'Take off Saved' once saved, and the same toast offers Undo", async () => {
    render(<ToastProvider><SaveButtons item={{ kind: "source", id: SRC(1) }} subject={alice.sub} /></ToastProvider>);
    await waitFor(() => expect((screen.getByTestId("save-reading") as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByTestId("save-reading").textContent).toBe("Save for reading");
    fireEvent.click(screen.getByTestId("save-reading"));
    await waitFor(() => expect(screen.getByTestId("save-reading").textContent).toBe("Take off Saved"));
    fireEvent.click(screen.getByTestId("save-reading"));
    await waitFor(() => expect(screen.getByTestId("save-reading").textContent).toBe("Save for reading"));
    expect(screen.getByTestId("toast").textContent).toMatch(/Taken off Saved/);
    expect(document.querySelector('[role="group"][aria-label*="Confirm"]')).toBeNull();
    fireEvent.click(screen.getByTestId("toast-undo"));
    await waitFor(() => expect(screen.getByTestId("save-reading").textContent).toBe("Take off Saved"));
    expect(fake.rows().filter((r) => r.owner_sub === alice.sub && r.item_id === SRC(1))).toHaveLength(1);
  });
  it("a take-off the server refuses says what happened and that the item is still saved; the failure keeps the list", async () => {
    const a = post(alice, "source", SRC(1)).body.id;
    render(ui(alice.sub)); await ready();
    fake.rows().length; // the row exists
    const real = fake.handle;
    setFetcher(async (url, init) => {
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "DELETE") return new Response(JSON.stringify({ error: "boom" }), { status: 500 });
      const me = PEOPLE[who];
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (url.split("?")[0] === "/workbench/workspace/whoami") return new Response(JSON.stringify({ subject_sub: me.sub, actor_sub: me.sub, name: me.name }));
      const r = real.call(fake, me, method, url, body);
      return new Response(JSON.stringify(r?.body), { status: r?.status ?? 404 });
    });
    fireEvent.click(within(rowFor(a)).getByTestId("saved-remove"));
    await screen.findByTestId("saved-note");
    expect(screen.getByTestId("saved-note").textContent).toMatch(/still saved/);
    expect(rows()).toHaveLength(1);
    expect(screen.queryByTestId("toast-undo")).toBeNull();
  });
});

describe("Who can see it: Everyone / Only me", () => {
  it("is a chip filter ABOVE the lists (R1), two chips in one group, Everyone on at first; no <select> or <datalist>", async () => {
    post(alice, "source", SRC(1));
    render(ui(alice.sub)); await ready();
    const group = screen.getByRole("group", { name: /who can see it/i });
    const chips = within(group).getAllByRole("button").map((b) => b.textContent);
    expect(chips).toEqual(["Everyone", "Only me"]);
    expect(within(group).getByRole("button", { name: "Everyone" }).getAttribute("aria-pressed")).toBe("true");
    expect(group.compareDocumentPosition(screen.getByTestId("saved-reading")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(group.compareDocumentPosition(screen.getByTestId("saved-favs")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.querySelector("select, datalist")).toBeNull();
  });
  it("Only me lists only the caller's PRIVATE saved items, in both lists; Everyone lists all", async () => {
    post(alice, "source", SRC(1)); post(alice, "claim", CLAIM(1), "favourite");
    post(alice, "source", SRC_PRIVATE_A); post(alice, "claim", CLAIM_PRIVATE_A, "favourite");
    render(ui(alice.sub)); await ready();
    expect(rows()).toHaveLength(4);
    fireEvent.click(screen.getByRole("button", { name: "Only me" }));
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(rows().every((r) => r.querySelector('[data-testid="saved-private"]'))).toBe(true);
    expect(document.body.textContent).toContain(PRIVATE_MARKER);
    expect(document.body.textContent).not.toMatch(/SAVED-SRC Alpha|SAVED-CLAIM Alpha/);
    expect(screen.getByRole("button", { name: "Only me" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Everyone" }));
    await waitFor(() => expect(rows()).toHaveLength(4));
  });
  it("two identities: bob's Only me shows none of alice's private items, and says so in words", async () => {
    post(alice, "source", SRC_PRIVATE_A); post(alice, "claim", CLAIM_PRIVATE_A, "favourite"); post(alice, "source", SRC(1));
    who = "bob"; post(bob, "source", SRC(2));
    render(ui(bob.sub)); await ready();
    fireEvent.click(screen.getByRole("button", { name: "Only me" }));
    await waitFor(() => expect(screen.getByTestId("saved-private-none")).toBeTruthy());
    expect(rows()).toHaveLength(0);
    expect(document.body.textContent).not.toMatch(/SAVED-SRC Alpha|Private mail|SAVED-PRIVATE/);
    expect(document.body.textContent).not.toContain(PRIVATE_MARKER);
  });
  it("the person changes on the page (no reload): the chip is back on Everyone and nothing of the last person stays", async () => {
    post(alice, "source", SRC_PRIVATE_A);
    const view = render(ui(alice.sub)); await ready();
    fireEvent.click(screen.getByRole("button", { name: "Only me" }));
    await waitFor(() => expect(rows()).toHaveLength(1));
    who = "bob"; post(bob, "source", SRC(3));
    view.rerender(ui(bob.sub));
    await waitFor(() => expect(screen.getByRole("button", { name: "Everyone" }).getAttribute("aria-pressed")).toBe("true"));
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(document.body.textContent).not.toContain("Private mail");
    expect(document.body.textContent).toMatch(/SAVED-SRC Gamma/);
  });
  it("the filter is in the page only: not in the address, the title or the browser's storage", async () => {
    post(alice, "source", SRC_PRIVATE_A);
    const before = document.title, href = window.location.href;
    render(ui(alice.sub)); await ready();
    fireEvent.click(screen.getByRole("button", { name: "Only me" }));
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(document.title).toBe(before);
    expect(window.location.href).toBe(href);
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toMatch(/Private|only|Only/);
  });
});

describe("a failure to read says what happened, whether the person can fix it, Retry and Show details", () => {
  it("the Saved list could not be read: what, that it is not theirs to fix, Retry, and details that hold no server text", async () => {
    down = 503;
    render(ui(alice.sub));
    await screen.findByTestId("saved-error");
    const t = screen.getByTestId("saved-error").textContent ?? "";
    expect(t).toMatch(/could not be read/);
    expect(t).toMatch(/nothing (is|was) lost|still saved|not lost/i);
    expect(screen.getByTestId("saved-retry").textContent).toBe("Retry");
    expect(screen.queryByTestId("saved-details")).toBeNull();
    fireEvent.click(screen.getByTestId("saved-details-btn"));
    expect(screen.getByTestId("saved-details").textContent).toMatch(/503/);
    expect(document.body.textContent).not.toMatch(/relation|database says/);
    down = null;
    fireEvent.click(screen.getByTestId("saved-retry"));
    await ready();
  });
});

describe("the private material under Only me is read once, whatever the Saved list is doing", () => {
  it("one first-page read of the private claims for one visit (the material is not remounted when the Saved list finishes loading)", async () => {
    post(alice, "source", SRC(1));
    render(ui(alice.sub));
    fireEvent.click(screen.getByRole("button", { name: "Only me" })); // pressed while the Saved list is still loading
    await ready();
    await waitFor(() => expect(screen.getByTestId("private-tab")).toBeTruthy());
    await new Promise((r) => setTimeout(r, 300));
    expect(seen.filter((r) => /\/private\/claims\?/.test(r.url) && !/before=/.test(r.url))).toHaveLength(1);
  });
});
