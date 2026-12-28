// rwr-r4-home-chat round 7: every read that draws something on Chat, on the Ideas screen and in the shell has a number, and only the newest one of its
// kind may change what is on the screen, whether it succeeds, fails or runs out of time. An older read that ends late changes nothing: not the view, not a
// card, not the keyboard, not typed text. (Home's cards already follow this: useCard, home-failures.test.tsx.)
// Each answer held here is the one the server gave when the request was made, so a late success carries older content.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, renderHook, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { navigate } from "../src/lib/router";
import { SETTLE_DELAYS } from "../src/lib/lost-answer";
import { chatAskStore } from "../src/screens/chat/ask-store";
import { POLL_MS, useShellData, type Load } from "../src/lib/shell-data";
import { READ_LIMIT_MS } from "../src/components/failure/read-failure";
import { RESEARCH_POLL_MS } from "../src/screens/ideas/Ideas";
import { useCard } from "../src/screens/home/home-data";
import { createChatFake, plant } from "../e2e/chat-fake.mjs";
import { createFake as createIdeas } from "../e2e/ideas-fake.mjs";
import { advanceFake } from "./advance-fake";

const J = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
const DOWN = () => J({ error: "internal" }, 500);
let chat = createChatFake();
let ideasFake = createIdeas();
let ids: Record<string, string> = {};
let screenOf: "chat" | "ideas" = "chat";

type Held = { match: (u: string, m: string) => boolean; skip: number; unsent?: boolean; res: null | ((r: Response) => void); own: Response | null };
let holds: Held[] = [];
let answers: { match: (u: string, m: string) => boolean; make: () => Response }[] = [];
/** The next matching request (after `skip` more) is held. Its own answer is taken at once, so it is as old as the request. */
function hold(match: Held["match"], unsent = false, skip = 0) {
  const h: Held = { match, skip, unsent, res: null, own: null };
  holds.push(h);
  const reached = async () => { await waitFor(() => expect(h.res).toBeTypeOf("function")); };
  const send = async (r: Response) => { await act(async () => { h.res!(r); }); await pause(); };
  return {
    reached,
    fail: () => send(DOWN()),
    ok: () => send(h.own!),
    answer: (r: Response) => send(r),
    /** its own answer, changed: what an older read of older data would bring */
    older: async (change: (body: any) => unknown) => send(J(change(await h.own!.json()))),
    out: () => !!h.res,
  };
}
/** the next matching request fails at once */
const failNext = (match: Held["match"]) => { let used = false; answers.push({ match: (u, m) => !used && match(u, m) && (used = true), make: DOWN }); };

let signals: { url: string; signal?: AbortSignal | null }[] = [];
function stub() {
  setFetcher((u, init) => {
    signals.push({ url: u, signal: init?.signal });
    const m = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const i = answers.findIndex((a) => a.match(u, m));
    if (i >= 0) return Promise.resolve(answers[i].make());
    const answer = () => {
      if (u.startsWith("/workbench/documents/state")) return J({ id: ids.doc ?? "d1d1d1d1-0000-4000-8000-000000000001", path: "a.md" });
      if (u.startsWith("/workbench/contract/documents?")) return J({ documents: [{ path: "a.md", title: "Alpha socket doc" }] });
      const a = screenOf === "chat" ? chat.handle(m, u, body, "alice") : ideasFake.handle(m, u, body, "alice");
      return J(a.body, a.status);
    };
    const h = holds.find((x) => !x.res && x.match(u, m));
    if (h && h.skip-- <= 0) {
      holds = holds.filter((x) => x !== h);
      h.own = h.unsent ? DOWN() : answer(); // unsent: the request never reaches the server
      return new Promise<Response>((res) => { h.res = res; });
    }
    return Promise.resolve(answer());
  });
}
const get = (re: RegExp) => (u: string, m: string) => m === "GET" && re.test(u);
const WHO = get(/\/whoami$/);
const ROOMS = get(/^\/workbench\/rooms$/);
const room = (id: string) => (u: string, m: string) => m === "GET" && u === "/workbench/rooms/" + id;
const count = (match: Held["match"]) => requestLog().filter((r) => match(r.url, r.method)).length;
const posts = () => count((u, m) => m === "POST" && u === "/workbench/rooms");
const pause = () => act(async () => { await new Promise((r) => setTimeout(r, 25)); });

const q = (s: string) => document.querySelector<HTMLElement>(s);
const byId = (id: string) => q(`[data-testid="${id}"]`);
const rows = () => screen.queryAllByTestId("chat-row");
const row = (id: string) => rows().find((r) => r.getAttribute("data-room") === id)!;
const rowTitle = (id: string) => within(row(id)).getByTestId("chat-row-title").textContent;
const box = () => byId("compose-text") as HTMLInputElement;
const type = () => { box().focus(); fireEvent.change(box(), { target: { value: "half a question" } }); };
const untouched = (title: string) => {
  expect(byId("chat-open")).not.toBeNull();
  expect(byId("chat-open-card")).toBeNull();
  expect(byId("chat-open-loading")).toBeNull();
  expect(byId("head-title")!.textContent).toContain(title);
  expect(box().value).toBe("half a question");
  expect(document.activeElement).toBe(box());
};

async function boot() {
  window.history.pushState({}, "", "/chat");
  render(<App />);
  await screen.findByTestId("chat-list");
}
async function booted() {
  await boot();
  await waitFor(() => expect(rows().length).toBeGreaterThan(1));
  await waitFor(() => expect(rows().every((r) => !r.textContent!.includes("..."))).toBe(true));
  await pause();
}
const opened = async () => { await waitFor(() => expect(byId("chat-open")).not.toBeNull()); await pause(); };
const fake = () => vi.useFakeTimers({ shouldAdvanceTime: true });
const pass = async (ms: number) => { await act(async () => { await advanceFake(ms); }); };

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); holds = []; answers = []; signals = []; screenOf = "chat";
  chat = createChatFake(); ids = plant(chat) as Record<string, string>; ideasFake = createIdeas(); stub();
  SETTLE_DELAYS.ms = [0, 5, 5];
  window.localStorage.clear(); window.sessionStorage.clear(); window.history.pushState({}, "", "/");
});
afterEach(() => { cleanup(); vi.useRealTimers(); SETTLE_DELAYS.ms = [0, 2500, 6000]; });

// ── the open chat ──
type Older = { name: string; arm: () => Promise<ReturnType<typeof hold>> };
// each leaves an OLDER read of the chat rIdea out, then draws the chat with a newer one
const WAYS: Older[] = [
  { name: "the row clicked again while it opens", arm: async () => { const h = hold(room(ids.rIdea)); fireEvent.click(row(ids.rIdea)); await h.reached(); fireEvent.click(row(ids.rIdea)); return h; } },
  { name: "another chat and back", arm: async () => {
    const h = hold(room(ids.rIdea)); fireEvent.click(row(ids.rIdea)); await h.reached();
    fireEvent.click(row(ids.rLibrary)); await opened(); fireEvent.click(row(ids.rIdea)); return h;
  } },
  { name: "the card's Retry, then the row", arm: async () => {
    failNext(room(ids.rIdea)); fireEvent.click(row(ids.rIdea)); await waitFor(() => expect(byId("chat-open-card")).not.toBeNull());
    const h = hold(room(ids.rIdea)); fireEvent.click(within(byId("chat-open-card")!).getByTestId("fc-retry")); await h.reached();
    fireEvent.click(row(ids.rIdea)); return h;
  } },
];
describe("the open chat: an older read of it ends late", () => {
  for (const w of WAYS) {
    it(`${w.name}: the older read FAILS`, async () => {
      await booted();
      const h = await w.arm(); await opened(); type();
      await h.fail();
      untouched("ALPHA Plan");
    });
    it(`${w.name}: the older read runs out of TIME`, async () => {
      await booted(); fake();
      await w.arm(); await opened(); type();
      await pass(READ_LIMIT_MS + 1000);
      untouched("ALPHA Plan");
    });
    it(`${w.name}: the older read SUCCEEDS with what was true then`, async () => {
      await booted();
      const h = await w.arm(); await opened(); type();
      const named = rowTitle(ids.rIdea);
      await h.older((b) => ({ ...b, subject: { ...b.subject, title: "AN OLDER TITLE" } }));
      untouched("ALPHA Plan");
      expect(rowTitle(ids.rIdea)).toBe(named);
    });
  }
  for (const [name, how] of [["the chat asked for first", "A"], ["the same chat", "same"]] as const) {
    it(`a card's Retry that is still asking who is signed in reads nothing once ${name} was asked for again`, async () => {
      await booted();
      failNext(room(ids.rIdea)); fireEvent.click(row(ids.rIdea)); await waitFor(() => expect(byId("chat-open-card")).not.toBeNull());
      const who = hold(WHO); fireEvent.click(within(byId("chat-open-card")!).getByTestId("fc-retry")); await who.reached();
      const next = how === "A" ? ids.rLibrary : ids.rIdea;
      const h = hold(room(next)); fireEvent.click(row(next)); await h.reached();
      const reads = count(room(ids.rIdea));
      await who.ok();
      expect(count(room(ids.rIdea))).toBe(reads);
      await h.ok();
      await opened();
    });
  }
});

// a read that is older changes no card: the "may or may not have been added" card keeps what the newest check found
describe("the open chat: an older read ends beside the card of a question with no answer", () => {
  const note = () => byId("compose-problem")?.textContent ?? "";
  async function lost() {
    failNext((u, m) => m === "POST" && u.endsWith("/chat"));
    fireEvent.change(box(), { target: { value: "did it land" } });
    fireEvent.click(screen.getByTestId("compose-send"));
    await waitFor(() => expect(note()).toMatch(/not in it|not there|yet/i));
    await pause();
  }
  for (const [name, arm] of [
    ["a read of the open chat", async () => {
      await booted();
      const h = hold(room(ids.rIdea)); fireEvent.click(row(ids.rIdea)); await h.reached(); fireEvent.click(row(ids.rIdea)); await opened(); return h;
    }],
    ["the list's title read", async () => {
      const h = hold(room(ids.rIdea)); await boot(); await h.reached(); await waitFor(() => expect(row(ids.rIdea)).toBeTruthy()); fireEvent.click(row(ids.rIdea)); await opened(); return h;
    }],
  ] as const) {
    it(name, async () => {
      const h = await arm();
      await lost();
      const before = note(), thread = byId("msgs")!.textContent;
      await h.ok();
      expect(note()).toBe(before);
      expect(byId("msgs")!.textContent).toBe(thread);
    });
  }
  const back = async () => { fireEvent.click(row(ids.rLibrary)); await opened(); fireEvent.click(row(ids.rIdea)); await opened(); };
  const checkAgain = () => fireEvent.click(within(byId("compose-problem")!).getByRole("button", { name: /check again/i }));
  async function checking() {
    await booted(); fireEvent.click(row(ids.rIdea)); await opened();
    await lost();
    const h = hold(room(ids.rIdea)); checkAgain(); await h.reached();
    await back();
    return h;
  }
  it("a Check again that FAILS after the chat was read again says nothing about it", async () => {
    const h = await checking(); const before = note();
    await h.fail(); await pause();
    expect(note()).toBe(before);
  });
  it("a Check again that SUCCEEDS late, without the question, says nothing about it", async () => {
    const h = await checking(); const before = note();
    await h.ok();
    expect(note()).toBe(before);
  });
  it("a Check again that ends late WITH the question still says it is there", async () => {
    const h = await checking();
    await h.older((b) => ({ ...b, entries: [...b.entries, { id: "late-1", seq: 999, kind: "user", body: "did it land", context: [], meta: {}, created_at: new Date(Date.now() + 1000).toISOString() }] }));
    expect(byId("compose-problem")).toBeNull();
    expect(box().value).toBe("");
  });
  it("a read of the open chat that was out when the check after a lost answer began", async () => {
    await booted(); fireEvent.click(row(ids.rIdea)); await opened();
    const post = hold((u, m) => m === "POST" && u.endsWith("/chat"), true);
    fireEvent.change(box(), { target: { value: "did it land" } }); fireEvent.click(screen.getByTestId("compose-send")); await post.reached();
    fireEvent.click(row(ids.rLibrary)); await opened();
    const h = hold(room(ids.rIdea)); fireEvent.click(row(ids.rIdea)); await h.reached();
    await post.fail(); await pause(); // the check after it reads the chat and does not find the question
    await h.ok(); await opened(); // the older read draws the chat (it is the newest read of the VIEW) and tells the card nothing
    expect(note()).toMatch(/read it just now|not in it|not there|yet/i);
  });
  it("a read of the open chat that was out when Check again was pressed", async () => {
    await booted(); fireEvent.click(row(ids.rIdea)); await opened();
    await lost();
    fireEvent.click(row(ids.rLibrary)); await opened();
    const h = hold(room(ids.rIdea)); fireEvent.click(row(ids.rIdea)); await h.reached();
    fireEvent.click(row(ids.rLibrary)); await opened();
    fireEvent.click(row(ids.rIdea)); await opened();
    fireEvent.click(within(byId("compose-problem")!).getByRole("button", { name: /check again/i }));
    await waitFor(() => expect(note()).toMatch(/not in it|not there|yet/i));
    const before = note();
    await h.ok();
    expect(note()).toBe(before);
  });
});

// ── the titles in the list ──
describe("the list's title reads", () => {
  async function namedByOpen() {
    const h = hold(room(ids.rIdea)); await boot(); await h.reached(); await waitFor(() => expect(row(ids.rIdea)).toBeTruthy());
    fireEvent.click(row(ids.rIdea)); await opened();
    expect(rowTitle(ids.rIdea)).toBe("ALPHA Plan the CPU upgrade");
    return h;
  }
  it("an older one that FAILS leaves the title the open chat's read gave", async () => {
    const h = await namedByOpen(); await h.fail();
    expect(rowTitle(ids.rIdea)).toBe("ALPHA Plan the CPU upgrade");
  });
  it("an older one that SUCCEEDS with an older title leaves it too", async () => {
    const h = await namedByOpen(); await h.older((b) => ({ ...b, subject: { ...b.subject, title: "AN OLDER TITLE" } }));
    expect(rowTitle(ids.rIdea)).toBe("ALPHA Plan the CPU upgrade");
  });
  it("an older one that FAILS while the open chat's read is still out: the fallback, then the good title", async () => {
    const h = hold(room(ids.rIdea)); await boot(); await h.reached(); await waitFor(() => expect(row(ids.rIdea)).toBeTruthy());
    const open = hold(room(ids.rIdea)); fireEvent.click(row(ids.rIdea)); await open.reached();
    await h.fail();
    expect(rowTitle(ids.rIdea)).toBe("");
    await open.ok();
    expect(rowTitle(ids.rIdea)).toBe("ALPHA Plan the CPU upgrade");
  });
  it("there is never a second title read of a chat while one is out", async () => {
    const h = hold(room(ids.rIdea)); await boot(); await h.reached(); await waitFor(() => expect(rows().length).toBeGreaterThan(1));
    answers.push({ match: ROOMS, make: () => { const a = chat.handle("GET", "/workbench/rooms", undefined, "alice"); return J({ rooms: a.body.rooms.filter((r: any) => r.id !== ids.rDoc) }); } });
    fireEvent.click(screen.getByTestId("new-chat")); fireEvent.click(await screen.findByTestId("about-library"));
    await waitFor(() => expect(row(ids.rDoc)).toBeUndefined()); await pause();
    expect(count(room(ids.rIdea))).toBe(1);
  });
});

// Round 8 (test 7 D1): a row's title ends in a title, the fallback label or "No longer available", whichever read settles last and in whatever order;
// a later good title wins.
describe("a chat row's title, in every order of the two reads that can give it", () => {
  const GOOD = "ALPHA Plan the CPU upgrade";
  const GONE = () => J({ error: "no such room" }, 404);
  type End = "ok" | "fails" | "refused";
  async function both() {
    const title = hold(room(ids.rIdea)); await boot(); await title.reached(); await waitFor(() => expect(row(ids.rIdea)).toBeTruthy());
    const screenRead = hold(room(ids.rIdea)); fireEvent.click(row(ids.rIdea)); await screenRead.reached();
    return { title, screenRead };
  }
  const end = (h: ReturnType<typeof hold>, how: End) => (how === "ok" ? h.ok() : how === "fails" ? h.fail() : h.answer(GONE()));
  for (const where of ["on the chat", "gone to another chat"] as const) {
    for (const a of ["ok", "fails", "refused"] as End[]) {
      for (const b of ["ok", "fails", "refused"] as End[]) {
        for (const first of ["title", "screen"] as const) {
          it(`${where}: the title read ${a}, the chat's read ${b}, ${first} first`, async () => {
            const { title, screenRead } = await both();
            if (where !== "on the chat") { fireEvent.click(row(ids.rLibrary)); await opened(); }
            if (first === "title") { await end(title, a); await end(screenRead, b); } else { await end(screenRead, b); await end(title, a); }
            const want = a === "ok" || b === "ok" ? [GOOD] : a === "refused" ? ["No longer available"] : [""];
            expect(want).toContain(rowTitle(ids.rIdea));
          });
        }
      }
    }
  }
  it("a later read's good title wins over the one the list's read gave", async () => {
    const { title, screenRead } = await both(); fireEvent.click(row(ids.rLibrary)); await opened();
    await title.ok();
    await screenRead.older((x) => ({ ...x, subject: { ...x.subject, title: "THE LATER TITLE" } }));
    expect(rowTitle(ids.rIdea)).toBe("THE LATER TITLE");
  });
  it("an earlier read's title, arriving after a later one failed, replaces the fallback", async () => {
    const { title, screenRead } = await both(); await title.fail();
    fireEvent.click(row(ids.rLibrary)); await opened();
    failNext(room(ids.rIdea)); fireEvent.click(row(ids.rIdea)); await waitFor(() => expect(byId("chat-open-card")).not.toBeNull());
    await screenRead.ok();
    expect(rowTitle(ids.rIdea)).toBe(GOOD);
  });
});

describe("the open chat: a read given up at the time limit", () => {
  it("hands the thread nothing when its answer arrives anyway", async () => {
    await booted(); fake();
    const h = hold(room(ids.rIdea)); fireEvent.click(row(ids.rIdea)); await h.reached();
    await pass(READ_LIMIT_MS + 1000);
    expect(byId("chat-open-card")).not.toBeNull();
    await h.older((x) => ({ ...x, entries: [...x.entries, { id: "late-1", seq: 999, kind: "user", body: "too late", context: [], meta: {}, created_at: new Date().toISOString() }] }));
    expect(chatAskStore(chat.people.alice.sub, ids.rIdea).get().entries.map((e) => e.id)).not.toContain("late-1");
  });
});

// ── the list of chats ──
describe("the list of chats: an older read of it ends late", () => {
  const another = async () => { fireEvent.click(screen.getByTestId("new-chat")); fireEvent.click(await screen.findByTestId("about-library")); };
  async function twoOut() {
    const first = hold(ROOMS); await boot(); await first.reached();
    const second = hold(ROOMS); await another(); await second.reached();
    return { first, second };
  }
  it("it FAILS while the newer read is out: no card", async () => {
    const { first, second } = await twoOut();
    await first.fail();
    expect(byId("chat-list-failed")).toBeNull();
    expect(byId("chat-loading")).not.toBeNull();
    await second.ok();
    expect(rows().length).toBeGreaterThan(1);
  });
  it("it runs out of TIME while the newer read is out: no card", async () => {
    fake();
    const first = hold(ROOMS); await boot(); await first.reached();
    await pass(5000);
    const second = hold(ROOMS); await another(); await second.reached();
    await pass(READ_LIMIT_MS - 4000);
    expect(byId("chat-list-failed")).toBeNull();
    await second.ok();
    expect(rows().length).toBeGreaterThan(1);
  });
  it("it SUCCEEDS late with an older list: the newer list stays", async () => {
    const { first, second } = await twoOut();
    await second.ok();
    const n = rows().length;
    await first.older(() => ({ rooms: [] }));
    expect(rows().length).toBe(n);
  });
});

// ── the two lists of New chat ──
for (const [which, url, rowId, failed] of [
  ["idea", /^\/workbench\/contract\/ideas\?/, "about-idea-row", "about-ideas-failed"],
  ["run", /view=all/, "about-run-row", "about-runs-failed"],
] as const) {
  describe(`New chat, the ${which} list: an older read of it ends late`, () => {
    const pick = (w: string) => fireEvent.click(screen.getByTestId("about-" + w));
    const away = () => { pick(which === "idea" ? "run" : "idea"); pick(which); };
    async function start() { await booted(); fireEvent.click(screen.getByTestId("new-chat")); const h = hold(get(url)); pick(which); await h.reached(); return h; }
    const listed = async () => { await waitFor(() => expect(screen.queryAllByTestId(rowId).length).toBeGreaterThan(0)); return screen.queryAllByTestId(rowId).length; };
    it("it FAILS after the newer read listed them", async () => {
      const h = await start(); away(); const n = await listed();
      await h.fail();
      expect(byId(failed)).toBeNull();
      expect(screen.queryAllByTestId(rowId).length).toBe(n);
    });
    it("it runs out of TIME after the newer read listed them", async () => {
      await booted(); fake(); fireEvent.click(screen.getByTestId("new-chat")); const h = hold(get(url)); pick(which); await h.reached();
      away(); const n = await listed();
      await pass(READ_LIMIT_MS + 1000);
      expect(byId(failed)).toBeNull();
      expect(screen.queryAllByTestId(rowId).length).toBe(n);
    });
    it("it SUCCEEDS late with an older list", async () => {
      const h = await start(); away(); const n = await listed();
      await h.older((b) => (which === "idea" ? { ...b, ideas: [] } : { ...b, runs: [] }));
      expect(screen.queryAllByTestId(rowId).length).toBe(n);
    });
  });
}

// ── leaving /chat while a choice is out ──
describe("leaving /chat while a choice is out sends no POST", () => {
  it("during who-am-I", async () => {
    await booted(); fireEvent.click(screen.getByTestId("new-chat"));
    const who = hold(WHO); fireEvent.click(await screen.findByTestId("about-library")); await who.reached();
    const n = posts();
    act(() => navigate("/ideas")); await pause();
    await who.ok();
    expect(posts()).toBe(n);
    expect(window.location.pathname).toBe("/ideas");
  });
  it("during the document look-up", async () => {
    await booted(); fireEvent.click(screen.getByTestId("new-chat"));
    fireEvent.click(await screen.findByTestId("about-document"));
    fireEvent.change(await screen.findByTestId("picker-q"), { target: { value: "doc" } });
    fireEvent.click(await waitFor(() => within(screen.getByTestId("picker-list")).getByRole("option", { name: /Alpha socket doc/ })));
    const look = hold(get(/^\/workbench\/documents\/state/)); fireEvent.click(screen.getByTestId("picker-ok")); await look.reached();
    const n = posts(), who = count(WHO);
    act(() => navigate("/ideas")); await pause();
    await look.ok();
    expect(posts()).toBe(n);
    expect(count(WHO)).toBe(who);
    expect(window.location.pathname).toBe("/ideas");
  });
});

// ── the Ideas screen ──
const LIST = get(/^\/workbench\/contract\/ideas\?/);
const DETAIL = get(/^\/workbench\/contract\/ideas\/[^/?]+$/);
const RESEARCH = get(/\/research$/);
const ideaRows = () => screen.queryAllByTestId("idea-row");
async function ideasScreen() {
  screenOf = "ideas";
  window.history.pushState({}, "", "/ideas"); render(<App />);
}
async function capture(text: string) {
  fireEvent.click(screen.getByTestId("capture-open"));
  fireEvent.change(screen.getByTestId("capture-text"), { target: { value: text } });
  fireEvent.click(screen.getByTestId("capture-save"));
}
const sub = () => ideasFake.people.alice.sub;
const two = () => { ideasFake.addIdea(sub(), { title: "First idea", summary: "one", status: "new" }); ideasFake.addIdea(sub(), { title: "Second idea", summary: "two", status: "new" }); };

describe("the Ideas list: an older read of it ends late", () => {
  async function twoOut() {
    two(); const first = hold(LIST); await ideasScreen(); await first.reached();
    const second = hold(LIST); await capture("a third thought"); await second.reached();
    return { first, second };
  }
  it("it FAILS while the newer read is out: no card", async () => {
    const { first, second } = await twoOut();
    await first.fail();
    expect(byId("ideas-failed")).toBeNull();
    await second.ok();
    expect(ideaRows().length).toBe(3);
  });
  it("it runs out of TIME while the newer read is out: no card", async () => {
    fake(); two(); const first = hold(LIST); await ideasScreen(); await first.reached();
    await pass(5000);
    const second = hold(LIST); await capture("a third thought"); await second.reached();
    await pass(READ_LIMIT_MS - 4000);
    expect(byId("ideas-failed")).toBeNull();
    await second.ok();
    expect(ideaRows().length).toBe(3);
  });
  it("the older read is aborted when the newer one starts (it holds no connection)", async () => {
    await twoOut();
    const reads = signals.filter((x) => /\/contract\/ideas\?/.test(x.url));
    expect(reads.map((x) => x.signal?.aborted)).toEqual([true, false]);
  });
  it("it SUCCEEDS late with the older list: the newer list stays", async () => {
    const { first, second } = await twoOut();
    await second.ok();
    await first.ok();
    expect(ideaRows().length).toBe(3);
  });
});

describe("the open idea: an older read of it ends late", () => {
  const title = () => byId("idea-title")?.textContent;
  async function open() { two(); await ideasScreen(); await screen.findByTestId("idea-view"); await pause(); }
  const again = async () => { fireEvent.click(screen.getByTestId("act-research")); await pause(); await pause(); };
  for (const [name, end] of [["FAILS", (h: any) => h.fail()], ["SUCCEEDS late with older content", (h: any) => h.older((b: any) => ({ ...b, title: "AN OLDER TITLE" }))]] as const) {
    it(`the idea's own read ${name}`, async () => {
      await open(); const was = title();
      const h = hold(DETAIL); await again(); await h.reached();
      await again();
      await end(h);
      expect(byId("idea-failed")).toBeNull();
      expect(title()).toBe(was);
    });
  }
  for (const [name, end] of [["FAILS", (h: any) => h.fail()], ["SUCCEEDS late with older content", (h: any) => h.older(() => ({ state: "none", jobs: [] }))]] as const) {
    it(`the research read ${name}`, async () => {
      await open();
      const h = hold(RESEARCH); await again(); await h.reached();
      await again();
      const line = byId("research-state")!.textContent;
      await end(h);
      expect(byId("research-state")?.textContent).toBe(line);
    });
  }
  it("the newer research read after a write FAILS and the older one SUCCEEDS: the line is there", async () => {
    await open();
    const h = hold(RESEARCH); await again(); await h.reached();
    failNext(RESEARCH); await again();
    await h.ok();
    expect(byId("research-state")?.textContent).toMatch(/queued/i);
  });
  it("a research read that FAILS leaves the line that was there", async () => {
    await open(); await again();
    const was = byId("research-state")!.textContent;
    failNext(RESEARCH); await again();
    expect(byId("research-state")?.textContent).toBe(was);
  });
  it("a new document's older address, read late, does not take the person there", async () => {
    await open();
    const was = title();
    fireEvent.click(ideaRows().find((r) => r.textContent!.includes(was!))!); // chosen, so it stays the open one when creating its document moves it
    const address = get(/^\/workbench\/documents\/state/);
    const h = hold(address), reread = hold(DETAIL);
    fireEvent.click(screen.getByTestId("act-document")); await h.reached(); await reread.reached(); await pause();
    failNext(address); fireEvent.click(screen.getByTestId("act-document")); await pause(); await pause();
    expect(document.body.textContent).toContain("Document created. Open it from Documents.");
    expect(title()).toBe(was); // the same idea's view is still on screen
    await h.ok();
    expect(window.location.pathname).toBe("/ideas");
  });
  it("a poll that ends after a newer read changes nothing", async () => {
    fake(); await open(); await again();
    const poll = hold(RESEARCH); await pass(RESEARCH_POLL_MS); await poll.reached();
    answers.push({ match: RESEARCH, make: () => J({ state: "refused", jobs: [] }) });
    await again();
    const line = byId("research-state")!.textContent;
    await poll.ok();
    expect(byId("research-state")!.textContent).toBe(line);
  });
  it("one poll is out at a time, and a poll that hangs is given up", async () => {
    fake(); await open(); await again();
    const poll = hold(RESEARCH); await pass(RESEARCH_POLL_MS); await poll.reached();
    const n = count(RESEARCH);
    await pass(RESEARCH_POLL_MS * 3);
    expect(count(RESEARCH)).toBe(n);
    await pass(READ_LIMIT_MS);
    expect(count(RESEARCH)).toBeGreaterThan(n);
  });
  it("the address of a new document, read late, does not take the person away from where they went", async () => {
    await open(); const was = title();
    const h = hold(get(/^\/workbench\/documents\/state/)); fireEvent.click(screen.getByTestId("act-document")); await h.reached();
    fireEvent.click(ideaRows().find((r) => !r.textContent!.includes(was!))!); await pause();
    await h.ok();
    expect(window.location.pathname).toBe("/ideas");
    expect(document.body.textContent).toContain("Document created. Open it from Documents.");
  });
});

// ── who is signed in (the shell's poll, which Home, Chat and Ideas are drawn for) ──
describe("the shell's who-am-I: an older poll ends late", () => {
  const who = (s: string) => ({ who: { subject: s, name: s }, whoDone: true });
  async function polls() {
    const emits: Parameters<Load>[0][] = [];
    const load: Load = (emit) => { emits.push(emit); return new Promise(() => {}); };
    vi.useFakeTimers();
    const h = renderHook(() => useShellData(load));
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
    expect(emits.length).toBe(2);
    return { emits, h };
  }
  it("SUCCEEDS with another person after a newer poll answered: the newer person stays", async () => {
    const { emits, h } = await polls();
    act(() => emits[1](who("alice"))); act(() => emits[0](who("bob")));
    expect(h.result.current.who?.subject).toBe("alice");
  });
  it("FAILS after a newer poll answered: the newer person stays", async () => {
    const { emits, h } = await polls();
    act(() => emits[1](who("alice"))); act(() => emits[0]({ who: null, whoDone: true }));
    expect(h.result.current.who?.subject).toBe("alice");
  });
  // Round 8 (test 7 D2): newness is for the PERSON, not per key.
  async function three() {
    const x = await polls();
    act(() => x.emits[0]({ ...who("alice"), running: { n: 7, more: false } }));
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
    expect(x.emits.length).toBe(3);
    return x;
  }
  it("after a newer poll says signed out, an older who-am-I does not put the person back", async () => {
    const { emits, h } = await three();
    act(() => emits[2]({ signedOut: true }));
    expect(h.result.current.who).toBeNull();
    act(() => emits[1](who("alice"))); act(() => emits[1]({ running: { n: 7, more: false } }));
    expect(h.result.current.who).toBeNull();
    expect(h.result.current.running).toBeUndefined();
  });
  it("after a newer poll says another person, an older poll's other keys do not draw", async () => {
    const { emits, h } = await three();
    act(() => emits[2](who("bob")));
    expect(h.result.current.running).toBeUndefined();
    act(() => emits[1]({ running: { n: 7, more: false }, failedJobs: { n: 3, more: false }, cleanup: { n: 2, more: false }, logout: "/alice-out", defaultSubject: true }));
    expect(h.result.current.who?.subject).toBe("bob");
    expect([h.result.current.running, h.result.current.failedJobs, h.result.current.cleanup, h.result.current.logout, h.result.current.defaultSubject]).toEqual([undefined, undefined, undefined, undefined, false]);
    act(() => emits[2]({ running: { n: 1, more: false } }));
    expect(h.result.current.running).toEqual({ n: 1, more: false });
  });
  it("the END of an older load draws nothing a newer poll made old", async () => {
    const ends: ((d: any) => void)[] = [], emits: Parameters<Load>[0][] = [];
    const load: Load = (emit) => { emits.push(emit); return new Promise((res) => { ends.push(res); }); };
    vi.useFakeTimers();
    const h = renderHook(() => useShellData(load));
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
    act(() => emits[1](who("alice")));
    await act(async () => { ends[0]({ loaded: true, ...who("bob"), defaultSubject: false, running: { n: 9, more: false } }); });
    expect(h.result.current.who?.subject).toBe("alice");
  });
  it("an older poll that answers before the newer one is heard (a server slower than the poll is not starved)", async () => {
    const { emits, h } = await polls();
    act(() => emits[0](who("alice")));
    expect(h.result.current.who?.subject).toBe("alice");
    act(() => emits[1](who("bob")));
    expect(h.result.current.who?.subject).toBe("bob");
  });
});

// ── reads that already had their number (or its equal) before this round, held to the same rule ──
describe("Home's cards (useCard): an older read ends late", () => {
  type P = { ok: (v: string) => void; no: () => void };
  async function twoOut() {
    const out: P[] = [];
    const read = () => new Promise<string>((ok, no) => { out.push({ ok, no: () => no(new Error("x")) }); });
    const h = renderHook(() => useCard(read));
    act(() => { void h.result.current[1](); });
    expect(out.length).toBe(2);
    return { out, data: () => h.result.current[0] };
  }
  const ok = (data: string) => ({ state: "ok", data });
  it("it FAILS after the newer one", async () => {
    const { out, data } = await twoOut();
    await act(async () => { out[1].ok("new"); }); await act(async () => { out[0].no(); });
    expect(data()).toEqual(ok("new"));
  });
  it("it runs out of TIME while the newer one is out", async () => {
    vi.useFakeTimers();
    const out: P[] = [];
    const read = () => new Promise<string>((ok, no) => { out.push({ ok, no: () => no(new Error("x")) }); });
    const h = renderHook(() => useCard(read));
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    act(() => { void h.result.current[1](); });
    await act(async () => { await vi.advanceTimersByTimeAsync(READ_LIMIT_MS - 4000); });
    expect(h.result.current[0]).toEqual({ state: "loading" });
  });
  it("it SUCCEEDS late with older data", async () => {
    const { out, data } = await twoOut();
    await act(async () => { out[1].ok("new"); }); await act(async () => { out[0].ok("old"); });
    expect(data()).toEqual(ok("new"));
  });
});

describe("the picker's search: the search for fewer letters ends late", () => {
  async function typed() {
    await booted(); fireEvent.click(screen.getByTestId("new-chat")); fireEvent.click(await screen.findByTestId("about-source"));
    const h = hold(get(/^\/workbench\/contract\/search\?q=so&/));
    fireEvent.change(await screen.findByTestId("picker-q"), { target: { value: "so" } }); await h.reached();
    fireEvent.change(screen.getByTestId("picker-q"), { target: { value: "socket" } });
    const list = () => screen.queryByTestId("picker-list")?.textContent ?? "";
    await waitFor(() => expect(list()).toMatch(/socket/i)); await pause();
    return { h, list };
  }
  it("it FAILS", async () => {
    const { h, list } = await typed(); const was = list(), all = byId("picker")!.textContent;
    await h.fail();
    expect(list()).toBe(was);
    expect(byId("picker")!.textContent).toBe(all);
  });
  it("it SUCCEEDS with what it found", async () => {
    const { h, list } = await typed(); const was = list();
    await h.older(() => ({ results: [] }));
    expect(list()).toBe(was);
  });
});

describe("the question \"which document\": the search for fewer letters ends late", () => {
  const found = (title: string) => J({ documents: [{ path: title + ".md", title }] });
  async function typed() {
    await booted(); fireEvent.click(row(ids.rLibrary)); await opened();
    if (screen.queryAllByTestId("used-tick").length === 0) {
      fireEvent.change(box(), { target: { value: "socket" } }); fireEvent.click(screen.getByTestId("compose-send"));
    }
    await waitFor(() => expect(screen.queryAllByTestId("used-tick").length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByTestId("used-tick")[0]);
    fireEvent.click(screen.getByTestId("act-refs"));
    await screen.findByTestId("used-ask"); await pause();
    const docs = get(/^\/workbench\/contract\/documents\?limit=/); // the search reads the list and filters it here
    const h = hold(docs);
    fireEvent.change(screen.getByTestId("used-ask-search"), { target: { value: "al" } }); await h.reached();
    answers.push({ match: docs, make: () => found("Alpha, the newer one") });
    fireEvent.change(screen.getByTestId("used-ask-search"), { target: { value: "alp" } });
    await waitFor(() => expect(byId("used-radios")!.textContent).toContain("Alpha, the newer one"));
    return h;
  }
  it("it FAILS", async () => {
    const h = await typed(); const was = byId("used-radios")!.textContent;
    await h.fail();
    expect(byId("used-radios")!.textContent).toBe(was);
  });
  it("it SUCCEEDS with what it found", async () => {
    const h = await typed(); const was = byId("used-radios")!.textContent;
    await h.older(() => ({ documents: [{ path: "old.md", title: "Alpha, the older one" }] }));
    expect(byId("used-radios")!.textContent).toBe(was);
  });
});
