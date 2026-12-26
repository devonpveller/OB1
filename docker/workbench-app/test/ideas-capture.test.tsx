// "+ Capture an idea" on the Ideas screen (rwr-idea-capture-ui; canvas v95 Ideas.dc.html states "Normal" and "Capture an idea"). The back end is
// e2e/ideas-fake.mjs (the same module the lab serves), pinned to the server's source by ideas-capture-drift.test.ts.
// Mutants a tester should try (each must turn a named case red):
//   M1  Ideas.tsx capture(): drop `stateEpoch() !== epoch` before the write          -> "an epoch that moved before the write"
//   M2  Ideas.tsx capture(): drop `!same` (the isSamePerson answer)                  -> "a person the server now names differently"
//   M3  Ideas.tsx capture(): drop `stateEpoch() !== epoch` after the write           -> "an answer after the epoch moved"
//   M4  Ideas.tsx capture(): drop `!live.current` after the write                    -> "a screen that is gone when the answer comes"
//   M5  Capture.tsx submit(): clear the text on a failure                            -> "a failed save keeps the typed text"
//   M6  Ideas.tsx: move the header (with the button) below the list / hide it at 0   -> "the button is above the list"
//   M7  Capture.tsx: send title or trim the text                                      -> "sends exactly the typed text"
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { App } from "../src/App";
import { Ideas } from "../src/screens/ideas/Ideas";
import { ToastProvider } from "../src/shell/Toast";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { createFake, type Who } from "../e2e/ideas-fake.mjs";

let fake = createFake();
let who: Who = "alice";
let hold: Promise<void> | null = null; // holds a capture write until the test lets it through
let whoamiHold: Promise<void> | null = null; // holds the whoami read of the person guard
let throwOnCapture = false;
let whoamiFail: number | "throw" | null = null; // the whoami read of the person guard fails
let listHold: Promise<void> | null = null; // holds the list read (GET /workbench/contract/ideas?...)
const STATUSES = ["new", "engaged", "researched", "dirty", "archived", "promoted", "dormant"];

const fill = (owner: string, n: number) => { for (let i = 0; i < n; i++) fake.addIdea(owner, { title: `Seed idea ${i + 1}`, summary: `Seed idea ${i + 1} words`, status: STATUSES[i % STATUSES.length], created: fake.iso((i + 2) * fake.H) }); };
function stub() {
  setFetcher(async (u, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const asWho = who; // the session a request leaves under is fixed when it is sent, not when it is answered
    if (method === "POST" && u === "/workbench/ideas") {
      if (throwOnCapture) throw new TypeError("network down");
      if (hold) await hold;
    }
    if (listHold && method === "GET" && u.startsWith("/workbench/contract/ideas?")) await listHold;
    if (whoamiHold && u === "/workbench/workspace/whoami") await whoamiHold;
    if (whoamiFail && u === "/workbench/workspace/whoami") { if (whoamiFail === "throw") throw new TypeError("network down"); return new Response(JSON.stringify({ error: "x" }), { status: whoamiFail }); }
    const a = fake.handle(method, u, init?.body ? JSON.parse(String(init.body)) : undefined, asWho);
    return new Response(JSON.stringify(a.body), { status: a.status });
  });
}
const writes = () => requestLog().filter((r) => r.method === "POST" && r.url === "/workbench/ideas");
const renderIdeas = async (n: number, opts: { subject?: string } = {}) => {
  fill(fake.people.alice.sub, n);
  const view = render(<ToastProvider><Ideas subject={opts.subject ?? "u-alice"} whoAnswered /></ToastProvider>);
  await waitFor(() => expect(screen.queryByTestId("ideas-loading")).toBeNull());
  return view;
};
const type = (t: string) => fireEvent.change(screen.getByTestId("capture-text"), { target: { value: t } });
const open = () => fireEvent.click(screen.getByTestId("capture-open"));
const rowTitles = () => screen.queryAllByTestId("idea-row").map((r) => r.querySelector(".idea-pick-title")!.textContent);

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); who = "alice"; hold = null; whoamiHold = null; whoamiFail = null; listHold = null; throwOnCapture = false;
  fake = createFake(); stub();
  window.localStorage.clear(); window.sessionStorage.clear();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("the button is above the list at every size of list", () => {
  for (const n of [0, 1, 8, 120]) {
    it(`with ${n} ideas "+ Capture an idea" is on screen, before the list in the page`, async () => {
      await renderIdeas(n);
      const btn = screen.getByTestId("capture-open");
      expect(btn.textContent).toBe("+ Capture an idea");
      const below = n === 0 ? screen.getByTestId("ideas-empty") : screen.getByTestId("ideas-list");
      expect(btn.compareDocumentPosition(below) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.getByRole("heading", { level: 1 }).parentElement!.contains(btn)).toBe(true); // in the header row, beside the title
      expect(screen.getByText(/its research, its document, its chats and its podcasts in one place/)).toBeTruthy();
    });
  }
  it("it is there while the list is loading and when the list failed", async () => {
    fake.hook("fail-list", { on: true });
    render(<ToastProvider><Ideas subject="u-alice" whoAnswered /></ToastProvider>);
    expect(screen.getByTestId("capture-open")).toBeTruthy();
    await screen.findByTestId("ideas-failed");
    expect(screen.getByTestId("capture-open")).toBeTruthy();
    expect(within(screen.getByTestId("ideas-failed")).getByTestId("fc-what").textContent).toMatch(/could not be read/);
    expect(within(screen.getByTestId("ideas-failed")).getByRole("button", { name: "Show details" })).toBeTruthy();
  });
});

describe("the Capture panel is the artboard's", () => {
  it("opens with the textarea, the private line, Save the idea and Cancel, in that order, and the cursor in the box", async () => {
    await renderIdeas(8);
    expect(screen.queryByTestId("capture-panel")).toBeNull();
    open();
    const p = screen.getByTestId("capture-panel");
    expect(screen.getByTestId("capture-open").getAttribute("aria-expanded")).toBe("true");
    expect(within(p).getByText("Capture an idea").tagName).toBe("LABEL");
    const ta = screen.getByTestId("capture-text") as HTMLTextAreaElement;
    expect(ta.placeholder).toBe("What is the idea? A sentence or two is enough.");
    expect(document.activeElement).toBe(ta);
    expect(within(p).getByText("The idea is private to you. Research on it starts on your schedule, not immediately.")).toBeTruthy();
    const btns = within(p).getAllByRole("button").map((b) => b.textContent);
    expect(btns).toEqual(["Save the idea", "Cancel"]);
    // header, panel, list: the panel sits between the header and the list
    const list = screen.getByTestId("ideas-list");
    expect(p.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId("capture-open").compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("Save the idea", () => {
  for (const n of [0, 1, 8, 120]) {
    it(`with ${n} ideas: sends exactly the typed text, closes the panel and shows the new idea selected in New`, async () => {
      await renderIdeas(n);
      open();
      const typed = `  Brand new idea ${n}: a pantry tracker\nthat suggests meals  `;
      type(typed);
      fireEvent.click(screen.getByTestId("capture-save"));
      await waitFor(() => expect(screen.queryByTestId("capture-panel")).toBeNull());
      expect(writes().length).toBe(1);
      // the fake holds what the server was sent: one new idea whose text is the typed text (trimmed by the server, as the real one)
      const made = [...fake.ideas.values()].filter((i) => i.summary.startsWith("Brand new idea"));
      expect(made.length).toBe(1);
      expect(made[0].owner).toBe(fake.people.alice.sub);
      expect(made[0].summary).toBe(typed.trim());
      await waitFor(() => expect(screen.getByTestId("idea-title").textContent).toBe(`Brand new idea ${n}: a pantry tracker`));
      const sel = screen.getAllByTestId("idea-row").filter((r) => r.getAttribute("aria-current") === "true");
      expect(sel.length).toBe(1);
      expect(within(screen.getByTestId("group-new")).getAllByTestId("idea-row").some((r) => r === sel[0])).toBe(true);
      await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("capture-open"))); // rw-app-gate-under-load: the focus moves in an effect that runs after the commit waitFor saw: wait for the focus itself
      expect(screen.getByTestId("toasts").textContent).toMatch(/Idea saved/);
      expect(screen.getByTestId("toasts").textContent).not.toMatch(/Brand new idea/);
    });
  }
  it("the body is exactly {summary: <typed text>}: no owner, no title (the request log carries the typed text unchanged)", async () => {
    const seen: any[] = [];
    const inner = fake.handle;
    fake.handle = (m: string, u: string, b: any, w?: Who) => { if (m === "POST" && u === "/workbench/ideas") seen.push(b); return inner(m, u, b, w); };
    await renderIdeas(1);
    open();
    const typed = " leading and trailing space kept as typed ";
    type(typed);
    fireEvent.click(screen.getByTestId("capture-save"));
    await waitFor(() => expect(seen.length).toBe(1));
    expect(seen[0]).toEqual({ summary: typed });
  });
  it("a 4,000-character text is saved whole, and the limit is stated on screen", async () => {
    await renderIdeas(120);
    open();
    expect(screen.queryByTestId("capture-count")).toBeNull();
    const long = "Long idea " + "word ".repeat(790) + "end"; // about 4,000 characters
    type(long);
    expect(screen.getByTestId("capture-count").textContent).toBe(`${long.length.toLocaleString("en-US")} of 20,000 characters.`);
    expect((screen.getByTestId("capture-text") as HTMLTextAreaElement).maxLength).toBe(20000);
    fireEvent.click(screen.getByTestId("capture-save"));
    await waitFor(() => expect(screen.queryByTestId("capture-panel")).toBeNull());
    const made = [...fake.ideas.values()].filter((i) => i.summary.startsWith("Long idea"));
    expect(made.length).toBe(1);
    expect(made[0].summary.length).toBeGreaterThan(3900);
    expect(made[0].summary).toBe(long);
    await waitFor(() => expect(screen.getByTestId("idea-summary").textContent).toBe(long));
  });
  it("a second click while the write is out sends one write", async () => {
    let release!: () => void; hold = new Promise((r) => (release = r));
    await renderIdeas(1);
    open(); type("only once");
    fireEvent.click(screen.getByTestId("capture-save"));
    await waitFor(() => expect(writes().length).toBe(1));
    fireEvent.click(screen.getByTestId("capture-save"));
    fireEvent.submit(screen.getByTestId("capture-panel"));
    release();
    await waitFor(() => expect(screen.queryByTestId("capture-panel")).toBeNull());
    expect(writes().length).toBe(1);
  });
});

describe("Cancel, Escape and an empty text", () => {
  it("Cancel and Escape close the panel and keep nothing; nothing is sent", async () => {
    await renderIdeas(8);
    open(); type("a half-typed idea");
    fireEvent.click(screen.getByTestId("capture-cancel"));
    expect(screen.queryByTestId("capture-panel")).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("capture-open"));
    open();
    expect((screen.getByTestId("capture-text") as HTMLTextAreaElement).value).toBe("");
    type("another half-typed idea");
    fireEvent.keyDown(screen.getByTestId("capture-text"), { key: "Escape" });
    expect(screen.queryByTestId("capture-panel")).toBeNull();
    open();
    expect((screen.getByTestId("capture-text") as HTMLTextAreaElement).value).toBe("");
    expect(writes().length).toBe(0);
    expect(document.body.textContent).not.toMatch(/half-typed/);
  });
  it("an empty or whitespace-only text cannot be saved, and the page says why (and stops saying it when typing starts)", async () => {
    await renderIdeas(1);
    open();
    fireEvent.click(screen.getByTestId("capture-save"));
    expect(screen.getByTestId("capture-empty").textContent).toBe("Write the idea first: an empty idea cannot be saved.");
    expect(screen.getByTestId("capture-empty").getAttribute("role")).toBe("alert");
    expect(screen.getByTestId("capture-text").getAttribute("aria-invalid")).toBe("true");
    type("  \n\t ");
    fireEvent.click(screen.getByTestId("capture-save"));
    expect(screen.getByTestId("capture-empty")).toBeTruthy();
    expect(writes().length).toBe(0);
    type("now words");
    expect(screen.queryByTestId("capture-empty")).toBeNull();
  });
});

describe("a save that fails", () => {
  const card = () => screen.getByTestId("capture-failed");
  const failWith = async (arrange: () => void, what: RegExp) => {
    await renderIdeas(8);
    arrange();
    open(); type("an idea that will not be saved");
    fireEvent.click(screen.getByTestId("capture-save"));
    await screen.findByTestId("capture-failed");
    expect(within(card()).getByTestId("fc-what").textContent).toMatch(what);
    expect((screen.getByTestId("capture-text") as HTMLTextAreaElement).value).toBe("an idea that will not be saved"); // a failed save keeps the typed text
    expect(screen.getByTestId("capture-panel")).toBeTruthy();
    expect(card().getAttribute("data-fixable")).toBe("no");
    expect(within(card()).getByTestId("fc-next").textContent).toMatch(/Nothing was saved and your words are still in the box/);
    expect(within(card()).getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(within(card()).getByRole("button", { name: "Show details" })).toBeTruthy();
    expect([...fake.ideas.values()].some((i) => /will not be saved/.test(i.summary))).toBe(false);
  };
  it("a server refusal (500) shows the R4 card with the status in Show details", async () => {
    await failWith(() => fake.hook("fail-capture", { status: 500 }), /the server had a problem/);
    fireEvent.click(within(card()).getByRole("button", { name: "Show details" }));
    expect(within(card()).getByTestId("fc-details").textContent).toMatch(/the server answered with status 500/);
  });
  it("a refusal of the text (400) says the server did not accept it", async () => {
    await failWith(() => fake.hook("fail-capture", { status: 400 }), /did not accept this text/);
  });
  it("a network failure shows the card; Retry sends the same text once and, when the server is back, saves and closes", async () => {
    await failWith(() => { throwOnCapture = true; }, /did not answer/);
    expect(writes().length).toBe(1);
    throwOnCapture = false;
    fireEvent.click(within(card()).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByTestId("capture-panel")).toBeNull());
    expect(writes().length).toBe(2);
    expect([...fake.ideas.values()].filter((i) => i.summary === "an idea that will not be saved").length).toBe(1);
    await waitFor(() => expect(screen.getByTestId("idea-title").textContent).toBe("an idea that will not be saved"));
  });
  it("the card never shows the server's own words", async () => {
    await failWith(() => fake.hook("fail-capture", { status: 502 }), /the server had a problem/);
    expect(card().textContent).not.toMatch(/internal/);
  });
});

describe("the person guard on the capture write", () => {
  it("a person the server now names differently (isSamePerson says no): nothing is written, the text stays, the R4 card says why [M2]", async () => {
    await renderIdeas(8);
    open(); type("alice's idea");
    who = "bob"; // the server already answers for bob; the page has not been told
    fireEvent.click(screen.getByTestId("capture-save"));
    await screen.findByTestId("capture-failed");
    expect(writes().length).toBe(0);
    expect(within(screen.getByTestId("capture-failed")).getByTestId("fc-what").textContent).toMatch(/you are now signed in as someone else/);
    expect((screen.getByTestId("capture-text") as HTMLTextAreaElement).value).toBe("alice's idea");
    expect([...fake.ideas.values()].some((i) => /alice's idea/.test(i.summary))).toBe(false);
  });
  it("an epoch that moved before the write (the shell reset the page while the person was being checked): nothing is written [M1]", async () => {
    await renderIdeas(8);
    open(); type("an idea in flight");
    let release!: () => void; whoamiHold = new Promise((r) => (release = r));
    fireEvent.click(screen.getByTestId("capture-save"));
    await waitFor(() => expect(requestLog().filter((r) => r.url === "/workbench/workspace/whoami").length).toBeGreaterThan(0));
    act(() => { resetState(); }); // the epoch moves; whoami still says the same person
    release();
    await screen.findByTestId("capture-failed");
    expect(writes().length).toBe(0);
    expect((screen.getByTestId("capture-text") as HTMLTextAreaElement).value).toBe("an idea in flight");
  });
  it("an answer after the epoch moved is not shown: no selection, no toast, no re-read [M3]", async () => {
    await renderIdeas(8);
    open(); type("an idea answered late");
    let release!: () => void; hold = new Promise((r) => (release = r));
    fireEvent.click(screen.getByTestId("capture-save"));
    await waitFor(() => expect(writes().length).toBe(1));
    const reads = () => requestLog().filter((r) => r.url.startsWith("/workbench/contract/ideas")).length;
    const before = reads();
    act(() => { resetState(); });
    release();
    await waitFor(() => expect([...fake.ideas.values()].some((i) => i.summary === "an idea answered late")).toBe(true));
    await new Promise((r) => setTimeout(r, 60));
    expect(rowTitles()).not.toContain("an idea answered late");
    expect(screen.getByTestId("toasts").textContent).not.toMatch(/Idea saved/);
    expect(reads()).toBe(before);
  });
  it("a screen that is gone when the answer comes (the person went elsewhere) shows nothing of it: no toast [M4]", async () => {
    const view = await renderIdeas(8);
    open(); type("an idea saved as the screen closes");
    let release!: () => void; hold = new Promise((r) => (release = r));
    fireEvent.click(screen.getByTestId("capture-save"));
    await waitFor(() => expect(writes().length).toBe(1));
    view.rerender(<ToastProvider><p>elsewhere</p></ToastProvider>);
    release();
    await waitFor(() => expect([...fake.ideas.values()].some((i) => i.summary === "an idea saved as the screen closes")).toBe(true));
    await new Promise((r) => setTimeout(r, 60));
    expect(screen.getByTestId("toasts").textContent).not.toMatch(/Idea saved/);
  });
  it("another person on the page when the answer comes shows the next person nothing of it [M3, M4]", async () => {
    const view = await renderIdeas(8);
    fake.addIdea(fake.people.bob.sub, { title: "Bob's idea", summary: "bob words", status: "engaged" });
    open(); type("ALPHA-CAPTURE-MARK an idea in flight");
    let release!: () => void; hold = new Promise((r) => (release = r));
    fireEvent.click(screen.getByTestId("capture-save"));
    await waitFor(() => expect(writes().length).toBe(1));
    who = "bob"; resetState();
    view.rerender(<ToastProvider><Ideas subject="u-bob" whoAnswered /></ToastProvider>);
    await waitFor(() => expect(rowTitles()).toEqual(["Bob's idea"]));
    release();
    await waitFor(() => expect([...fake.ideas.values()].some((i) => /ALPHA-CAPTURE-MARK/.test(i.summary))).toBe(true));
    await new Promise((r) => setTimeout(r, 60));
    expect(rowTitles()).toEqual(["Bob's idea"]);
    expect(screen.queryByTestId("capture-panel")).toBeNull();
    expect(document.documentElement.outerHTML).not.toMatch(/ALPHA-CAPTURE-MARK|Idea saved/);
    // and the idea is alice's alone on the server
    expect([...fake.ideas.values()].find((i) => /ALPHA-CAPTURE-MARK/.test(i.summary))!.owner).toBe(fake.people.alice.sub);
  });
});

describe("nothing private is kept", () => {
  it("the text typed and saved is not in the page title, the address, storage or the console", async () => {
    const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn")];
    window.history.pushState({}, "", "/ideas");
    fill(fake.people.alice.sub, 8);
    render(<App />);
    await waitFor(() => expect(screen.queryByTestId("ideas-loading")).toBeNull());
    await screen.findByTestId("idea-view");
    fireEvent.click(screen.getByTestId("capture-open"));
    const MARK = "PRIVATE-CAPTURE-MARK-5e1a";
    type(`${MARK} while typing`);
    expect(document.title).not.toMatch(/PRIVATE/); expect(window.location.href).not.toMatch(/PRIVATE/);
    expect(JSON.stringify({ ...window.localStorage, ...window.sessionStorage })).not.toMatch(/PRIVATE/);
    fireEvent.click(screen.getByTestId("capture-save"));
    await waitFor(() => expect(screen.queryByTestId("capture-panel")).toBeNull());
    await waitFor(() => expect(document.title).toBe("Ideas - Research workbench"));
    expect(document.title).not.toMatch(/PRIVATE/);
    expect(window.location.href).not.toMatch(/PRIVATE/);
    expect(JSON.stringify({ ...window.localStorage, ...window.sessionStorage })).not.toMatch(/PRIVATE/);
    for (const s of logs) expect(JSON.stringify(s.mock.calls)).not.toMatch(/PRIVATE/);
    expect(requestLog().every((r) => !/PRIVATE/.test(r.url))).toBe(true);
  });
});

// ---- fix round 1 (test 1 FAIL): R4 wording per status, the person guard's two remaining checks, the new idea selected, the button toggles ----
describe("R4 wording says what is true for each status [T11]", () => {
  const open1 = async (arrange: () => void) => {
    await renderIdeas(8); arrange(); open(); type("words to save");
    fireEvent.click(screen.getByTestId("capture-save"));
    return within(await screen.findByTestId("capture-failed"));
  };
  const line = (c: ReturnType<typeof within>) => c.getByTestId("fc-fixable").textContent!;
  it("400: the person can fix it, and the card says so (never 'on the server')", async () => {
    const c = await open1(() => fake.hook("fail-capture", { status: 400 }));
    expect(line(c)).toBe("Can you fix it? Yes. Change the words and save again.");
    expect(c.getByTestId("fc-next").textContent).toMatch(/Change them and save again\./);
    expect(c.getByTestId("fc-next").textContent).not.toMatch(/on the server|Retry in a moment/);
  });
  it("403: a service key, not the person: not their words, editing does not help, no 'save again'", async () => {
    const c = await open1(() => fake.hook("fail-capture", { status: 403 }));
    expect(c.getByTestId("fc-what").textContent).toBe("What happened: The idea was not saved: this sign-in is not allowed to write ideas.");
    expect(line(c)).toBe("Can you fix it? No. This is not caused by your words, so changing them will not help.");
    expect(c.getByTestId("fc-next").textContent).not.toMatch(/Change them|did not accept/);
  });
  it("a person change: you are signed in as someone else, nothing saved, not 'on the server'", async () => {
    await renderIdeas(8); open(); type("alice's words"); who = "bob";
    fireEvent.click(screen.getByTestId("capture-save"));
    const c = within(await screen.findByTestId("capture-failed"));
    expect(c.getByTestId("fc-what").textContent).toBe("What happened: The idea was not saved: you are now signed in as someone else.");
    expect(line(c)).toBe("Can you fix it? Yes. Reload the page, sign in as yourself and write the idea again.");
    expect(c.getByTestId("fc-next").textContent).toMatch(/Nothing was written for anyone/);
    expect(c.getByTestId("fc-next").textContent).not.toMatch(/on the server/);
  });
  it("500 keeps the card's own sentence; a network drop says the connection dropped", async () => {
    const c5 = await open1(() => fake.hook("fail-capture", { status: 500 }));
    expect(line(c5)).toBe("Can you fix it? No. This is on the server, not in your settings.");
    cleanup(); clearRequestLog(); resetState(); fake = createFake(); stub();
    const cn = await open1(() => { throwOnCapture = true; });
    expect(line(cn)).toBe("Can you fix it? No. The connection to the server dropped; nothing in your settings changes that.");
  });
});

describe("the capture button toggles the panel", () => {
  it("a second press closes it, aria-expanded follows, focus stays on the button, nothing is sent", async () => {
    await renderIdeas(8);
    const btn = screen.getByTestId("capture-open");
    open();
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    type("half written");
    open();
    expect(screen.queryByTestId("capture-panel")).toBeNull();
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(btn);
    expect(writes().length).toBe(0);
    open();
    expect((screen.getByTestId("capture-text") as HTMLTextAreaElement).value).toBe("");
  });
});

describe("the person guard: the two checks after an await [T1, T2, T8]", () => {
  it("a screen the person left while whoami was out sends no write [T1]", async () => {
    const view = await renderIdeas(8);
    open(); type("an idea from a screen left behind");
    let release!: () => void; whoamiHold = new Promise((r) => (release = r));
    fireEvent.click(screen.getByTestId("capture-save"));
    await waitFor(() => expect(requestLog().filter((r) => r.url === "/workbench/workspace/whoami").length).toBeGreaterThan(0));
    view.rerender(<ToastProvider><p>elsewhere</p></ToastProvider>); // unmounted; the person is the same and the epoch has not moved
    release();
    await new Promise((r) => setTimeout(r, 80));
    expect(writes().length).toBe(0);
    expect([...fake.ideas.values()].some((i) => /left behind/.test(i.summary))).toBe(false);
  });
  it("the epoch moves while the list is re-read after the save: no selection, no toast, the panel is not closed as saved [T2]", async () => {
    await renderIdeas(8);
    const rows0 = screen.getAllByTestId("idea-row"); const keep = rows0[rows0.length - 1].getAttribute("data-id");
    fireEvent.click(rows0[rows0.length - 1]); // another idea is the open one (so the first-row fallback cannot stand in for a selection)
    open(); type("an idea whose re-read is late");
    let relList!: () => void;
    listHold = new Promise((r) => (relList = r)); // the re-read that follows the write waits
    fireEvent.click(screen.getByTestId("capture-save"));
    await waitFor(() => expect(writes().length).toBe(1));
    await waitFor(() => expect([...fake.ideas.values()].some((i) => i.summary === "an idea whose re-read is late")).toBe(true));
    await new Promise((r) => setTimeout(r, 30));
    act(() => { resetState(); }); // sign-out with the screen still mounted
    relList();
    await new Promise((r) => setTimeout(r, 80));
    expect(screen.getByTestId("toasts").textContent).not.toMatch(/Idea saved/);
    expect(screen.queryByTestId("capture-panel")).not.toBeNull();
    const cur = screen.queryAllByTestId("idea-row").filter((r) => r.getAttribute("aria-current") === "true").map((r) => r.getAttribute("data-id"));
    expect(cur).toEqual([keep]);
  });
  it("with another idea selected first, the new idea is the selected one after the save [T8]", async () => {
    await renderIdeas(8);
    const rows = screen.getAllByTestId("idea-row");
    const other = rows[rows.length - 1];
    fireEvent.click(other);
    expect(other.getAttribute("aria-current")).toBe("true");
    open(); type("the newly captured idea");
    fireEvent.click(screen.getByTestId("capture-save"));
    await waitFor(() => expect(screen.queryByTestId("capture-panel")).toBeNull());
    await waitFor(() => expect(rowTitles()).toContain("the newly captured idea"));
    await new Promise((r) => setTimeout(r, 60));
    const cur = screen.getAllByTestId("idea-row").filter((r) => r.getAttribute("aria-current") === "true");
    expect(cur.map((r) => r.querySelector(".idea-pick-title")!.textContent)).toEqual(["the newly captured idea"]);
  });
});

describe("a whoami read that fails is not 'someone else' [review D1]", () => {
  const attempt = async (arrange: () => void) => {
    await renderIdeas(8); open(); type("words in the box"); arrange();
    fireEvent.click(screen.getByTestId("capture-save"));
    const c = within(await screen.findByTestId("capture-failed"));
    expect(writes().length).toBe(0); // the guard still refuses the write in every case but "same"
    expect((screen.getByTestId("capture-text") as HTMLTextAreaElement).value).toBe("words in the box");
    return c;
  };
  it("whoami throws (connection down): the 'did not answer' card, never the person card", async () => {
    const c = await attempt(() => { whoamiFail = "throw"; });
    expect(c.getByTestId("fc-what").textContent).toBe("What happened: The idea was not saved: the server did not answer.");
    expect(c.getByTestId("fc-fixable").textContent).toMatch(/connection to the server dropped/);
    expect(c.getByTestId("fc-what").textContent).not.toMatch(/someone else/);
  });
  it("whoami answers 502 or 500: a card that does not claim a person change [mutant: 'unknown' as 'other' goes red]", async () => {
    for (const st of [502, 500]) {
      cleanup(); clearRequestLog(); resetState(); fake = createFake(); stub();
      const c = await attempt(() => { whoamiFail = st; });
      expect(c.getByTestId("fc-what").textContent).not.toMatch(/someone else/);
      expect(c.getByTestId("fc-what").textContent).toMatch(/server did not answer/);
    }
  });
  it("whoami answers 401: the signed-out card, nothing written", async () => {
    const c = await attempt(() => { whoamiFail = 401; });
    expect(c.getByTestId("fc-what").textContent).toBe("What happened: The idea was not saved: you are signed out.");
    expect(c.getByTestId("fc-fixable").textContent).toBe("Can you fix it? Yes. Sign in again, then press Retry or write the idea again.");
    expect(c.getByTestId("fc-what").textContent).not.toMatch(/someone else|on the server/);
  });
  it("the POST itself answers 401 (the session expired after whoami): the signed-out card", async () => {
    await renderIdeas(8); open(); type("words in the box"); fake.hook("fail-capture", { status: 401 });
    fireEvent.click(screen.getByTestId("capture-save"));
    const c = within(await screen.findByTestId("capture-failed"));
    expect(c.getByTestId("fc-what").textContent).toBe("What happened: The idea was not saved: you are signed out.");
    expect(c.getByTestId("fc-fixable").textContent).not.toMatch(/on the server/);
  });
  it("Cancel, Escape and the button do nothing while the write is out; the idea is saved and toasted once", async () => {
    await renderIdeas(8); open(); type("a save in flight");
    let release!: () => void; hold = new Promise((r) => (release = r));
    fireEvent.click(screen.getByTestId("capture-save"));
    await waitFor(() => expect(writes().length).toBe(1));
    expect((screen.getByTestId("capture-cancel") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(screen.getByTestId("capture-text"), { key: "Escape" });
    open();
    expect(screen.queryByTestId("capture-panel")).not.toBeNull();
    release();
    await waitFor(() => expect(screen.queryByTestId("capture-panel")).toBeNull());
    expect(screen.getByTestId("toasts").textContent).toMatch(/Idea saved/);
  });
});

describe("the lock while saving, and a signed-out whoami with no person [review 3: T3-1, T3-2, T3-3]", () => {
  it("the button stays inert from the moment Save is pressed, while whoami is still out (T3-2)", async () => {
    await renderIdeas(8); open(); type("a save waiting on whoami");
    let release!: () => void; whoamiHold = new Promise((r) => (release = r));
    fireEvent.click(screen.getByTestId("capture-save"));
    await waitFor(() => expect(requestLog().filter((r) => r.url === "/workbench/workspace/whoami").length).toBeGreaterThan(0));
    expect(screen.getByTestId("capture-save").textContent).toBe("Saving...");
    open(); // the toggle
    expect(screen.queryByTestId("capture-panel")).not.toBeNull();
    release();
    await waitFor(() => expect(screen.queryByTestId("capture-panel")).toBeNull());
    expect(writes().length).toBe(1);
  });
  it("after a FAILED save the lock is released: the button closes the panel again (T3-1)", async () => {
    await renderIdeas(8); open(); type("a save that fails"); fake.hook("fail-capture", { status: 500 });
    fireEvent.click(screen.getByTestId("capture-save"));
    await screen.findByTestId("capture-failed");
    open();
    expect(screen.queryByTestId("capture-panel")).toBeNull();
  });
  it("a whoami that answers 200 with an empty subject_sub means signed out (T3-3)", async () => {
    await renderIdeas(8); open(); type("words in the box");
    setFetcher(async (u, init) => {
      if (u === "/workbench/workspace/whoami") return new Response(JSON.stringify({ subject_sub: "", actor_sub: "", name: "" }), { status: 200 });
      const a = fake.handle((init?.method ?? "GET").toUpperCase(), u, init?.body ? JSON.parse(String(init.body)) : undefined, who);
      return new Response(JSON.stringify(a.body), { status: a.status });
    });
    fireEvent.click(screen.getByTestId("capture-save"));
    const c = within(await screen.findByTestId("capture-failed"));
    expect(c.getByTestId("fc-what").textContent).toBe("What happened: The idea was not saved: you are signed out.");
    expect(writes().length).toBe(0);
  });
});
