// The shared About dialog (rwr-pod-about), "Discuss it as a podcast": what is offered, what the tick list sends, how the preview is read, the person guards, the
// refusals (only 400 / 404 / 409 are told, as fixed sentences, never a body), the document passages, and nothing kept in the browser.
// The back end is e2e/podcasts-fake.mjs, the SAME module the headless-Chromium lab serves (test/about-drift.test.ts holds its preview to the server's source).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { PodAbout, type PodAboutProps } from "../src/components/about";
import { ToastProvider } from "../src/shell/Toast";
import { setFetcher } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { createFake, type Who } from "../e2e/podcasts-fake.mjs";

let fake = createFake();
let who: Who = "alice";
const ids: Record<string, string> = {};
const MARK_A = "ALPHA-PLANTED-9f3c", MARK_B = "BRAVO-PLANTED-71d2";
type Sent = { method: string; url: string; body: any };
let sent: Sent[] = [];
let holds: { re: RegExp; p: Promise<void> }[] = [];
let override: ((method: string, url: string, body: any) => Response | null) | null = null;
const deferred = () => { let go!: () => void; const p = new Promise<void>((r) => { go = r; }); return { p, go }; };

const DOC = "Intro line.\n\n# Overview\nThe overview words live here.\n\n## Power\nThe board draws 380 W under load.\n\n# Cooling\nStock coolers throttle.";

function seed() {
  fake = createFake();
  for (const k of Object.keys(ids)) delete ids[k];
  const A = fake.people.alice.sub, B = fake.people.bob.sub;
  ids.teamA = fake.seed.team(A, { name: "Morning team" });
  ids.teamA2 = fake.seed.team(A, { name: "Evening team" });
  ids.teamB = fake.seed.team(B, { name: `${MARK_B} team` });
  ids.ideaA = fake.seed.idea(A, { title: `${MARK_A} idea` });
  ids.ideaB = fake.seed.idea(B, { title: `${MARK_B} idea` });
  ids.c1 = fake.seed.claim(ids.ideaA, A, { text: "Claim one: the board needs a BIOS update", marker: "private" });
  ids.c2 = fake.seed.claim(ids.ideaA, A, { text: "Claim two: stock coolers throttle", marker: "cloud" });
  ids.c3 = fake.seed.claim(ids.ideaA, A, { text: "Claim three: the part draws 380 W", marker: "private" });
  ids.cForeign = fake.seed.claim(ids.ideaA, B, { text: `${MARK_B} a claim that is bob's` });
  ids.cB = fake.seed.claim(ids.ideaB, B, { text: `${MARK_B} bob's own claim` });
  ids.s1 = fake.seed.source(ids.ideaA, { title: "Vendor CPU support list", marker: "cloud" });
  ids.s2 = fake.seed.source(ids.ideaA, { title: "Review: power draw", marker: "private" });
  ids.sHidden = fake.seed.source(ids.ideaA, { title: `${MARK_A} hidden source`, hidden: true });
  ids.runA = fake.seed.run(A, { question: "Which boards fit?" });
  ids.rc1 = fake.seed.claim(ids.runA, A, { text: "Run claim alpha" });
  ids.rc2 = fake.seed.claim(ids.runA, A, { text: "Run claim beta" });
  ids.rc3 = fake.seed.claim(ids.runA, A, { text: "Run claim gamma" });
  ids.rs1 = fake.seed.source(ids.runA, { title: "Run source one" });
  ids.rs2 = fake.seed.source(ids.runA, { title: "Run source two" });
  ids.reportA = fake.seed.report(A);
  ids.docA = fake.seed.document(A, { path: "documents/k-a/Plan.md", title: "Plan the upgrade", body: DOC });
  ids.docB = fake.seed.document(B, { path: "documents/k-b/Secret.md", title: `${MARK_B} secret`, body: "secret" });
  fake.seed.page("retrieval", "Retrieval");
}

function stub() {
  setFetcher(async (u, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    sent.push({ method, url: u, body });
    const i = holds.findIndex((h) => h.re.test(method + " " + u));
    if (i >= 0) { const h = holds.splice(i, 1)[0]; await h.p; }
    const o = override?.(method, u, body);
    if (o) return o;
    const a = fake.handle(method, u, body, who);
    return new Response(JSON.stringify(a.body ?? {}), { status: a.status });
  });
}

let onClose = vi.fn(), onMade = vi.fn();
function mount(props: Partial<PodAboutProps> = {}) {
  onClose = vi.fn(); onMade = vi.fn();
  return render(<ToastProvider><PodAbout kind="idea" id={ids.ideaA} label="Plan the CPU upgrade" subject="u-alice" onClose={onClose} onMade={onMade} {...props} /></ToastProvider>);
}
const ready = async () => { await screen.findByTestId("goes-count"); await screen.findAllByTestId("about-team"); };
const open = async (props: Partial<PodAboutProps> = {}) => { const r = mount(props); await ready(); return r; };
const previews = () => sent.filter((s) => s.url.endsWith("/podcasts/inputs-preview"));
const makes = () => sent.filter((s) => s.method === "POST" && s.url.endsWith("/podcasts/requests"));
const lastPreview = () => previews()[previews().length - 1];
const items = () => screen.queryAllByTestId("goes-item").map((e) => e.querySelector(".about-label")!.textContent);
const tick = (name: string) => fireEvent.click(within(screen.getAllByTestId("goes-item").find((e) => e.textContent!.includes(name))!).getByRole("checkbox"));
const settled = async () => { await waitFor(() => expect(screen.queryByTestId("goes-loading")).toBeNull()); };
const make = () => fireEvent.click(screen.getByTestId("about-make"));
const page = () => document.body.innerHTML;
const scopeLabels = () => [...screen.getByTestId("about-scopes").querySelectorAll("label")].map((l) => l.textContent);
// the server's limit on ticked ids is 249 (every item a thing can list); a smaller one is put in the preview's own answer so the dialog's guard can be reached with few items
const capAt = (n: number) => { override = (m, u, b) => {
  if (!u.endsWith("/inputs-preview")) return null;
  const a = fake.handle(m, u, b, who);
  if (a.status === 200) a.body.limits.chosen_max = n;
  return new Response(JSON.stringify(a.body), { status: a.status });
}; };
const later = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });

beforeEach(() => {
  cleanup(); seed(); who = "alice"; sent = []; holds = []; override = null; stub(); resetState();
  window.localStorage.clear(); window.sessionStorage.clear(); document.title = "Workbench";
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("it opens filled for the thing it was opened from", () => {
  it("names the thing, defaults the scope, lists what goes in, and offers no select", async () => {
    const { container } = await open();
    expect(screen.getByRole("dialog").getAttribute("aria-modal")).toBe("true");
    expect(screen.getByRole("heading", { name: "Discuss it as a podcast" })).toBeTruthy();
    expect(screen.getByTestId("about-name").textContent).toBe("Plan the CPU upgrade (this idea, as worded now)");
    expect(screen.getByTestId("about-kind").textContent).toBe("About: this idea");
    expect(screen.getByTestId("scope-this")).toHaveProperty("checked", true);
    expect(previews()[0].body).toEqual({ from: { kind: "idea", id: ids.ideaA }, options: { scope: "this" } });
    expect(screen.getByTestId("goes-count").textContent).toMatch(/^1 item · untick anything to leave it out$/);
    expect(screen.getByTestId("group-head").textContent).toContain("always goes in");
    expect(container.querySelector("select, datalist")).toBeNull();
    expect(document.querySelector("select, datalist")).toBeNull();
    expect(screen.getByTestId("about-after").textContent).toBe("It appears under Podcasts › In progress.");
    expect(screen.getByRole("link", { name: "Podcasts › In progress" }).getAttribute("href")).toBe("/podcasts");
    expect(screen.getByTestId("about-private").textContent).toBe("Made on the local voice server. It stays private to you until you share it.");
  });
  it("an idea offers This idea and Chosen claims and sources, and nothing deferred", async () => {
    await open();
    expect(scopeLabels()).toEqual(["This idea", "Chosen claims and sources"]);
    expect(screen.getByTestId("about-scopes").textContent).not.toMatch(/connection|edges|its sources/i);
  });
  it("lists the caller's own claims and active sources only: another person's claim and a hidden source are not there", async () => {
    await open();
    const groups = screen.getByTestId("about-goes").textContent!;
    expect(groups).toContain("Claims · 0 of 3");
    expect(groups).toContain("Sources · 0 of 2");
    expect(items()).toEqual([`${MARK_A} idea`, "Claim one: the board needs a BIOS update", "Claim three: the part draws 380 W", "Claim two: stock coolers throttle", "Review: power draw", "Vendor CPU support list"]);
    expect(page()).not.toContain(MARK_B);
    expect(page()).not.toContain("hidden source");
  });
  it("shows what is private and what is already cloud-readable, per item", async () => {
    await open();
    const marks = (name: string) => within(screen.getAllByTestId("goes-item").find((e) => e.textContent!.includes(name))!).getByTestId("goes-marker").textContent;
    expect(marks("Claim one")).toBe("private");
    expect(marks("Claim two")).toBe("cloud-readable");
    expect(marks("Vendor CPU")).toBe("cloud-readable");
    expect(marks(`${MARK_A} idea`)).toBe("private");
  });
  it("a run and a report offer all, this and chosen; a topic only the whole", async () => {
    await open({ kind: "run", id: ids.runA, label: "Which boards fit?" });
    expect(scopeLabels()).toEqual(["Everything in it", "Only the run", "Chosen claims and sources"]);
    expect(screen.getByTestId("scope-all")).toHaveProperty("checked", true);
    expect(previews()[0].body.options).toEqual({ scope: "all" });
    cleanup();
    await open({ kind: "report", id: ids.reportA, label: "" });
    expect(scopeLabels()).toEqual(["Everything in it", "Only the report", "Chosen claims and sources"]);
    cleanup();
    await open({ kind: "topic", id: "retrieval", label: "Retrieval" });
    expect(scopeLabels()).toEqual(["The whole topic"]);
  });
  it("with no name given it uses the one the server's preview gives the thing (an address names a thing and no more)", async () => {
    await open({ label: "" });
    expect(screen.getByTestId("about-name").textContent).toBe(`${MARK_A} idea (this idea, as worded now)`);
    make();
    await waitFor(() => expect(makes()).toHaveLength(1));
    expect(makes()[0].body.title).toBe(`${MARK_A} idea`);
  });
});

describe("the tick list sends exactly the ticked ids", () => {
  it("ticking a claim under 'This idea' makes the scope Chosen and re-reads with that one id; the request carries that id and nothing else", async () => {
    await open();
    tick("Claim two");
    await waitFor(() => expect(previews()).toHaveLength(2));
    expect(lastPreview().body.options).toEqual({ scope: "chosen", chosen: [{ type: "claim", id: ids.c2 }] });
    await settled();
    expect(screen.getByTestId("scope-chosen")).toHaveProperty("checked", true);
    expect(screen.getByTestId("goes-count").textContent).toMatch(/^2 items/);
    expect(screen.getByTestId("group-claim-count").textContent).toBe("Claims · 1 of 3");
    make();
    await waitFor(() => expect(makes()).toHaveLength(1));
    const o = makes()[0].body.options;
    expect(o.scope).toBe("chosen");
    expect(o.chosen).toEqual([{ type: "claim", id: ids.c2 }]);
    const wire = JSON.stringify(makes()[0].body);
    for (const x of [ids.c1, ids.c3, ids.s1, ids.s2]) expect(wire).not.toContain(x);
    expect(makes()[0].body.from).toEqual({ kind: "idea", id: ids.ideaA });
  });
  it("claims and sources can both be ticked, and unticking one sends the rest", async () => {
    await open();
    tick("Claim one"); await settled();
    tick("Vendor CPU"); await settled();
    tick("Claim three"); await settled();
    tick("Claim one"); await settled();
    make();
    await waitFor(() => expect(makes()).toHaveLength(1));
    expect(makes()[0].body.options.chosen).toEqual([{ type: "claim", id: ids.c3 }, { type: "source", id: ids.s1 }]);
    expect(JSON.stringify(makes()[0].body)).not.toContain(ids.c1);
  });
  it("under 'Everything in it' (a run) unticking one claim leaves the others: scope Chosen with exactly those", async () => {
    await open({ kind: "run", id: ids.runA, label: "Which boards fit?" });
    expect(screen.getByTestId("group-claim-count").textContent).toBe("Claims · 3 of 3");
    tick("Run claim beta");
    await waitFor(() => expect(previews()).toHaveLength(2));
    expect(lastPreview().body.options).toEqual({ scope: "chosen", chosen: [{ type: "claim", id: ids.rc1 }, { type: "claim", id: ids.rc3 }] });
    await settled();
    make();
    await waitFor(() => expect(makes()).toHaveLength(1));
    expect(makes()[0].body.options.chosen.map((c: any) => c.id)).toEqual([ids.rc1, ids.rc3]);
    expect(JSON.stringify(makes()[0].body)).not.toContain(ids.rc2);
  });
  it("switching to Chosen from 'Everything in it' starts from what is in; from 'Only the run' it starts empty; leaving Chosen drops the ticks", async () => {
    await open({ kind: "run", id: ids.runA, label: "q" });
    fireEvent.click(screen.getByTestId("scope-chosen"));
    await waitFor(() => expect(lastPreview().body.options.chosen).toHaveLength(3));
    await settled();
    fireEvent.click(screen.getByTestId("scope-this"));
    await waitFor(() => expect(lastPreview().body.options).toEqual({ scope: "this" }));
    await settled();
    fireEvent.click(screen.getByTestId("scope-chosen"));
    await waitFor(() => expect(lastPreview().body.options).toEqual({ scope: "chosen", chosen: [] }));
  });
  it("the preview is re-read when the scope changes, once per change", async () => {
    await open({ kind: "run", id: ids.runA, label: "q" });
    expect(previews()).toHaveLength(1);
    fireEvent.click(screen.getByTestId("scope-this"));
    await waitFor(() => expect(previews()).toHaveLength(2));
    await settled();
    fireEvent.click(screen.getByTestId("scope-all"));
    await waitFor(() => expect(previews()).toHaveLength(3));
    expect(previews().map((p) => p.body.options.scope)).toEqual(["all", "this", "all"]);
  });
  it("an item the cut hides is said, with the number", async () => {
    for (let i = 0; i < 205; i++) fake.seed.claim(ids.runA, fake.people.alice.sub, { text: `Many ${String(i).padStart(3, "0")}` });
    await open({ kind: "run", id: ids.runA, label: "q" });
    expect(screen.getByTestId("cut-claim").textContent).toBe("Showing the first 199 of 208 claims: the rest cannot be chosen here.");
    expect(screen.getByTestId("group-claim-count").textContent).toBe("Claims · 199 of 208");
  });
  it("at most the server's number of ids can be ticked: past 200 no box can be ticked, and it is said", async () => {
    for (let i = 0; i < 205; i++) fake.seed.claim(ids.runA, fake.people.alice.sub, { text: `Bulk ${String(i).padStart(3, "0")}` });
    capAt(200);
    await open({ kind: "run", id: ids.runA, label: "q" });
    fireEvent.click(screen.getByTestId("scope-chosen"));
    await waitFor(() => expect(lastPreview().body.options.chosen).toHaveLength(199));
    await settled();
    expect(screen.queryByTestId("goes-max")).toBeNull();
    const src = within(screen.getByTestId("group-source")).getAllByRole("checkbox") as HTMLInputElement[];
    fireEvent.click(src[0]);
    await waitFor(() => expect(lastPreview().body.options.chosen).toHaveLength(200));
    await settled();
    expect(screen.getByTestId("goes-max").textContent).toBe("You can choose at most 200 items.");
    for (const b of within(screen.getByTestId("group-source")).getAllByRole("checkbox") as HTMLInputElement[]) if (!b.checked) expect(b.disabled).toBe(true);
    fireEvent.click((within(screen.getByTestId("group-source")).getAllByRole("checkbox") as HTMLInputElement[]).find((b) => !b.checked)!);
    await later();
    expect(previews().filter((p) => p.body.options.chosen?.length > 200)).toHaveLength(0);
  });
});

describe("the preview is read in order and the request is made from what it showed", () => {
  it("only the latest answer is kept: an older read that answers last is dropped", async () => {
    const g1 = deferred(), g2 = deferred();
    await open({ kind: "run", id: ids.runA, label: "q" });
    holds.push({ re: /POST .*inputs-preview/, p: g1.p }, { re: /POST .*inputs-preview/, p: g2.p });
    fireEvent.click(screen.getByTestId("scope-chosen")); // the older read: three claims ticked
    await waitFor(() => expect(previews()).toHaveLength(2));
    fireEvent.click(screen.getByTestId("scope-this")); // the newer read: none
    await waitFor(() => expect(previews()).toHaveLength(3));
    g2.go(); // the newest answers first
    await waitFor(() => expect(screen.getByTestId("goes-count").textContent).toMatch(/^1 item/));
    await settled();
    g1.go(); // the older one answers last
    await later();
    expect(screen.queryByTestId("goes-loading")).toBeNull();
    expect(screen.getByTestId("scope-this")).toHaveProperty("checked", true);
    expect(screen.getByTestId("goes-count").textContent).toMatch(/^1 item/); // not the older answer, which had four
    expect(screen.getByTestId("about-make")).toHaveProperty("disabled", false);
    make();
    await waitFor(() => expect(makes()).toHaveLength(1));
    expect(makes()[0].body.options).toEqual({ scope: "this", length_minutes: 10 });
  });
  it("an older read that FAILS after a newer one answered is dropped too: the good list stays, no failure card appears", async () => {
    await open({ kind: "run", id: ids.runA, label: "q" });
    const g1 = deferred();
    holds.push({ re: /POST .*inputs-preview/, p: g1.p });
    override = (_m, u, b) => (u.endsWith("/inputs-preview") && b?.options?.scope === "this" ? new Response(JSON.stringify({ error: "x" }), { status: 500 }) : null);
    fireEvent.click(screen.getByTestId("scope-this")); // the older read: held, then it fails
    await waitFor(() => expect(previews()).toHaveLength(2));
    fireEvent.click(screen.getByTestId("scope-chosen")); // the newer read: answers at once
    await waitFor(() => expect(screen.getByTestId("scope-chosen")).toHaveProperty("checked", true));
    await settled();
    expect(screen.getByTestId("goes-count").textContent).toMatch(/^1 item/);
    g1.go();
    await later();
    expect(screen.queryByTestId("goes-failed")).toBeNull();
    expect(screen.getByTestId("goes-count").textContent).toMatch(/^1 item/);
    expect(screen.getByTestId("about-make")).toHaveProperty("disabled", false);
  });
  it("while a newer read is pending Make podcast is off, and the request is the one the answered preview was read with", async () => {
    await open();
    const g = deferred();
    holds.push({ re: /POST .*inputs-preview/, p: g.p });
    tick("Claim one");
    await waitFor(() => expect(previews()).toHaveLength(2));
    expect(screen.getByTestId("about-make")).toHaveProperty("disabled", true);
    expect(screen.getByTestId("goes-loading")).toBeTruthy();
    g.go();
    await settled();
    expect(screen.getByTestId("about-make")).toHaveProperty("disabled", false);
    make();
    await waitFor(() => expect(makes()).toHaveLength(1));
    expect(makes()[0].body.options.chosen).toEqual([{ type: "claim", id: ids.c1 }]);
  });
  it("a preview that answers another scope than the one asked is a failed read, never a list shown as if right", async () => {
    override = (_m, u) => (u.endsWith("/inputs-preview") ? new Response(JSON.stringify({ kind: "idea", id: ids.ideaA, scope: "chosen", scopes: [], items: [], counts: {}, candidates: {}, cut: false, limit: 199, text_clipped: false, left_out: 0, sources_limit: 50, text_chars: 0, limits: {} }), { status: 200 }) : null);
    mount();
    await screen.findByTestId("goes-failed");
    expect(screen.getByTestId("about-make")).toHaveProperty("disabled", true);
  });
  it("a 200 that is not the route's JSON (a sign-in page) is a failed read", async () => {
    override = (_m, u) => (u.endsWith("/inputs-preview") ? new Response("<html>sign in</html>", { status: 200 }) : null);
    mount();
    await screen.findByTestId("goes-failed");
    expect(items()).toEqual([]);
  });
  it("the characters of text are said in a number", async () => {
    await open();
    expect(screen.getByTestId("goes-chars").textContent).toMatch(/^[\d,]+ characters of text go in\.$/);
    expect(screen.queryByTestId("goes-clipped")).toBeNull();
  });
  it("an old read after the dialog is gone lands nowhere", async () => {
    const g = deferred();
    holds.push({ re: /POST .*inputs-preview/, p: g.p });
    const r = mount();
    await waitFor(() => expect(previews()).toHaveLength(1));
    r.unmount();
    g.go();
    await later();
    expect(page()).not.toContain(MARK_A);
  });
});

describe("Make podcast", () => {
  it("asks once, with the team, the title, the focus and the length, tells the person where it will appear, and closes", async () => {
    await open();
    fireEvent.change(screen.getByTestId("about-focus"), { target: { value: "  Is the BIOS update needed?  " } });
    fireEvent.click(screen.getAllByTestId("about-team")[1]);
    fireEvent.click(screen.getByTestId("len-15"));
    make();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(makes()).toHaveLength(1);
    expect(makes()[0].body).toEqual({ team_id: ids.teamA, title: "Plan the CPU upgrade", from: { kind: "idea", id: ids.ideaA }, options: { scope: "this", focus: "Is the BIOS update needed?", length_minutes: 15 } });
    expect(onMade).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("toasts").textContent).toContain("Podcast requested. It appears under Podcasts › In progress.");
    expect(screen.getByTestId("toasts").textContent).not.toContain("Plan the CPU");
    expect(fake.t.requests.size).toBe(1);
  });
  it("the team is the first of the caller's own, listed by name; another person's team is not offered", async () => {
    await open();
    const names = screen.getAllByTestId("about-team").map((r) => r.parentElement!.textContent);
    expect(names).toEqual(["Evening team", "Morning team"]);
    expect(page()).not.toContain(MARK_B);
    expect((screen.getAllByTestId("about-team")[0] as HTMLInputElement).checked).toBe(true);
  });
  it("without a team Make is off and Cast and voices is offered", async () => {
    for (const t of [...fake.t.teams.keys()]) fake.t.teams.delete(t);
    mount();
    await screen.findByTestId("about-no-team");
    expect(screen.getByTestId("about-make")).toHaveProperty("disabled", true);
    expect(screen.getByRole("link", { name: "Set one up in Cast and voices" }).getAttribute("href")).toBe("/cast");
  });
  it("a double click sends one request", async () => {
    await open();
    const g = deferred();
    holds.push({ re: /GET .*whoami/, p: g.p });
    make(); make();
    g.go();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(makes()).toHaveLength(1);
  });
  it("the focus is one line of plain text: a pasted newline and control characters go, and an empty focus is not sent", async () => {
    await open();
    const f = screen.getByTestId("about-focus") as HTMLInputElement;
    expect(f.maxLength).toBe(300);
    fireEvent.change(f, { target: { value: "one two‮three​" } }); // (a browser itself removes a pasted newline from a one-line box; oneLine is tested on its own)
    expect(f.value).toBe("one twothree");
    fireEvent.change(f, { target: { value: "   " } });
    make();
    await waitFor(() => expect(makes()).toHaveLength(1));
    expect(makes()[0].body.options).toEqual({ scope: "this", length_minutes: 10 });
  });
  it("Length: 5, 10, 15, 25 and Custom; a custom number is a whole number from 3 to 60, else Make is off", async () => {
    await open();
    expect([...screen.getByTestId("about-length").querySelectorAll("label")].map((l) => l.textContent)).toEqual(["5 min", "10 min", "15 min", "25 min", "Custom"]);
    expect(screen.getByTestId("len-10")).toHaveProperty("checked", true);
    fireEvent.click(screen.getByTestId("len-custom"));
    const t = screen.getByTestId("len-custom-text") as HTMLInputElement;
    expect(screen.getByTestId("about-make")).toHaveProperty("disabled", true);
    for (const bad of ["2", "61", "0"]) { fireEvent.change(t, { target: { value: bad } }); expect(screen.getByTestId("about-make"), bad).toHaveProperty("disabled", true); }
    fireEvent.change(t, { target: { value: "1x2" } });
    expect(t.value).toBe("12");
    fireEvent.change(t, { target: { value: "7" } });
    expect(screen.getByTestId("len-custom-note").textContent).toBe("A whole number from 3 to 60.");
    make();
    await waitFor(() => expect(makes()).toHaveLength(1));
    expect(makes()[0].body.options.length_minutes).toBe(7);
  });
});

describe("the person on the page", () => {
  it("a different person (the state epoch moves) closes the dialog and its draft goes with it", async () => {
    await open();
    fireEvent.change(screen.getByTestId("about-focus"), { target: { value: "a private steer" } });
    act(() => resetState());
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  it("an answer that lands after the person changed is dropped (the read is for the earlier person)", async () => {
    const g = deferred();
    holds.push({ re: /POST .*inputs-preview/, p: g.p });
    mount();
    await waitFor(() => expect(previews()).toHaveLength(1));
    act(() => resetState());
    g.go();
    await later();
    expect(items()).toEqual([]);
    expect(page()).not.toContain(MARK_A);
  });
  it("the who-is-signed-in check says another person: nothing is sent and nothing is said", async () => {
    await open();
    override = (_m, u) => (u.endsWith("/workspace/whoami") ? new Response(JSON.stringify({ subject_sub: "u-bob" }), { status: 200 }) : null);
    make();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(makes()).toHaveLength(0);
    expect(sent.filter((s) => s.url.includes("/podcasts/requests"))).toHaveLength(0); // not even the snapshot list read goes out for another person
    expect(screen.getByTestId("toasts").textContent).toBe("");
    expect(onMade).not.toHaveBeenCalled();
  });
  it("the check itself fails: nothing is sent and the person is told, in our own words", async () => {
    await open();
    override = (_m, u) => (u.endsWith("/workspace/whoami") ? new Response("<html>x</html>", { status: 502 }) : null);
    make();
    expect((await screen.findByTestId("about-unconfirmed")).textContent).toBe("We could not confirm who is signed in, so nothing was sent.");
    expect(makes()).toHaveLength(0);
    expect(sent.filter((s) => s.url.includes("/podcasts/requests"))).toHaveLength(0); // nor any list read for a person who could not be confirmed
    expect(screen.getByTestId("about-make")).toHaveProperty("disabled", false);
  });
  it("the person changes while the check is out: the epoch is checked again, so nothing is sent, shown or toasted", async () => {
    await open();
    const g = deferred();
    holds.push({ re: /GET .*whoami/, p: g.p });
    make();
    act(() => resetState());
    g.go();
    await later();
    expect(makes()).toHaveLength(0);
    expect(sent.filter((s) => s.url.includes("/podcasts/requests"))).toHaveLength(0); // not even the snapshot read goes out for the next person
    expect(screen.getByTestId("toasts").textContent).toBe("");
    expect(onMade).not.toHaveBeenCalled();
  });
  it("the person changes while the request is out: no toast, no list refresh for them", async () => {
    await open();
    const g = deferred();
    holds.push({ re: /POST .*podcasts\/requests$/, p: g.p });
    make();
    await waitFor(() => expect(makes()).toHaveLength(1));
    act(() => resetState());
    g.go();
    await later();
    expect(screen.getByTestId("toasts").textContent).toBe("");
    expect(onMade).not.toHaveBeenCalled();
  });
});

describe("a refusal is told by its meaning, in the app's words, never by a body", () => {
  const LEAK = "LEAK-sk-lab-9 /srv/app.py:12 BRAVO secret text";
  const refuse = (status: number) => { override = (_m, u) => (_m === "POST" && u.endsWith("/podcasts/requests") ? new Response(JSON.stringify({ error: LEAK, detail: { x: LEAK } }), { status }) : null); };
  for (const [status, text] of [[400, "These choices cannot be used as they are. Change the scope, the focus or the length, then try again."], [404, "Something you chose is not available any more. Close this and open it again from where it is."], [409, "An episode from that kind of thing is not available yet."]] as [number, string][]) {
    it(`a ${status} says its one sentence and keeps the dialog open`, async () => {
      await open();
      refuse(status);
      make();
      expect((await screen.findByTestId("about-fail")).textContent).toBe(text);
      expect(page()).not.toContain("LEAK");
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByTestId("about-make")).toHaveProperty("disabled", false);
    });
  }
  for (const status of [401, 403, 429, 500, 502, 503]) {
    it(`a ${status} is the R4 card: what happened, that the person cannot fix it, what happens next, and a Retry; no body`, async () => {
      await open();
      refuse(status);
      make();
      const card = await screen.findByTestId("about-failure");
      expect(card.textContent).toContain("The episode could not be asked for.");
      expect(card.getAttribute("data-fixable")).toBe("no");
      expect(card.textContent).toContain("What happens next:");
      expect(page()).not.toContain("LEAK");
      override = null;
      fireEvent.click(within(card).getByTestId("fc-retry"));
      await waitFor(() => expect(onClose).toHaveBeenCalled());
    });
  }
  it("a network failure is the same card", async () => {
    await open();
    override = (_m, u) => { if (_m === "POST" && u.endsWith("/podcasts/requests")) throw new TypeError("Failed to fetch https://internal.example/x"); return null; };
    make();
    const card = await screen.findByTestId("about-failure");
    expect(card.textContent).not.toContain("internal.example");
  });
  it("a 202 without an id is not success", async () => {
    await open();
    override = (_m, u) => (_m === "POST" && u.endsWith("/podcasts/requests") ? new Response("{}", { status: 202 }) : null);
    make();
    await screen.findByTestId("about-failure");
    expect(onClose).not.toHaveBeenCalled();
  });
  it("a preview that fails with a 404 says one sentence and offers nothing to make; another person's idea reads like a missing one", async () => {
    mount({ id: ids.ideaB, label: "" });
    const a = await screen.findByTestId("goes-failed-said");
    const textB = a.textContent;
    cleanup();
    mount({ id: "00000000-0000-4000-8000-00000000dead", label: "" });
    expect((await screen.findByTestId("goes-failed-said")).textContent).toBe(textB);
    expect(textB).toBe("This is not available any more. Close this and open it again from where it is.");
    expect(page()).not.toContain(MARK_B);
    expect(screen.getByTestId("about-make")).toHaveProperty("disabled", true);
  });
  for (const [status, text] of [[409, "An episode from that kind of thing is not available yet."], [400, "That scope cannot be used with this text. Choose another scope."]] as [number, string][]) {
    it(`a preview ${status} says its sentence, with none of the body`, async () => {
      override = (_m, u) => (u.endsWith("/inputs-preview") ? new Response(JSON.stringify({ error: LEAK }), { status }) : null);
      mount();
      expect((await screen.findByTestId("goes-failed-said")).textContent).toBe(text);
      expect(page()).not.toContain("LEAK");
    });
  }
  it("a preview 500 or 403 is the R4 card with Retry, which reads again", async () => {
    let n = 0;
    override = (_m, u) => (u.endsWith("/inputs-preview") && n++ === 0 ? new Response(JSON.stringify({ error: LEAK }), { status: 500 }) : null);
    mount();
    const card = await screen.findByTestId("goes-failed");
    expect(card.textContent).toContain("What goes in could not be read.");
    expect(page()).not.toContain("LEAK");
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await screen.findByTestId("goes-count");
    expect(previews()).toHaveLength(2);
  });
});

describe("a document: the highlight, the section and the whole", () => {
  const doc = (more: Partial<PodAboutProps> = {}) => ({ kind: "document" as const, id: "documents/k-a/Plan.md", label: "Plan the upgrade", ...more });
  it("opens on the highlight it was given and sends those words; This section and Whole document are offered with it", async () => {
    await open(doc({ highlight: "The board draws 380 W under load.", section: "Power" }));
    expect(scopeLabels()).toEqual(["The highlight", "This section", "Whole document"]);
    expect(screen.getByTestId("scope-highlight")).toHaveProperty("checked", true);
    expect(previews()[0].body).toEqual({ from: { kind: "document", id: "documents/k-a/Plan.md" }, options: { scope: "highlight", passage: "The board draws 380 W under load." } });
    expect(screen.queryAllByTestId("tick-claim")).toHaveLength(0);
    expect(screen.getByTestId("goes-only-thing").textContent).toBe("Nothing else goes in.");
    make();
    await waitFor(() => expect(makes()).toHaveLength(1));
    expect(makes()[0].body.options).toEqual({ scope: "highlight", passage: "The board draws 380 W under load.", length_minutes: 10 });
  });
  it("the section scope sends the heading, and the whole sends no passage", async () => {
    mount(doc({ highlight: "x words", section: "Power" }));
    await screen.findByTestId("goes-failed-said"); // "x words" is not in the document
    fireEvent.click(screen.getByTestId("scope-section"));
    await waitFor(() => expect(lastPreview().body.options).toEqual({ scope: "section", passage: "Power" }));
    await screen.findByTestId("goes-count");
    fireEvent.click(screen.getByTestId("scope-whole"));
    await waitFor(() => expect(lastPreview().body.options).toEqual({ scope: "whole" }));
  });
  it("with no highlight and no section it opens on the whole, and the two are off with the reason", async () => {
    await open(doc());
    expect(screen.getByTestId("scope-whole")).toHaveProperty("checked", true);
    expect(screen.getByTestId("scope-highlight")).toHaveProperty("disabled", true);
    expect(screen.getByTestId("scope-section")).toHaveProperty("disabled", true);
    expect(screen.getByTestId("about-scopes").textContent).toContain("Highlight some text first.");
    expect(screen.getByTestId("about-scopes").textContent).toContain("No section heading is above where you are.");
  });
  it("a highlight longer than the limit is not offered, and the reason is a number", async () => {
    await open(doc({ highlight: "word ".repeat(1000), section: "Power" }));
    expect(screen.getByTestId("scope-highlight")).toHaveProperty("disabled", true);
    expect(screen.getByTestId("scope-section")).toHaveProperty("checked", true);
    expect(screen.getByTestId("about-scopes").textContent).toContain("A highlight can be at most 4,000 characters.");
  });
  it("words that are not in the document are one fixed sentence, not the server's", async () => {
    mount(doc({ highlight: "words that are not there at all" }));
    expect((await screen.findByTestId("goes-failed-said")).textContent).toBe("That scope cannot be used with this text. Choose another scope.");
    expect(screen.getByTestId("about-make")).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByTestId("scope-whole"));
    await screen.findByTestId("goes-count");
  });
  const SAVE_FIRST = "Save the document first, then choose this scope again.";
  const KEEP = "That scope cannot be used with this text. Choose another scope.";
  it("words typed since the last save that the server refuses say to save first, in one fixed sentence", async () => {
    mount(doc({ highlight: "words that are not there at all", unsaved: true }));
    expect((await screen.findByTestId("goes-failed-said")).textContent).toBe(SAVE_FIRST);
    expect(screen.getByTestId("about-make")).toHaveProperty("disabled", true);
  });
  const LEAK = "LEAK-sk-lab-9 /srv/app.py:12 BRAVO secret text";
  it("a section refused with unsaved text says to save first too; the hostile body is never shown", async () => {
    override = (_m, u) => (u.endsWith("/inputs-preview") ? new Response(JSON.stringify({ error: LEAK }), { status: 400 }) : null);
    mount(doc({ section: "Power", unsaved: true }));
    expect((await screen.findByTestId("goes-failed-said")).textContent).toBe(SAVE_FIRST);
    expect(page()).not.toContain("LEAK");
  });
  it("the same refusal with nothing unsaved, and a refusal of another scope, keep the old sentence; 404 and 409 are unchanged", async () => {
    mount(doc({ highlight: "words that are not there at all" }));
    expect((await screen.findByTestId("goes-failed-said")).textContent).toBe(KEEP);
    cleanup();
    override = (_m, u) => (u.endsWith("/inputs-preview") ? new Response("{}", { status: 400 }) : null);
    mount(doc({ highlight: "x", unsaved: true }));
    expect((await screen.findByTestId("goes-failed-said")).textContent).toBe(SAVE_FIRST);
    fireEvent.click(screen.getByTestId("scope-whole"));
    expect((await screen.findByTestId("goes-failed-said")).textContent).toBe(KEEP);
    for (const [status, text] of [[404, "This is not available any more. Close this and open it again from where it is."], [409, "An episode from that kind of thing is not available yet."]] as [number, string][]) {
      cleanup();
      override = (_m, u) => (u.endsWith("/inputs-preview") ? new Response("{}", { status }) : null);
      mount(doc({ highlight: "x", unsaved: true }));
      expect((await screen.findByTestId("goes-failed-said")).textContent).toBe(text);
    }
  });
  it("after the save, choosing the scope again asks again and a good answer shows no refusal", async () => {
    mount(doc({ highlight: "words that are not there at all", section: "Power", unsaved: true }));
    expect((await screen.findByTestId("goes-failed-said")).textContent).toBe(SAVE_FIRST);
    fireEvent.click(screen.getByTestId("scope-section"));
    await screen.findByTestId("goes-count");
    expect(screen.queryByTestId("goes-failed-said")).toBeNull();
    expect(screen.getByTestId("about-dialog")).toBeTruthy();
  });
  it("another person's document is the same sentence as a missing one", async () => {
    mount(doc({ id: "documents/k-b/Secret.md", label: "" }));
    const a = (await screen.findByTestId("goes-failed-said")).textContent;
    cleanup();
    mount(doc({ id: "documents/k-zz/Nothing.md", label: "" }));
    expect((await screen.findByTestId("goes-failed-said")).textContent).toBe(a);
    expect(page()).not.toContain(MARK_B);
  });
});

describe("nothing is kept and nothing is named", () => {
  it("no storage, no page title, no console, no address", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
    const url = window.location.href;
    await open();
    tick("Claim one"); await settled();
    fireEvent.change(screen.getByTestId("about-focus"), { target: { value: "a private steer" } });
    make();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(document.title).toBe("Workbench");
    expect(window.location.href).toBe(url);
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });
  it("the source holds no storage, no document.title, no select or datalist, no console", async () => {
    const { readFileSync } = await import("node:fs");
    for (const f of ["src/components/about/PodAbout.tsx", "src/components/about/about-data.ts"]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie|document\.title|console\.|<select|<datalist|history\.(push|replace)State/);
    }
  });
});

describe("keys and focus", () => {
  it("Escape closes; Close closes; Cancel closes", async () => {
    await open();
    fireEvent.keyDown(screen.getByTestId("about-dialog"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("about-close"));
    fireEvent.click(screen.getByTestId("about-cancel"));
    expect(onClose).toHaveBeenCalledTimes(3);
  });
  it("it cannot be closed while a request is going", async () => {
    await open();
    const g = deferred();
    holds.push({ re: /POST .*podcasts\/requests$/, p: g.p });
    make();
    await waitFor(() => expect(makes()).toHaveLength(1));
    fireEvent.keyDown(screen.getByTestId("about-dialog"), { key: "Escape" });
    expect(screen.getByTestId("about-close")).toHaveProperty("disabled", true);
    expect(onClose).not.toHaveBeenCalled();
    g.go();
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });
  it("focus starts on the heading and goes back to the button that opened it", async () => {
    const b = document.createElement("button"); document.body.appendChild(b); b.focus();
    const r = mount();
    await ready();
    await waitFor(() => expect(document.activeElement?.tagName).toBe("H2")); // rw-app-gate-under-load: the focus moves in an effect that runs after the commit waitFor saw: wait for the focus itself
    r.unmount();
    expect(document.activeElement).toBe(b);
    b.remove();
  });
});

describe("round 2: the 200 limit binds only a choice", () => {
  it("after 200 ticks, leaving Chosen for 'Only the run' makes the unticked boxes tickable again (the tester's T1)", async () => {
    for (let i = 0; i < 205; i++) fake.seed.claim(ids.runA, fake.people.alice.sub, { text: `Bulk ${String(i).padStart(3, "0")}` });
    capAt(200);
    await open({ kind: "run", id: ids.runA, label: "q" });
    fireEvent.click(screen.getByTestId("scope-chosen"));
    await waitFor(() => expect(lastPreview().body.options.chosen).toHaveLength(199));
    await settled();
    fireEvent.click((within(screen.getByTestId("group-source")).getAllByRole("checkbox") as HTMLInputElement[])[0]);
    await waitFor(() => expect(lastPreview().body.options.chosen).toHaveLength(200));
    await settled();
    fireEvent.click(screen.getByTestId("scope-this"));
    await waitFor(() => expect(lastPreview().body.options.scope).toBe("this"));
    await settled();
    const boxes = within(screen.getByTestId("group-claim")).getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes.some((b) => !b.checked && !b.disabled)).toBe(true);
    expect(screen.queryByTestId("goes-max")).toBeNull();
  });
});

describe("round 2: the canvas's own pieces", () => {
  it("Presenters are bordered cards under one meta line, with the speakers' names; the chosen one is marked", async () => {
    for (const k of [...fake.t.teams.keys()]) fake.t.teams.delete(k);
    ids.duo = fake.seed.team(fake.people.alice.sub, { name: "Two hosts", presenters: ["Mara", "Dev"] });
    ids.solo = fake.seed.team(fake.people.alice.sub, { name: "One narrator", presenters: ["Mara"] });
    await open();
    expect(screen.getByTestId("about-teams").querySelector(".meta")!.textContent).toBe("Presenters (your teams, set up in Settings under Cast and voices)");
    expect(screen.getAllByTestId("about-team-who").map((e) => e.textContent)).toEqual(["Mara", "Mara, Dev"]);
    const cards = [...document.querySelectorAll(".about-card")];
    expect(cards).toHaveLength(2);
    expect(cards.filter((c) => c.classList.contains("on"))).toHaveLength(1);
    fireEvent.click(within(cards[1] as HTMLElement).getByRole("radio"));
    expect(cards[1].classList.contains("on")).toBe(true);
    make();
    await waitFor(() => expect(makes()).toHaveLength(1));
    expect(makes()[0].body.team_id).toBe(ids.duo);
  });
  it("the footer is a link to Podcasts > In progress and closes the dialog", async () => {
    await open();
    const a = screen.getByRole("link", { name: "Podcasts › In progress" });
    expect(a.getAttribute("href")).toBe("/podcasts");
    fireEvent.click(a);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  it("the tick boxes are the canvas's tick (class tkb) and still real checkboxes with a name", async () => {
    await open();
    const boxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes.length).toBe(5);
    for (const b of boxes) { expect(b.classList.contains("tkb")).toBe(true); expect(b.closest("label")!.textContent!.length).toBeGreaterThan(5); }
  });
  it("the grey box says what exactly is about: the scope's phrase, then the thing in words", async () => {
    await open({ kind: "document", id: "documents/k-a/Plan.md", label: "Plan the upgrade", highlight: "The board draws 380 W under load.", section: "Power" });
    expect(screen.getByTestId("about-kind").textContent).toBe("About: the highlight");
    expect(screen.getByTestId("about-name").textContent).toBe("the highlighted words: \u201cThe board draws 380 W under load.\u201d");
    fireEvent.click(screen.getByTestId("scope-section"));
    expect(screen.getByTestId("about-kind").textContent).toBe("About: this section");
    expect(screen.getByTestId("about-name").textContent).toBe("the section \u201cPower\u201d in Plan the upgrade");
    fireEvent.click(screen.getByTestId("scope-whole"));
    expect(screen.getByTestId("about-name").textContent).toBe("Plan the upgrade (the whole document)");
  });
});

describe("round 2: a request that failed on the way may have been made", () => {
  const fail5 = (create: boolean) => { override = (m, u, b) => {
    if (m === "POST" && u.endsWith("/podcasts/requests")) { if (create) fake.handle(m, u, b, who); return new Response("{}", { status: 502 }); }
    return null;
  }; };
  it("the card does not say nothing was sent; it says to look in Podcasts > In progress", async () => {
    await open();
    fail5(false); make();
    const card = await screen.findByTestId("about-failure");
    expect(card.textContent).not.toMatch(/Nothing was sent/);
    expect(card.textContent).toContain("may or may not have reached the server");
    expect(card.textContent).toContain("Podcasts › In progress");
  });
  it("Retry after a 502 that DID create the request asks nothing again: it is taken as made", async () => {
    await open();
    fail5(true); make();
    const card = await screen.findByTestId("about-failure");
    expect(fake.t.requests.size).toBe(1);
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(makes()).toHaveLength(1);
    expect(fake.t.requests.size).toBe(1);
    expect(onMade).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("toasts").textContent).toContain("already requested");
  });
  it("Retry after a 502 that did NOT create it asks again, once", async () => {
    await open();
    fail5(false); make();
    const card = await screen.findByTestId("about-failure");
    override = null;
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(makes()).toHaveLength(2);
    expect(fake.t.requests.size).toBe(1);
  });
  it("Retry that cannot read the list asks nothing and says so", async () => {
    await open();
    fail5(true); make();
    const card = await screen.findByTestId("about-failure");
    override = (m, u) => (m === "GET" && u.includes("/podcasts/requests") ? new Response("{}", { status: 500 }) : null);
    fireEvent.click(within(card).getByTestId("fc-retry"));
    expect((await screen.findByTestId("about-unchecked")).textContent).toBe("We could not check Podcasts › In progress, so nothing was asked again. Look there first, then try again.");
    expect(makes()).toHaveLength(1);
  });
  it("a request that is only a 4xx is told as a sentence and is not retried through the list", async () => {
    await open();
    override = (m, u) => (m === "POST" && u.endsWith("/podcasts/requests") ? new Response("{}", { status: 400 }) : null);
    make();
    await screen.findByTestId("about-fail");
    expect(sent.filter((s) => s.method === "GET" && s.url.includes("/podcasts/requests"))).toHaveLength(1); // only the snapshot taken before the send, no Retry read
  });
});

describe("round 3: Retry decides from a snapshot of the person's own requests, and one click is one request", () => {
  const fail5 = (create: boolean) => { override = (m, u, b) => {
    if (m === "POST" && u.endsWith("/podcasts/requests")) { if (create) fake.handle(m, u, b, who); return new Response("{}", { status: 502 }); }
    return null;
  }; };
  it("R1: a request of the same team and title that was there BEFORE the attempt is not this attempt: Retry asks again", async () => {
    await open();
    fake.seed.request(fake.people.alice.sub, { team_id: ids.teamA2, title: "Plan the CPU upgrade", created_at: new Date(Date.now() - 60000).toISOString() });
    fail5(false); make();
    const card = await screen.findByTestId("about-failure");
    override = null;
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(makes()).toHaveLength(2);
    expect(screen.getByTestId("toasts").textContent).not.toContain("already requested");
  });
  it("no clock is compared: a request made by the attempt is taken as made even when its stamp is hours off the browser's clock", async () => {
    await open();
    fail5(true); make();
    const card = await screen.findByTestId("about-failure");
    for (const r of fake.t.requests.values()) r.created_at = new Date(Date.now() - 6 * 3600_000).toISOString();
    override = null;
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(makes()).toHaveLength(1);
    expect(screen.getByTestId("toasts").textContent).toContain("already requested");
  });
  it("when the snapshot before the send could not be read, Retry guesses nothing: it asks nothing and says so", async () => {
    await open();
    let first = true;
    override = (m, u, b) => {
      if (m === "GET" && u.includes("/podcasts/requests") && first) { first = false; return new Response("{}", { status: 500 }); }
      if (m === "POST" && u.endsWith("/podcasts/requests")) { fake.handle(m, u, b, who); return new Response("{}", { status: 502 }); }
      return null;
    };
    make();
    const card = await screen.findByTestId("about-failure");
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await screen.findByTestId("about-unchecked");
    expect(makes()).toHaveLength(1);
  });
  it("R3: while Retry reads the list Make podcast is off and so is Retry", async () => {
    await open();
    fail5(false); make();
    const card = await screen.findByTestId("about-failure");
    override = null;
    const g = deferred();
    holds.push({ re: /GET .*podcasts\/requests/, p: g.p });
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(screen.getByTestId("about-make")).toHaveProperty("disabled", true));
    expect(within(card).getByTestId("fc-retry")).toHaveProperty("disabled", true);
    g.go();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(makes()).toHaveLength(2);
  });
  it("R3b: a Make click that slips in while Retry reads the list sends nothing more; one click is one request", async () => {
    await open();
    fail5(false); make();
    const card = await screen.findByTestId("about-failure");
    override = null;
    const gList = deferred(), gPost = deferred();
    holds.push({ re: /GET .*podcasts\/requests/, p: gList.p });
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(screen.getByTestId("about-make")).toHaveProperty("disabled", true));
    holds.push({ re: /POST .*podcasts\/requests$/, p: gPost.p });
    // the button cannot be pressed (React drops a click on a disabled button), so call the handler it holds directly, as a stale closure would
    const btn = screen.getByTestId("about-make");
    const propsKey = Object.keys(btn).find((k) => k.startsWith("__reactProps"))!;
    act(() => { (btn as any)[propsKey].onClick(); });
    await later();
    expect(makes()).toHaveLength(1); // nothing went out while the list was being read
    gList.go(); gPost.go();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    await later();
    expect(makes()).toHaveLength(2); // the first (502) and exactly one more
  });
});

describe("round 4: the two guards the tester showed are not equivalent", () => {
  const LISTGET = /GET .*podcasts\/requests\?/;
  const gets = () => sent.filter((s) => s.method === "GET" && /podcasts\/requests\?/.test(s.url));
  it("E1: the snapshot read failed and the request 502'd having made nothing; the list now reads empty: Retry asks nothing, reads nothing and says it could not check", async () => {
    await open();
    let n = 0;
    override = (m, u) => {
      if (m === "GET" && /podcasts\/requests\?/.test(u)) { n++; if (n === 1) return new Response("{}", { status: 500 }); return null; }
      if (m === "POST" && u.endsWith("/podcasts/requests")) return new Response("{}", { status: 502 });
      return null;
    };
    make();
    const card = await screen.findByTestId("about-failure");
    const before = gets().length;
    override = null;
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await screen.findByTestId("about-unchecked");
    await later(); await later();
    expect(makes()).toHaveLength(1);
    expect(gets().length).toBe(before); // not even the list read: with no snapshot there is nothing to compare it with
  });
  it("E2: the card unlocks its Retry after 30 s while the first Retry's list read still hangs; a second Retry starts no second read and sends nothing", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await open();
      override = (m, u) => (m === "POST" && u.endsWith("/podcasts/requests") ? new Response("{}", { status: 502 }) : null);
      make();
      const card = await screen.findByTestId("about-failure");
      override = null;
      const g = deferred();
      holds.push({ re: LISTGET, p: g.p });
      fireEvent.click(within(card).getByTestId("fc-retry"));
      await waitFor(() => expect(gets().length).toBeGreaterThan(1));
      const reads = gets().length;
      await act(async () => { vi.advanceTimersByTime(31000); });
      fireEvent.click(within(screen.getByTestId("about-failure")).getByTestId("fc-retry"));
      await act(async () => { vi.advanceTimersByTime(50); });
      await later();
      g.go();
      await act(async () => { vi.advanceTimersByTime(50); }); await later(); await later();
      expect(gets().length).toBeLessThanOrEqual(reads + 1); // the second Retry read nothing: at most the snapshot of the ONE send the first Retry makes
      expect(makes().length).toBeLessThanOrEqual(2); // the failed one, and at most the one the first Retry sends once its read answers
    } finally { vi.useRealTimers(); }
  });
});

describe("round 5: the person AND the dialog are re-checked before EACH awaited write", () => {
  const listRead = /GET .*podcasts\/requests/;
  const readsOfList = () => sent.filter((s) => s.method === "GET" && s.url.includes("/podcasts/requests"));
  const fail5 = (create: boolean) => { override = (m, u, b) => {
    if (m === "POST" && u.endsWith("/podcasts/requests")) { if (create) fake.handle(m, u, b, who); return new Response("{}", { status: 502 }); }
    return null;
  }; };
  const quiet = () => { expect(screen.getByTestId("toasts").textContent).toBe(""); expect(onMade).not.toHaveBeenCalled(); };
  it("the person changes while the snapshot read is out: no request is sent with the earlier person's team and thing", async () => {
    await open();
    const g = deferred();
    holds.push({ re: listRead, p: g.p });
    make();
    await waitFor(() => expect(readsOfList()).toHaveLength(1));
    act(() => resetState());
    g.go();
    await later();
    expect(makes()).toHaveLength(0);
    quiet();
  });
  it("the dialog is gone while the snapshot read is out: nothing is sent", async () => {
    const r = await open();
    const g = deferred();
    holds.push({ re: listRead, p: g.p });
    make();
    await waitFor(() => expect(readsOfList()).toHaveLength(1));
    r.unmount();
    g.go();
    await later();
    expect(makes()).toHaveLength(0);
    expect(onMade).not.toHaveBeenCalled();
  });
  it("the dialog is gone while the who-check is out: not even the snapshot read goes out", async () => {
    const r = await open();
    const g = deferred();
    holds.push({ re: /GET .*whoami/, p: g.p });
    make();
    r.unmount();
    g.go();
    await later();
    expect(readsOfList()).toHaveLength(0);
    expect(makes()).toHaveLength(0);
  });
  it("the dialog is gone while the request is out: no toast and no list refresh", async () => {
    const r = await open();
    const g = deferred();
    holds.push({ re: /POST .*podcasts\/requests$/, p: g.p });
    make();
    await waitFor(() => expect(makes()).toHaveLength(1));
    r.unmount();
    g.go();
    await later();
    expect(onMade).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
  it("Retry: the person changes while the list read is out: the 'already requested' toast and the list refresh do not reach the next person, and nothing is asked again", async () => {
    await open();
    fail5(true); make();
    const card = await screen.findByTestId("about-failure");
    const before = readsOfList().length;
    const g = deferred();
    holds.push({ re: listRead, p: g.p });
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(readsOfList()).toHaveLength(before + 1));
    act(() => resetState());
    g.go();
    await later();
    expect(makes()).toHaveLength(1);
    quiet();
  });
  it("Retry: the dialog is gone while the list read is out: no toast, no list refresh, nothing asked again", async () => {
    const r = await open();
    fail5(true); make();
    const card = await screen.findByTestId("about-failure");
    const before = readsOfList().length;
    const g = deferred();
    holds.push({ re: listRead, p: g.p });
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(readsOfList()).toHaveLength(before + 1));
    const whoamis = () => sent.filter((s) => s.url.endsWith("/workspace/whoami")).length;
    const w0 = whoamis();
    r.unmount();
    g.go();
    await later();
    expect(makes()).toHaveLength(1);
    expect(whoamis()).toBe(w0); // a gone dialog asks nothing more, not even who is signed in
    expect(onMade).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
  it("Retry that finds the request NOT made: the person changes while the list read is out and no second request is sent for the next person", async () => {
    await open();
    fail5(false); make();
    const card = await screen.findByTestId("about-failure");
    override = null;
    const before = readsOfList().length;
    const g = deferred();
    holds.push({ re: listRead, p: g.p });
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(readsOfList()).toHaveLength(before + 1));
    act(() => resetState());
    g.go();
    await later();
    expect(makes()).toHaveLength(1);
    quiet();
  });
});

describe("round 5: a repeated heading turns 'This section' off", () => {
  const doc = (more: Partial<PodAboutProps> = {}) => ({ kind: "document" as const, id: "documents/k-a/Plan.md", label: "Plan the upgrade", ...more });
  it("with sectionRepeats the section is off, with a plain reason, and the dialog opens on the next scope", async () => {
    await open(doc({ highlight: null, section: "Power", sectionRepeats: true }));
    expect(screen.getByTestId("scope-section")).toHaveProperty("disabled", true);
    expect(screen.getByTestId("scope-whole")).toHaveProperty("checked", true);
    expect(screen.getByTestId("about-scopes").textContent).toContain("This heading cannot be told from another section's (it repeats, or it starts with #), so the one you are in cannot be picked out.");
    expect(previews().every((p) => p.body.options.scope !== "section")).toBe(true);
  });
  it("without it the section is offered as before", async () => {
    await open(doc({ highlight: null, section: "Power" }));
    expect(screen.getByTestId("scope-section")).toHaveProperty("disabled", false);
    expect(screen.getByTestId("scope-section")).toHaveProperty("checked", true);
  });
});

describe("round 6: the signed-in person is asked again before EACH write (no reset signal at all)", () => {
  const listRead = /GET .*podcasts\/requests/;
  const reads = () => sent.filter((s) => s.method === "GET" && s.url.includes("/podcasts/requests"));
  const fail5 = (create: boolean) => { override = (m, u, b) => {
    if (m === "POST" && u.endsWith("/podcasts/requests")) { if (create) fake.handle(m, u, b, who); return new Response("{}", { status: 502 }); }
    return null;
  }; };
  // whoami answers as the page's person until `switchTo` is called, then as someone else (or fails); resetState is NEVER called
  const flip = (to: "bob" | "broken") => { override = (_m, u) => (u.endsWith("/workspace/whoami") ? (to === "bob" ? new Response(JSON.stringify({ subject_sub: "u-bob" }), { status: 200 }) : new Response("<html>x</html>", { status: 502 })) : null); };
  const quiet = () => { expect(screen.getByTestId("toasts").textContent).toBe(""); expect(onMade).not.toHaveBeenCalled(); };
  it("another person signs in while the snapshot read is out: the request with the first person's team and thing is not sent", async () => {
    await open();
    const g = deferred();
    holds.push({ re: listRead, p: g.p });
    make();
    await waitFor(() => expect(reads()).toHaveLength(1));
    flip("bob");
    g.go();
    await waitFor(() => expect(onClose).toHaveBeenCalled()); // rw-app-gate-under-load: the event itself (the page noticed the other person), then the wait proves nothing more follows
    await later();
    expect(makes()).toHaveLength(0);
    expect(onClose).toHaveBeenCalled();
    quiet();
  });
  it("the person cannot be confirmed after the snapshot read: nothing is sent and the person is told", async () => {
    await open();
    const g = deferred();
    holds.push({ re: listRead, p: g.p });
    make();
    await waitFor(() => expect(reads()).toHaveLength(1));
    flip("broken");
    g.go();
    expect((await screen.findByTestId("about-unconfirmed")).textContent).toContain("could not confirm who is signed in");
    expect(makes()).toHaveLength(0);
  });
  it("Retry: another person signs in while the list read is out: no 'already requested' toast, no list refresh, nothing asked again", async () => {
    await open();
    fail5(true); make();
    const card = await screen.findByTestId("about-failure");
    const before = reads().length;
    const g = deferred();
    holds.push({ re: listRead, p: g.p });
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(reads()).toHaveLength(before + 1));
    flip("bob");
    g.go();
    await waitFor(() => expect(onClose).toHaveBeenCalled()); // rw-app-gate-under-load: the event itself, then the wait
    await later();
    expect(makes()).toHaveLength(1);
    expect(onClose).toHaveBeenCalled();
    quiet();
  });
  it("Retry: the person cannot be confirmed after the list read: no toast, no refresh, and it says to look in In progress", async () => {
    await open();
    fail5(true); make();
    const card = await screen.findByTestId("about-failure");
    const before = reads().length;
    const g = deferred();
    holds.push({ re: listRead, p: g.p });
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(reads()).toHaveLength(before + 1));
    flip("broken");
    g.go();
    expect(await screen.findByTestId("about-unchecked")).toBeTruthy();
    expect(makes()).toHaveLength(1);
    quiet();
  });
  it("Retry that finds the request not made: another person signs in during the list read: no second request", async () => {
    await open();
    fail5(false); make();
    const card = await screen.findByTestId("about-failure");
    const before = reads().length;
    const g = deferred();
    holds.push({ re: listRead, p: g.p });
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(reads()).toHaveLength(before + 1));
    flip("bob");
    g.go();
    await later();
    expect(makes()).toHaveLength(1);
    quiet();
  });
});
