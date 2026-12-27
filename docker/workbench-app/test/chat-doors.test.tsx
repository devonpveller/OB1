// rwr-r4-home-chat round 6: EVERY way to choose a chat is one numbered choice with one ending. The table is generated: each door, at each request it waits on,
// against a newer choice, New chat, Back, a failure, the time limit, the same chat, another person signing in, and where the keyboard ends.
//   The latest wins. An abandoned choice sends no further POST and takes nobody anywhere. A finished one takes its waiting line or card away, whether or not
//   the address changes. The keyboard goes to the open chat (its row), or the card's Retry, unless the person holds it elsewhere.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { navigate } from "../src/lib/router";
import { SETTLE_DELAYS } from "../src/lib/lost-answer";
import { createChatFake, plant } from "../e2e/chat-fake.mjs";
import { advanceFake } from "./advance-fake";

const J = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
let fake = createChatFake();
let ids: Record<string, string> = {};

type Stage = "lookup" | "who" | "post" | "get";
const MATCH: Record<Stage, (u: string, m: string) => boolean> = {
  lookup: (u) => u.startsWith("/workbench/documents/state"),
  who: (u) => u.endsWith("/whoami"),
  post: (u, m) => u === "/workbench/rooms" && m === "POST",
  get: (u, m) => /^\/workbench\/rooms\/[^/?]+$/.test(u) && m === "GET",
};
const OTHER_DOC = "bbbbbbbb-0000-4000-8000-000000000002";
/** the next request of a stage (after `skip` more of them) is held, or answered badly; every other request is answered at once */
type Trap = { stage: Stage; skip: number; how: "hold" | "holdfail" | "fail" | "bob"; go: null | (() => void) };
let traps: Trap[] = [];
let opened: string[] = []; // the room id each POST that reached the server answered with
function trap(stage: Stage, how: Trap["how"], skip = 0): Trap {
  const t: Trap = { stage, skip, how, go: null };
  traps.push(t);
  return t;
}
function stub() {
  setFetcher((u, init) => {
    const m = (init?.method ?? "GET").toUpperCase();
    const answer = (): Response => {
      if (u.startsWith("/workbench/contract/documents?")) return J({ documents: [{ path: "a.md", title: "Alpha socket doc" }] });
      if (u.startsWith("/workbench/documents/state")) return J({ id: decodeURIComponent(u).includes("a.md") ? ids.doc : OTHER_DOC, path: "a.md" });
      const a = fake.handle(m, u, init?.body ? JSON.parse(String(init.body)) : undefined, "alice");
      if (MATCH.post(u, m)) opened.push(a.body?.room?.id);
      return J(a.body, a.status);
    };
    const t = traps.find((x) => MATCH[x.stage](u, m));
    if (t && t.skip-- <= 0) {
      traps = traps.filter((x) => x !== t);
      if (t.how === "fail") return Promise.resolve(J({ error: "internal" }, 500));
      if (t.how === "bob") return Promise.resolve(J({ subject_sub: fake.people.bob.sub, actor_sub: fake.people.bob.sub, name: "b" }));
      return new Promise<Response>((res) => { t.go = () => res(t.how === "holdfail" ? J({ error: "internal" }, 500) : answer()); });
    }
    return Promise.resolve(answer());
  });
}
const q = (s: string) => document.querySelector<HTMLElement>(s);
const byId = (id: string) => q(`[data-testid="${id}"]`);
const room = () => new URLSearchParams(window.location.search).get("room");
const rows = () => screen.queryAllByTestId("chat-row");
const row = (id: string) => rows().find((r) => r.getAttribute("data-room") === id)!;
const focused = () => {
  const a = document.activeElement as HTMLElement | null;
  if (!a || a === document.body) return "BODY";
  return a.getAttribute("data-testid") + (a.getAttribute("data-room") ? ":" + a.getAttribute("data-room") : "");
};
const posts = () => requestLog().filter((r) => r.method === "POST" && r.url === "/workbench/rooms").length;
const pause = () => act(async () => { await new Promise((r) => setTimeout(r, 25)); });
const reached = async (t: Trap) => { await waitFor(() => expect(t.go).toBeTypeOf("function")); };
const release = async (t: Trap) => { await act(async () => { t.go!(); }); await pause(); };
const waiting = () => byId("chat-open-loading");
const openCard = () => byId("chat-open-card");

async function boot() {
  window.history.pushState({}, "", "/chat");
  render(<App />);
  await screen.findByTestId("chat-list");
  await waitFor(() => expect(screen.queryByTestId("chat-loading")).toBeNull());
}
async function openChat(id: string) {
  fireEvent.click(row(id));
  await waitFor(() => expect(byId("chat-open")).not.toBeNull());
  await pause();
}
async function picker(which: string) {
  fireEvent.click(screen.getByTestId("new-chat"));
  fireEvent.click(await screen.findByTestId("about-" + which));
}
async function inList(testid: string, text: string) {
  return waitFor(() => {
    const b = screen.getAllByTestId(testid).find((x) => x.textContent!.includes(text));
    expect(b).toBeTruthy();
    return b!;
  });
}
async function option(query: string, text: string) {
  fireEvent.change(await screen.findByTestId("picker-q"), { target: { value: query } });
  const o = await waitFor(() => {
    const x = within(screen.getByTestId("picker-list")).getAllByRole("option").find((e) => e.textContent!.includes(text));
    expect(x).toBeTruthy();
    return x!;
  });
  fireEvent.click(o);
  return screen.getByTestId("picker-ok");
}
async function search() {
  if (!byId("chat-open")) await openChat(ids.rLibrary);
  fireEvent.click(screen.getByTestId("mode-search"));
  fireEvent.change(screen.getByTestId("compose-text"), { target: { value: "socket" } });
  fireEvent.click(screen.getByTestId("compose-send"));
}

// ── the doors: `arm` brings the screen to the point of choosing and returns the act that chooses ──
type Door = { name: string; target: () => string; stages: Stage[]; arm: () => Promise<() => void> };
const click = (el: HTMLElement) => () => { el.focus(); fireEvent.click(el); };
const DOORS: Door[] = [
  { name: "The library", target: () => ids.rLibrary, stages: ["who", "post"], arm: async () => { fireEvent.click(screen.getByTestId("new-chat")); return click(await screen.findByTestId("about-library")); } },
  { name: "An idea", target: () => ids.rIdea, stages: ["who", "post"], arm: async () => { await picker("idea"); return click(await inList("about-idea-row", "ALPHA Plan")); } },
  { name: "A research run", target: () => ids.rSession, stages: ["who", "post"], arm: async () => { await picker("run"); return click(await inList("about-run-row", "ALPHA Which CPUs")); } },
  { name: "A source (picker)", target: () => ids.rSource, stages: ["who", "post"], arm: async () => { await picker("source"); return click(await option("socket", "Socket")); } },
  { name: "A document (picker)", target: () => ids.rDoc, stages: ["lookup", "who", "post"], arm: async () => { await picker("document"); return click(await option("doc", "Alpha socket doc")); } },
  { name: "A source (search hit)", target: () => ids.rSource, stages: ["who", "post"], arm: async () => { await search(); return click((await screen.findAllByTestId("hit-chat"))[0]); } },
  { name: "A document (search hit)", target: () => ids.rDoc, stages: ["lookup", "who", "post"], arm: async () => { await search(); return click(await screen.findByTestId("doc-hit-chat")); } },
  { name: "?about=", target: () => ids.rLibrary, stages: ["who", "post"], arm: async () => () => { act(() => navigate("/chat?about=library")); } },
];

/** a box the person is using while something is out */
function elsewhere(): HTMLInputElement {
  const i = document.createElement("input");
  i.setAttribute("data-testid", "elsewhere");
  document.body.appendChild(i);
  i.focus();
  return i;
}
const blurred = () => (document.activeElement as HTMLElement | null)?.blur?.(); // a browser drops the focus of a button that is removed or disabled; this DOM keeps it

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); traps = []; opened = [];
  fake = createChatFake(); ids = plant(fake) as Record<string, string>; stub();
  SETTLE_DELAYS.ms = [0, 5, 5];
  window.localStorage.clear(); window.sessionStorage.clear(); window.history.pushState({}, "", "/");
});
afterEach(() => { cleanup(); document.querySelectorAll('[data-testid="elsewhere"]').forEach((e) => e.remove()); vi.useRealTimers(); SETTLE_DELAYS.ms = [0, 2500, 6000]; });

const arrived = async (id: string) => {
  await waitFor(() => expect(byId("chat-open")).not.toBeNull());
  await pause();
  expect(room()).toBe(id);
  expect(waiting()).toBeNull();
  expect(openCard()).toBeNull();
  expect(byId("about")).toBeNull();
};

describe.each(DOORS)("door: $name", (door) => {
  it("finishes: the chat it chose is open, nothing waits, the keyboard is on its row", async () => {
    await boot();
    const choose = await door.arm();
    choose(); blurred();
    await arrived(door.target());
    expect(focused()).toBe("chat-row:" + door.target());
  });
  it("finishes on the chat ALREADY open: the waiting line goes and the chat is drawn", async () => {
    await boot();
    await openChat(door.target());
    const choose = await door.arm();
    choose(); blurred();
    await arrived(door.target());
    if (!door.name.startsWith("?")) expect(focused()).toBe("chat-row:" + door.target());
  });

  describe.each(door.stages)("while the %s is out", (stage) => {
    async function out(how: Trap["how"] = "hold") {
      await boot();
      const choose = await door.arm();
      const t = trap(stage, how);
      choose(); blurred();
      if (how.startsWith("hold")) await reached(t);
      return t;
    }
    const sentBefore = stage === "post" ? 1 : 0;

    it("a chat picked in the list is newer: the old one sends nothing more and takes nobody anywhere", async () => {
      const t = await out();
      fireEvent.click(row(ids.rChoice));
      await arrived(ids.rChoice);
      await release(t);
      expect(room()).toBe(ids.rChoice);
      expect(posts()).toBe(sentBefore);
      expect(waiting()).toBeNull();
      expect(openCard()).toBeNull();
    });
    it("a chat picked in the list is newer also than a failure that comes later: no card", async () => {
      const t = await out("holdfail");
      fireEvent.click(row(ids.rChoice));
      await arrived(ids.rChoice);
      await release(t);
      expect(openCard()).toBeNull();
      expect(byId("chat-open")).not.toBeNull();
      expect(room()).toBe(ids.rChoice);
    });
    it("another subject chosen is newer, and only it opens", async () => {
      const t = await out();
      if (door.name === "The library" || door.name === "?about=") { await picker("run"); fireEvent.click(await inList("about-run-row", "ALPHA Which CPUs")); }
      else { fireEvent.click(screen.getByTestId("new-chat")); fireEvent.click(await screen.findByTestId("about-library")); }
      const want = door.name === "The library" || door.name === "?about=" ? ids.rSession : ids.rLibrary;
      await arrived(want);
      await release(t);
      expect(room()).toBe(want);
      expect(posts()).toBe(sentBefore + 1);
      expect(openCard()).toBeNull();
    });
    it("New chat is newer: the subjects stay open and nothing opens behind them", async () => {
      const t = await out();
      const before = window.location.search;
      fireEvent.click(screen.getByTestId("new-chat"));
      await release(t);
      expect(byId("about")).not.toBeNull();
      expect(window.location.search).toBe(before);
      expect(posts()).toBe(sentBefore);
      expect(waiting()).toBeNull();
      expect(openCard()).toBeNull();
    });
    it("Back is newer", async () => {
      const t = await out();
      act(() => navigate("/chat?room=" + ids.rChoice));
      await arrived(ids.rChoice);
      await release(t);
      expect(room()).toBe(ids.rChoice);
      expect(posts()).toBe(sentBefore);
      expect(openCard()).toBeNull();
    });
    it("the page is reset (signed out and in again): nothing of the old choice is left or sent", async () => {
      const t = await out();
      act(() => resetState());
      await release(t);
      expect(openCard()).toBeNull();
      if (door.name.startsWith("?")) { // the address still asks for it, so the NEW page chooses it once, as a page opened on that address does
        await arrived(door.target());
        expect(posts()).toBe(sentBefore + 1);
      } else {
        expect(posts()).toBe(sentBefore);
        expect(room()).not.toBe(door.target());
      }
    });
    it("the person holds the keyboard elsewhere: it stays there", async () => {
      const t = await out();
      elsewhere();
      await release(t);
      await arrived(door.target());
      expect(focused()).toBe("elsewhere");
    });
    it("it fails: a card with Retry has the keyboard, and Retry ends on the chat", async () => {
      await out("fail");
      await waitFor(() => expect(openCard()).not.toBeNull());
      await pause();
      expect(waiting()).toBeNull();
      expect(focused()).toBe("fc-retry");
      click(screen.getByTestId("fc-retry"))(); blurred();
      await arrived(door.target());
      expect(focused()).toBe("chat-row:" + door.target());
    });
    it("no answer within the time limit: a card with Retry, and a late answer changes nothing", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const t = await out();
      await act(async () => { await advanceFake(31000); });
      await waitFor(() => expect(openCard()).not.toBeNull());
      await pause();
      expect(waiting()).toBeNull();
      expect(focused()).toBe("fc-retry");
      const sent = posts(), at = window.location.search;
      await release(t);
      expect(openCard()).not.toBeNull();
      expect(posts()).toBe(sent);
      expect(window.location.search).toBe(at);
    });
    if (stage === "who") it("another person has signed in: no POST, and the card says why", async () => {
      await out("bob");
      await waitFor(() => expect(openCard()).not.toBeNull());
      await pause();
      expect(posts()).toBe(0);
      expect(screen.getByTestId("fc-what").textContent).toMatch(/could not be confirmed/);
      expect(focused()).toBe("fc-retry");
    });
  });
});

// ── Retry on each card is a door too ──
type CardDoor = { name: string; target: () => string; stages: [string, Stage, number][]; raise: () => Promise<void> };
const libraryWith = (stage: Stage) => async () => {
  await boot();
  fireEvent.click(screen.getByTestId("new-chat"));
  const b = await screen.findByTestId("about-library");
  trap(stage, "fail");
  click(b)(); blurred();
};
const CARDS: CardDoor[] = [
  { name: "the document could not be opened", target: () => ids.rDoc, stages: [["the card's own who-am-I", "who", 0], ["lookup", "lookup", 0], ["who-am-I", "who", 1], ["POST", "post", 0]],
    raise: async () => { await boot(); await picker("document"); const ok = await option("doc", "Alpha socket doc"); trap("lookup", "fail"); click(ok)(); blurred(); } },
  { name: "the person could not be confirmed", target: () => ids.rLibrary, stages: [["the card's own who-am-I", "who", 0], ["who-am-I", "who", 1], ["POST", "post", 0]], raise: libraryWith("who") },
  { name: "may or may not have been opened", target: () => ids.rLibrary, stages: [["the card's own who-am-I", "who", 0], ["who-am-I", "who", 1], ["POST", "post", 0]], raise: libraryWith("post") },
  { name: "the chat could not be read", target: () => ids.rIdea, stages: [["the card's own who-am-I", "who", 0], ["read", "get", 0]],
    // the list reads every chat for its title first: only then is the next read of a chat the one that opens it
    raise: async () => { await boot(); await waitFor(() => expect(screen.getAllByTestId("chat-row-title").some((e) => e.textContent === "...")).toBe(false)); trap("get", "fail"); click(row(ids.rIdea))(); blurred(); } },
];

describe.each(CARDS)("door: Retry on the card '$name'", (cd) => {
  async function card() {
    await cd.raise();
    await waitFor(() => expect(openCard()).not.toBeNull());
    await pause();
  }
  const press = () => { click(screen.getByTestId("fc-retry"))(); blurred(); };
  const isRead = cd.name === "the chat could not be read";

  it("works: the card goes and the keyboard is on the chat's row", async () => {
    await card();
    press();
    await arrived(cd.target());
    expect(focused()).toBe("chat-row:" + cd.target());
  });

  describe.each(cd.stages)("while %s is out", (_label, stage, skip) => {
    async function out(how: Trap["how"] = "hold") {
      await card();
      const t = trap(stage, how, skip);
      const sent = posts();
      press();
      if (how === "hold") await reached(t);
      if (how === "hold") expect(openCard()).not.toBeNull(); // the card stays while its own Retry runs
      return { t, sent };
    }
    const added = stage === "post" ? 1 : 0;

    it("a chat picked in the list is newer: the old press sends nothing more and takes nobody anywhere", async () => {
      const { t, sent } = await out();
      fireEvent.click(row(ids.rChoice));
      await arrived(ids.rChoice);
      await release(t);
      expect(room()).toBe(ids.rChoice);
      expect(posts()).toBe(sent + added);
      expect(openCard()).toBeNull();
    });
    it("Back is newer", async () => {
      const { t, sent } = await out();
      act(() => navigate("/chat?room=" + ids.rChoice));
      await arrived(ids.rChoice);
      await release(t);
      expect(room()).toBe(ids.rChoice);
      expect(posts()).toBe(sent + added);
    });
    // New chat does not leave the chat in the address, so its READ goes on under the subjects; a choice that would POST is abandoned
    it(isRead ? "New chat: the subjects stay open, and the chat of the address is still read" : "New chat is newer: the subjects stay open and nothing opens behind them", async () => {
      const { t, sent } = await out();
      const at = window.location.search;
      click(screen.getByTestId("new-chat"))();
      await release(t);
      expect(byId("about")).not.toBeNull();
      expect(window.location.search).toBe(at);
      expect(posts()).toBe(sent + added);
      if (isRead) await waitFor(() => expect(byId("chat-open")).not.toBeNull());
      else expect(openCard()).toBeNull();
      expect(focused()).toBe("new-chat");
    });
    it("the page is reset: nothing of the old press is left or sent", async () => {
      const { t, sent } = await out();
      act(() => resetState());
      await release(t);
      expect(posts()).toBe(sent + added);
    });
    it("the person holds the keyboard elsewhere: it stays there", async () => {
      const { t } = await out();
      elsewhere();
      await release(t);
      await arrived(cd.target());
      expect(focused()).toBe("elsewhere");
    });
    it("it fails again: a card stays, its Retry has the keyboard", async () => {
      await out("fail");
      await pause();
      await waitFor(() => expect(openCard()).not.toBeNull());
      await waitFor(() => expect((byId("fc-retry") as HTMLButtonElement).disabled).toBe(false));
      await pause();
      expect(focused()).toBe("fc-retry");
    });
    it("no answer within the time limit: a card stays with its Retry, and a late answer changes nothing", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const { t } = await out();
      await act(async () => { await advanceFake(31000); });
      await waitFor(() => expect((byId("fc-retry") as HTMLButtonElement).disabled).toBe(false));
      await pause();
      expect(focused()).toBe("fc-retry");
      const sent = posts(), at = window.location.search;
      await release(t);
      expect(openCard()).not.toBeNull();
      expect(posts()).toBe(sent);
      expect(window.location.search).toBe(at);
    });
    if (stage === "who") it("another person has signed in: no POST", async () => {
      const { sent } = await (async () => { await card(); const sent = posts(); trap(stage, "bob", skip); press(); return { sent }; })();
      await pause();
      expect(posts()).toBe(sent);
      expect(openCard()).not.toBeNull();
      expect(focused()).toBe("fc-retry");
    });
  });
});

// test 5 D-b: the Retry that finds the chat ALREADY in the address still takes its card away
describe("Retry on a card raised over the chat it asks for", () => {
  for (const [name, stage] of [["the person could not be confirmed", "who"], ["may or may not have been opened", "post"]] as const) it(name, async () => {
    await boot();
    await openChat(ids.rLibrary);
    fireEvent.click(screen.getByTestId("new-chat"));
    const b = await screen.findByTestId("about-library");
    trap(stage, "fail");
    click(b)(); blurred();
    await waitFor(() => expect(openCard()).not.toBeNull());
    click(screen.getByTestId("fc-retry"))(); blurred();
    await arrived(ids.rLibrary);
    expect(focused()).toBe("chat-row:" + ids.rLibrary);
  });
});

it("a subject chosen while the read of its own chat has failed: the chat is read again", async () => {
  await boot();
  await waitFor(() => expect(screen.getAllByTestId("chat-row-title").some((e) => e.textContent === "...")).toBe(false));
  trap("get", "fail");
  fireEvent.click(row(ids.rLibrary));
  await waitFor(() => expect(openCard()).not.toBeNull());
  fireEvent.click(screen.getByTestId("new-chat"));
  click(await screen.findByTestId("about-library"))(); blurred();
  await arrived(ids.rLibrary);
  expect(focused()).toBe("chat-row:" + ids.rLibrary);
});

// The browser's own Back: between two listeners of one popstate, React renders what the first one set and runs its effects. A dispatch from script (this DOM)
// does not, so while the Back is dispatched each popstate listener is run in its own act(), which does.
describe("Back as a browser delivers it: a render and its effects between the popstate listeners", () => {
  let checkpoints = false;
  beforeEach(() => {
    checkpoints = false;
    const add = window.addEventListener.bind(window), remove = window.removeEventListener.bind(window);
    const wrapped = new Map<unknown, EventListener>();
    vi.spyOn(window, "addEventListener").mockImplementation((type: string, fn: any, opts?: any) => {
      if (type !== "popstate") return add(type, fn, opts);
      const w = (e: Event) => { if (checkpoints) act(() => { fn(e); }); else fn(e); };
      wrapped.set(fn, w);
      add(type, w, opts);
    });
    vi.spyOn(window, "removeEventListener").mockImplementation((type: string, fn: any, opts?: any) => remove(type, (type === "popstate" && wrapped.get(fn)) || fn, opts));
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });
  async function back(to: string) {
    await boot();
    await openChat(ids.rIdea);
    blurred();
    checkpoints = true;
    window.history.pushState({}, "", to);
    window.dispatchEvent(new PopStateEvent("popstate"));
    checkpoints = false;
    await pause();
  }

  it("to /chat: the keyboard is on New chat", async () => {
    await back("/chat");
    expect(byId("chat-none")).not.toBeNull();
    expect(focused()).toBe("new-chat");
  });
  it("to an ?about= address: it is chosen, not abandoned by the same Back", async () => {
    await back("/chat?about=library");
    await arrived(ids.rLibrary);
    expect(focused()).toBe("chat-row:" + ids.rLibrary);
  });
});

// ── the doors that send nothing: New chat, its Cancel, Back, a row of the list ──
describe("door: New chat, Cancel, Back and the list", () => {
  it("New chat keeps the keyboard; Cancel gives it back to New chat", async () => {
    await boot(); await openChat(ids.rIdea);
    click(screen.getByTestId("new-chat"))();
    expect(focused()).toBe("new-chat");
    const cancel = within(screen.getByTestId("about")).getByText("Cancel");
    blurred(); fireEvent.click(cancel); // a browser drops the focus of the removed button to the body before anything else looks
    await pause();
    expect(focused()).toBe("new-chat");
    expect(byId("chat-open")).not.toBeNull();
  });
  it("a row whose read is slow loses to a later row", async () => {
    await boot();
    await waitFor(() => expect(screen.getAllByTestId("chat-row-title").some((e) => e.textContent === "...")).toBe(false));
    const t = trap("get", "hold");
    fireEvent.click(row(ids.rIdea)); await reached(t);
    click(row(ids.rChoice))();
    await arrived(ids.rChoice);
    await release(t);
    expect(byId("chat-open")!.getAttribute("data-kind")).toBe("choice");
    expect(focused()).toBe("chat-row:" + ids.rChoice);
  });
  it("a row whose read never answers says so at the limit and keeps the keyboard where the person put it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await boot();
    await act(async () => { await advanceFake(1000); });
    await waitFor(() => expect(screen.getAllByTestId("chat-row-title").some((e) => e.textContent === "...")).toBe(false));
    const t = trap("get", "hold");
    click(row(ids.rIdea))(); await reached(t);
    await act(async () => { await advanceFake(21000); });
    await waitFor(() => expect(openCard()).not.toBeNull());
    expect(focused()).toBe("chat-row:" + ids.rIdea);
  });
  it("the same row again after a failed read reads it again", async () => {
    await boot();
    await waitFor(() => expect(screen.getAllByTestId("chat-row-title").some((e) => e.textContent === "...")).toBe(false));
    trap("get", "fail");
    fireEvent.click(row(ids.rIdea));
    await waitFor(() => expect(openCard()).not.toBeNull());
    click(row(ids.rIdea))();
    await arrived(ids.rIdea);
    expect(focused()).toBe("chat-row:" + ids.rIdea);
  });
  it("Back to a chat, and Back to no chat: the keyboard goes to its row, and to New chat", async () => {
    await boot(); await openChat(ids.rIdea); await openChat(ids.rChoice);
    blurred();
    act(() => navigate("/chat?room=" + ids.rIdea));
    await arrived(ids.rIdea);
    expect(focused()).toBe("chat-row:" + ids.rIdea);
    blurred();
    act(() => navigate("/chat"));
    await pause();
    expect(byId("chat-none")).not.toBeNull();
    expect(focused()).toBe("new-chat");
  });
  it("Back from a chat whose read failed: the keyboard goes to the row of the chat gone back to, not to the card that is leaving", async () => {
    await boot(); await openChat(ids.rChoice);
    trap("get", "fail");
    fireEvent.click(row(ids.rIdea));
    await waitFor(() => expect(openCard()).not.toBeNull());
    blurred();
    act(() => navigate("/chat?room=" + ids.rChoice));
    await arrived(ids.rChoice);
    expect(focused()).toBe("chat-row:" + ids.rChoice);
  });
  it("an ?about= that names nothing: one refusal, no POST", async () => {
    await boot();
    act(() => navigate("/chat?about=nothing:1"));
    await pause();
    expect(byId("chat-refused")).not.toBeNull();
    expect(posts()).toBe(0);
    expect(focused()).toBe("new-chat");
  });
});
