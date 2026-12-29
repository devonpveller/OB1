// rw-imports-any-place: who sees it and where it lands are two independent choices, for one link, one file, many links, many files and a big
// file; a person is asked for right before every write; a lost answer is looked up, never sent twice; the marks of an item kept for the person
// alone and of one with little text; no word of the inside on the screen. One fake of the real routes (e2e/imports-fake.mjs) behind the door.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { choosePlace, placesReady } from "./imports-helpers";
import { App } from "../src/App";
import { Imports } from "../src/screens/imports/Imports";
import { setFetcher, clearRequestLog, requestLog } from "../src/lib/api";
import { resetState, setLockedDocument } from "../src/lib/state";
import { createFake, MB } from "../e2e/imports-fake.mjs";
import { SEND_LIMIT, UPLOAD_TUNING } from "../src/screens/imports/imports-data";
import { READ_BACK_MS } from "../src/lib/lost-answer";
import { CHECKED, KEPT, LITTLE, MAYBE_SAVED, SAID } from "../src/screens/imports/imports-words";

const IDEA = "11111111-1111-4111-8111-111111111111", DOC = "documents/k-a/alpha-plan.md";
let fake = createFake();
let who = "alice";
let sent: { method: string; path: string; json: any; form: any }[] = [];
let answers: (path: string, method: string) => Response | Promise<Response> | "lose" | "never" | undefined = () => undefined; // before the fake (nothing reached the server), or lose / never: AFTER it did
let onWho: (() => void) | null = null; // runs when the screen asks who is signed in
const j = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s });
const PIECES = /\/uploads\/[^/]+\/pieces$/;

function stub() {
  setFetcher(async (u, init) => {
    const x = new URL(u, "http://x"), path = x.pathname, method = init?.method ?? "GET", sub = "u-" + who;
    if (path === "/workbench/auth/me") return j({ mode: "forward-auth" });
    if (path === "/workbench/workspace/whoami") { onWho?.(); return who === "out" ? j({ error: "sign in" }, 401) : who === "lost" ? j({}, 503) : j({ subject_sub: "u-" + who, actor_sub: "u-" + who, name: who }); }
    let json: any = {}, form: any = null, bytes: any = null;
    if (method === "PUT") { const b = init!.body as Blob; bytes = { length: b.size, head: await b.slice(0, 512).text() }; }
    else if (init?.body instanceof FormData) {
      form = {};
      for (const [k, v] of init.body.entries()) { const val = v instanceof File ? { name: v.name, head: await v.slice(0, 512).text() } : v; form[k] = k in form ? ([] as any[]).concat(form[k], val) : val; }
    } else if (init?.body) json = JSON.parse(String(init.body));
    if (method !== "GET") sent.push({ method, path, json, form });
    const a = answers(path, method);
    if (a && a !== "lose" && a !== "never") return a;
    const r = fake.handle({ who: sub, method, path, query: Object.fromEntries(x.searchParams), json, form, bytes });
    if (a === "lose") throw new TypeError("network error: the answer was lost");
    if (a === "never") return new Promise<Response>((_, no) => init?.signal?.addEventListener("abort", () => no(new DOMException("aborted", "AbortError"))));
    return r ? j(r.body, r.status) : j({}, 404);
  });
}
const FIGS = { passages: 1, claims: 0, topics: 0, names: 0, matched: 0, links: 0, duplicates: 0 };
const outcomeFor = (id: string, everyone: boolean, over: any = {}) => fake.outcomes.set(id, { job_id: id, who_sees: everyone ? "everyone" : "only_me", landed: { kind: everyone ? "shared" : "own_private", id: null, title: "t" }, reading: "complete", ...FIGS, quality: null, connections: { gaps: [], sources: [], topics: [] }, ...over });

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); who = "alice"; sent = []; answers = () => undefined; onWho = null;
  SEND_LIMIT.ms = 30_000; SEND_LIMIT.fileMs = 300_000; READ_BACK_MS.ms = 12_000; UPLOAD_TUNING.retryDelayMs = 0; UPLOAD_TUNING.retries = 0;
  window.localStorage.clear(); window.sessionStorage.clear();
  fake = createFake();
  fake.docs.push({ owner: "u-alice", path: DOC, title: "ALPHA plan", refinery: false });
  fake.ideas.push({ owner: "u-alice", id: IDEA, title: "ALPHA idea", status: "open" });
  stub();
});
afterEach(() => { answers = () => undefined; });

const open = async () => {
  window.history.pushState({}, "", "/imports");
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("imports")).toBeTruthy());
  await waitFor(() => expect(screen.queryByTestId("imp-loading")).toBeNull());
};
const openAdd = async () => { await open(); fireEvent.click(screen.getByTestId("imp-add-toggle")); await placesReady(); };
const press = () => fireEvent.click(screen.getByTestId("add-submit"));
const pdf = (name: string) => new File(["%PDF-1.7 " + name], name, { type: "application/pdf" });
const bigPdf = () => { const a = new Uint8Array(26 * MB); a.set(new TextEncoder().encode("%PDF-1.7 ")); return new File([a], "big.pdf", { type: "application/pdf" }); };
const rowOf = async (t: string) => waitFor(() => { const r = screen.getAllByTestId("imp-row").find((x) => x.textContent!.includes(t)); expect(r).toBeTruthy(); return r!; });
const note = () => screen.getByTestId("imp-note").textContent!;
const problem = () => screen.getByTestId("add-problem").textContent!;
const typeLink = (l = "https://alpha.example/one") => fireEvent.change(screen.getByTestId("add-link"), { target: { value: l } });

// ── the two choices ──
const WHO = [["Only me", "who-me", "only_me"], ["Everyone", "who-all", "everyone"]] as const;
const WHERE = [["the library", null, {}], ["a document", "ALPHA plan", { path: DOC }], ["an idea", "ALPHA idea", { refinery_id: IDEA }]] as const;
const GIVE = {
  "one link": () => typeLink(),
  "one file": () => fireEvent.change(screen.getByTestId("add-file"), { target: { files: [pdf("one.pdf")] } }),
  "many links": () => { fireEvent.click(screen.getByTestId("mode-links")); fireEvent.change(screen.getByTestId("add-paste"), { target: { value: "https://alpha.example/1\nhttps://alpha.example/2" } }); },
  "many files": () => { fireEvent.click(screen.getByTestId("mode-files")); fireEvent.change(screen.getByTestId("add-files"), { target: { files: [pdf("a.pdf"), pdf("b.pdf")] } }); },
  "a file over 25 MB": () => fireEvent.change(screen.getByTestId("add-file"), { target: { files: [bigPdf()] } }),
};
describe("who sees it and where it lands are two choices: every combination is what the request says (acceptance 2)", () => {
  for (const [whoName, whoBtn, whoSees] of WHO) for (const [whereName, pick, place] of WHERE) for (const [giveName, give] of Object.entries(GIVE)) {
    it(`${giveName}, ${whoName}, ${whereName}`, async () => {
      await openAdd();
      fireEvent.click(screen.getByTestId(whoBtn));
      if (pick) await choosePlace(pick);
      give(); press();
      const n = giveName.startsWith("many") ? 2 : 1;
      await waitFor(() => expect(fake.jobs.size).toBe(n));
      const last = sent[sent.length - 1], body = last.form ?? last.json;
      const single = whoSees === "only_me" && pick !== null && (giveName === "one link" || giveName === "one file");
      expect(last.path.replace(/uploads\/[^/]+/, "uploads/{id}")).toBe(giveName === "a file over 25 MB" ? "/workbench/contract/uploads/{id}/finish" : single ? "/workbench/intake/add" : giveName.endsWith("files") || giveName === "one file" ? "/workbench/intake/batch/files" : "/workbench/intake/batch");
      expect({ path: body.path, refinery_id: body.refinery_id }).toEqual({ path: undefined, refinery_id: undefined, ...place });
      expect(body.who_sees).toBe(single ? undefined : whoSees);
      for (const made of fake.jobs.values()) {
        expect({ d: made.doc_path, i: made.refinery_id }).toEqual({ d: (place as any).path ?? null, i: (place as any).refinery_id ?? null });
        if (!single) expect(fake.batches.get(made.batch_id)!.who_sees).toBe(whoSees);
      }
      // the message and the row say both choices
      await waitFor(() => expect(note()).toMatch(/^Added/));
      expect(note()).toContain(pick === null ? "the library" : pick === "ALPHA plan" ? "your document" : "your idea");
      expect(note()).toMatch(whoSees === "only_me" ? /and only you see (it|them)\./ : /checked before anyone else sees (it|them)\./);
      if (n === 1) expect((await waitFor(() => screen.getByTestId("imp-row"))).textContent).toContain(whoSees === "only_me" ? "Private to you" : "For Everyone");
    });
  }
  it("changing one choice leaves the other, and what was typed, as they were", async () => {
    await openAdd(); typeLink(); await choosePlace("ALPHA idea");
    for (const b of ["who-all", "who-me", "who-all"]) { fireEvent.click(screen.getByTestId(b)); expect(screen.getByTestId("where-offered").textContent).toBe("For idea: ALPHA idea"); expect(screen.getByTestId("where-offered").getAttribute("aria-pressed")).toBe("true"); }
    fireEvent.click(screen.getByTestId("where-library"));
    expect(screen.getByTestId("who-all").getAttribute("aria-pressed")).toBe("true");
    expect((screen.getByTestId("add-link") as HTMLInputElement).value).toBe("https://alpha.example/one");
  });
  it("the document locked for the session comes first, but never over a choice the person has made", async () => {
    setLockedDocument({ id: DOC, title: "ALPHA plan" } as any);
    await openAdd();
    await waitFor(() => expect(screen.getByTestId("where-offered").getAttribute("aria-pressed")).toBe("true"));
    cleanup();
    let go!: () => void; const gate = new Promise<void>((x) => { go = x; });
    answers = (p) => (/contract\/documents$/.test(p) ? gate.then(() => j({ documents: [{ title: "ALPHA plan", path: DOC }] })) : undefined);
    await open(); fireEvent.click(screen.getByTestId("imp-add-toggle"));
    fireEvent.click(screen.getByTestId("where-library")); go(); await placesReady();
    expect(screen.getByTestId("where-library").getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByTestId("where-offered")).toBeNull();
  });
  it("the library is offered and works when neither list could be read, and the line says which", async () => {
    answers = (p) => (/contract\/(documents|ideas)$/.test(p) ? j({ error: "INTERNAL-LEAK" }, 500) : undefined);
    await openAdd();
    await waitFor(() => expect(screen.getByTestId("where-failed").textContent).toMatch(/^Your documents and ideas could not be listed just now\. The library still takes it\./));
    expect(screen.queryByTestId("where-empty")).toBeNull();
    typeLink(); press();
    await waitFor(() => expect(fake.jobs.size).toBe(1));
    expect(document.body.textContent).not.toMatch(/INTERNAL-LEAK/);
  });
  it("one list failing takes only that list away; Try again reads it", async () => {
    let down = true;
    answers = (p) => (down && /contract\/documents$/.test(p) ? j({}, 500) : undefined);
    await openAdd();
    await waitFor(() => expect(screen.getByTestId("where-failed").textContent).toMatch(/^Your documents could not be listed/));
    await choosePlace("ALPHA idea");
    down = false;
    fireEvent.click(within(screen.getByTestId("where-failed")).getByRole("button"));
    await waitFor(() => expect(screen.queryByTestId("where-failed")).toBeNull());
    await choosePlace("ALPHA plan");
  });
  it("the pasted lines are numbered, so 'Repeat of line 1' can be found", async () => {
    await openAdd(); fireEvent.click(screen.getByTestId("mode-links"));
    fireEvent.change(screen.getByTestId("add-paste"), { target: { value: "https://alpha.example/1\nnot one\nhttps://alpha.example/1" } });
    await waitFor(() => expect(screen.getByTestId("paste-lines").textContent).toContain("Ready"));
    expect([...screen.getByTestId("paste-lines").children].map((l) => [...l.children].map((c) => c.textContent))).toEqual([["1", "https://alpha.example/1", "Ready"], ["2", "not one", "Not a link"], ["3", "https://alpha.example/1", "Repeat of line 1"]]);
  });
  it("a repeat or an item that is there already is skipped, and says so; when that was all, the form stays", async () => {
    fake.known.set("https://alpha.example/1", "already a source there");
    await openAdd(); await choosePlace("ALPHA plan"); GIVE["many links"](); press();
    await waitFor(() => expect(note()).toBe("Added 1 of 2. It lands in your document, and only you see it. 1 skipped: It is already a source of that document or idea."));
    cleanup(); fake.known.set("https://alpha.example/2", "already in the shared library");
    await openAdd(); GIVE["many links"](); press();
    await waitFor(() => expect(problem()).toBe("Nothing was imported. It is already a source of that document or idea. The copy that is there stays as it is."));
  });
});

// ── the person is asked for right before every write ──
const seedFor = {
  failed: () => fake.seed("u-alice", { url: "https://alpha.example/f", status: "failed", error: "the page answered with an error", doc_path: DOC }),
  running: () => fake.seed("u-alice", { url: "https://alpha.example/r", status: "fetching", doc_path: DOC }),
  upload: () => { const r = fake.handle({ who: "u-alice", method: "POST", path: "/workbench/contract/uploads", json: { filename: "paused.pdf", size: 40 * MB, sha256: "a".repeat(64) } })!; fake.uploads.get(r.body.id).updated -= 600_000; },
};
const WRITES: Record<string, { before: () => Promise<void>; go: () => void; hits: RegExp; says: () => string; writes?: number }> = {
  "the single add": { before: async () => { await openAdd(); typeLink(); await choosePlace("ALPHA plan"); }, go: press, hits: /intake\/add$/, says: () => problem() },
  "many links": { before: async () => { await openAdd(); GIVE["many links"](); }, go: press, hits: /intake\/batch$/, says: () => problem() },
  "many files": { before: async () => { await openAdd(); GIVE["many files"](); }, go: press, hits: /batch\/files$/, says: () => problem() },
  "Retry": { before: async () => { seedFor.failed(); await open(); fireEvent.click(await rowOf("/f")); }, go: () => fireEvent.click(screen.getByTestId("fc-retry")), hits: /retry$/, says: () => note() },
  "Cancel": { before: async () => { seedFor.running(); await open(); fireEvent.click(await rowOf("/r")); }, go: () => fireEvent.click(screen.getByTestId("imp-cancel")), hits: /cancel$/, says: () => note() },
  "Remove an upload": { before: async () => { seedFor.upload(); await open(); fireEvent.click(await waitFor(() => screen.getByTestId("imp-upload-remove"))); }, go: () => fireEvent.click(screen.getByTestId("imp-upload-remove-yes")), hits: /uploads\/[^/]+$/, says: () => note() },
  "the start of a big upload": { before: async () => { await openAdd(); GIVE["a file over 25 MB"](); }, go: press, hits: /contract\/uploads$/, says: () => screen.getByTestId("imp-upload-why").textContent! },
};
describe("the person is asked for right before every write", () => {
  for (const [name, w] of Object.entries(WRITES)) {
    const hits = () => sent.filter((x) => w.hits.test(x.path)).length;
    it(`${name}: another person signed in elsewhere meanwhile: nothing is sent, and the screen says so`, async () => {
      await w.before(); who = "bob"; sent = [];
      w.go();
      await waitFor(() => expect(w.says()).toMatch(/Someone else is signed in now, so nothing was sent\. Reload the page\./));
      expect(hits()).toBe(0);
    });
    it(`${name}: signed out, or it cannot be checked: nothing is sent`, async () => {
      await w.before(); who = "out"; sent = [];
      w.go();
      await waitFor(() => expect(w.says()).toMatch(/You are signed out, so nothing was sent\./));
      expect(hits()).toBe(0);
      cleanup(); who = "alice"; fake.jobs.clear(); fake.uploads.clear(); answers = () => undefined;
      await w.before(); who = "lost"; sent = [];
      // (Remove reads the person's own uploads first: the fake answers them as before, only the question who is signed in fails)
      const real = fake.handle.bind(fake); fake.handle = (q: any) => real({ ...q, who: q.who === "u-lost" ? "u-alice" : q.who });
      w.go();
      await waitFor(() => expect(w.says()).toMatch(/It could not be checked who is signed in, so nothing was sent\. Try again in a moment\./));
      expect(hits()).toBe(0);
    });
    it(`${name}: the person on the page changes (and back) while the question is out: nothing is sent`, async () => {
      await w.before(); sent = [];
      onWho = () => { onWho = null; resetState(); }; // the epoch moves on although the answer names the same person
      w.go();
      await waitFor(() => expect(w.says()).toMatch(/Someone else is signed in now, so nothing was sent\./));
      expect(hits()).toBe(0);
    });
    it(`${name}: the same person, signed in: it is sent once, also when pressed twice`, async () => {
      await w.before(); sent = [];
      w.go(); try { w.go(); } catch { /* the button is gone already */ }
      await waitFor(() => expect(hits()).toBe(1));
      await new Promise((r) => setTimeout(r, 30));
      expect(hits()).toBe(1);
    });
  }
  it("the form submitted twice before the first answer is one request", async () => {
    await openAdd(); typeLink(); sent = [];
    const form = screen.getByTestId("imp-form").querySelector("form")!;
    fireEvent.submit(form); fireEvent.submit(form);
    await waitFor(() => expect(screen.queryByTestId("imp-form")).toBeNull());
    expect(sent.filter((x) => x.method === "POST")).toHaveLength(1);
  });
  it("the finish of a big upload is asked for too: a change while its pieces go up leaves the upload unfinished", async () => {
    await openAdd(); GIVE["a file over 25 MB"]();
    answers = (p, m) => { if (m === "PUT" && PIECES.test(p)) who = "bob2"; return undefined; };
    // the pieces themselves go to the first person's own session: the fake is asked as them
    const real = fake.handle.bind(fake);
    fake.handle = (r: any) => real({ ...r, who: /contract\/uploads/.test(r.path) ? "u-alice" : r.who });
    press();
    await waitFor(() => expect(screen.getByTestId("imp-upload-why").textContent).toMatch(/Someone else is signed in now/));
    expect(sent.some((x) => /finish$/.test(x.path))).toBe(false);
    expect(fake.jobs.size).toBe(0);
  });
  it("Try the failed ones again asks before EACH one", async () => {
    const b = fake.handle({ who: "u-alice", method: "POST", path: "/workbench/intake/batch", json: { who_sees: "only_me", text: "https://a.example/1\nhttps://a.example/2" } })!.body;
    for (const it of b.items) fake.set(it.job.id, "failed", "the page answered with an error");
    await open(); fireEvent.click(await waitFor(() => screen.getByTestId("imp-group")));
    let asked = 0; onWho = () => { if (++asked === 2) who = "bob"; };
    sent = [];
    fireEvent.click(screen.getByTestId("imp-retry-all"));
    await waitFor(() => expect(note()).toMatch(/1 of 2\..*Someone else is signed in now/));
    expect(sent.filter((x) => /retry$/.test(x.path))).toHaveLength(1);
  });
});

// ── lost answers ──
describe("an answer that is lost or never comes is looked up, never sent twice", () => {
  for (const how of ["lose", "never"] as const) {
    for (const [name, prep, path] of [["one link into a document", async () => { typeLink(); await choosePlace("ALPHA plan"); }, /intake\/add$/], ["many links", async () => GIVE["many links"](), /intake\/batch$/], ["many files", async () => GIVE["many files"](), /batch\/files$/]] as const) {
      it(`${name}, ${how === "lose" ? "lost" : "never answered"}, but it arrived: the list is read and says so`, async () => {
        SEND_LIMIT.ms = 60; SEND_LIMIT.fileMs = 60;
        await openAdd(); await prep();
        answers = (p, m) => (m === "POST" && path.test(p) ? how : undefined);
        press();
        await waitFor(() => expect(note()).toMatch(/^The answer did not come back, but (the item is|all of them are) in the list\.$/));
        expect(sent.filter((x) => path.test(x.path))).toHaveLength(1);
      });
    }
  }
  it("it did not arrive: the form stays with what was typed, says to look first, and nothing is sent again", async () => {
    await openAdd(); typeLink();
    answers = (p, m) => (m === "POST" && /batch$/.test(p) ? Promise.reject(new TypeError("dropped")) : undefined);
    press();
    await waitFor(() => expect(problem()).toBe("The answer did not come back, and nothing new is in the list yet. Look at the list in a minute before you add it again: it may still arrive."));
    expect((screen.getByTestId("add-link") as HTMLInputElement).value).toBe("https://alpha.example/one");
    expect((screen.getByTestId("add-submit") as HTMLButtonElement).disabled).toBe(false);
    expect(sent).toHaveLength(1);
  });
  it("... and when the list cannot be read either: it may or may not have been added", async () => {
    await openAdd(); typeLink();
    answers = (p, m) => (m === "POST" && /batch$/.test(p) ? "lose" : p === "/workbench/intake/jobs" ? j({}, 503) : undefined);
    press();
    await waitFor(() => expect(problem()).toMatch(/It may or may not have been added: reload the page and look before you add it again\.$/));
  });
  it("an old item with the same link is not taken for the new one", async () => {
    fake.seed("u-alice", { url: "https://alpha.example/one", status: "held", doc_path: DOC });
    await openAdd(); typeLink();
    answers = (p, m) => (m === "POST" && /batch$/.test(p) ? Promise.reject(new TypeError("dropped")) : undefined);
    press();
    await waitFor(() => expect(problem()).toMatch(/nothing new is in the list yet/));
  });
  it("Retry: lost but done, and lost and not done, are told apart by the list", async () => {
    await WRITES["Retry"].before();
    answers = (p) => (/retry$/.test(p) ? "lose" : undefined);
    fireEvent.click(screen.getByTestId("fc-retry"));
    await waitFor(() => expect(note()).toMatch(/^Trying again\. It runs once more/));
    cleanup(); fake.jobs.clear();
    answers = () => undefined; await WRITES["Retry"].before();
    answers = (p) => (/retry$/.test(p) ? Promise.reject(new TypeError("dropped")) : undefined);
    fireEvent.click(screen.getByTestId("fc-retry"));
    await waitFor(() => expect(note()).toBe("The answer did not come back, and the item is as it was. Try again in a moment."));
  });
  it("Cancel: lost, and the list cannot be read: may or may not", async () => {
    await WRITES["Cancel"].before();
    answers = (p) => (/cancel$/.test(p) ? "lose" : p === "/workbench/intake/jobs" ? j({}, 503) : undefined);
    fireEvent.click(screen.getByTestId("imp-cancel"));
    await waitFor(() => expect(note()).toMatch(/may or may not have happened/));
  });
  it("an older read of the list never replaces a newer one", async () => {
    seedFor.running(); let n = 0, late!: () => void; const gate = new Promise<void>((x) => { late = x; });
    await open(); fireEvent.click(await rowOf("/r"));
    const old = fake.handle({ who: "u-alice", method: "GET", path: "/workbench/intake/jobs" })!.body;
    answers = (p) => (p === "/workbench/intake/jobs" && ++n === 1 ? gate.then(() => j(old)) : undefined);
    fireEvent.click(screen.getByTestId("imp-cancel"));                                     // its re-read is the slow one
    await waitFor(() => expect(n).toBe(1));
    fireEvent.click(screen.getByTestId("imp-add-toggle")); await placesReady(); typeLink(); press(); // ... and this one's is quick
    await waitFor(async () => expect((await rowOf("/r")).textContent).toContain("Cancelled"));
    late(); await new Promise((x) => setTimeout(x, 30));
    expect((await rowOf("/r")).textContent).toContain("Cancelled"); expect(screen.getAllByTestId("imp-row")).toHaveLength(2);
  });
  it("a list that never answers ends in the failure card, not in an endless Loading", async () => {
    READ_BACK_MS.ms = 60;
    // lost-answer's default limit is read at each call
    answers = (p) => (p === "/workbench/intake/jobs" ? "never" : undefined);
    window.history.pushState({}, "", "/imports"); render(<App />);
    await waitFor(() => expect(screen.getByTestId("imp-failed")).toBeTruthy());
    expect(screen.queryByTestId("imp-empty")).toBeNull();
  });
});

// ── the marks (acceptance 8) ──
const send = (o: { who_sees: string; text?: string; file?: string; place?: any }) => fake.handle({ who: "u-alice", method: "POST", path: o.file ? "/workbench/intake/batch/files" : "/workbench/intake/batch",
  ...(o.file ? { form: { who_sees: o.who_sees, files: { name: o.file, head: o.file.endsWith(".pdf") ? "%PDF-1.7" : "<html>" }, ...o.place } } : { json: { who_sees: o.who_sees, text: o.text, ...o.place } }) })!.body.items[0].job.id as string;
describe("a finished item says on its row, and in its details, when it was kept for the person alone and when little could be read", () => {
  const see = async (t: string) => { const r = await rowOf(t); return { kept: within(r).queryByTestId("imp-mark-kept")?.textContent ?? null, little: within(r).queryByTestId("imp-mark-little")?.textContent ?? null, text: r.textContent! }; };
  it("sent for Everyone, not reached: the row says it with score and limit; the details with the reason and where it is", async () => {
    const id = send({ who_sees: "everyone", text: "https://alpha.example/low", place: { path: DOC } });
    fake.land(id, { decision: "kept_private", score: 0.41 }); outcomeFor(id, false);
    await open();
    const r = await see("/low");
    expect(r.kept).toBe("Sent for Everyone, kept for you only (score 0.41, 0.60 needed)."); expect(r.little).toBeNull(); expect(r.text).toContain("Private to you");
    fireEvent.click(await rowOf("/low"));
    expect(screen.getByTestId("imp-kept").textContent).toBe(KEPT.kept_private + " It got a score 0.41, 0.60 needed. It is still a source of your document.");
    expect(screen.getByTestId("imp-who-long").textContent).toBe("Only you. You sent it for Everyone, and it was not shared.");
    expect(screen.queryByTestId("imp-little")).toBeNull();
  });
  it("kept by the checks: another sentence, no score; in an idea and in the library it says which", async () => {
    const a = send({ who_sees: "everyone", text: "https://alpha.example/flag", place: { refinery_id: IDEA } }), b = send({ who_sees: "everyone", text: "https://alpha.example/lib" });
    fake.land(a, { decision: "kept_checks" }); fake.land(b, { decision: "kept_checks" }); outcomeFor(a, false); outcomeFor(b, false);
    await open();
    expect((await see("/flag")).kept).toBe("Sent for Everyone, kept for you only.");
    fireEvent.click(screen.getByTestId("filter-mine")); expect(screen.getAllByTestId("imp-row")).toHaveLength(2); // both are private to her, whatever they were sent as
    fireEvent.click(await rowOf("/flag")); expect(screen.getByTestId("imp-kept").textContent).toBe(KEPT.kept_checks + " It is still a source of your idea.");
    fireEvent.click(await rowOf("/lib")); expect(screen.getByTestId("imp-kept").textContent).toBe(KEPT.kept_checks + " It is in your library.");
  });
  it("the nearest states where it is NOT true carry no such mark: shared, sent as Only me, still running, failed", async () => {
    const ok = send({ who_sees: "everyone", text: "https://alpha.example/passed" }), me = send({ who_sees: "only_me", text: "https://alpha.example/mine" });
    const run = send({ who_sees: "everyone", text: "https://alpha.example/running" }), bad = send({ who_sees: "everyone", text: "https://alpha.example/broken" });
    fake.land(ok, { decision: "shared" }); fake.land(me); fake.set(run, "extracting"); fake.set(bad, "failed", "the page answered with an error");
    await open();
    for (const [t, pill] of [["/passed", "Shared"], ["/mine", "Private to you"], ["/running", "For Everyone"], ["/broken", "For Everyone"]]) {
      const r = await see(t); expect([t, r.kept, r.little]).toEqual([t, null, null]); expect(r.text).toContain(pill);
    }
  });
  for (const [what, make, kind, short] of [
    ["a file of pictures", () => send({ who_sees: "only_me", file: "scan.pdf" }), "pdf", "Its pages are probably pictures."],
    ["a page", () => send({ who_sees: "only_me", text: "https://alpha.example/app" }), "page", "The page probably shows its text only in a browser."],
    ["a video", () => { const id = send({ who_sees: "only_me", text: "https://www.youtube.com/watch?v=abc" }); fake.jobs.get(id).content_type = "youtube_transcript"; return id; }, "video", "Its transcript is very short."],
  ] as const) it(`little text, ${what}: the count and the likely reason on the row, and what to do in the details`, async () => {
    const id = make(); fake.land(id, { little: 71 }); outcomeFor(id, false);
    await open();
    const row = await waitFor(() => screen.getByTestId("imp-row"));
    expect(within(row).getByTestId("imp-mark-little").textContent).toBe("Only 71 characters of text could be read. " + short);
    expect(within(row).queryByTestId("imp-mark-kept")).toBeNull();
    fireEvent.click(row);
    expect(screen.getByTestId("imp-little").textContent).toBe("Only 71 characters of text could be read. " + LITTLE[kind]);
  });
  it("one character is 'character'; none at all has its own sentence; no number given is no mark", async () => {
    const a = send({ who_sees: "only_me", file: "a.pdf" }), b = send({ who_sees: "only_me", file: "b.pdf" }), c = send({ who_sees: "only_me", file: "c.pdf" });
    fake.land(a, { little: 1 }); fake.land(b); fake.land(c, { little: 0 });
    await open();
    expect((await see("c.pdf")).little).toBe("No text could be read from it. Its pages are probably pictures.");
    expect((await see("a.pdf")).little).toMatch(/^Only 1 character of text/); expect((await see("b.pdf")).little).toBeNull();
  });
  it("an item that is in the shared library but was not added to the document says that, and Retry is offered", async () => {
    const id = send({ who_sees: "everyone", text: "https://alpha.example/half", place: { path: DOC } });
    fake.set(id, "failed", "it is in the shared library, but adding it to your document or idea did not finish");
    await open(); fireEvent.click(await rowOf("/half"));
    expect((await rowOf("/half")).textContent).toContain("Shared");
    expect(screen.getByTestId("imp-landed").textContent).toBe("The shared library only.");
    expect(screen.getByTestId("fc-what").textContent).toMatch(/It is in the shared library, but it was not added to your document or idea\./);
    expect(screen.getByTestId("fc-retry")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show details" })).toBeNull();
    expect(screen.getByTestId("imp-failure").textContent).not.toMatch(/Nothing was (kept|changed)|stopped before anything/);
  });
});

// ── after its item is in the shared library, no failure says that nothing was shared ──
describe("a job that has shared its item, and could not finish, says where the item is", () => {
  const seed = async (error: string, status = "failed", over: any = {}) => {
    const id = send({ who_sees: "everyone", text: "https://alpha.example/x", place: { path: DOC } });
    fake.set(id, status, error); Object.assign(fake.jobs.get(id), over);
    await open(); fireEvent.click(await rowOf("/x")); return id;
  };
  const NOTHING = /Nothing was (kept|shared|changed|added)|Nowhere\. |stopped before anything/;
  it("the place is gone: the shared library only; the fix does not say it was not kept", async () => {
    await seed("it is in the shared library, but the document or idea it was also to land in is no longer there");
    expect((await rowOf("/x")).textContent).toContain("Shared");
    expect(screen.getByTestId("imp-landed").textContent).toBe("The shared library only.");
    expect(screen.getByTestId("fc-what").textContent).toMatch(/It is in the shared library/);
    expect(screen.getByTestId("imp-failure").textContent).not.toMatch(NOTHING);
  });
  it("whether it was added is not known: it says so, and does not claim either", async () => {
    await seed("it is in the shared library; whether it was also added to your document or idea is not known");
    expect((await rowOf("/x")).textContent).toContain("Shared");
    expect(screen.getByTestId("imp-landed").textContent).toMatch(/^The shared library\. Whether also in .* is not known\.$/);
    expect(screen.getByTestId("imp-failure").textContent).not.toMatch(NOTHING);
  });
  it("removed from the shared library since: nobody sees it now, and that is what it says", async () => {
    await seed("it was shared, and has been removed from the shared library since");
    expect((await rowOf("/x")).textContent).toContain("Nobody now");
    expect(screen.getByTestId("imp-who-long").textContent).toBe("Nobody now. It was shared with everyone, and it has been removed from the shared library since.");
    expect(screen.getByTestId("imp-landed").textContent).toBe("Nowhere now. It was in the shared library, and was removed there.");
    expect(screen.queryByRole("button", { name: "Show details" })).toBeNull();
  });
  it("a save whose answer was lost: it may have been kept, so neither yes nor no", async () => {
    await seed(MAYBE_SAVED);
    expect(screen.getByTestId("imp-landed").textContent).toMatch(/^Not known\./);
    expect(screen.getByTestId("imp-who-long").textContent).toBe("You sent it for Everyone. Whether it was shared is not known.");
    expect(screen.queryByRole("button", { name: "Show details" })).toBeNull();
  });
  it("while Retry only adds it, there is no Cancel (there is nothing to stop)", async () => {
    await seed(null as any, "fetching", { landed_shared: true });
    expect(screen.queryByTestId("imp-cancel")).toBeNull();
  });
});

// ── what is there already ──
describe("many links: which ones are there already is looked up before they are sent", () => {
  const A = "https://alpha.example/a", B = "https://alpha.example/b", C = "https://alpha.example/c", D = "https://alpha.example/d";
  const paste = (t: string) => fireEvent.change(screen.getByTestId("add-paste"), { target: { value: t } });
  const marks = () => [...screen.getByTestId("paste-lines").children].map((l) => l.children[2].textContent);
  const settled = () => waitFor(() => expect(marks()).not.toContain("Checking"));
  const checks = () => sent.filter((x) => /batch\/check$/.test(x.path));
  const start = async () => {
    fake.known.set(A, "already in the shared library"); fake.known.set(B, "already in your Library (only you see it)"); fake.known.set(C, "already added to one of your ideas");
    await openAdd(); fireEvent.click(screen.getByTestId("mode-links"));
  };
  it("each line says where the copy is, the summary counts them, and the button counts what is left; it is asked once, after the last key", async () => {
    await start(); paste(A); paste([A, B, C, D, "see the thread", D].join("\n"));
    expect(marks()).toEqual(["Checking", "Checking", "Checking", "Checking", "Not a link", "Repeat of line 4"]);
    await settled();
    expect(marks()).toEqual(["In the Library: skipped", "In the Library: skipped", "In one of your ideas: skipped", "Ready", "Not a link", "Repeat of line 4"]);
    expect(screen.getByTestId("paste-summary").textContent).toBe("6 lines: 1 to import \u00b7 1 not a link \u00b7 1 repeat \u00b7 3 already in the Library (skipped)");
    expect(screen.getByTestId("add-submit").textContent).toMatch(/\b1\b/);
    expect(checks()).toHaveLength(1); expect(checks()[0].json).toEqual({ who_sees: "only_me", text: [A, B, C, D, "see the thread", D].join("\n") });
  });
  it("the switch: off, they are imported as new copies and the request says so; on again, they are skipped", async () => {
    await start(); paste([A, B, D].join("\n")); await settled();
    const sw = screen.getByRole("switch", { name: "Skip ones already in the Library" });
    expect(sw.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(sw); expect(sw.getAttribute("aria-checked")).toBe("false"); await settled();
    expect(marks()).toEqual(["In the Library: new copy", "In the Library: new copy", "Ready"]);
    expect(screen.queryByTestId("skip-note")).toBeNull();
    fireEvent.click(sw); await settled(); expect(marks()[0]).toBe("In the Library: skipped"); fireEvent.click(sw); await settled();
    press(); await waitFor(() => expect(fake.jobs.size).toBe(3));
    expect(sent[sent.length - 1].json).toEqual({ who_sees: "only_me", text: [A, B, D].join("\n"), skip_known: false });
  });
  it("Everyone with the switch off: one that is shared is still skipped, with the reason on the form", async () => {
    await start(); paste([A, B].join("\n")); fireEvent.click(screen.getByTestId("who-all")); fireEvent.click(screen.getByTestId("skip-known")); await settled();
    expect(marks()).toEqual(["In the Library: skipped", "In the Library: new copy"]);
    expect(screen.getByTestId("skip-note").textContent).toBe("The shared library keeps one copy of a page, so one that is in it is still skipped.");
  });
  it("with a document chosen it is about that document: the words change, and the choice is in the question", async () => {
    fake.known.set(A, "already a source there");
    await openAdd(); fireEvent.click(screen.getByTestId("mode-links")); await choosePlace("ALPHA plan"); paste([A, D].join("\n")); await settled();
    expect(marks()).toEqual(["Already there: skipped", "Ready"]);
    expect(screen.getByTestId("skip-known").textContent).toContain("Skip ones already there");
    expect(screen.getByTestId("paste-summary").textContent).toContain("1 already there (skipped)");
    expect(checks().at(-1)!.json.path).toBe(DOC);
    fireEvent.click(screen.getByTestId("skip-known")); await settled(); expect(marks()[0]).toBe("Already there: added again");
  });
  it("all of them there already: nothing is sent, and the form says why", async () => {
    await start(); paste([A, B].join("\n")); await settled(); press();
    await waitFor(() => expect(problem()).toBe("Nothing to import: every link here is there already."));
    expect(sent.some((x) => /batch$/.test(x.path))).toBe(false);
  });
  it("the look fails: it says so, claims nothing about any line, and the import still works", async () => {
    answers = (p) => (/batch\/check$/.test(p) ? j({ error: "INTERNAL-LEAK" }, 500) : undefined);
    await start(); paste([A, D].join("\n"));
    await waitFor(() => expect(screen.getByTestId("look-failed").textContent).toBe("Which ones are there already could not be looked up just now. They are still skipped when you import."));
    expect(marks()).toEqual(["Ready", "Ready"]); expect(document.body.textContent).not.toMatch(/INTERNAL-LEAK/);
    press(); await waitFor(() => expect(fake.jobs.size).toBe(1));
  });
  it("an answer for an older choice is not shown for the new one", async () => {
    let go!: () => void; const gate = new Promise<void>((x) => { go = x; }); let n = 0;
    answers = (p) => (/batch\/check$/.test(p) && ++n === 1 ? gate.then(() => j({ lines: [{ position: 1, outcome: "skipped", reason: "x", repeats: null, known: "held" }] })) : undefined);
    await start(); paste(A); await waitFor(() => expect(n).toBe(1));
    fireEvent.click(screen.getByTestId("who-all")); await settled();
    go(); await new Promise((r) => setTimeout(r, 30));
    expect(marks()).toEqual(["In the Library: skipped"]);
  });
  it("two spellings of one page: the repeat names the line it is on now, also after a line above went", async () => {
    answers = (p) => (/batch\/check$/.test(p) ? j({ lines: [{ position: 1, outcome: "job", reason: null, repeats: null, known: null }, { position: 2, outcome: "job", reason: null, repeats: null, known: null }, { position: 3, outcome: "skipped", reason: "already earlier in this paste", repeats: 2, known: null }] }) : undefined);
    await start(); paste([D, "https://b.example/p", "https://b.example/p#top"].join("\n")); await settled();
    expect(marks()).toEqual(["Ready", "Ready", "Repeat of line 2"]);
    paste(["https://b.example/p", "https://b.example/p#top"].join("\n")); expect(marks()).toEqual(["Ready", "Repeat of line 1"]);
    paste("https://b.example/p#top"); expect(marks()).toEqual(["Checking"]);
  });
  it("one link or file asks nothing, and neither does a paste with no link in it", async () => {
    await start(); paste("see the thread"); await new Promise((r) => setTimeout(r, 500));
    paste(D); fireEvent.click(screen.getByTestId("mode-one")); typeLink();
    await new Promise((r) => setTimeout(r, 500)); expect(checks()).toHaveLength(0);
  });
});

// ── items imported together ──
describe("items imported together are one row that opens", () => {
  const batch = (n: number) => fake.handle({ who: "u-alice", method: "POST", path: "/workbench/intake/batch", json: { who_sees: "only_me", text: Array.from({ length: n }, (_, i) => `https://a.example/${i}`).join("\n") } })!.body;
  it("folded at first; a click opens it and its details; a second click folds it; an item inside has its own details", async () => {
    const b = batch(3); b.items.forEach((x: any, i: number) => (i ? fake.land(x.job.id) : fake.set(x.job.id, "failed", "the page answered with an error"))); b.items.slice(1).forEach((x: any) => outcomeFor(x.job.id, false));
    fake.batchOutcomes.set(b.id, { id: b.id, totals: { lines: 3, shared: 0, kept_private: 2, skipped: 0, left_out: 0, ...FIGS }, items: [] });
    await open();
    const g = await waitFor(() => screen.getByTestId("imp-group"));
    expect(screen.queryAllByTestId("imp-row")).toHaveLength(0);
    expect(g.textContent).toContain("3 links imported together"); expect(g.textContent).toContain("2 done \u00b7 1 failed");
    expect(within(g).getByRole("button").getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(g);
    expect(screen.getAllByTestId("imp-row")).toHaveLength(3);
    expect(screen.getByTestId("imp-group-failed").textContent).toBe("https://a.example/0: The site answered with an error instead of the page. That is the site's doing, not a fault here.");
    await waitFor(() => expect(screen.getByTestId("imp-batch-totals").textContent).toBe("Of the 3 sent together: 0 shared, 2 for you only, 0 skipped because they were there already, 0 left out."));
    fireEvent.click(await rowOf("a.example/1"));
    expect(screen.getByTestId("imp-details").textContent).toContain("https://a.example/1");
    fireEvent.click(screen.getByTestId("imp-group")); expect(screen.getAllByTestId("imp-row")).toHaveLength(3); // back to the group's details first
    fireEvent.click(screen.getByTestId("imp-group")); expect(screen.queryAllByTestId("imp-row")).toHaveLength(0);
  });
  it("a filter opens the group and shows the items it matched; the group's own row still speaks of all that were sent", async () => {
    const b = batch(3); fake.set(b.items[0].job.id, "failed", "the page answered with an error"); fake.land(b.items[1].job.id); fake.land(b.items[2].job.id);
    await open();
    fireEvent.click(screen.getByTestId("filter-mine")); expect(screen.getAllByTestId("imp-row")).toHaveLength(3);
    fireEvent.click(screen.getByTestId("filter-fail")); expect(screen.getAllByTestId("imp-row")).toHaveLength(1);
    expect(screen.getByTestId("imp-group").textContent).toContain("3 links imported together"); expect(screen.getByTestId("imp-group").textContent).toContain("2 done \u00b7 1 failed");
  });
  it("the ones that were skipped or left out are counted in the group, and listed with their reason when it is opened", async () => {
    fake.known.set("https://a.example/had", "already in the shared library");
    const b = fake.handle({ who: "u-alice", method: "POST", path: "/workbench/intake/batch", json: { who_sees: "only_me", text: "https://a.example/1\nhttps://a.example/had\nsee the thread" } })!.body;
    fake.land(b.items[0].job.id); await open();
    const g = await waitFor(() => screen.getByTestId("imp-group"));
    expect(g.textContent).toContain("3 links imported together"); expect(g.textContent).toContain("1 done \u00b7 1 skipped \u00b7 1 left out");
    fireEvent.click(g);
    expect(screen.getByTestId("imp-group-steps").textContent).toBe("3 lines checked; 1 there already (skipped); 1 left out; 1 read and added.");
    await waitFor(() => expect(screen.getAllByTestId("imp-rest").map((r) => [...r.children].slice(0, 3).map((c) => c.textContent))).toEqual([
      ["https://a.example/had", "", "SkippedIt is already in the shared library."], ["see the thread", "", "Left outThat is not a web link."]]));
  });
  it("... and when they cannot be listed the group says so", async () => {
    const b = fake.handle({ who: "u-alice", method: "POST", path: "/workbench/intake/batch", json: { who_sees: "only_me", text: "https://a.example/1\nsee the thread" } })!.body;
    fake.land(b.items[0].job.id); answers = (p) => (/intake\/batches\//.test(p) ? j({ error: "INTERNAL-LEAK" }, 500) : undefined);
    await open(); fireEvent.click(await waitFor(() => screen.getByTestId("imp-group")));
    await waitFor(() => expect(screen.getByTestId("imp-rest-failed").textContent).toBe("The skipped and left out ones could not be listed just now."));
    expect(document.body.textContent).not.toMatch(/INTERNAL-LEAK/);
  });
  it("the group's details add up its items: the topics with their pages, and how many passed the check", async () => {
    const b = batch(3), q = (outcome: string) => ({ outcome, reason_code: outcome === "shared" ? "cleared" : "kept_private", score: 0.5, floor: 0.6 });
    b.items.forEach((x: any) => { fake.land(x.job.id); outcomeFor(x.job.id, true); });
    const of = (i: number, over: any) => ({ position: i + 1, outcome: "job", result: { ...fake.outcomes.get(b.items[i].job.id), ...over } });
    fake.batchOutcomes.set(b.id, { id: b.id, totals: { lines: 3, shared: 2, kept_private: 1, skipped: 0, left_out: 0, ...FIGS, topics: 3, names: 4, links: 6 }, items: [
      of(0, { quality: q("shared"), connections: { gaps: [], sources: [], topics: [{ name: "Pumps", links: 2 }, { name: "Seals", links: 3 }] } }),
      of(1, { quality: q("shared"), connections: { gaps: [], sources: [], topics: [{ name: "Pumps", links: 4 }] } }), of(2, { quality: q("kept_private") })] });
    await open(); fireEvent.click(await waitFor(() => screen.getByTestId("imp-group")));
    await waitFor(() => expect(screen.getByTestId("imp-group-quality").textContent).toBe("Quality check 2 passed, 1 for you only across the 3 that were checked"));
    expect([...screen.getByTestId("imp-topics").children].map((x) => x.textContent)).toEqual(["Pumps +6", "Seals +3"]);
    expect([screen.getByTestId("fig-topics").textContent, screen.getByTestId("fig-links").textContent]).toEqual(["7", "6"]);
  });
  it("Cancel what is not finished acts on those only", async () => {
    const b = batch(3); fake.land(b.items[0].job.id);
    await open(); fireEvent.click(await waitFor(() => screen.getByTestId("imp-group"))); sent = [];
    fireEvent.click(screen.getByTestId("imp-cancel"));
    await waitFor(() => expect(note()).toBe("Cancelled: 2 of 2. Nothing was kept."));
    expect(sent.map((x) => x.path.split("/").at(-2)).sort()).toEqual([b.items[1].job.id, b.items[2].job.id].sort());
  });
});

// ── nothing from the inside, whatever the server says (acceptance 6 and 7) ──
const INSIDE = /\b(refiner(y|ies)|held|tethered|gate|inlets?|batch(es)?|tombstoned|admission)\b/i;
describe("no word of the inside, and no text of a server or a site, is on the screen", () => {
  it("in the list, every panel, and the form with every input and both choices", async () => {
    const id = send({ who_sees: "everyone", text: "https://alpha.example/low", place: { path: DOC } }); fake.land(id, { decision: "kept_private", little: 12 }); outcomeFor(id, false, { landed: { kind: "held", id: null, title: "t" } });
    fake.inlets.push({ owner: "u-alice", kind: "gmail", created: Date.now() }); seedFor.failed(); seedFor.running();
    await open();
    const clean = () => { const html = [screen.getByTestId("imports").textContent!, ...[...screen.getByTestId("imports").querySelectorAll("[aria-label],[placeholder],[title]")].map((e) => ["aria-label", "placeholder", "title"].map((a) => e.getAttribute(a) ?? "").join(" "))].join(" "); expect(html.match(INSIDE)?.[0] ?? null).toBeNull(); expect(html).not.toMatch(/tombstoned/); };
    clean();
    for (const p of ["panel-details", "panel-inlets", "panel-insights"]) { fireEvent.click(screen.getByTestId(p)); await new Promise((r) => setTimeout(r, 20)); clean(); }
    for (const t of ["/low", "/f", "/r"]) { fireEvent.click(await rowOf(t)); await new Promise((r) => setTimeout(r, 20)); clean(); }
    fireEvent.click(screen.getByTestId("imp-add-toggle")); await placesReady();
    for (const m of ["mode-one", "mode-links", "mode-files"]) for (const w of ["who-me", "who-all"]) { fireEvent.click(screen.getByTestId(m)); fireEvent.click(screen.getByTestId(w)); clean(); }
  });
  it("every sentence of the tables is free of them", () => {
    for (const t of [...SAID.flatMap(([, s]) => [s.what, s.fix ?? "", s.next]), ...Object.values(KEPT), ...Object.values(LITTLE), ...Object.values(CHECKED).flatMap((c) => [c.pill, c.note])]) expect([t, t.match(INSIDE)?.[0] ?? null]).toEqual([t, null]);
  });
  it("a refusal of the add with a text nobody has written a sentence for: the plain fallback, never the text", async () => {
    await openAdd(); typeLink();
    answers = (_p, m) => (m === "POST" ? j({ error: "pg: relation held_sources does not exist at 10.0.0.5" }, 409) : undefined);
    press();
    await waitFor(() => expect(problem()).toBe("That did not work, and nothing was changed. Try again in a moment."));
    expect(document.body.textContent).not.toMatch(/held_sources|10\.0\.0\.5/);
  });
  it("live 2026-12-28: `error: the site answered with an HTTP error status` is the site's doing, with what to do; a fault here is still called one", async () => {
    fake.seed("u-alice", { url: "https://alpha.example/http", status: "failed", error: "error: the site answered with an HTTP error status", doc_path: DOC });
    fake.seed("u-alice", { url: "https://alpha.example/ours", status: "failed", error: "the research service is not answering", doc_path: DOC });
    await open(); fireEvent.click(await rowOf("/http"));
    expect(screen.getByTestId("fc-what").textContent).toBe("What happened: The site answered with an error instead of the page. That is the site's doing, not a fault here.");
    expect(screen.getByTestId("fc-fixable").textContent).toBe("Can you fix it? Yes. Open the page in your browser, save it as a file, and import that file.");
    fireEvent.click(await rowOf("/ours"));
    expect(screen.getByTestId("fc-what").textContent).toMatch(/That is a fault here, not of the site or your link\.$/);
  });
});

describe("the pills", () => {
  it("carry no class of another part of the app (a bare 'skip' or 'fail' is the skip link or the failure box: it took them off the page)", async () => {
    const id = send({ who_sees: "everyone", text: "https://alpha.example/p" }); fake.set(id, "cancelled"); seedFor.failed(); seedFor.running();
    await open(); await rowOf("/p");
    const pills = [...document.querySelectorAll(".imp-pill")]; expect(pills.length).toBeGreaterThanOrEqual(6);
    for (const p of pills) expect(p.className).toMatch(/^imp-pill t-(ok|run|wait|fail|skip|priv|shared)$/);
  });
});

describe("0, 1, 12 and 200 of everything", () => {
  for (const n of [0, 1, 12, 200]) it(`${n} documents and ${n} items`, async () => {
    fake.docs.length = 0; fake.ideas.length = 0;
    for (let i = 0; i < n; i++) { fake.docs.push({ owner: "u-alice", path: `documents/k-a/d${i}.md`, title: `Doc number ${i}`, refinery: i % 2 === 0 }); fake.seed("u-alice", { url: `https://alpha.example/i${i}`, status: "held", doc_path: `documents/k-a/d${i}.md`, created: Date.now() - i * 1000 }); }
    await open();
    await waitFor(() => expect(screen.queryAllByTestId("imp-row")).toHaveLength(n));
    expect(!!screen.queryByTestId("imp-empty")).toBe(n === 0);
    expect(!!screen.queryByTestId("imp-capped")).toBe(n === 200);
    fireEvent.click(screen.getByTestId("imp-add-toggle")); await placesReady();
    expect((screen.getByTestId("where-pick") as HTMLButtonElement).disabled).toBe(n === 0);
    expect(!!screen.queryByTestId("where-empty")).toBe(n === 0);
    if (n) { fireEvent.click(screen.getByTestId("where-pick")); fireEvent.change(screen.getByTestId("choice-filter"), { target: { value: `number ${n - 1}` } }); fireEvent.click(screen.getAllByTestId("choice").find((c) => c.textContent!.trim().endsWith(`number ${n - 1}`))!); expect(screen.getByTestId("where-offered").textContent).toBe(`For document: Doc number ${n - 1}`); }
    expect(screen.getByTestId("imports").querySelector("select, datalist")).toBeNull();
    expect(document.title).not.toMatch(/alpha|Doc number/i);
  });
});

describe("the focus never falls off the page when a pressed button goes", () => {
  it("closing the form, an add, Retry and Cancel, and removing an upload", async () => {
    seedFor.upload(); await open();
    fireEvent.click(await waitFor(() => screen.getByTestId("imp-upload-remove")));
    expect(document.activeElement).toBe(screen.getByTestId("imp-upload-remove-no"));
    fireEvent.click(screen.getByTestId("imp-upload-remove-no"));
    expect(document.activeElement).toBe(screen.getByTestId("imp-upload-remove"));
    fireEvent.click(screen.getByTestId("imp-add-toggle"));
    fireEvent.click(within(screen.getByTestId("imp-form")).getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(screen.getByTestId("imp-add-toggle"));
    fireEvent.click(screen.getByTestId("imp-add-toggle")); await placesReady(); typeLink(); press();
    await waitFor(() => expect(screen.queryByTestId("imp-form")).toBeNull());
    expect(document.activeElement).toBe(screen.getByTestId("imp-add-toggle"));
    fireEvent.click(await rowOf("/one")); fireEvent.click(screen.getByTestId("imp-cancel"));
    await waitFor(() => expect(document.activeElement?.textContent).toBe("https://alpha.example/one"));
  });
});

describe("a different person on the page while a list or a send is out", () => {
  it("the form is gone, the first person's answer draws nothing and sends nothing more", async () => {
    let go!: () => void; const gate = new Promise<void>((r) => { go = r; });
    const { rerender } = render(<Imports subject="u-alice" whoAnswered />);
    await waitFor(() => expect(screen.queryByTestId("imp-loading")).toBeNull());
    fireEvent.click(screen.getByTestId("imp-add-toggle")); await placesReady(); typeLink();
    answers = (p, m) => (m === "POST" && /batch$/.test(p) ? gate.then(() => j({ id: "x", totals: { lines: 1, jobs: 1, left_out: 0, skipped: 0 }, items: [] }, 202)) : undefined);
    press(); await waitFor(() => expect(sent).toHaveLength(1));
    who = "bob"; rerender(<Imports subject="u-bob" whoAnswered />);
    await waitFor(() => expect(screen.queryByTestId("imp-loading")).toBeNull()); await new Promise((r) => setTimeout(r, 30));
    const before = requestLog().length;
    go(); await new Promise((r) => setTimeout(r, 30));
    expect(requestLog()).toHaveLength(before); // nor does it ask for anything in the second person's name
    expect(note()).toBe(""); expect(document.body.textContent).not.toMatch(/alpha/i); expect(sent).toHaveLength(1);
  });
});

describe("the numbers of the artboard (Imports.dc.html, canvas v95) the sheet must keep", () => {
  const css = readFileSync(resolve(__dirname, "../src/screens/imports/imports.css"), "utf8");
  // the artboard's own rules, by its class; `sel` is the same part here
  const RULES: [string, string, string[]][] = [
    [".kv", ".imp-kv", ["grid-template-columns: 96px", "gap: 4px 10px", "font-size: 13px"]],
    [".chip", ".imp-chip", ["min-height: 28px", "padding: 0 10px", "gap: 6px", "border-radius: 999px", "font-size: 12px"]],
    [".pill", ".imp-pill", ["font-size: 11px", "font-weight: 500", "padding: 1px 8px", "border-radius: 999px", "white-space: nowrap"]],
    [".tab", ".imp-tab", ["height: 34px", "padding: 0 14px", "border-bottom: 2px solid transparent"]],
    [".st", ".imp-st", ["padding: 0 16px", "gap: 1px", "border-left: 1px solid"]],
    [".stn", ".imp-stn", ["font-size: 20px", "font-weight: 600", "line-height: 24px"]],
    [".tiles", ".imp-figs", ["repeat(3, minmax(0, 1fr))", "gap: 6px"]],
    [".tile", ".imp-tile", ["padding: 6px 10px", "border-radius: 8px"]],
    [".seg", ".imp-seg button", ["min-height: 30px", "padding: 0 12px", "font-size: 12px"]],
    [".area", ".imp-area", ["height: 150px", "border-radius: 6px", "padding: 8px 10px", "line-height: 19.2px"]],
    [".drop", ".imp-dropbox", ["border: 2px dashed", "border-radius: 10px", "padding: 16px"]],
    [".line", ".imp-lines li", ["padding: 6px 10px", "gap: 10px", "font-size: 13px"]],
    ["the list and the panel", ".imp-layout", ["minmax(0, 1fr) 390px", "gap: 16px"]],
    ["Many links", ".imp-many", ["264px minmax(0, 1fr)", "gap: 14px"]],
  ];
  it.each(RULES)("%s is %s", (_, sel, want) => {
    const at = css.indexOf(`\n${sel} {`); expect(at, sel).toBeGreaterThan(-1);
    const rule = css.slice(at, css.indexOf("}", at));
    for (const w of want) expect(rule).toContain(w);
  });
});
