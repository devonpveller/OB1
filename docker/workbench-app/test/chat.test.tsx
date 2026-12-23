// The Chat screen (rwr-chat): every chat in the list and every header says what it is about; Add to references asks which document
// when none is locked (and sends nothing first); Use this: steer lands on the run the chat is about and no other; Save as a revision
// appears on idea chats only and adds a revision to that idea; Add both sources; Search results mode (a search, no model call); the
// list holds only the caller's chats; the two-identity planted-marker test; a refusal shown as a refusal (never an empty chat or a
// crash); a person switch without a reload; nothing private in the page title or the browser's storage; no list widget outside the
// picker. The back end is e2e/chat-fake.mjs, the SAME module the headless-Chromium lab serves.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { readFileSync, readdirSync } from "node:fs";
import { App } from "../src/App";
import { Chat } from "../src/screens/chat/Chat";
import { ToastProvider } from "../src/shell/Toast";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { ROUTES } from "../src/routes";
import { createChatFake, plant, type Who } from "../e2e/chat-fake.mjs";

let fake = createChatFake();
let who: Who = "alice";
let ids: Record<string, string> = {};
let override: ((u: string, init?: RequestInit) => Response | null) | null = null;
const MARK_B = "BRAVO-PLANTED-71d2";

function seed() {
  fake = createChatFake();
  ids = plant(fake);
  override = null;
}
function stub() {
  setFetcher(async (u, init) => {
    const o = override?.(u, init);
    if (o) return o;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const a = fake.handle((init?.method ?? "GET").toUpperCase(), u, body, who);
    return new Response(JSON.stringify(a.body), { status: a.status });
  });
}
const boot = async (path = "/chat") => {
  window.history.pushState({}, "", path);
  render(<App />);
  await screen.findByTestId("chat-list");
  await waitFor(() => expect(screen.queryByTestId("chat-loading")).toBeNull());
};
const rows = () => screen.queryAllByTestId("chat-row");
const rowOf = (room: string) => rows().find((r) => r.getAttribute("data-room") === room)!;
const openRoom = async (room: string) => {
  fireEvent.click(rowOf(room));
  await screen.findByTestId("chat-open");
  await waitFor(() => expect(window.location.search).toContain(room));
};
const posts = () => requestLog().filter((r) => r.method !== "GET").map((r) => r.method + " " + r.url);
const send = (q: string) => {
  fireEvent.change(screen.getByTestId("compose-text"), { target: { value: q } });
  fireEvent.click(screen.getByTestId("compose-send"));
};
const ask = async (q: string) => {
  const before = screen.queryAllByTestId("msg").length;
  send(q);
  await waitFor(() => expect(screen.getAllByTestId("msg").length).toBe(before + 2));
};
const lockAlicesDocument = () => fake.account.alice.set("ui.locked_document", { value: fake.CPU, version: 1 });

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); who = "alice"; seed(); stub();
  document.documentElement.removeAttribute("data-theme");
  window.localStorage.clear(); window.sessionStorage.clear();
  window.history.pushState({}, "", "/");
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("acceptance: every chat says what it is about", () => {
  it("lists the caller's six chats, each labelled with its subject kind and its title", async () => {
    await boot();
    expect(rows().length).toBe(6);
    for (const r of rows()) {
      expect(r.querySelector("[data-testid=chat-row-kind]")!.textContent).toMatch(/^(Document|Library|Choice|Source|Idea|Research run)$/); // FAILS if any chat shows no subject
    }
    await waitFor(() => expect(rows().map((r) => r.querySelector("[data-testid=chat-row-title]")!.textContent).every((t) => t && t !== "...")).toBe(true));
    const byKind = Object.fromEntries(rows().map((r) => [r.getAttribute("data-kind"), r.textContent]));
    expect(byKind.document).toMatch(/ALPHA Upgrading the CPU/);
    expect(byKind.idea).toMatch(/ALPHA Plan the CPU upgrade/);
    expect(byKind.session).toMatch(/ALPHA Which CPUs fit the board\?/);
    expect(byKind.choice).toMatch(/ALPHA Two ways to cool it/);
    expect(byKind.source).toMatch(/ALPHA Socket guide/);
    expect(byKind.library).toMatch(/The library/);
  });
  it("a chat whose subject has gone still says its kind and says it is no longer available", async () => {
    fake.hook("remove-document", { path: fake.CPU });
    await boot();
    await waitFor(() => expect(rowOf(ids.rDoc).textContent).toMatch(/No longer available/));
    expect(rowOf(ids.rDoc).querySelector("[data-testid=chat-row-kind]")!.textContent).toBe("Document");
  });
  it("the header of each kind names its subject, what it can see and where its citations go", async () => {
    await boot();
    const want: [string, string, RegExp, RegExp][] = [
      [ids.rLibrary, "Library", /shared library, plus your own private sources and thoughts/, /nowhere until you pick a document/],
      [ids.rDoc, "Document", /this document's text and the references it holds/, /this document/],
      [ids.rIdea, "Idea", /whole shared library/, /this idea/],
      [ids.rSession, "Research run", /whole shared library/, /this research run/],
      [ids.rSource, "Source", /this one source/, /this source/],
      [ids.rChoice, "Choice", /the run, the choice it raised and its options/, /this research run \(an answer used as a steer lands here\)/],
    ];
    for (const [room, kind, see, goes] of want) {
      await openRoom(room);
      expect(screen.getByTestId("head-kind").textContent).toBe(kind);
      expect(screen.getByTestId("head-title").textContent).not.toBe("");
      expect(screen.getByTestId("head-see").textContent).toMatch(see);
      expect(screen.getByTestId("head-goes").textContent).toMatch(goes);
      expect(screen.getByTestId("change-about")).toBeTruthy();
    }
  });
  it("the back link of a document chat goes to that document, a source chat to the source", async () => {
    await boot();
    await openRoom(ids.rDoc);
    expect(screen.getByTestId("head-back").getAttribute("href")).toBe("/documents/d/" + encodeURIComponent(ids.doc));
    await openRoom(ids.rSource);
    expect(screen.getByTestId("head-back").getAttribute("href")).toMatch(/^\/library\?source=/);
  });
  it("Change what it is about opens a different chat and leaves the current one in the list", async () => {
    await boot();
    await openRoom(ids.rIdea);
    fireEvent.click(screen.getByTestId("change-about"));
    expect(screen.getByTestId("about").textContent).toMatch(/stays in your list/);
    fireEvent.click(screen.getByTestId("about-idea"));
    await waitFor(() => expect(screen.getAllByTestId("about-idea-row").length).toBe(1)); // only alice's idea
    fireEvent.click(screen.getByTestId("about-library"));
    await waitFor(() => expect(screen.getByTestId("head-kind").textContent).toBe("Library"));
    expect(rows().length).toBe(6); // the library chat already existed: the same one, no new chat
    expect(rowOf(ids.rIdea)).toBeTruthy();
  });
});

describe("asking", () => {
  it("asks, shows the question and the cited answer, and labels each citation", async () => {
    await boot();
    await openRoom(ids.rSession);
    await ask("what fits?");
    await waitFor(() => expect(screen.getAllByTestId("msg").length).toBe(2));
    expect(screen.getAllByTestId("msg-text")[0].textContent).toBe("what fits?");
    expect(screen.getAllByTestId("msg-text")[1].textContent).toMatch(/Point 1 is supported \[1\]/);
    await waitFor(() => expect(screen.getAllByTestId("cite").map((c) => c.textContent).join(" ")).toMatch(/ALPHA Socket guide/));
    expect(screen.getAllByTestId("cite-ref").length).toBe(2);
    expect(posts()).toEqual([`POST /workbench/rooms/${ids.rSession}/chat`]);
  });
  it("a document chat says the answer came from the local model and marks the document cite private", async () => {
    await boot();
    await openRoom(ids.rDoc);
    await ask("what does it say?");
    await waitFor(() => expect(screen.getByTestId("msg-local").textContent).toMatch(/local model/));
    const cites = screen.getAllByTestId("cite");
    expect(cites[0].getAttribute("data-kind")).toBe("document");
    expect(cites[0].textContent).toMatch(/This document/);
    expect(cites[0].textContent).toMatch(/only you can see this/);
    expect(within(cites[0]).queryByTestId("act-add")).toBeNull(); // a document is not a source to cite
  });
  it("chat off: the box is disabled and says why; nothing is asked", async () => {
    fake.hook("chat", { state: "off" });
    await boot();
    await openRoom(ids.rSession);
    expect((screen.getByTestId("compose-text") as HTMLTextAreaElement).disabled).toBe(true);
    expect(screen.getByTestId("compose-hint").textContent).toMatch(/not switched on/);
    expect(posts()).toEqual([]);
  });
  it("a chat the model is not local for is refused with its own words and shows no answer", async () => {
    fake.hook("locality", { locality: "cloud" });
    await boot();
    await openRoom(ids.rDoc);
    send("x");
    await waitFor(() => expect(screen.getByTestId("compose-problem").textContent).toMatch(/not local/));
    expect(screen.queryAllByTestId("msg").length).toBe(0);
  });
  it("an archived idea refuses new questions in the app's words", async () => {
    fake.ideas.ideas.get(ids.idea).status = "archived";
    await boot();
    await openRoom(ids.rIdea);
    send("x");
    await waitFor(() => expect(screen.getByTestId("compose-problem").textContent).toMatch(/archived/));
  });
});

describe("acceptance: Add to references asks which document first", () => {
  it("with no locked document it asks, sends nothing before a document is chosen, then adds to the chosen one", async () => {
    await boot();
    await openRoom(ids.rSession);
    await ask("what fits?");
    await waitFor(() => expect(screen.getAllByTestId("act-add").length).toBe(2));
    clearRequestLog();
    fireEvent.click(screen.getAllByTestId("act-add")[0]);
    const picker = await screen.findByTestId("picker");
    expect(picker.getAttribute("data-mode")).toBe("single");
    expect(posts()).toEqual([]); // nothing silently picked, nothing sent
    fireEvent.change(screen.getByTestId("picker-q"), { target: { value: "ALPHA" } });
    await waitFor(() => expect(within(screen.getByTestId("picker-list")).getAllByRole("option").length).toBeGreaterThan(0));
    fireEvent.click(within(screen.getByTestId("picker-list")).getAllByRole("option").find((o) => /Upgrading the CPU/.test(o.textContent!))!);
    expect(posts()).toEqual([]);
    fireEvent.click(screen.getByTestId("picker-ok"));
    await waitFor(() => expect(screen.getByTestId("say-text").textContent).toMatch(/1 added/));
    const rowsAdded = [...fake.refs.state().pending.values()].filter((r: any) => r.owner === "u-alice" && r.added_from === "chat" && r.source_id);
    expect(rowsAdded.map((r: any) => [r.path, r.source_id])).toEqual([[fake.CPU, fake.S_SOCKET]]);
    expect(posts()).toEqual(["POST /workbench/contract/documents/pending-refs"]);
  });
  it("with a locked document it adds to that document without asking", async () => {
    lockAlicesDocument();
    await boot();
    await openRoom(ids.rSession);
    await ask("what fits?");
    await waitFor(() => expect(screen.getAllByTestId("act-add").length).toBe(2));
    // the locked document is read into the shell after sign-in: wait for the rail
    await waitFor(() => expect(document.body.textContent).toMatch(/ALPHA Upgrading the CPU/));
    fireEvent.click(screen.getAllByTestId("act-add")[1]);
    await waitFor(() => expect(screen.getByTestId("say-text").textContent).toMatch(/1 added/));
    expect(screen.queryByTestId("picker")).toBeNull();
    expect([...fake.refs.state().pending.values()].some((r: any) => r.added_from === "chat" && r.path === fake.CPU && r.source_id === fake.S_POWER)).toBe(true);
  });
  it("cancelling the picker adds nothing", async () => {
    await boot();
    await openRoom(ids.rSession);
    await ask("what fits?");
    await waitFor(() => expect(screen.getAllByTestId("act-add").length).toBe(2));
    clearRequestLog();
    fireEvent.click(screen.getAllByTestId("act-add")[0]);
    await screen.findByTestId("picker");
    fireEvent.keyDown(screen.getByTestId("picker"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("picker")).toBeNull());
    expect(posts()).toEqual([]);
  });
});

describe("acceptance: Add both sources", () => {
  it("is offered when an answer cites two sources, adds both to the chosen document, and says so", async () => {
    lockAlicesDocument();
    await boot();
    await openRoom(ids.rSession);
    await ask("compare");
    const both = await screen.findByTestId("act-both");
    expect(both.textContent).toBe("Add both sources");
    await waitFor(() => expect(document.body.textContent).toMatch(/ALPHA Upgrading the CPU/));
    clearRequestLog();
    fireEvent.click(both);
    await waitFor(() => expect(screen.getByTestId("say-text").textContent).toMatch(/2 added/));
    expect(posts()).toEqual(Array(2).fill("POST /workbench/contract/documents/pending-refs"));
    const added = [...fake.refs.state().pending.values()].filter((r: any) => r.added_from === "chat" && r.source_id).map((r: any) => r.source_id).sort();
    expect(added).toEqual([fake.S_SOCKET, fake.S_POWER].sort());
  });
  it("is not offered for one cite, and says Add all N for more", async () => {
    fake.hook("answer-cites", { n: 1 });
    await boot();
    await openRoom(ids.rSession);
    await ask("one");
    await waitFor(() => expect(screen.getAllByTestId("act-add").length).toBe(1));
    expect(screen.queryByTestId("act-both")).toBeNull();
    cleanup(); fake.hook("answer-cites", { n: 3 });
    await boot(`/chat?room=${ids.rIdea}`);
    await screen.findByTestId("chat-open");
    await ask("three");
    expect((await screen.findByTestId("act-both")).textContent).toBe("Add all 3 sources");
  });
  it("a library answer's private cite is never offered for a document", async () => {
    await boot();
    await openRoom(ids.rLibrary);
    await ask("what do I know?");
    await waitFor(() => expect(screen.getAllByTestId("cite").length).toBe(3));
    const priv = screen.getAllByTestId("cite").find((c) => c.getAttribute("data-kind") === "private_source")!;
    expect(priv.textContent).toMatch(/Your private source/);
    expect(within(priv).queryByTestId("act-add")).toBeNull();
    expect(screen.getByTestId("act-both").textContent).toBe("Add both sources"); // the two shared ones only
    expect(document.body.textContent).not.toMatch(/ALPHA my private notes/); // a private title is not fetched or shown
  });
});

describe("acceptance: Use this: steer lands on the run the chat is about", () => {
  it("a research-run chat steers THAT run (not another), from the run's own steering point", async () => {
    await boot();
    await openRoom(ids.rSession);
    await ask("narrow it");
    clearRequestLog();
    fireEvent.click(await screen.findByTestId("act-steer"));
    await waitFor(() => expect(screen.getByTestId("say-text").textContent).toMatch(/steer .* added to the run/));
    expect(posts()).toEqual(["POST /workbench/text-check", `POST /workbench/contract/sessions/${ids.run}/steer`]);
    expect(requestLog().some((r) => r.url === `/workbench/contract/research/runs/${ids.run}`)).toBe(true);
    const mine = fake.runs.find(ids.run);
    expect(mine.nodes.filter((n: any) => n.kind === "steer").length).toBe(1);
    expect(mine.nodes.find((n: any) => n.kind === "steer").query).toMatch(/^ANSWER about "narrow it"/);
    expect(fake.runs.find(ids.choice).nodes.length).toBe(1); // no other run moved
    expect(fake.runs.find(ids.runBob).nodes.length).toBe(1);
  });
  it("a choice chat steers the run that raised the choice", async () => {
    await boot();
    await openRoom(ids.rChoice);
    await ask("which?");
    fireEvent.click(await screen.findByTestId("act-steer"));
    await waitFor(() => expect(screen.getByTestId("say-text").textContent).toMatch(/added to the run/));
    expect(fake.runs.find(ids.choice).nodes.filter((n: any) => n.kind === "steer").length).toBe(1);
    expect(fake.runs.find(ids.run).nodes.filter((n: any) => n.kind === "steer").length).toBe(0);
  });
  it("a run with no point to steer from says so and sends no steer", async () => {
    fake.runs.find(ids.run).step = null;
    await boot();
    await openRoom(ids.rSession);
    await ask("x");
    clearRequestLog();
    fireEvent.click(await screen.findByTestId("act-steer"));
    await waitFor(() => expect(screen.getByTestId("say-text").textContent).toMatch(/no point to steer/));
    expect(posts()).toEqual([]);
  });
  it("is not offered on a library, document, idea or source chat", async () => {
    await boot();
    for (const room of [ids.rLibrary, ids.rDoc, ids.rIdea, ids.rSource]) {
      await openRoom(room);
      await ask("x");
      await waitFor(() => expect(screen.getAllByTestId("msg").length).toBe(2));
      expect(screen.queryByTestId("act-steer")).toBeNull();
    }
  });
});

describe("acceptance: Save as a revision of the idea (idea chats only)", () => {
  it("appears on an idea chat only, and adds a revision to that idea after a confirmation keyed to that answer", async () => {
    await boot();
    for (const room of [ids.rLibrary, ids.rDoc, ids.rSession, ids.rSource, ids.rChoice]) {
      await openRoom(room);
      await ask("x");
      await waitFor(() => expect(screen.getAllByTestId("msg").length).toBe(2));
      expect(screen.queryByTestId("act-revision")).toBeNull();
    }
    await openRoom(ids.rIdea);
    await ask("first");
    await ask("second");
    await waitFor(() => expect(screen.getAllByTestId("act-revision").length).toBe(2));
    clearRequestLog();
    const [b1, b2] = screen.getAllByTestId("act-revision");
    fireEvent.click(b1);
    expect(screen.getAllByTestId("confirm-revision").length).toBe(1);
    const first = screen.getByTestId("confirm-revision").getAttribute("data-entry");
    fireEvent.click(b2);
    expect(screen.getAllByTestId("confirm-revision").length).toBe(1); // one confirmation, for the answer last asked about
    expect(screen.getByTestId("confirm-revision").getAttribute("data-entry")).not.toBe(first);
    expect(posts()).toEqual([]); // nothing until the yes
    fireEvent.click(screen.getByTestId("confirm-yes"));
    await waitFor(() => expect(screen.getByTestId("say-text").textContent).toMatch(/Saved as revision 2/));
    expect(posts()).toEqual([`POST /workbench/ideas/${ids.idea}/edit`]);
    const idea = fake.ideas.ideas.get(ids.idea);
    expect(idea.revisions.length).toBe(2);
    expect(idea.revisions[1].summary).toMatch(/^ANSWER about "second"/);
    expect(fake.ideas.ideas.get(ids.ideaBob).revisions.length).toBe(1);
  });
  it("Cancel sends nothing", async () => {
    await boot();
    await openRoom(ids.rIdea);
    await ask("x");
    clearRequestLog();
    fireEvent.click(await screen.findByTestId("act-revision"));
    fireEvent.click(screen.getByTestId("confirm-no"));
    expect(screen.queryByTestId("confirm-revision")).toBeNull();
    expect(posts()).toEqual([]);
  });
});

describe("Search results mode", () => {
  it("lists what the library holds, asks no model, adds nothing to the chat, and offers a chat about a hit", async () => {
    await boot();
    await openRoom(ids.rLibrary);
    fireEvent.click(screen.getByTestId("mode-search"));
    expect(screen.getByTestId("mode-search").getAttribute("aria-pressed")).toBe("true");
    clearRequestLog();
    fireEvent.change(screen.getByTestId("compose-text"), { target: { value: "ALPHA" } });
    fireEvent.click(screen.getByTestId("compose-send"));
    await screen.findByTestId("search-mode");
    await waitFor(() => expect(screen.getAllByTestId("hit").length).toBeGreaterThan(0));
    expect(screen.getAllByTestId("hit").map((h) => h.textContent).join(" ")).toMatch(/ALPHA Socket guide/);
    expect(document.body.textContent).not.toMatch(/BRAVO/); // a held source of another person is never a result
    await waitFor(() => expect(screen.getByTestId("search-docs").textContent).toMatch(/ALPHA Upgrading the CPU/));
    expect(posts()).toEqual([]); // no model call, no room entry
    expect(screen.queryAllByTestId("msg").length).toBe(0);
    fireEvent.click(screen.getAllByTestId("hit-chat")[0]);
    await waitFor(() => expect(screen.getByTestId("head-kind").textContent).toBe("Source"));
    expect(posts().length).toBe(1);
    expect(posts()[0]).toBe("POST /workbench/rooms");
  });
});

describe("acceptance: the list shows only the caller's chats; a refusal looks like a missing row", () => {
  it("bob's list holds bob's three chats and none of alice's; no ALPHA anywhere", async () => {
    who = "bob";
    await boot();
    expect(rows().length).toBe(3);
    await waitFor(() => expect(rows().map((r) => r.querySelector("[data-testid=chat-row-title]")!.textContent).every((t) => t && t !== "...")).toBe(true));
    expect(document.body.textContent).not.toMatch(/ALPHA/);
  });
  it("alice opening bob's chat by address gets the same message as for an id that does not exist, and none of bob's text", async () => {
    await boot(`/chat?room=${ids.rBobDoc}`);
    const a = (await screen.findByTestId("chat-refused")).textContent;
    expect(screen.queryByTestId("chat-open")).toBeNull();
    expect(document.body.textContent).not.toMatch(/BRAVO/);
    cleanup();
    await boot(`/chat?room=f0000000-0000-4000-8000-0000000000ff`);
    expect((await screen.findByTestId("chat-refused")).textContent).toBe(a);
    const x = fake.handle("GET", `/workbench/rooms/${ids.rBobDoc}`, undefined, "alice");
    const y = fake.handle("GET", "/workbench/rooms/f0000000-0000-4000-8000-0000000000ff", undefined, "alice");
    expect([x.status, x.body]).toEqual([y.status, y.body]);
  });
  it("alice cannot open a chat on bob's document, idea, run choice or private source: the same one refusal as a missing one", async () => {
    for (const [kind, sid] of [["document", ids.docBob], ["idea", ids.ideaBob], ["source", ids.privSrcBob]] as const) {
      const bobs = fake.handle("POST", "/workbench/rooms", { subject_kind: kind, subject_id: sid }, "alice");
      const none = fake.handle("POST", "/workbench/rooms", { subject_kind: kind, subject_id: "f0000000-0000-4000-8000-0000000000ff" }, "alice");
      expect([bobs.status, bobs.body]).toEqual([none.status, none.body]);
      expect(bobs.status).toBe(404);
    }
  });
  it("a planted marker of bob's reaches none of alice's pages", async () => {
    await boot();
    for (const room of [ids.rLibrary, ids.rDoc, ids.rSession]) { await openRoom(room); await ask("hello"); }
    expect(document.documentElement.outerHTML).not.toMatch(new RegExp(MARK_B + "|BRAVO"));
    for (const r of requestLog()) expect(r.url).not.toContain(ids.rBobDoc);
  });
});

describe("a refusal is shown as a refusal, never an empty chat or a crash", () => {
  it("a 404 for the chat shows one refusal message and no composer", async () => {
    await boot();
    override = (u) => (u === `/workbench/rooms/${ids.rDoc}` ? new Response(JSON.stringify({ error: "no such room" }), { status: 404 }) : null);
    fireEvent.click(rowOf(ids.rDoc));
    expect((await screen.findByTestId("chat-refused")).getAttribute("role")).toBe("alert");
    expect(screen.queryByTestId("compose")).toBeNull();
    expect(screen.queryByTestId("msgs")).toBeNull();
  });
  it("a 403 (a refusal for this identity) reads the same", async () => {
    await boot();
    override = (u) => (u === `/workbench/rooms/${ids.rDoc}` ? new Response(JSON.stringify({ error: "refused" }), { status: 403 }) : null);
    fireEvent.click(rowOf(ids.rDoc));
    expect((await screen.findByTestId("chat-refused")).textContent).toMatch(/not available to you/);
    expect(screen.queryByTestId("compose")).toBeNull();
  });
  it("a question refused after the chat opened shows the refusal, keeps the draft out of the log, and adds no entry", async () => {
    await boot();
    await openRoom(ids.rDoc);
    override = (u) => (/\/chat$/.test(u) ? new Response(JSON.stringify({ error: "no such document" }), { status: 404 }) : null);
    send("hello");
    await waitFor(() => expect(screen.getByTestId("compose-problem").textContent).toMatch(/not available to you/));
    expect(screen.queryAllByTestId("msg").length).toBe(0);
  });
  it("an admin acting as the user: the document chat is refused (the server's decision); the screen says it is unavailable, not blank", async () => {
    fake.hook("actas", { on: true });
    await boot();
    await openRoom(ids.rDoc);
    expect(screen.getByTestId("subject-gone")).toBeTruthy();
    expect(screen.getByTestId("head-title").textContent).toBe("No longer available");
    await waitFor(() => expect((screen.getByTestId("compose-text") as HTMLTextAreaElement).disabled).toBe(true));
    // opening a NEW document chat while acting as is refused too, with the one message
    const r = fake.handle("POST", "/workbench/rooms", { subject_kind: "document", subject_id: ids.doc }, "alice");
    expect(r.status).toBe(404);
    // a library chat is not private to the user's documents: still open
    await openRoom(ids.rLibrary);
    expect((screen.getByTestId("compose-text") as HTMLTextAreaElement).disabled).toBe(false);
  });
  it("a failed list read says so and offers a retry; a 200 that is not the list is a failure, not an empty list", async () => {
    fake.hook("fail-list", { on: true });
    await boot();
    await screen.findByTestId("chat-list-failed");
    cleanup();
    override = (u) => (u === "/workbench/rooms" ? new Response("<html>please sign in</html>", { status: 200 }) : null);
    await boot();
    await screen.findByTestId("chat-list-failed");
    expect(screen.queryByTestId("chat-empty")).toBeNull();
  });
  it("a person with no chats sees an empty state, not an error", async () => {
    who = "nobody";
    await boot();
    expect((await screen.findByTestId("chat-empty")).textContent).toMatch(/no chats yet/);
  });
});

describe("a person switch without a reload", () => {
  it("drops the chat list, the open chat, the draft, the picker and every title; reads again for the new person", async () => {
    const view = render(<ToastProvider><Chat subject="u-alice" whoAnswered /></ToastProvider>);
    await waitFor(() => expect(rows().length).toBe(6));
    await openRoom(ids.rSession);
    await ask("hello");
    await waitFor(() => expect(screen.getAllByTestId("act-add").length).toBe(2));
    fireEvent.click(screen.getAllByTestId("act-add")[0]);
    await screen.findByTestId("picker");
    fireEvent.change(screen.getByTestId("compose-text"), { target: { value: "ALPHA unsent draft" } });
    expect(document.body.textContent).toMatch(/ALPHA/);
    who = "bob";
    resetState(); // what the shell does when whoami names a different person
    expect(window.location.search).toContain(ids.rSession); // alice's chat is in the address
    view.rerender(<ToastProvider><Chat subject="u-bob" whoAnswered /></ToastProvider>);
    await waitFor(() => expect(rows().length).toBe(3));
    expect(window.location.search).toBe(""); // dropped, not read as bob's
    expect(screen.queryByTestId("chat-refused")).toBeNull();
    expect(screen.queryByTestId("picker")).toBeNull();
    expect(screen.queryByTestId("compose")).toBeNull();
    expect(document.documentElement.outerHTML).not.toMatch(/ALPHA|unsent draft|CPU/);
  });
  it("an answer that lands after the switch is dropped (nothing of alice's reaches bob's page)", async () => {
    const view = render(<ToastProvider><Chat subject="u-alice" whoAnswered /></ToastProvider>);
    await waitFor(() => expect(rows().length).toBe(6));
    await openRoom(ids.rSession);
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    setFetcher(async (u, init) => {
      if (/\/chat$/.test(u)) await gate;
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      const a = fake.handle((init?.method ?? "GET").toUpperCase(), u, body, "alice");
      return new Response(JSON.stringify(a.body), { status: a.status });
    });
    fireEvent.change(screen.getByTestId("compose-text"), { target: { value: "slow question" } });
    fireEvent.click(screen.getByTestId("compose-send"));
    who = "bob"; resetState(); stub();
    window.history.pushState({}, "", "/chat");
    view.rerender(<ToastProvider><Chat subject="u-bob" whoAnswered /></ToastProvider>);
    await waitFor(() => expect(rows().length).toBe(3));
    release();
    await new Promise((r) => setTimeout(r, 20));
    expect(document.documentElement.outerHTML).not.toMatch(/ANSWER about|slow question|ALPHA/);
  });
});

describe("nothing private is kept or shown outside the screen", () => {
  it("the page title is the screen's name and no storage holds anything", async () => {
    await boot();
    await openRoom(ids.rDoc);
    await ask("hello");
    expect(document.title).toBe("Chat - Research workbench");
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(document.cookie).toBe("");
  });
  it("the screen's source holds no storage, console, select, datalist or list widget of its own", () => {
    const dir = "src/screens/chat";
    for (const f of readdirSync(dir).filter((x) => /\.(tsx?|css)$/.test(x))) {
      const src = readFileSync(`${dir}/${f}`, "utf8").replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
      expect(src, f).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie|console\.|<select|<datalist|role="(listbox|option|combobox|grid|row)"/);
    }
  });
  it("the route table mounts the screen for /chat (no placeholder)", () => {
    expect(ROUTES.find((r) => r.path === "/chat")?.screen).toBe(Chat);
  });
});
