// rw-research-text-check: the three buttons that turn a person's own text into internet searches (Research this, Research the
// ticked gaps, Use this: steer), clicked on their real screens. Each first asks the server's check; it starts at once only when
// the check answered and found nothing. The check's answer here is the server's shape (docker/workbench/src/textcheck/routes.ts).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, act } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { App } from "../src/App";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { cutText, sameWords } from "../src/components/textcheck/edit";
import { createFake, PEOPLE, uid } from "../e2e/docs-fake.mjs";
import { createGapsFake } from "../e2e/gaps-fake.mjs";
import { createChatFake, plant } from "../e2e/chat-fake.mjs";

const PLANTED: [string, string, string][] = [["Marisol Featherstone", "name", "a person"], ["14 Elm Street", "address", "an address"], ["marisol@example.com", "email", "an e-mail address"], ["+44 7700 900123", "phone", "a phone number"]];
const DIRTY = "My neighbour Marisol Featherstone at 14 Elm Street (marisol@example.com, +44 7700 900123) has a loud heat pump.";
const CLEAN = "How loud may a heat pump be at night?";
const CPU = "documents/k-a/Hardware/cpu.md";

type Mode = "ok" | "500" | "422" | "dropped" | "never" | "garbage" | "overlap";
let mode: Mode = "ok";
let sent: { method: string; url: string; body: any }[] = [];
let docs: any, gaps: any, chat: any, ids: Record<string, string>;
let late: () => void = () => {}; // lets a check that never answered answer after all
let whoami: "same" | "other" | "out" | "500" | "never" = "same";
// what the next starts are answered with, before the fake back end hears of them (null: let it answer)
let startAnswer: (() => Response | Promise<Response>) | null = null;
let slowRead: ((path: string) => Promise<void> | undefined) | null = null;
const NOW = Date.now();

function checkAnswer(body: any): Response | Promise<Response> {
  if (mode === "500") return new Response(JSON.stringify({ error: "internal" }), { status: 500 });
  if (mode === "422") return new Response(JSON.stringify({ error: "the text could not be checked", code: "text_not_checked" }), { status: 422 });
  if (mode === "dropped") return Promise.reject(new TypeError("Failed to fetch"));
  if (mode === "never") return new Promise((r) => { late = () => { mode = "ok"; r(checkAnswer(body)); }; });
  if (mode === "garbage") return new Response(JSON.stringify({ items: null }), { status: 200 });
  if (mode === "overlap") return new Response(JSON.stringify({ items: body.texts.map(() => ({ parts: [{ start: 0, end: 6, kind: "name", word: "a person" }, { start: 4, end: 9, kind: "name", word: "a person" }] })) }), { status: 200 });
  return new Response(JSON.stringify({
    items: body.texts.map((t: string) => ({
      parts: PLANTED.flatMap(([d, kind, word]) => (t.includes(d) ? [{ start: t.indexOf(d), end: t.indexOf(d) + d.length, kind, word }] : [])).sort((a, b) => a.start - b.start),
    })),
  }), { status: 200 });
}
function stub(chatScreen: boolean) {
  setFetcher(async (u, init) => {
    const method = (init?.method ?? "GET").toUpperCase(), path = u.split("?")[0];
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
    if (method !== "GET") sent.push({ method, url: path, body });
    await slowRead?.(path);
    if (path === "/workbench/text-check") return checkAnswer(body);
    if (path === "/workbench/workspace/whoami" && whoami !== "same") return whoami === "never" ? new Promise<Response>(() => {}) : whoami === "500" ? j({ error: "internal" }, 500) : whoami === "out" ? j({ error: "sign in" }, 401) : j({ subject_sub: "sub-bob-someone-else", actor_sub: "sub-bob-someone-else", name: "Bob" });
    if (method === "POST" && startAnswer && DOORS.some((d) => d.url.test(path))) return startAnswer();
    if (chatScreen) { const a = chat.handle(method, u, body, "alice"); return j(a.body, a.status); }
    const me = PEOPLE.alice;
    if (path === "/workbench/workspace/whoami") return j({ subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (path === "/workbench/auth/me") return j({ mode: "forward-auth", kind: "user", subject_sub: me.sub });
    if (path === "/workbench/settings") return j({ settings: [] });
    if (path === "/workbench/documents/references") return j({ path: "", style: "ieee", references: [], listed: [] });
    const g = gaps.handle(me, method, u, body ?? {});
    if (g) return j(g.body, g.status);
    const r = docs.handle("alice", method, u, body ?? {});
    if (r) return j(r.body, r.status);
    if (path === "/workbench/contract/sessions") return j({ sessions: [] });
    return j({ error: "not found" }, 404);
  });
}
beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); sent = []; mode = "ok"; whoami = "same"; startAnswer = null; slowRead = null;
  docs = createFake({ now: () => NOW });
  gaps = createGapsFake({ ownsDocument: (w: any, p: string) => docs.db().docs.get(p)?.owner === w.sub, isListed: (_w: any, p: string) => docs.db().docs.has(p), now: () => NOW });
  chat = createChatFake(); ids = plant(chat) as Record<string, string>;
  window.localStorage.clear(); window.sessionStorage.clear();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); cleanup(); });

const openDoc = async (text: string) => {
  docs.db().docs.get(CPU).raw = `---\ntitle: "ALPHA Upgrading the CPU"\n---\n${text}`;
  stub(false);
  window.history.pushState({}, "", "/documents/d/" + uid(CPU));
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("doc-editor").querySelector(".cm-editor")).toBeTruthy(), { timeout: 5000 });
};
// each door: put `text` in its place and click its button; `url` is what starts research
const DOORS: { name: string; url: RegExp; go: (text: string) => Promise<HTMLElement> }[] = [
  {
    name: "Research this", url: /^\/workbench\/documents\/research$/,
    go: async (text) => {
      await openDoc(text);
      const v = EditorView.findFromDOM(screen.getByTestId("doc-editor").querySelector(".cm-editor") as HTMLElement)!;
      act(() => { v.dispatch({ selection: { anchor: 0, head: v.state.doc.length } }); });
      const b = screen.getByTestId("research-this") as HTMLButtonElement;
      await waitFor(() => expect(b.disabled).toBe(false));
      return b;
    },
  },
  {
    name: "Research the ticked gaps", url: /^\/workbench\/contract\/gaps\/research$/,
    go: async (text) => {
      const g = gaps.plantGap(PEOPLE.alice, { path: CPU, text });
      await openDoc("words");
      fireEvent.click(await screen.findByTestId("dtab-coverage"));
      fireEvent.click(await screen.findByTestId("gap-tick-" + g.id));
      const b = screen.getByTestId("cov-research") as HTMLButtonElement;
      await waitFor(() => expect(b.disabled).toBe(false));
      return b;
    },
  },
  {
    name: "Use this: steer", url: /^\/workbench\/contract\/sessions\/[^/]+\/steer$/,
    go: async (text) => {
      const room = chat.rooms.get(ids.rChoice);
      chat.addEntry(room, "user", "What do the reports say?");
      chat.addEntry(room, "assistant", text); // the answer whose button is pressed
      stub(true);
      window.history.pushState({}, "", "/chat");
      render(<App />);
      await screen.findByTestId("chat-list");
      await waitFor(() => expect(screen.queryByTestId("chat-loading")).toBeNull());
      fireEvent.click(screen.queryAllByTestId("chat-row").find((r) => r.getAttribute("data-room") === ids.rChoice)!);
      const b = (await screen.findAllByTestId("act-steer")).at(-1)!;
      return b;
    },
  },
];
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 60)); });

for (const d of DOORS) {
  const starts = () => sent.filter((x) => d.url.test(x.url));
  describe(d.name, () => {
    it("four planted private details: one click starts nothing, and none of them leaves with a start", async () => {
      fireEvent.click(await d.go(DIRTY));
      await settle();
      expect(starts().map((x) => x.body)).toEqual([]);
      expect(sent.filter((x) => x.url === "/workbench/text-check").length).toBe(1);
    });
    it("nothing found: one click starts, and the start says that the text was checked", async () => {
      fireEvent.click(await d.go(CLEAN));
      await waitFor(() => expect(starts().length).toBe(1));
      expect(starts()[0].body.review).toEqual({ state: "checked" });
      expect(sent.findIndex((x) => x.url === "/workbench/text-check")).toBeLessThan(sent.findIndex((x) => d.url.test(x.url)));
    });
    it("two quick clicks are one start", async () => {
      const b = await d.go(CLEAN);
      fireEvent.click(b); fireEvent.click(b);
      await waitFor(() => expect(starts().length).toBe(1));
      await settle();
      expect(starts().length).toBe(1);
      expect(sent.filter((x) => x.url === "/workbench/text-check").length).toBe(1);
    });
    for (const m of ["500", "422", "dropped", "never", "garbage", "overlap"] as Mode[]) {
      it(`the check ${m === "never" ? "never answers" : "fails (" + m + ")"}: research does not start by itself`, async () => {
        const b = await d.go(CLEAN);
        mode = m;
        fireEvent.click(b);
        await settle();
        expect(starts()).toEqual([]);
        expect(sent.filter((x) => x.url === "/workbench/text-check").length).toBe(1);
        if (m !== "never") expect(screen.getByTestId("tc-window").textContent).toMatch(/could not be checked/); // and no half-read answer is shown as found
      });
    }
  });
}

const TAKEN_OUT = "My neighbour a person at an address (an e-mail address, a phone number) has a loud heat pump.";
const win = () => screen.queryByTestId("tc-window");
const boxText = () => (screen.getAllByTestId("tc-text") as HTMLTextAreaElement[]).map((t) => t.value).join("\n");
const wordsOf = (b: any): string => b.query ?? b.text ?? b.texts.map((t: any) => t.text).join("\n");
const LONG = "How loud may a heat pump be at night? ".repeat(40).trim();
const lost = () => new Response(JSON.stringify({ error: "x", code: "start_unknown" }), { status: 502 });
const place = (x: any) => JSON.stringify([x.url, { ...x.body, step_id: "" }]);
const none = (hay: string) => { for (const [d] of PLANTED) expect(hay).not.toContain(d); };

for (const d of DOORS) {
  const starts = () => sent.filter((x) => d.url.test(x.url));
  const opened = async (text = DIRTY) => {
    const b = await d.go(text);
    b.focus(); fireEvent.click(b);
    await screen.findByTestId("tc-window");
    await waitFor(() => expect(screen.getByTestId("tc-window").contains(document.activeElement)).toBe(true)); // rw-app-gate-under-load: the focus moves in an effect that runs after the commit waitFor saw: wait for the focus itself (the window takes it)
    return b;
  };
  describe(`${d.name}: the window`, () => {
    it("shows the text with the details taken out; Start sends exactly that, once; the page keeps nothing", async () => {
      const b = await opened();
      expect(boxText()).toContain(TAKEN_OUT);
      expect(screen.getByTestId("tc-summary").textContent).toBe("4 private details were found and taken out. There may be more, so read the text through.");
      expect(screen.getAllByTestId("tc-row").length).toBe(4);
      expect(screen.getByTestId("tc-draw").textContent!.replace("\u200b", "")).toBe(boxText());
      expect(document.activeElement?.tagName).toBe("H2");
      const words = boxText();
      fireEvent.click(screen.getByTestId("tc-start")); fireEvent.click(screen.getByTestId("tc-start"));
      await waitFor(() => expect(win()).toBeNull());
      expect(starts().length).toBe(1);
      expect(starts()[0].body.review.state).toBe("shown");
      expect(wordsOf(starts()[0].body)).toBe(words);
      none(JSON.stringify(starts()[0].body));
      none(document.title + location.href + JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + (screen.queryByTestId("toasts")?.textContent ?? ""));
      await waitFor(() => expect(document.activeElement).not.toBe(document.body)); // back on the button, or beside it when it is off now
      void b;
    });
    it("one put back and an edit are sent as they stand; the counting line follows", async () => {
      await opened();
      const back = screen.getAllByTestId("tc-toggle").find((x) => x.getAttribute("aria-label") === "Put back 14 Elm Street")!;
      back.focus(); fireEvent.click(back);
      expect(document.activeElement).toBe(back);
      expect(back.getAttribute("aria-label")).toBe("Take out 14 Elm Street");
      expect(screen.getByTestId("tc-summary").textContent).toContain("3 are taken out and 1 is back in.");
      const t = screen.getByTestId("tc-text") as HTMLTextAreaElement;
      fireEvent.change(t, { target: { value: t.value.replace("a person", "someone").replace("loud", "very loud") } });
      expect(screen.getByTestId("tc-summary").textContent).toMatch(/you changed \d/i);
      const words = t.value;
      fireEvent.click(screen.getByTestId("tc-start"));
      await waitFor(() => expect(starts().length).toBe(1));
      expect(wordsOf(starts()[0].body)).toBe(words.trim());
      expect(words).toContain("14 Elm Street");
    });
    it("a wrong key in a coloured word, taken back: the mark, the button and the counts are back, and the start sends the words as shown", async () => {
      await opened();
      const t = screen.getByTestId("tc-text") as HTMLTextAreaElement, was = t.value, line = screen.getByTestId("tc-summary").textContent;
      const marks = () => screen.getAllByTestId("tc-mark").length, puts = () => screen.getAllByTestId("tc-toggle").length;
      fireEvent.change(t, { target: { value: was.replace("a person", "a pxerson") } });
      expect([marks(), puts()]).toEqual([3, 3]);
      expect(screen.getByTestId("tc-summary").textContent).toContain("you changed 1");
      fireEvent.change(t, { target: { value: was } });
      expect([marks(), puts(), screen.getByTestId("tc-summary").textContent]).toEqual([4, 4, line]);
      fireEvent.click(screen.getAllByTestId("tc-toggle")[0]);
      expect(t.value).toContain("My neighbour Marisol Featherstone at an address");
      fireEvent.click(screen.getAllByTestId("tc-toggle")[0]);
      fireEvent.click(screen.getByTestId("tc-start"));
      await waitFor(() => expect(starts().length).toBe(1));
      expect(wordsOf(starts()[0].body)).toBe(was.trim());
    });
    it("Cancel and Escape start nothing and give the focus back to the button", async () => {
      for (const close of [() => fireEvent.click(screen.getByTestId("tc-cancel")), () => fireEvent.keyDown(document.activeElement!, { key: "Escape" })]) {
        const b = screen.queryByTestId("tc-window") ? null : screen.queryByTestId(d.name === "Research this" ? "research-this" : d.name === "Use this: steer" ? "act-steer" : "cov-research");
        if (b) { b.focus(); fireEvent.click(b); await screen.findByTestId("tc-window"); await waitFor(() => expect(screen.getByTestId("tc-window").contains(document.activeElement)).toBe(true)); } else await opened();
        close();
        await waitFor(() => expect(win()).toBeNull());
        await waitFor(() => expect(document.activeElement?.getAttribute("data-testid")).toMatch(/^(research-this|cov-research|act-steer)$/));
      }
      await settle();
      expect(starts()).toEqual([]);
    });
    it("an empty text cannot be started", async () => {
      await opened();
      fireEvent.change(screen.getByTestId("tc-text"), { target: { value: "  " } });
      fireEvent.click(screen.getByTestId("tc-start"));
      await settle();
      expect([starts().length, screen.getByTestId("tc-start").getAttribute("aria-disabled")]).toEqual([0, "true"]);
    });
    it("a check that did not work: the text as it is, nothing taken out; Start sends it; Try again that finds nothing starts it", async () => {
      const b = await d.go(CLEAN);
      mode = "500"; b.focus(); fireEvent.click(b);
      await screen.findByTestId("tc-window");
      expect(win()!.textContent).toMatch(/^This text could not be checked/);
      expect(screen.getByTestId("tc-summary").textContent).toMatch(/did not work\. It started nothing, and nothing has been taken out\./);
      expect(boxText()).toContain(CLEAN);
      fireEvent.click(screen.getByTestId("tc-retry")); // still broken: the same window
      await settle();
      expect([starts().length, !!win()]).toEqual([0, true]);
      mode = "ok";
      fireEvent.click(screen.getByTestId("tc-retry"));
      await waitFor(() => expect(win()).toBeNull());
      expect(starts().map((x) => x.body.review.state)).toEqual(["shown"]);
    });
    for (const typing of [true, false]) it(`Try again that works ${typing ? "while the person types in the window leaves the keyboard in the box" : "gives the keyboard to the new heading"}`, async () => {
      const b = await d.go(DIRTY);
      mode = "500"; fireEvent.click(b);
      await screen.findByTestId("tc-window");
      mode = "never";
      const retry = screen.getByTestId("tc-retry"); retry.focus(); fireEvent.click(retry);
      await waitFor(() => expect(sent.filter((x) => x.url === "/workbench/text-check").length).toBe(2)); // the second check is out, held
      const area = screen.getAllByTestId("tc-text")[0] as HTMLTextAreaElement;
      if (typing) area.focus();
      await act(async () => { late(); });
      await waitFor(() => expect(win()!.textContent).not.toMatch(/^This text could not be checked/));
      await settle();
      expect(document.activeElement).toBe(typing ? area : win()!.querySelector("h2"));
    });
    it("no answer to Start: it may have started, nothing is promised, and pressed again it sends the very same", async () => {
      await opened();
      for (const answer of [() => lost(), () => Promise.reject(new TypeError("Failed to fetch"))]) {
        startAnswer = answer;
        fireEvent.click(screen.getByTestId("tc-start"));
        await waitFor(() => expect(screen.getByTestId("tc-problem").textContent).toBe("No answer came back, so this may have started. Look in Research before you start it again."));
        await waitFor(() => expect(screen.getByTestId("tc-start").getAttribute("aria-disabled")).toBe("false"));
      }
      startAnswer = null;
      fireEvent.click(screen.getByTestId("tc-start"));
      await waitFor(() => expect(win()).toBeNull());
      const s = starts();
      expect(s.length).toBe(3);
      expect([place(s[1]), place(s[2])]).toEqual([place(s[0]), place(s[0])]);
    });
    // the server knows the research by the person, the place and the words, so every way back to the button has to send the same ones
    for (const [what, text] of [["a long text", LONG], ["a text that ends in a line break", CLEAN + "\n"]] as const) {
      it(`${what}: the answer is lost, the check fails the next time, Start: the same words as the first time`, async () => {
        const b = await d.go(text);
        startAnswer = () => lost();
        fireEvent.click(b);
        await waitFor(() => expect(document.body.textContent).toContain("Look in Research before you start it again"));
        await waitFor(() => expect((b as HTMLButtonElement).disabled).toBe(false));
        mode = "500"; startAnswer = null;
        fireEvent.click(b);
        await screen.findByTestId("tc-window");
        expect(screen.getByTestId("tc-summary").textContent).toBe("The check for private details did not work, and nothing has been taken out. An earlier try may have started. Read the text yourself, or try the check again.");
        fireEvent.click(screen.getByTestId("tc-start"));
        await waitFor(() => expect(starts().length).toBe(2));
        const [one, two] = starts();
        // "checked" goes with a little more than the cut, and the server cuts it (rule.ts reviewText)
        const out = (x: any) => (d.name === "Research this" ? cutText(sameWords(wordsOf(x.body)), 1000).trim() : x.body.texts || x.body.text ? sameWords(wordsOf(x.body)) : sameWords(text));
        expect(out(two)).toBe(out(one));
      });
    }
    it("lost, then refused, then not sure who: none of them says that nothing has started", async () => {
      const b = await d.go(CLEAN);
      const again = async (answer: () => Response) => { startAnswer = answer; const n = starts().length; await waitFor(() => expect((b as HTMLButtonElement).disabled).toBe(false)); fireEvent.click(b); if (whoami === "same") await waitFor(() => expect(starts().length).toBe(n + 1)); await settle(); };
      await again(() => lost());
      await again(() => new Response(JSON.stringify({ error: "x", code: "start_refused" }), { status: 502 }));
      expect(document.body.textContent).toContain("This try did not start, but an earlier one may have.");
      expect(document.body.textContent).not.toMatch(/nothing (was|has) (started|sent)/i);
      whoami = "500";
      await again(() => lost());
      expect(document.body.textContent).toContain("This try did not start, but an earlier one may have. This page could not confirm that you are still signed in.");
      whoami = "same"; startAnswer = null;
      await again(() => null as never);
    });
    it("a bare server error, 503 too, is not a no", async () => {
      for (const status of [500, 503]) {
        const b = await d.go(CLEAN);
        startAnswer = () => new Response(JSON.stringify({ error: "internal" }), { status });
        fireEvent.click(b);
        await waitFor(() => expect(document.body.textContent).toContain("so this may have started"));
        expect(document.body.textContent).not.toMatch(/unchanged|not set up|could not be/);
        cleanup(); resetState();
      }
    });
    it("it started and could not be noted: said as that", async () => {
      const b = await d.go(CLEAN);
      startAnswer = () => new Response(JSON.stringify({ error: "x", code: "start_not_noted", once_for_s: 900 }), { status: 502 });
      fireEvent.click(b);
      await waitFor(() => expect(document.body.textContent).toContain("The research has started, but the workbench could not note it"));
    });
    it("this research was there already: the answer says so, and not that a new one started", async () => {
      const b = await d.go(CLEAN);
      startAnswer = () => new Response(JSON.stringify({ job_id: "j", gaps: [{}], repeated: "running" }), { status: 202 });
      fireEvent.click(b);
      await waitFor(() => expect(document.body.textContent).toMatch(/(This text is|These gaps are) being researched already, so no second run was started\./));
      expect(document.body.textContent).not.toMatch(/Research queued|Research started|was added to the run/);
    });
    it("Cancel while the start is on its way: it cannot be called back, and the page says so", async () => {
      await opened();
      startAnswer = () => new Promise<Response>(() => {});
      fireEvent.click(screen.getByTestId("tc-start"));
      await waitFor(() => expect(starts().length).toBe(1));
      fireEvent.click(screen.getByTestId("tc-cancel"));
      await waitFor(() => expect(win()).toBeNull());
      await waitFor(() => expect(document.body.textContent).toContain("The start had been sent already, so this may have started. Look in Research."));
    });
    it("Cancel before the start has left stops it: nothing is sent, and nothing says that it was", async () => {
      // the two reads that come first: who is signed in, and for a steer the run's steering point
      for (const held of d.name === "Use this: steer" ? [/whoami$/, /\/research\/runs\//] : [/whoami$/]) {
        await opened();
        let free: () => void = () => {}, waits = 0;
        slowRead = (u) => (held.test(u) ? (waits++, new Promise<void>((r) => { free = r; })) : undefined);
        fireEvent.click(screen.getByTestId("tc-start"));
        await waitFor(() => expect(waits).toBeGreaterThan(0));
        fireEvent.click(screen.getByTestId("tc-cancel"));
        await waitFor(() => expect(win()).toBeNull());
        slowRead = null;
        await act(async () => { free(); });
        await settle(); await settle();
        expect(starts(), String(held)).toEqual([]);
        expect(document.body.textContent).not.toMatch(/may have started/);
        cleanup(); resetState(); sent = [];
      }
    });
    it("a check that takes longer than a moment says that it is at work, by the button", async () => {
      const b = await d.go(CLEAN);
      mode = "never";
      fireEvent.click(b);
      const line = () => screen.queryAllByTestId("tc-working").map((x) => x.textContent).join(""); // (the document's own button has one too)
      await waitFor(() => expect(line()).toBe(" Checking the text for private details..."));
      expect(screen.getAllByTestId("tc-working").every((x) => x.getAttribute("role") === "status")).toBe(true);
      await act(async () => { late(); });
      await waitFor(() => expect(starts().length).toBe(1));
      await waitFor(() => expect(line()).toBe(""));
    });
    it("Tab goes round inside the window, both ways", async () => {
      await opened();
      const f = [...win()!.querySelectorAll<HTMLElement>("button, textarea")], first = f[0], last = f.at(-1)!;
      last.focus();
      expect(fireEvent.keyDown(last, { key: "Tab" })).toBe(false); // the browser's own step is stopped
      expect(document.activeElement).toBe(first);
      expect(fireEvent.keyDown(first, { key: "Tab", shiftKey: true })).toBe(false);
      expect(document.activeElement).toBe(last);
    });
    it("another person signed in before the click: the first person's text goes nowhere, not even to the check", async () => {
      const b = await d.go(DIRTY);
      whoami = "other"; sent = [];
      fireEvent.click(b);
      await settle();
      expect([sent.filter((x) => JSON.stringify(x.body ?? "").includes("Elm Street")), win()]).toEqual([[], null]);
    });
    it("while a start is out, more clicks do nothing: with a window and without", async () => {
      startAnswer = () => new Promise<Response>(() => {});
      const b = await d.go(CLEAN);
      fireEvent.click(b);
      await waitFor(() => expect(starts().length).toBe(1));
      fireEvent.click(b); await settle();
      expect(starts().length).toBe(1);
      cleanup(); sent = [];
      await opened();
      fireEvent.click(screen.getByTestId("tc-start"));
      await waitFor(() => expect(starts().length).toBe(1));
      fireEvent.click(screen.getByTestId("tc-start")); await settle();
      expect(starts().length).toBe(1);
    });
    it("a lost Start after a failed check: the window no longer says that nothing has started", async () => {
      const b = await d.go(CLEAN);
      mode = "500"; fireEvent.click(b);
      await screen.findByTestId("tc-window");
      expect(screen.getByTestId("tc-summary").textContent).toContain("It started nothing");
      startAnswer = () => new Response("{}", { status: 504 });
      fireEvent.click(screen.getByTestId("tc-start"));
      await waitFor(() => expect(screen.getByTestId("tc-problem").textContent).toMatch(/may have started/));
      expect(screen.getByTestId("tc-summary").textContent).toContain("An earlier try may have started.");
    });
    it("another person signed in between the check and Start: nothing starts and nothing of the first person stays", async () => {
      await opened();
      whoami = "other";
      fireEvent.click(screen.getByTestId("tc-start"));
      await waitFor(() => expect(win()).toBeNull());
      await settle();
      expect(starts()).toEqual([]);
    });
    it("signed out, or not sure who: nothing starts, the window keeps the text", async () => {
      for (const w of ["out", "500"] as const) {
        if (!win()) await opened();
        whoami = w;
        fireEvent.click(screen.getByTestId("tc-start"));
        await waitFor(() => expect(screen.getByTestId("tc-problem").textContent).toMatch(/could not confirm that you are still/));
        expect([starts().length, boxText().includes(TAKEN_OUT)]).toEqual([0, true]);
      }
    });
    it("the page's person changes while the window is open, or while the check is out: it closes, and nothing opens or starts late", async () => {
      await opened();
      act(() => { resetState(); });
      await waitFor(() => expect(win()).toBeNull());
      await settle();
      expect(starts()).toEqual([]);
      cleanup(); sent = [];
      for (const text of [CLEAN, DIRTY]) { // an answer for the person who is gone: it neither starts nor opens
        const b = await d.go(text);
        mode = "never"; sent = [];
        fireEvent.click(b);
        await waitFor(() => expect(sent.some((x) => x.url === "/workbench/text-check")).toBe(true));
        act(() => { resetState(); });
        await act(async () => { late(); });
        await settle();
        expect([starts().length, win()]).toEqual([0, null]);
        cleanup();
      }
    });
    it("leaving the page with the window open closes it and starts nothing", async () => {
      await opened();
      act(() => { window.history.pushState({}, "", "/settings"); window.dispatchEvent(new PopStateEvent("popstate")); });
      await waitFor(() => expect(win()).toBeNull());
      expect(starts()).toEqual([]);
    });
  });
}

describe("who is signed in, never answered", () => {
  it("counts as not sure: nothing starts, the window keeps the text", async () => {
    fireEvent.click(await DOORS[0].go(DIRTY));
    await screen.findByTestId("tc-window");
    whoami = "never";
    fireEvent.click(screen.getByTestId("tc-start"));
    await waitFor(() => expect(screen.getByTestId("tc-problem").textContent).toMatch(/could not confirm that you are still/), { timeout: 7500 });
    expect(sent.filter((x) => DOORS[0].url.test(x.url))).toEqual([]);
  });
});

describe("the ticked gaps", () => {
  it("each gap has its own box; a start sends every gap's words under its id, the list keeps the gaps", async () => {
    const g = [CLEAN, "Can my neighbour Marisol Featherstone refuse?", "Do building rules differ?"].map((text) => gaps.plantGap(PEOPLE.alice, { path: CPU, text }));
    await openDoc("words");
    fireEvent.click(await screen.findByTestId("dtab-coverage"));
    for (const x of g) fireEvent.click(await screen.findByTestId("gap-tick-" + x.id));
    fireEvent.click(screen.getByTestId("cov-research"));
    await screen.findByTestId("tc-window");
    expect(screen.getAllByTestId("tc-field").length).toBe(3);
    expect(screen.getByTestId("tc-summary").textContent).toBe("1 private detail was found, in 1 of the 3 gaps. It is taken out. There may be more, so read all three through.");
    fireEvent.click(screen.getByTestId("tc-start"));
    await waitFor(() => expect(win()).toBeNull());
    const b = sent.find((x) => /gaps\/research$/.test(x.url))!.body;
    expect(new Map(b.texts.map((t: any) => [t.id, t.text])).get(g[1].id)).toBe("Can my neighbour a person refuse?");
    expect(new Set(b.texts.map((t: any) => t.id))).toEqual(new Set(b.ids));
    await waitFor(() => expect(screen.getByTestId("cov-researching").textContent).toContain("Marisol Featherstone")); // the person's own list
    await waitFor(() => expect(document.activeElement?.id).toBe("cov-h-mine"));
  });
});

describe("Use this: steer", () => {
  it("the run's steering point is read again right before the start, and one that is gone sends nothing", async () => {
    const b = await DOORS[2].go(DIRTY);
    fireEvent.click(b);
    await screen.findByTestId("tc-window");
    const run = sent.length;
    const read = chat.handle;
    chat.handle = (m: string, u: string, ...a: any[]) => (m === "GET" && /\/research\/runs\/[^/?]+$/.test(u.split("?")[0]) ? { status: 404, body: { error: "x" } } : read.call(chat, m, u, ...a));
    fireEvent.click(screen.getByTestId("tc-start"));
    await waitFor(() => expect(screen.getByTestId("tc-problem").textContent).toBe("That run is not available."));
    expect(sent.slice(run).filter((x) => DOORS[2].url.test(x.url))).toEqual([]);
  });
});

describe("the window is modal", () => {
  it("the page behind it is inert while it is open (a scrolling region behind it must not be the only thing left to focus), and not after it closes", async () => {
    for (const d of DOORS) {
      cleanup(); resetState();
      const b = await d.go(DIRTY);
      const page = screen.getByTestId("page");
      expect(page.hasAttribute("inert"), d.name + ": before").toBe(false);
      fireEvent.click(b);
      await screen.findByTestId("tc-window");
      expect(page.hasAttribute("inert"), d.name + ": window open").toBe(true);
      expect(page.contains(screen.getByTestId("tc-window")), d.name + ": the window is outside the inert page").toBe(false);
      fireEvent.click(screen.getByTestId("tc-cancel"));
      await waitFor(() => expect(screen.queryByTestId("tc-window")).toBeNull());
      expect(page.hasAttribute("inert"), d.name + ": after").toBe(false);
    }
  });
});

describe("the quiet lines", () => {
  it("stand by each button, tied to it, whether or not a window opens", async () => {
    const line: Record<string, string> = { "Research this": "Research turns the selected text into internet searches.", "Research the ticked gaps": "Research turns the ticked gaps into internet searches.", "Use this: steer": "Steering turns this answer into internet searches." };
    for (const d of DOORS) {
      cleanup(); resetState();
      const b = await d.go(CLEAN);
      expect(document.getElementById(b.getAttribute("aria-describedby")!)?.textContent, d.name).toBe(line[d.name]);
    }
  });
});
