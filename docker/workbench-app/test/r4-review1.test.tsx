// rwr-r4-home-chat review 1. D1: a Retry never takes the keyboard from a person who is using it elsewhere. D2: a chat that got no usable answer to being opened
// says what is known, per kind of answer. D3: the latest choice of chat wins.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { navigate } from "../src/lib/router";
import { SETTLE_DELAYS, WRITE_LIMIT } from "../src/lib/lost-answer";
import { focusIfFree } from "../src/lib/focus";
import { FailureCard, words } from "../src/components/failure";
import { createChatFake, plant } from "../e2e/chat-fake.mjs";
import { createFake } from "../e2e/ideas-fake.mjs";

const J = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
const HTML = () => new Response("<html>please sign in</html>");
type Ov = (u: string, init?: RequestInit) => Response | Promise<Response> | null;
let override: Ov | null = null;
let chat = createChatFake();
let ideas = createFake();
let ids: Record<string, string> = {};
const stubWith = (fake: { handle: (m: string, u: string, b: any, who: any) => any }) => setFetcher(async (u, init) => {
  const o = override?.(u, init);
  if (o) return o;
  const a = fake.handle((init?.method ?? "GET").toUpperCase(), u, init?.body ? JSON.parse(String(init.body)) : undefined, "alice");
  return J(a.body, a.status);
});
/** A request held back until `release()`. */
function held(match: (u: string, init?: RequestInit) => boolean, answer: (u: string, init?: RequestInit) => Response) {
  const h = { release: null as null | (() => void) };
  const prev = override;
  override = (u, init) => (match(u, init) && !h.release ? new Promise<Response>((r) => { h.release = () => r(answer(u, init)); }) : prev?.(u, init) ?? null);
  return h;
}
const focused = () => (document.activeElement as HTMLElement | null)?.getAttribute("data-testid") ?? document.activeElement?.tagName;
const pause = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); override = null;
  chat = createChatFake(); ids = plant(chat) as Record<string, string>; ideas = createFake();
  SETTLE_DELAYS.ms = [0, 5, 5];
  window.localStorage.clear(); window.sessionStorage.clear(); window.history.pushState({}, "", "/");
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); SETTLE_DELAYS.ms = [0, 2500, 6000]; WRITE_LIMIT.ms = 30000; });

describe("D1: the keyboard moves after a retry only when nothing holds it", () => {
  it("the one rule: the body is free (also after the node that had the keyboard is removed); a box in use is not", () => {
    render(<><input data-testid="box" /><button data-testid="to">to</button></>);
    const box = screen.getByTestId("box"), to = screen.getByTestId("to");
    box.focus(); focusIfFree(to); expect(focused()).toBe("box");
    box.blur(); focusIfFree(to); expect(focused()).toBe("to");
    const gone = document.createElement("button"); document.body.appendChild(gone); gone.focus(); gone.remove();
    box.focus(); box.blur(); focusIfFree(to); expect(focused()).toBe("to");
  });
  for (const away of [true, false]) it(`the shared card, a retry that fails: ${away ? "the person is typing and stays there" : "the person waited and gets the button back"}`, async () => {
    let fail!: () => void;
    render(<><input data-testid="box" /><FailureCard what={words("x")} fixable={false} next={words("y")} onRetry={() => new Promise((_, no) => { fail = () => no(new Error("no")); })} /></>);
    const b = screen.getByTestId("fc-retry"); b.focus(); fireEvent.click(b);
    if (away) screen.getByTestId("box").focus();
    else { screen.getByTestId("box").focus(); screen.getByTestId("box").blur(); } // a browser drops a disabled button's focus to the body; the test DOM leaves it there
    await act(async () => { fail(); await Promise.resolve(); });
    await waitFor(() => expect(b.textContent).toBe("Retry"));
    expect(focused()).toBe(away ? "box" : "fc-retry");
  });
  it("the Ideas list, a retry that works while a new idea is being typed: the keyboard stays in the box", async () => {
    for (let i = 0; i < 3; i++) ideas.addIdea(ideas.people.alice.sub, { title: "Idea " + i, summary: "s", status: "new", created: ideas.iso(i * ideas.H) });
    stubWith(ideas);
    const LIST = (u: string) => u.split("?")[0] === "/workbench/contract/ideas";
    override = (u) => (LIST(u) ? J({ error: "internal" }, 500) : null);
    window.history.pushState({}, "", "/ideas"); render(<App />);
    const b = within(await screen.findByTestId("ideas-failed")).getByTestId("fc-retry");
    override = null;
    const h = held((u) => LIST(u), (u) => { const a = ideas.handle("GET", u, undefined, "alice"); return J(a.body, a.status); });
    b.focus(); fireEvent.click(b);
    await waitFor(() => expect(h.release).toBeTypeOf("function"));
    fireEvent.click(screen.getByTestId("capture-open"));
    const t = await screen.findByTestId("capture-text");
    t.focus(); fireEvent.change(t, { target: { value: "half an idea" } });
    h.release!();
    await waitFor(() => expect(screen.queryAllByTestId("idea-row").length).toBe(3));
    await pause();
    expect(focused()).toBe("capture-text");
  });
  for (const away of [true, false]) it(`Capture, a retry that saves: ${away ? "the person went to another control and stays there" : "the keyboard goes back to + Capture"}`, async () => {
    stubWith(ideas);
    override = (_, init) => (init?.method === "POST" ? J({ error: "internal" }, 500) : null);
    window.history.pushState({}, "", "/ideas"); render(<App />);
    fireEvent.click(await screen.findByTestId("capture-open"));
    fireEvent.change(await screen.findByTestId("capture-text"), { target: { value: "an idea" } });
    fireEvent.click(screen.getByTestId("capture-save"));
    const b = within(await screen.findByTestId("capture-failed")).getByTestId("fc-retry");
    override = null;
    const h = held((_, init) => init?.method === "POST", (u, init) => { const a = ideas.handle("POST", u, JSON.parse(String(init!.body)), "alice"); return J(a.body, a.status); });
    const other = document.createElement("input"); other.setAttribute("data-testid", "other"); document.body.appendChild(other);
    b.focus(); fireEvent.click(b);
    await waitFor(() => expect(h.release).toBeTypeOf("function"));
    if (away) other.focus();
    h.release!();
    await waitFor(() => expect(screen.queryByTestId("capture-panel")).toBeNull());
    await pause();
    expect(focused()).toBe(away ? "other" : "capture-open");
    other.remove();
  });
});

const boot = async (path = "/chat") => {
  window.history.pushState({}, "", path);
  render(<App />);
  await screen.findByTestId("chat-list");
  await waitFor(() => expect(screen.queryByTestId("chat-loading")).toBeNull());
};
const OPEN = (u: string, init?: RequestInit) => u === "/workbench/rooms" && init?.method === "POST";
const about = async (w: string) => { fireEvent.click(screen.getByTestId("new-chat")); fireEvent.click(await screen.findByTestId("about-" + w)); };
const card = () => {
  const box = screen.getByTestId("chat-open-failed");
  return [within(box).getByTestId("fc-what").textContent, within(box).getByTestId("fc-fixable").textContent];
};
const opens = () => requestLog().filter((r) => r.method === "POST" && r.url === "/workbench/rooms").length;
const forward = (u: string, init?: RequestInit) => { const a = chat.handle("POST", u, JSON.parse(String(init!.body)), "alice"); return J(a.body, a.status); };

describe("D2: an open with no usable answer says what is known", () => {
  const WHAT = "What happened: No usable answer came back, so this chat may or may not have been opened.";
  const Q = "Can you fix it? No. ", TAIL = "; it is not something in your settings.";
  const CASES: [string, () => Response | Promise<Response>, string][] = [
    ["a 200 that is a sign-in page", HTML, "What came back was not the server's usual answer (for example a sign-in page)"],
    ["a plain 500", () => J({ error: "internal" }, 500), "The server answered with an error after the request was sent"],
    ["a dropped connection", () => Promise.reject(new TypeError("Failed to fetch")), "The connection dropped and no answer came"],
    ["no answer within the limit", () => new Promise<Response>(() => {}), "The server did not answer within the time this page waits"],
  ];
  for (const [name, answer, why] of CASES) it(name, async () => {
    stubWith(chat);
    await boot();
    if (name.startsWith("no answer")) WRITE_LIMIT.ms = 20;
    override = (u, init) => (OPEN(u, init) ? answer() : null);
    await about("library");
    await screen.findByTestId("chat-open-failed");
    expect(card()).toEqual([WHAT, Q + why + TAIL]);
    expect(screen.getByTestId("chat-open-failed").textContent).not.toMatch(/Reload the page to see|server was busy/);
  });
});

describe("D2: a document that cannot be looked up says what is known", () => {
  const CASES: [string, () => Response | Promise<Response>, RegExp][] = [
    ["404", () => J({ error: "not_found" }, 404), /No\. It may have been moved or removed; it is not/],
    ["500", () => J({ error: "internal" }, 500), /This is on the server, not in your settings/],
    ["a sign-in page", HTML, /something this page could not read/],
    ["a dropped connection", () => Promise.reject(new TypeError("Failed to fetch")), /connection to the server dropped/],
    ["signed out", () => J({ error: "sign in" }, 401), /sign in again/],
  ];
  for (const [name, answer, fix] of CASES) it(name, async () => {
    stubWith(chat);
    await boot();
    override = (u) => (u.startsWith("/workbench/documents/state") ? answer() : null);
    await about("document");
    fireEvent.change(await screen.findByTestId("picker-q"), { target: { value: "Upgrading" } });
    fireEvent.click((await within(await screen.findByTestId("picker-list")).findAllByRole("option"))[0]);
    fireEvent.click(screen.getByTestId("picker-ok"));
    const box = await screen.findByTestId("about-doc-failed");
    expect(within(box).getByTestId("fc-fixable").textContent).toMatch(fix);
  });
});

describe("D3: the latest choice of chat wins", () => {
  const firstOut = async (w = "library") => {
    stubWith(chat);
    await boot();
    const h = held((u, init) => OPEN(u, init), forward);
    await about(w);
    await waitFor(() => expect(h.release).toBeTypeOf("function"));
    return h;
  };
  const pickIdea = async () => { await about("idea"); fireEvent.click((await screen.findAllByTestId("about-idea-row"))[0]); };
  const title = () => screen.getByTestId("head-title").textContent;
  const settle = async (h: { release: null | (() => void) }) => { h.release!(); await pause(); await pause(); };

  it("a second choice while the first is out is sent and opens; the first answer, late, takes nobody anywhere", async () => {
    const h = await firstOut();
    await pickIdea();
    await screen.findByTestId("chat-open");
    const here = window.location.search, name = title();
    await settle(h);
    expect(opens()).toBe(2);
    expect([window.location.search, title()]).toEqual([here, name]);
  });
  it("a chat picked from the list while an open is out is where the person stays", async () => {
    const h = await firstOut("library");
    fireEvent.click(screen.getAllByTestId("chat-row").find((r) => r.getAttribute("data-room") === ids.rDoc)!);
    await screen.findByTestId("chat-open");
    await settle(h);
    expect(window.location.search).toBe("?room=" + ids.rDoc);
  });
  it("the chat already in the address, picked while an open is out, is shown again (not 'Opening...' for ever)", async () => {
    stubWith(chat);
    await boot("/chat?room=" + ids.rDoc);
    await screen.findByTestId("chat-open");
    const h = held((u, init) => OPEN(u, init), forward);
    await about("library");
    await waitFor(() => expect(h.release).toBeTypeOf("function"));
    fireEvent.click(screen.getAllByTestId("chat-row").find((r) => r.getAttribute("data-room") === ids.rDoc)!);
    await screen.findByTestId("chat-open");
    await settle(h);
    expect(window.location.search).toBe("?room=" + ids.rDoc);
    expect(screen.queryByTestId("chat-open-loading")).toBeNull();
  });
  it("another address gone to while an open is out (Back, a link) is where the person stays", async () => {
    const h = await firstOut();
    act(() => { navigate("/chat?room=" + ids.rDoc); });
    await screen.findByTestId("chat-open");
    await settle(h);
    expect(window.location.search).toBe("?room=" + ids.rDoc);
  });
  it("a changed ?about= is opened, and the first answer does not replace it", async () => {
    stubWith(chat);
    const h = held((u, init) => OPEN(u, init), forward);
    window.history.pushState({}, "", "/chat?about=library"); render(<App />);
    await waitFor(() => expect(h.release).toBeTypeOf("function"));
    const idea = (chat.handle("GET", "/workbench/contract/ideas", undefined, "alice").body as any).ideas[0].id;
    act(() => { navigate("/chat?about=idea:" + idea); });
    await screen.findByTestId("chat-open");
    const here = window.location.search, name = title();
    await settle(h);
    expect(opens()).toBe(2);
    expect([window.location.search, title()]).toEqual([here, name]);
  });
  it("a first choice that fails late shows no card over the second", async () => {
    stubWith(chat);
    await boot();
    const h = held((u, init) => OPEN(u, init), () => J({ error: "internal" }, 500));
    await about("library");
    await waitFor(() => expect(h.release).toBeTypeOf("function"));
    await pickIdea();
    await screen.findByTestId("chat-open");
    await settle(h);
    expect(screen.queryByTestId("chat-open-failed")).toBeNull();
    expect(screen.getByTestId("chat-open")).toBeTruthy();
  });
  it("the first, then the second, then the first again while its write is out: one write for it, and it opens", async () => {
    stubWith(chat);
    await boot();
    const h = held((u, init) => OPEN(u, init) && String(init!.body).includes("library"), forward);
    await about("library");
    await waitFor(() => expect(h.release).toBeTypeOf("function"));
    const again = held((u, init) => OPEN(u, init) && !String(init!.body).includes("library"), forward);
    await pickIdea();
    await waitFor(() => expect(again.release).toBeTypeOf("function"));
    await about("library");
    await pause();
    expect(opens()).toBe(2);
    again.release!(); await pause();
    expect(screen.queryByTestId("chat-open")).toBeNull();
    h.release!();
    await screen.findByTestId("chat-open");
    expect(title()).toMatch(/library/i);
  });
  it("a choice replaced before the person was confirmed writes nothing", async () => {
    stubWith(chat);
    await boot();
    const h = held((u) => u === "/workbench/workspace/whoami", () => J({ subject_sub: chat.people.alice.sub, actor_sub: chat.people.alice.sub, name: "a" }));
    await about("library");
    await waitFor(() => expect(h.release).toBeTypeOf("function"));
    fireEvent.click(screen.getAllByTestId("chat-row").find((r) => r.getAttribute("data-room") === ids.rDoc)!);
    await screen.findByTestId("chat-open");
    await settle(h);
    expect(opens()).toBe(0);
  });
});
