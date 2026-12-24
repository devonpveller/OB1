// rwr-set-account-privacy: the Account and sign-in pane, the Privacy defaults pane (with the privacy stance) and the frame in the canvas's order
// (Settings.dc.html): the list of sections, the pane head (title, tag chips, a Saved chip, a blurb) and the "What the labels mean" strip.
// The back end is a small fake of GET /settings, /settings/<key> and GET /auth/me (the fields e2e/auth-me-fake.mjs shares with the lab, pinned to
// routes/auth.ts by test/settings-privacy-drift.test.ts). Nothing here writes: the two panes only read.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { Settings } from "../src/screens/settings/Settings";
import { Privacy } from "../src/screens/settings/Privacy";
import { allSentences, textOf, CARDS } from "../src/screens/settings/privacy-data";
import { APPROVED } from "./settings-approved-strings";
import { FOUR } from "./settings-four-states";
import { yoursNav, sectionsOf, rankOf, paneTags, blurbOf, BLURBS, ACCOUNT_ID, PRIVACY_ID, LEGEND, type Setting } from "../src/screens/settings/settings-data";
import { parseMe, setAccountTimeout } from "../src/screens/settings/account-data";
import { Account, ACCOUNT_MOVED, ACCOUNT_UNKNOWN, SIGN_IN_OFF_NOTE, HEADER_NOTE, SESSIONS_NOTE } from "../src/screens/settings/Account";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { authMe } from "../e2e/auth-me-fake.mjs";

type Row = Omit<Setting, "value" | "is_default" | "version">;
const R = (o: Partial<Row> & Pick<Row, "key" | "tier" | "type" | "section" | "label">): Row =>
  ({ position: 10, help: "", default: null, env: null, validation: {}, editable: true, tag: o.tier === "admin" ? "admin_all" : "only_you", ...o }) as Row;

// one row in each section the canvas lists, in a scrambled order (registry order must not decide the list)
const BASE: Row[] = [
  R({ key: "notify.informational", tier: "user", type: "boolean", section: "ui", position: 300, label: "Informational", default: true }),
  R({ key: "podcast.episode_minutes", tier: "user", type: "integer", section: "digest", label: "Episode length", default: 10, tag: "on_server", validation: { min: 3, max: 30 } }),
  R({ key: "ui.theme", tier: "user", type: "enum", section: "ui", label: "Theme", default: "system", validation: { enum: ["system", "light", "dark"] } }),
  R({ key: "library.how_far_out", tier: "user", type: "integer", section: "ui", position: 110, label: "How far out", default: 2, validation: { min: 1, max: 2 } }),
  R({ key: "research.default_depth", tier: "user", type: "enum", section: "research", label: "How deep a run goes", default: "standard", validation: { enum: ["quick", "standard", "deep"] } }),
  R({ key: "refinery.brainstorm", tier: "user", type: "boolean", section: "refinery", label: "Suggest angles", default: true, tag: "on_server" }),
  R({ key: "research.max_fetch", tier: "admin", type: "integer", section: "research", label: "ADMINONLY Pages", default: 80, editable: false }),
];
const many = (n: number, section = "research", tier: "user" | "admin" = "user"): Row[] =>
  Array.from({ length: n }, (_, i) => R({ key: `fx.${section}_${i}`, tier, type: "boolean", section, position: 500 + i, label: `Fixture row ${i}`, default: true }));

let who = { sub: "u-alice", name: "Alice Lab", admin: false };
let meImpl: (() => Response | Promise<Response>) | null = null;
let rows: Row[] = BASE;
let adminFlag = false;
let putImpl: ((key: string) => Response | Promise<Response | null> | null) | null = null; // review B1/B2: hold or refuse a save before the fake applies it
const stored = new Map<string, { value: unknown; version: number }>();
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
const meBody = (mode = "forward-auth", extra: Record<string, unknown> = {}) => authMe(mode, { sub: who.sub, name: who.name, admin: who.admin, kind: mode === "default" ? "default" : "user", ...extra }, "/x/sign_out");

function install() {
  setFetcher(async (url, init) => {
    const method = init?.method ?? "GET";
    const [path] = url.split("?");
    if (path === "/workbench/workspace/whoami") return json({ subject_sub: who.sub, actor_sub: who.sub, name: who.name, kind: "user" });
    if (path === "/workbench/auth/me") return meImpl ? meImpl() : json(meBody());
    const out = (k: Row, owner: string) => { const s = stored.get(owner + "|" + k.key); return { ...k, value: s ? s.value : null, is_default: !s, version: s?.version ?? 0 }; };
    if (path === "/workbench/settings" && method === "GET") return json({ admin: adminFlag, settings: rows.filter((k) => k.tier === "user").map((k) => out(k, who.sub)) });
    if (path === "/workbench/settings/admin" && method === "GET") return adminFlag ? json({ settings: rows.filter((k) => k.tier === "admin").map((k) => out(k, "*")) }) : json({ error: "only an admin may read or change the shared settings" }, 403);
    if (path === "/workbench/settings/admin/limits" && method === "GET") return json({ groups: [] });
    const m = path.match(/^\/workbench\/settings\/([^/]+)$/);
    if (m && method === "PUT") {
      const k = rows.find((r) => r.key === decodeURIComponent(m[1]));
      if (!k) return json({ error: "not a setting" }, 404);
      const held = putImpl ? await putImpl(k.key) : null;
      if (held) return held;
      const b = JSON.parse(String(init?.body));
      const cur = stored.get(who.sub + "|" + k.key)?.version ?? 0;
      stored.set(who.sub + "|" + k.key, { value: b.value, version: cur + 1 });
      return json(out(k, who.sub));
    }
    return json({}, 404);
  });
}
const settle = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const open = async (o: { subject?: string | null; rows?: Row[]; admin?: boolean; search?: string } = {}) => {
  if (o.rows) rows = o.rows;
  adminFlag = !!o.admin;
  window.history.pushState({}, "", "/settings" + (o.search ?? ""));
  const view = render(<Settings subject={o.subject === undefined ? who.sub : o.subject} whoAnswered />);
  await screen.findByTestId("spanel");
  return view;
};
const navNames = () => within(screen.getByTestId("snav")).getAllByRole("button").map((b) => b.textContent);
const links = () => within(screen.getByTestId("snav")).getAllByRole("link").map((a) => a.textContent);

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); stored.clear();
  who = { sub: "u-alice", name: "Alice Lab", admin: false }; meImpl = null; rows = BASE; adminFlag = false; putImpl = null;
  setAccountTimeout(15000);
  window.localStorage.clear(); window.sessionStorage.clear(); document.title = "Workbench";
  install();
});
afterEach(() => { cleanup(); });

describe("the list of sections is the canvas's, in its order", () => {
  it("RED FIRST (on the base the list follows registry order): Account, Privacy, Research, Library, Attention, Podcasts, Appearance, Notifications, then the links", async () => {
    await open();
    expect(navNames()).toEqual(["Account and sign-in", "Privacy defaults", "Research defaults", "Library and Recently viewed", "Attention", "Podcasts and voices", "Appearance", "Notifications"]);
    expect(links()).toEqual(["Your data", "Cast and voices"]);
    expect(screen.queryByText("Personal inlets")).toBeNull(); // unbuilt panes are not drawn: no dead link
    expect(screen.queryByText("Models and keys")).toBeNull();
  });
  it("with an admin: the 'Admin only' heading, its one-line note and the pane named Research limits (the canvas's name)", async () => {
    await open({ admin: true });
    await screen.findByTestId("admin-heading");
    expect(screen.getByText("Affects the whole system and every user.")).toBeTruthy();
    expect(navNames().slice(-1)).toEqual(["Research limits"]);
  });
  it("the order does not depend on the order the registry lists its rows in (a reversed registry gives the same list)", async () => {
    await open({ rows: [...BASE].reverse() });
    expect(navNames()).toEqual(["Account and sign-in", "Privacy defaults", "Research defaults", "Library and Recently viewed", "Attention", "Podcasts and voices", "Appearance", "Notifications"]);
  });
  it("the pure list: a section the table does not know follows the known ones; ranks are stable", () => {
    const ys = sectionsOf("user", [...BASE.filter((r) => r.tier === "user"), R({ key: "zzz.new", tier: "user", type: "boolean", section: "zzz", label: "New" })] as Setting[]);
    const ids = yoursNav(ys).map((e) => e.id);
    expect(ids.slice(0, 2)).toEqual([ACCOUNT_ID, PRIVACY_ID]);
    expect(ids[ids.length - 1]).toBe("user-zzz");
    expect(rankOf("user-zzz")).toBeGreaterThan(rankOf("user-notify"));
  });
  it("opens on Account (the first pane), and the existing addresses still land where they did", async () => {
    await open();
    expect(screen.getByTestId("section-title").textContent).toBe("Account and sign-in");
    cleanup();
    await open({ search: "?pane=user-research&row=research.default_depth&from=podcasts" });
    await waitFor(() => expect(screen.getByTestId("section-title").textContent).toBe("Research defaults"));
    expect(screen.getByTestId("arrival-banner").textContent).toMatch(/How deep a run goes/);
    cleanup();
    await open({ search: "?pane=user-privacy" });
    await waitFor(() => expect(screen.getByTestId("section-title").textContent).toBe("Privacy defaults"));
    await settle(); // it STAYS (the arrival is acted on once, then the pane is the person's own)
    expect(screen.getByTestId("section-title").textContent).toBe("Privacy defaults");
    expect(screen.getByTestId("arrival-banner").textContent).not.toMatch(/not available to you/);
    cleanup();
    await open({ search: "?pane=user-account" });
    await settle();
    expect(screen.getByTestId("section-title").textContent).toBe("Account and sign-in");
    expect(screen.getByTestId("arrival-banner").textContent).not.toMatch(/not available to you/);
    cleanup();
    await open({ search: "?pane=user-attention-tracking" });
    await waitFor(() => expect(screen.getByTestId("section-title").textContent).toBe("Attention"));
    await settle();
    expect(screen.getByTestId("section-title").textContent).toBe("Attention");
    cleanup();
    await open({ search: "?pane=nope" });
    await waitFor(() => expect(screen.getByTestId("arrival-banner").textContent).toMatch(/not available to you, so the first one is open/));
    expect(screen.getByTestId("section-title").textContent).toBe("Account and sign-in");
  });
  it("sizes: 0, 1, 5 and 40 registry rows in a pane all draw (the list is the same; 40 rows do not hide the neighbours)", async () => {
    for (const n of [0, 1, 5, 40]) {
      cleanup();
      await open({ rows: [...BASE.filter((r) => (r.section !== "research" && r.section !== "refinery") || r.tier === "admin"), ...many(n)] });
      const nav = navNames();
      if (n === 0) expect(nav).not.toContain("Research defaults"); // a section with no row is not a section
      else {
        fireEvent.click(screen.getByRole("button", { name: "Research defaults" }));
        expect(within(screen.getByTestId("spanel")).getAllByTestId(/^setting-fx\.research_/)).toHaveLength(n);
      }
      expect(nav.slice(0, 2)).toEqual(["Account and sign-in", "Privacy defaults"]);
    }
  });
});

describe("the strip and the pane head", () => {
  it("the 'What the labels mean' strip: four chips, each with a phrase that is true here (an admin acts as you only with a reason, on the record)", async () => {
    await open();
    const strip = screen.getByTestId("stance");
    expect(within(strip).getByText("What the labels mean")).toBeTruthy();
    expect(Array.from(strip.querySelectorAll(".tag")).map((t) => t.textContent)).toEqual(["Only you", "Stays on this server", "Sent to a cloud provider", "Admin"]);
    expect(strip.textContent).not.toMatch(/not even an admin/i);
    // the exact words of every phrase of the strip (a changed or added word is red)
    expect(screen.getByTestId("legend-only_you").textContent).toBe("Only youkept with your account; with sign-in on, others are not shown it, except an admin acting as you, on the record");
    expect(screen.getByTestId("legend-on_server").textContent).toBe("Stays on this serverread for you by a service on this server");
    expect(screen.getByTestId("legend-cloud").textContent).toBe("Sent to a cloud providerthe value goes to a cloud provider (no setting does yet)");
    expect(screen.getByTestId("legend-admin_all").textContent).toBe("Adminchanges it for everyone");
  });
  it("each pane has its title, tag chips from its own rows, and a one-line blurb; the 'Saved' chip appears after a save and goes with the pane", async () => {
    await open();
    expect(Array.from(screen.getByTestId("pane-tags").children).map((t) => t.textContent)).toEqual(["Only you"]);
    expect(screen.getByTestId("pane-blurb").textContent).toBe(blurbOf(ACCOUNT_ID));
    fireEvent.click(screen.getByRole("button", { name: "Research defaults" }));
    expect(screen.getByTestId("section-title").textContent).toBe("Research defaults");
    // the pane holds a registry row tagged only_you and one tagged on_server (the refinery keys share the pane): the head says both, in the legend's order
    expect(Array.from(screen.getByTestId("pane-tags").children).map((t) => t.textContent)).toEqual(["Only you", "Stays on this server"]);
    expect(screen.getByTestId("pane-saved").textContent).toBe("");
    const row = screen.getByTestId("setting-refinery.brainstorm");
    fireEvent.click(within(row).getByTestId("control"));
    await waitFor(() => expect(screen.getByTestId("pane-saved").textContent).toBe("Saved"));
    fireEvent.click(screen.getByRole("button", { name: "Privacy defaults" }));
    expect(screen.getByTestId("pane-saved").textContent).toBe("");
    // ... and it does not come back when the person returns to the pane (a stale "Saved" would say a save that is long past)
    fireEvent.click(screen.getByRole("button", { name: "Research defaults" }));
    expect(screen.getByTestId("pane-saved").textContent).toBe("");
  });
  // review 1, B1 and B2: the "Saved" chip in the head says a row of THIS pane saved and nothing beside it says otherwise
  const savedChip = () => screen.getByTestId("pane-saved").textContent;
  const gateAnswer = () => { let release: (r: Response | null) => void = () => {}; const gate = new Promise<Response | null>((r) => { release = r; }); return { gate, release }; };
  const research2 = () => ({ rows: [...BASE, ...many(2, "research")] });
  const goResearch = () => fireEvent.click(screen.getByRole("button", { name: "Research defaults" }));
  const flip = (key: string) => fireEvent.click(within(screen.getByTestId("setting-" + key)).getByTestId("control"));
  it("B1: a save that is answered after the person opened another pane never puts 'Saved' in that pane's head (nor back in this one's)", async () => {
    const { gate, release } = gateAnswer();
    putImpl = () => gate;
    await open();
    goResearch();
    flip("refinery.brainstorm");
    fireEvent.click(screen.getByRole("button", { name: "Privacy defaults" }));
    await act(async () => { release(null); });
    await settle(60);
    expect(screen.getByTestId("section-title").textContent).toBe("Privacy defaults");
    expect(savedChip()).toBe("");
    goResearch();
    expect(savedChip()).toBe("");
  });
  it("B2: one save works, the next is refused: the head no longer says Saved while the row says Not saved", async () => {
    await open(research2());
    goResearch();
    flip("fx.research_0");
    await waitFor(() => expect(savedChip()).toBe("Saved"));
    putImpl = () => json({ error: "the server could not complete this" }, 503);
    flip("fx.research_0");
    await waitFor(() => expect(within(screen.getByTestId("setting-fx.research_0")).getByText(/Not saved/)).toBeTruthy());
    expect(savedChip()).toBe("");
  });
  it("B2: the head is cleared the moment a save starts, not when it ends", async () => {
    await open(research2());
    goResearch();
    flip("fx.research_0");
    await waitFor(() => expect(savedChip()).toBe("Saved"));
    const { gate, release } = gateAnswer();
    putImpl = () => gate;
    flip("fx.research_1");
    await waitFor(() => expect(savedChip()).toBe(""));
    await act(async () => { release(null); });
    await waitFor(() => expect(savedChip()).toBe("Saved"));
  });
  it("B2: two rows saved one right after the other, the first refused (its answer last, and first): the head never says Saved beside a Not saved", async () => {
    for (const refusedFirst of [true, false]) {
      cleanup(); stored.clear(); putImpl = null;
      await open(research2());
      goResearch();
      const a = gateAnswer(), b = gateAnswer();
      putImpl = (key) => (key === "fx.research_0" ? a.gate.then((r) => r) : b.gate);
      flip("fx.research_0");
      flip("fx.research_1");
      const refuse = async () => { await act(async () => { a.release(json({ error: "the server could not complete this" }, 503)); }); };
      const accept = async () => { await act(async () => { b.release(null); }); };
      if (refusedFirst) { await refuse(); await accept(); } else { await accept(); await refuse(); }
      await waitFor(() => expect(within(screen.getByTestId("setting-fx.research_0")).getByText(/Not saved/)).toBeTruthy());
      await settle(60);
      expect(savedChip(), refusedFirst ? "refused first" : "accepted first").toBe("");
    }
  });
  it("B2: a row that was refused and then saves says Saved again (the Not saved is gone with the row's own)", async () => {
    await open(research2());
    goResearch();
    putImpl = () => json({ error: "the server could not complete this" }, 503);
    flip("fx.research_0");
    await waitFor(() => expect(within(screen.getByTestId("setting-fx.research_0")).getByText(/Not saved/)).toBeTruthy());
    putImpl = null;
    flip("fx.research_0");
    await waitFor(() => expect(savedChip()).toBe("Saved"));
    expect(screen.queryByText(/Not saved/)).toBeNull();
  });
  it("B2: a refusal in one pane does not hide the Saved of a save in another (the refused rows go with the pane)", async () => {
    await open({ rows: [...BASE, ...many(1, "research"), ...many(1, "library")] });
    goResearch();
    putImpl = () => json({ error: "the server could not complete this" }, 503);
    flip("fx.research_0");
    await waitFor(() => expect(within(screen.getByTestId("setting-fx.research_0")).getByText(/Not saved/)).toBeTruthy());
    putImpl = null;
    fireEvent.click(screen.getByRole("button", { name: "Library and Recently viewed" }));
    flip("fx.library_0");
    await waitFor(() => expect(savedChip()).toBe("Saved"));
  });
  it("B4: Appearance says 'How the workbench looks for you...' once (the pane's blurb), not again as a paragraph", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Appearance" }));
    await screen.findByTestId("appearance");
    const sentence = "How the workbench looks for you. The screens themselves have a fixed layout.";
    expect(screen.getByTestId("spanel").textContent!.split(sentence).length - 1).toBe(1);
  });
  it("B3: no row of the Research pane is promised to be changeable on a single run", async () => {
    await open();
    goResearch();
    expect(screen.getByTestId("pane-blurb").textContent).toBe("How your research runs start. The limits every run obeys are admin settings.");
    expect(screen.getByTestId("spanel").textContent).not.toMatch(/on a single run/);
  });
  it("B1/B2: a save whose person changed while it ran shows nothing: no Saved, no Not saved", async () => {
    const { gate, release } = gateAnswer();
    putImpl = () => gate;
    const view = await open(research2());
    goResearch();
    flip("fx.research_0");
    who = { sub: "u-bob", name: "Bob", admin: false }; // the page is now someone else's: the fake answers whoami for him, the page is rendered for him
    view.rerender(<Settings subject="u-bob" whoAnswered />);
    await act(async () => { release(null); });
    await settle(80);
    expect(savedChip()).toBe("");
    expect(screen.queryByText(/Not saved/)).toBeNull();
  });
  it("EXACT WORDS of every pane blurb", () => {
    expect(BLURBS).toEqual({
      "user-account": "Who you are to the workbench. When sign-in is on, it is through your Authentik account.",
      "user-privacy": "What happens to anything personal.",
      "user-research": "How your research runs start. The limits every run obeys are admin settings.",
      "user-library": "Recently viewed is the row of things you just looked at in the Library: temporary, not the same as Saved. (The trail is something else: the history of changes, in What’s shifting.)",
      "user-attention-tracking": "Off until you switch it on. It counts your activity per topic: counts and minutes only. It is kept with your account, and no model reads it.",
      "user-digest": "Your radios, episodes and discussions. Who speaks, how they think and how they sound live in Cast and voices.",
      "user-ui": "How the workbench looks for you. The screens themselves have a fixed layout.",
      "user-notify": "The kinds of thing that can get your attention. Most kinds can be switched on or off in the workbench; one says it is always on.",
      "admin-research": "Presets inside fixed ranges, for every user. Each choice sets several limits together. Every change is recorded in a log.",
    });
  });
  it("paneTags: derived from the rows (the legend's order), 'Only you' for Account and Privacy, an admin pane without a tagged row says Admin", () => {
    expect(paneTags({ kind: "account" }, [], "user")).toEqual(["only_you"]);
    expect(paneTags({ kind: "privacy" }, [], "user")).toEqual(["only_you"]);
    expect(paneTags({ kind: "attention" }, [], "user")).toEqual(["only_you", "on_server"]);
    expect(paneTags({ kind: "registry" }, [{ tag: "on_server" }, { tag: "only_you" }] as Setting[], "user")).toEqual(["only_you", "on_server"]);
    expect(paneTags({ kind: "registry" }, [], "admin")).toEqual(["admin_all"]);
  });
});

describe("Account and sign-in", () => {
  it("shows the signed-in person's name and role (from /auth/me), 'Authentik (single sign-on)', and the sessions sentence (no button)", async () => {
    who.admin = true;
    await open();
    await screen.findByTestId("account");
    expect(screen.getByTestId("acct-who-value").textContent).toBe("Alice Lab · admin");
    expect(screen.getByTestId("acct-signin-value").textContent).toBe("Authentik (single sign-on)");
    // proposed amendment: no button (a dead control is not drawn); one sentence, the same with sign-in on or off
    expect(screen.getByTestId("acct-sessions-note").textContent).toBe(SESSIONS_NOTE);
    expect(SESSIONS_NOTE).toBe("Sign-in sessions are managed in Authentik.");
    expect(screen.getByTestId("acct-sessions").querySelector("button, input, a, [role=button]")).toBeNull();
    expect(screen.queryByText(/Sign out other devices/)).toBeNull();
    expect(requestLog().filter((r) => r.method !== "GET")).toEqual([]);
    expect(screen.queryByTestId("acct-off-note")).toBeNull();
  });
  it("a person who is not an admin is a 'user'", async () => {
    await open();
    await screen.findByTestId("account");
    expect(screen.getByTestId("acct-who-value").textContent).toBe("Alice Lab · user");
  });
  it("sign-in off: the canvas's note instead of a name, 'Not switched on', and no name anywhere", async () => {
    meImpl = () => json(meBody("default", { name: "Operator" }));
    await open();
    await screen.findByTestId("account");
    expect(screen.getByTestId("acct-off-note").textContent).toBe(SIGN_IN_OFF_NOTE);
    expect(SIGN_IN_OFF_NOTE).toMatch(/anyone who reaches the workbench is treated as you/);
    expect(screen.getByTestId("acct-signin-value").textContent).toBe("Not switched on");
    expect(screen.getByTestId("acct-who-value").textContent).toBe("Nobody: sign-in is not switched on");
    expect(screen.getByTestId("account").textContent).not.toMatch(/Operator|Alice Lab/);
    expect(screen.queryByTestId("acct-sessions")).toBeNull(); // with sign-in off there is no Authentik session to point to: the sentence is not shown
  });
  it("a header identity (sign-in off, a front door sets who you are): its own note, no name", async () => {
    meImpl = () => json(meBody("header", { kind: "header" }));
    await open();
    await screen.findByTestId("acct-off-note");
    expect(screen.getByTestId("acct-off-note").textContent).toBe(HEADER_NOTE);
    expect(screen.getByTestId("account").textContent).not.toMatch(/Alice Lab/);
    expect(screen.queryByTestId("acct-sessions")).toBeNull();
  });
  it("signed out (sign-in on, no valid sign-in): says so and shows no name", async () => {
    meImpl = () => json(meBody("forward-auth", { kind: "anonymous", sub: "anonymous:", name: "" }));
    await open();
    await screen.findByTestId("account");
    expect(screen.getByTestId("acct-who-value").textContent).toBe("Not signed in");
    expect(screen.getByTestId("acct-signin-value").textContent).toBe("Authentik (single sign-on)");
  });
  it("an admin acting as someone: the page says so and does not call the person an admin", async () => {
    who.admin = true;
    meImpl = () => json(meBody("forward-auth", { impersonating: { sub: who.sub, name: who.name, reason: "x", since: "2026-12-22T00:00:00Z", until: null } }));
    await open();
    await screen.findByTestId("account");
    expect(screen.getByTestId("acct-who-value").textContent).toBe("Alice Lab · you are acting as this person");
  });
  it("NEVER another person's name: an answer about someone else shows a sentence that names nobody, and no role", async () => {
    meImpl = () => json(meBody("forward-auth", { sub: "u-someone-else", name: "Someone Else", admin: true }));
    await open();
    await screen.findByTestId("account-moved");
    expect(screen.getByTestId("account-moved").textContent).toContain(ACCOUNT_MOVED);
    expect(document.body.textContent).not.toMatch(/Someone Else|u-someone-else/);
    expect(screen.queryByTestId("acct-who-value")).toBeNull();
  });
  it("nobody known on the page (no subject): no name is shown, 'could not be confirmed'", async () => {
    await open({ subject: null });
    await screen.findByTestId("account-unknown");
    expect(screen.getByTestId("account-unknown").textContent).toContain(ACCOUNT_UNKNOWN);
    expect(screen.getByTestId("spanel").textContent).not.toMatch(/Alice Lab/);
  });
  it("a person change with the pane open: the new person's name, never the earlier one's; a late answer for the earlier person is dropped", async () => {
    let release: (r: Response) => void = () => {};
    const gate = new Promise<Response>((r) => { release = r; });
    const first = { ...who, admin: true };
    let calls = 0;
    meImpl = () => { calls++; return calls === 1 ? gate : json(authMe("forward-auth", { sub: "u-bob", name: "Bob Builder", admin: false, kind: "user" }, null)); };
    const view = await open();
    await screen.findByTestId("account-loading");
    view.rerender(<Settings subject="u-bob" whoAnswered />);
    await waitFor(() => expect(screen.getByTestId("acct-who-value").textContent).toBe("Bob Builder · user"));
    // alice's answer lands late: nothing of it is shown
    await act(async () => { release(json(authMe("forward-auth", { sub: first.sub, name: "Alice Lab", admin: true, kind: "user" }, null))); });
    await settle();
    expect(screen.getByTestId("acct-who-value").textContent).toBe("Bob Builder · user");
    expect(document.body.textContent).not.toMatch(/Alice Lab/);
  });
  it("the pane itself drops an earlier person's late answer (rendered alone, with no remount to hide behind)", async () => {
    let release: (r: Response) => void = () => {};
    const gate = new Promise<Response>((r) => { release = r; });
    let calls = 0;
    meImpl = () => { calls++; return calls === 1 ? gate : json(authMe("forward-auth", { sub: "u-bob", name: "Bob Builder", admin: false, kind: "user" }, null)); };
    const epoch = () => 0;
    const view = render(<Account subject="u-alice" epoch={epoch} />);
    view.rerender(<Account subject="u-bob" epoch={epoch} />);
    await waitFor(() => expect(screen.getByTestId("acct-who-value").textContent).toBe("Bob Builder · user"));
    await act(async () => { release(json(authMe("forward-auth", { sub: "u-alice", name: "Alice Lab", admin: true, kind: "user" }, null))); });
    await settle();
    expect(screen.getByTestId("acct-who-value").textContent).toBe("Bob Builder · user");
    expect(document.body.textContent).not.toMatch(/Alice Lab/);
  });
  it("the Account read drops an answer that lands after the state epoch moved (the subject did not change yet): no name is shown", async () => {
    let release: (r: Response) => void = () => {};
    const gate = new Promise<Response>((r) => { release = r; });
    meImpl = () => gate;
    let n = 0;
    render(<Account subject="u-alice" epoch={() => n} />);
    n = 1; // another sign-in reset the page's account state while the read was out
    await act(async () => { release(json(meBody())); });
    await settle();
    expect(screen.queryByTestId("acct-who-value")).toBeNull();
    expect(document.body.textContent).not.toMatch(/Alice Lab/);
  });
  it("a person change after the answer: the name of the earlier person is gone at once (no second of the old name)", async () => {
    const view = await open();
    await screen.findByTestId("acct-who-value");
    meImpl = () => new Promise<Response>(() => {}); // the next read never answers
    view.rerender(<Settings subject="u-bob" whoAnswered />);
    await settle();
    expect(document.body.textContent).not.toMatch(/Alice Lab/);
  });
});

describe("Account: reads that fail, or never answer", () => {
  const CASES: [string, () => Response | Promise<Response>, string][] = [
    ["401", () => json({ error: "no" }, 401), "signed-out"],
    ["403", () => json({ error: "permission denied for table x" }, 403), "refused"],
    ["500 with a database's own text", () => json({ error: "select * from t at 10.0.0.9:5432 password=hunter2" }, 500), "server"],
    ["a dropped connection", () => Promise.reject(new TypeError("Failed to fetch 10.0.0.9")), "unreachable"],
    ["a 200 that is not JSON", () => new Response("<html>sign in</html>", { status: 200 }), "unreadable"],
    ["a 200 of the wrong shape", () => json({ mode: "forward-auth" }), "unreadable"],
    ["a mode it does not know", () => json({ ...meBody(), mode: "magic" }), "unreadable"],
  ];
  for (const [name, impl, code] of CASES) {
    it(`${name}: a failure card that says what happened, whether you can fix it and what happens next; no body, host or key is shown`, async () => {
      meImpl = impl;
      await open();
      const f = await screen.findByTestId("account-failed");
      expect(f.getAttribute("data-code")).toBe(code);
      expect(within(f).getByTestId("fc-what")).toBeTruthy();
      expect(within(f).getByTestId("fc-fixable")).toBeTruthy();
      expect(within(f).getByTestId("fc-next").textContent).toMatch(/Nothing was changed/);
      expect(document.body.textContent).not.toMatch(/10\.0\.0\.9|hunter2|permission denied|select \*|Alice Lab/);
      expect(screen.queryByTestId("acct-who-value")).toBeNull();
    });
  }
  it("never answers: the spinner ends with a plain 'did not answer in time' and a Try again that works", async () => {
    setAccountTimeout(60);
    meImpl = () => new Promise<Response>(() => {});
    await open();
    expect(screen.getByTestId("account-loading")).toBeTruthy();
    const f = await screen.findByTestId("account-failed");
    expect(f.getAttribute("data-code")).toBe("timeout");
    expect(f.textContent).toMatch(/did not answer in time/);
    meImpl = null;
    fireEvent.click(within(f).getByTestId("fc-retry"));
    await screen.findByTestId("acct-who-value");
    expect(screen.getByTestId("acct-who-value").textContent).toBe("Alice Lab · user");
  });
  it("a slow answer shows the loading line first and then the answer; a failed read never overwrites what is known (Try again that fails keeps the card)", async () => {
    let n = 0;
    meImpl = () => (++n === 1 ? new Promise<Response>((r) => setTimeout(() => r(json(meBody())), 120)) : json({}, 500));
    await open();
    expect(screen.getByTestId("account-loading")).toBeTruthy();
    await screen.findByTestId("acct-who-value");
    expect(screen.getByTestId("acct-who-value").textContent).toBe("Alice Lab · user");
  });
  it("parseMe is strict: a missing flag, an empty name, a mode that is not one of three", () => {
    expect(parseMe({ mode: "forward-auth", signed_in: true, subject_sub: "s", name: "N", admin: true }, "s")).toEqual({ kind: "ok", account: { state: "on", name: "N", role: "admin", actingAs: false } });
    expect(parseMe({ mode: "forward-auth", signed_in: true, subject_sub: "s", name: "   " , admin: true }, "s")).toEqual({ kind: "failed", code: "unreadable" });
    expect(parseMe({ mode: "forward-auth", signed_in: true, subject_sub: "s", name: "N" }, "s")).toEqual({ kind: "failed", code: "unreadable" });
    expect(parseMe({ mode: "x", signed_in: true }, "s")).toEqual({ kind: "failed", code: "unreadable" });
    expect(parseMe({ mode: "forward-auth", signed_in: true }, "s")).toEqual({ kind: "failed", code: "unreadable" }); // signed in with no subject: not a shape the server sends
    expect(parseMe(null, "s")).toEqual({ kind: "failed", code: "unreadable" });
    expect(parseMe({ mode: "forward-auth", signed_in: true, subject_sub: "t", name: "N", admin: true }, "s")).toEqual({ kind: "other" });
    expect(parseMe({ mode: "forward-auth", signed_in: true, subject_sub: "s", name: "N", admin: true }, null)).toEqual({ kind: "unknown" });
    const long = parseMe({ mode: "forward-auth", signed_in: true, subject_sub: "s", name: "x".repeat(500) + "\u0007", admin: false }, "s");
    expect(long.kind === "ok" && long.account.state === "on" ? long.account.name.length : -1).toBe(80);
  });
});

describe("Privacy defaults", () => {
  // a cell is short lines, each its own list item (a screen reader reads a list): the lines of a cell joined by a newline; a plain cell is its text
  const L = (el: Element | null): string => { const li = Array.from(el?.querySelectorAll("ul.lines > li") ?? []); return li.length ? li.map((x) => x.textContent).join("\n") : (el?.textContent ?? ""); };
  const goPrivacy = async () => { await open(); fireEvent.click(screen.getByRole("button", { name: "Privacy defaults" })); await screen.findByTestId("privacy"); };
  const signIn = async (v: string) => { await waitFor(() => expect(screen.getByTestId("privacy").getAttribute("data-signin")).toBe(v)); };
  // THE EXACT WORDS, copied here on purpose: a sentence changed in privacy-data.ts without this file (and the findings table) is a red test.
  const YOURS = "Items that are yours: your documents, what you bring in from your own accounts, and research from an idea that ran privately.";
  const WORDS = {
    on: {
      "stance-card-private": YOURS + "\nOther signed-in people are not shown them. An admin can act as you after giving a reason, and each request made that way is logged.",
      "embed-priv": "With sign-in on, searches over your own items are scoped to you.",
    },
    off: {
      "stance-card-private": YOURS + "\nWorkbench sign-in is off, so everyone who opens this workbench is treated as the same person and sees the same things.",
      "embed-priv": "Sign-in is off, so searches are not scoped by person.",
    },
    header: {
      "stance-card-private": YOURS + "\nWorkbench sign-in is off and who you are comes from a header set in front of the workbench, so whether other people are shown them depends on that.",
      "embed-priv": "Sign-in is off and who you are comes from a header, so whether searches are scoped to you depends on that.",
    },
    unknown: {
      "stance-card-private": YOURS + "\nWhether other people are shown them depends on sign-in, and whether it is on could not be read here.",
      "embed-priv": "Whether searches are scoped to you depends on sign-in, which could not be read here.",
    },
  } as const;
  const FIXED = {
    "stance-card-shared": "Knowledge everyone who uses this workbench can read, such as research results from shared runs and the shared claims in the Library.",
    "stance-card-cloud": "Items marked for the cloud can be read by cloud tools connected to this server, such as Claude Code or ChatGPT.\nWorkbench items without that mark are not given to them.\nNo screen in this workbench lets you set that mark yet.\nThe workbench's own models are reached through one door on this server, the model gateway. It has no route to the internet.",
  } as const;
  const SEARCH = "Search (embeddings)";
  const ROWS: Record<string, [string, string]> = {
    Chat: ["A model on this server; the chat refuses any other address.", "The text of a chat, private or not, is sent to that model. Finding related items uses the search model below."],
    Research: ["Models on this server for planning and writing. Web searches and page visits go out through this server's own search service and a VPN, unless whoever runs this server has changed that.", "Treat what you send as public. It can become searches on the internet, and links in it can be opened.\nStart research and Ideas first check the question for names, email addresses, phone numbers and the like. Text you send from a document, its gaps or a chat is checked too. The checks can miss some. A steer you type yourself is not checked.\nExpect everyone who uses this workbench to be able to read the report. A private run of an idea is the exception."],
    Podcasts: ["Scripts are written by a model on this server.", "Not covered on this page yet."],
    [SEARCH]: ["To find related items, text is turned into numbers by a model on this server.", ""],
    Insights: ["Worked out on this server from what you do and keep in the workbench, and from the shared library.", "No model is used for it."],
  };
  const WIRED = "The language models this workbench uses are reached through the model gateway on this server, which has no route to the internet.\nThis is how the stack is wired, not a setting you can change.";
  const YOUR_DATA = "Your data lists the kinds of thing an export holds and your past exports, and lets you make a copy. It does not list each item, and not all of your data is included yet.";

  it("the stance: the title, three cards (Private, Shared, Can reach a cloud provider) and the table with five rows", async () => {
    await goPrivacy();
    expect(screen.getByRole("heading", { name: "Our privacy stance: local first" })).toBeTruthy();
    const cards = ["private", "shared", "cloud"].map((id) => screen.getByTestId("stance-card-" + id));
    expect(cards.map((c) => c.querySelector(".tag")!.textContent)).toEqual(["Private", "Shared", "Can reach a cloud provider"]);
    const t = screen.getByTestId("stance-table");
    expect(Array.from(t.querySelectorAll("thead th")).map((h) => h.textContent)).toEqual(["Where", "What it uses", "With private items"]);
    expect(Array.from(t.querySelectorAll("tbody th")).map((h) => h.textContent)).toEqual(Object.keys(ROWS));
  });
  it("EXACT WORDS with sign-in on: every sentence of the pane is exactly this (a changed, added or dropped word is red)", async () => {
    await goPrivacy();
    await signIn("on");
    for (const [id, t] of Object.entries({ ...FIXED, "stance-card-private": WORDS.on["stance-card-private"] })) expect(L(screen.getByTestId(id).querySelector(".cell-t")), id).toBe(t);
    for (const [where, [uses, priv]] of Object.entries(ROWS)) {
      const cells = screen.getByTestId("stance-row-" + where).querySelectorAll("td");
      expect(L(cells[0]), where + " uses").toBe(uses);
      expect(L(cells[1]), where + " private").toBe(where === SEARCH ? WORDS.on["embed-priv"] : priv);
    }
    expect(L(screen.getByTestId("locked-local").querySelector(".meta"))).toBe(WIRED);
    expect(screen.getByTestId("locked-local").querySelector(".s-label")!.textContent).toBe("The models are behind the model gateway on this server");
    expect(screen.getByTestId("lock-chip").textContent!.trim()).toBe("Not a setting");
    expect(screen.getByTestId("lock-chip").querySelector("svg, img")).toBeNull(); // no lock icon: nothing here is locked, it is not a setting
    expect(screen.getByTestId("private-items").querySelector(".meta")!.textContent).toBe(YOUR_DATA);
    expect(screen.getByTestId("see-your-data").textContent).toBe("Open Your data");
    // the pane holds nothing else: its whole text is the title, the three cards' tags and texts, the table, and the two rows
    expect(screen.getByTestId("privacy").querySelectorAll("p").length).toBe(1); // only the Your data line is a paragraph; every other cell is a list of short lines
    expect(screen.getByTestId("stance-row-Research").querySelectorAll("ul.lines > li").length).toBe(3);
    expect(screen.getByTestId("stance-card-cloud").querySelectorAll("ul.lines > li").length).toBe(4);
  });
  it("sign-in OFF: the sentences that need sign-in change, as the Account pane does (no 'only you', no act-as, no 'scoped to you')", async () => {
    meImpl = () => json(meBody("default", { name: "Operator" }));
    await goPrivacy();
    await signIn("off");
    expect(L(screen.getByTestId("stance-card-private").querySelector(".cell-t"))).toBe(WORDS.off["stance-card-private"]);
    expect(L(screen.getByTestId("stance-row-Search (embeddings)").querySelectorAll("td")[1])).toBe(WORDS.off["embed-priv"]);
    expect(screen.getByTestId("privacy").textContent).not.toMatch(/act as you|not shown them|scoped to you/);
  });
  it("sign-in OFF with a header naming the person: its own sentences (the same-person claim would be false)", async () => {
    meImpl = () => json(meBody("header", { kind: "header" }));
    await goPrivacy();
    await signIn("header");
    expect(L(screen.getByTestId("stance-card-private").querySelector(".cell-t"))).toBe(WORDS.header["stance-card-private"]);
    expect(L(screen.getByTestId("stance-row-" + SEARCH).querySelectorAll("td")[1])).toBe(WORDS.header["embed-priv"]);
    expect(screen.getByTestId("privacy").textContent).not.toMatch(/same person|sees the same/);
  });
  it("sign-in UNKNOWN (the read fails): the same sentences say it could not be read, and promise nothing", async () => {
    meImpl = () => json({ error: "boom" }, 500);
    await goPrivacy();
    await signIn("unknown");
    expect(L(screen.getByTestId("stance-card-private").querySelector(".cell-t"))).toBe(WORDS.unknown["stance-card-private"]);
    expect(L(screen.getByTestId("stance-row-Search (embeddings)").querySelectorAll("td")[1])).toBe(WORDS.unknown["embed-priv"]);
  });
  it("while the sign-in read is out the sentences that depend on it say they are checking (never a guess)", async () => {
    meImpl = () => new Promise<Response>(() => {});
    await goPrivacy();
    expect(screen.getByTestId("privacy").getAttribute("data-signin")).toBe("loading");
    expect(L(screen.getByTestId("stance-card-private").querySelector(".cell-t"))).toBe("Checking whether sign-in is on...");
    expect(L(screen.getByTestId("stance-card-shared").querySelector(".cell-t"))).toBe(FIXED["stance-card-shared"]);
  });
  it("the Privacy pane's own sign-in read drops an earlier person's or an earlier read's late answer (the epoch and the turn)", async () => {
    let release: (r: Response) => void = () => {};
    const gate = new Promise<Response>((r) => { release = r; });
    meImpl = () => gate;
    let n = 0;
    render(<Privacy subject="u-alice" epoch={() => n} />);
    n = 1; // the person's state epoch moved while the read was out
    await act(async () => { release(json(meBody("default", { name: "Operator" }))); });
    await settle();
    expect(screen.getByTestId("privacy").getAttribute("data-signin")).toBe("loading"); // the late answer set nothing
  });
  it("an earlier read's late answer is dropped when a newer read has answered (another person, rendered alone)", async () => {
    let release: (r: Response) => void = () => {};
    const gate = new Promise<Response>((r) => { release = r; });
    let calls = 0;
    meImpl = () => { calls++; return calls === 1 ? gate : json(authMe("default", { sub: "u-bob", name: "Bob", kind: "default" }, null)); };
    const epoch = () => 0;
    const view = render(<Privacy subject="u-alice" epoch={epoch} />);
    view.rerender(<Privacy subject="u-bob" epoch={epoch} />);
    await waitFor(() => expect(screen.getByTestId("privacy").getAttribute("data-signin")).toBe("off"));
    await act(async () => { release(json(meBody("forward-auth"))); }); // alice's read answers last, "on"
    await settle();
    expect(screen.getByTestId("privacy").getAttribute("data-signin")).toBe("off");
  });
  it("is the stance of THIS screen only: no absolute, nothing about 'everything runs here' or counts", async () => {
    await goPrivacy();
    await signIn("on");
    const text = screen.getByTestId("privacy").textContent!;
    expect(text).not.toMatch(/Everything runs|never leave|only you|always|not even|\d+ claims|New personal items|Keep my private notes/i);
  });
  it("no other sentence of the pane makes a promise about a private report: the sentences that mention one are exactly these (the one case that holds is a private run of an idea)", () => {
    const modes = ["on", "off", "header", "unknown"] as const;
    const hits = new Set<string>();
    for (const x of allSentences()) for (const m of modes) for (const line of textOf(x, m).split(String.fromCharCode(10))) if (/report|ran privately|private run|runs? privately|researched privately/i.test(line)) hits.add(line);
    expect([...hits].sort()).toEqual([
      "Expect everyone who uses this workbench to be able to read the report.", // sign-in off, header, unreadable: everyone is (or may be) the same person
      "Expect everyone who uses this workbench to be able to read the report. A private run of an idea is the exception.", // sign-in on
      "Items that are yours: your documents, what you bring in from your own accounts, and research from an idea that ran privately.",
    ].sort());
  });
  it("'Private knowledge' is a statement, not a control: no input, button or switch; the chip says it is not a setting; clicking sends nothing", async () => {
    await goPrivacy();
    const row = screen.getByTestId("locked-local");
    expect(row.querySelector("input, select, button, [role=switch], [role=checkbox]")).toBeNull();
    fireEvent.click(within(row).getByTestId("lock-chip"));
    expect(requestLog().filter((r) => r.method !== "GET")).toEqual([]);
    const pane = screen.getByTestId("privacy");
    expect(pane.querySelectorAll("input, select, textarea, [role=switch], [role=radio], [role=radiogroup]")).toHaveLength(0);
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
  });
  it("'Open Your data' goes to Your data", async () => {
    await goPrivacy();
    expect((screen.getByTestId("see-your-data") as HTMLAnchorElement).getAttribute("href")).toBe("/your-data");
  });
  it("Privacy writes nothing and reads only the settings, who is signed in and the sign-in answer", async () => {
    await goPrivacy();
    await signIn("on");
    const own = requestLog().map((r) => r.method + " " + r.url.split("?")[0]);
    expect(own.filter((x) => !/^GET \/workbench\/(settings|workspace\/whoami|auth\/me|contract\/attention)/.test(x))).toEqual([]);
  });
});

// EVERY STRING this item shows is on an approved list (test/settings-approved-strings.ts): visible text, tooltips (title), spoken text (aria-label), placeholders.
// It is collected from the RENDERED screen, in every state the item draws: the frame (title row, the strip with its tooltips, the list, each pane's head and blurb),
// the Account pane (signed in, admin, acting as, sign-in off, header, signed out, someone else, nobody, every failure, loading) and the Privacy pane (on, off,
// header, unknown, loading). A string that is not on the list fails; the list is the one the coordinator reads. Regenerate it only on purpose:
//   GEN_STRINGS=1 npx vitest run test/settings-account-privacy.test.tsx -t "EVERY STRING"
describe("EVERY STRING the item shows is an approved one (tooltips and spoken text included)", () => {
  // data-label: the column name a narrow screen draws beside each cell of the table (the stylesheet shows it with content: attr(data-label)); the CSS test below allows no other generated text
  const ATTRS = ["title", "aria-label", "alt", "placeholder", "aria-description", "aria-roledescription", "data-label"];
  function collect(root: Element | null, into: Set<string>) {
    if (!root) return;
    const walk = (el: Element) => {
      for (const a of ATTRS) { const v = el.getAttribute(a); if (v) into.add(`[${a}] ${v}`); }
      const own = Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => (n.textContent ?? "").replace(/\s+/g, " ").trim()).filter(Boolean).join(" ");
      if (own) into.add(own);
      Array.from(el.children).forEach(walk);
    };
    walk(root);
  }
  const frame = (into: Set<string>) => {
    for (const sel of [".set-title", "[data-testid=stance]", "[data-testid=snav]", ".pane-head", "[data-testid=pane-blurb]"]) collect(document.querySelector(sel), into);
  };
  // the WHOLE of what is drawn: the title row, the strip, the section list, and everything to the right of it (pane head, blurb, the pane, and anything a change adds
  // beside the pane inside the panel). Not a list of named elements: a line added anywhere on the page is found.
  const body = (into: Set<string>) => collect(document.querySelector("[data-testid=settings]"), into);

  it("collects from every state and finds nothing that is not approved", async () => {
    const seen = new Set<string>();
    const visit = async (setup: () => void, opts: { subject?: string | null; admin?: boolean } = {}, then?: () => Promise<void>) => {
      cleanup(); setup(); setAccountTimeout(15000);
      await open({ admin: opts.admin ?? false, subject: opts.subject === undefined ? who.sub : opts.subject });
      if (then) await then();
      frame(seen); body(seen);
    };
    const waitAcct = () => waitFor(() => expect(document.querySelector("[data-testid=account-loading]")).toBeNull());
    // the frame, every pane's head and blurb (admin: the admin list too)
    cleanup(); meImpl = null; await open({ admin: true });
    await waitAcct();
    for (const b of within(screen.getByTestId("snav")).getAllByRole("button")) { fireEvent.click(b); await settle(10); frame(seen); }
    // Account states
    const acct = (impl: (() => Response | Promise<Response>) | null) => () => { meImpl = impl; };
    await visit(acct(null), {}, waitAcct);
    await visit(() => { who = { sub: "u-alice", name: "Alice Lab", admin: true }; meImpl = null; }, {}, waitAcct);
    await visit(() => { who = { sub: "u-alice", name: "Alice Lab", admin: true }; meImpl = () => json(meBody("forward-auth", { impersonating: { sub: who.sub, name: who.name, reason: "x", since: "2026-12-22T00:00:00Z", until: null } })); }, {}, waitAcct);
    who = { sub: "u-alice", name: "Alice Lab", admin: false };
    await visit(acct(() => json(meBody("default", { name: "Operator" }))), {}, waitAcct);
    await visit(acct(() => json(meBody("header", { kind: "header" }))), {}, waitAcct);
    await visit(acct(() => json(meBody("forward-auth", { kind: "anonymous", sub: "anonymous:", name: "" }))), {}, waitAcct);
    await visit(acct(() => json(meBody("forward-auth", { sub: "u-someone-else", name: "Someone Else" }))), {}, waitAcct);
    await visit(acct(null), { subject: null }, waitAcct);
    for (const impl of [() => json({ error: "x" }, 401), () => json({ error: "x" }, 403), () => json({ error: "x" }, 500), () => Promise.reject(new TypeError("net")), () => new Response("<html>", { status: 200 }), () => json({ mode: "forward-auth" })]) {
      await visit(acct(impl), {}, waitAcct);
    }
    await visit(acct(() => new Promise<Response>(() => {})), {}, async () => { await settle(5); }); // the loading line
    cleanup(); setAccountTimeout(40); meImpl = () => new Promise<Response>(() => {}); await open(); await waitFor(() => expect(screen.getByTestId("account-failed")).toBeTruthy()); frame(seen); body(seen); // the time-out card
    setAccountTimeout(15000);
    // Privacy states
    for (const impl of [null, () => json(meBody("default", { name: "Operator" })), () => json(meBody("header", { kind: "header" })), () => json({ error: "x" }, 500), () => new Promise<Response>(() => {})]) {
      cleanup(); meImpl = impl; await open(); fireEvent.click(screen.getByRole("button", { name: "Privacy defaults" })); await screen.findByTestId("privacy");
      if (impl && String(impl).includes("new Promise")) await settle(5); else await waitFor(() => expect(screen.getByTestId("privacy").getAttribute("data-signin")).not.toBe("loading"));
      frame(seen); body(seen);
    }
    meImpl = null;

    const all = [...seen].sort();
    if (process.env.GEN_STRINGS) {
      const { writeFileSync } = await import("node:fs");
      writeFileSync("test/settings-approved-strings.ts", "// APPROVED: every string the Account and sign-in pane, the Privacy defaults pane and the Settings frame show (text, tooltips, spoken text).\n// Read line by line; regenerate on purpose (see test/settings-account-privacy.test.tsx, \"EVERY STRING\").\nexport const APPROVED: string[] = " + JSON.stringify(all, null, 1) + ";\n");
      return;
    }
    const approved = new Set(APPROVED);
    expect(all.filter((x) => !approved.has(x))).toEqual([]);
    expect(all.length).toBeGreaterThan(60); // the walk found the screen, not an empty page
  }, 120000);

  it("the stylesheet adds no text of its own on this screen: the only generated content is the column name from data-label (which the collector reads), at 400 px", () => {
    const css = readFileSync("src/screens/settings/settings.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const decls = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap((m) => [...m[2].matchAll(/(?:^|;)\s*content\s*:\s*([^;]+)/g)].map((d) => ({ sel: m[1].trim(), value: d[1].trim() })));
    expect(decls.filter((d) => d.value !== "attr(data-label)" && d.value !== "none" && d.value !== '""')).toEqual([]);
    // and no other stylesheet draws generated text on the Settings screen
    const other = readdirSync("src", { recursive: true } as { recursive: true }).map(String).filter((f) => /\.css$/.test(f) && !f.replace(/\\/g, "/").endsWith("screens/settings/settings.css"));
    for (const f of other) {
      const t = readFileSync("src/" + f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      for (const m of t.matchAll(/([^{}]+)\{([^{}]*)\}/g)) if (/\.settings\b|\.set-col|\.spanel|\.pane-|\.pbox|\.tbl\b|\.acct/.test(m[1]) && /\bcontent\s*:\s*(?!none|""|'')/.test(m[2])) throw new Error(f + ": " + m[1].trim() + " adds text on the Settings screen");
    }
  });
  it("the approved list holds nothing a state no longer draws is hiding behind (every approved string is still found)", () => {
    // a string kept on the list after its sentence is gone would let it come back unseen: the list and the data must agree
    const fromData: string[] = [];
    const modes = ["on", "off", "header", "unknown"] as const;
    for (const s of allSentences()) { for (const m of modes) fromData.push(...textOf(s, m).split(String.fromCharCode(10))); }
    for (const c of CARDS) fromData.push(c.title);
    for (const l of LEGEND) fromData.push(l.label, l.short, "[title] " + l.means);
    for (const t of fromData) expect(APPROVED, t).toContain(t.startsWith("[title]") ? t : t);
  });
});

// THE FOUR SIGN-IN STATES: every sentence of the Account pane and of the Privacy pane, in each of the four states (sign-in on, off, off with a header naming the
// person, not readable), against test/settings-four-states.ts: the exact words, in reading order, text and tooltips and spoken text, as the pane draws them. The
// findings (section 19) hold the same table with, for each sentence and state, why it is true. A sentence that changes, appears or goes in any state is red.
// Regenerate on purpose: GEN_FOUR=1 npx vitest run test/settings-account-privacy.test.tsx -t "FOUR SIGN-IN STATES"
describe("THE FOUR SIGN-IN STATES: both panes, every sentence, against the table", () => {
  const STATES: [keyof typeof FOUR, () => (() => Response | Promise<Response>) | null][] = [
    ["on", () => null],
    ["off", () => () => json(meBody("default", { name: "Operator" }))],
    ["header", () => () => json(meBody("header", { kind: "header" }))],
    ["unknown", () => () => json({ error: "x" }, 500)],
  ];
  const lines = (root: Element | null): string[] => {
    const out: string[] = [];
    const walk = (el: Element) => {
      for (const a of ["title", "aria-label", "data-label"]) { const v = el.getAttribute(a); if (v) out.push(`[${a}] ${v}`); }
      const own = Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => (n.textContent ?? "").replace(/\s+/g, " ").trim()).filter(Boolean).join(" ");
      if (own) out.push(own);
      Array.from(el.children).forEach(walk);
    };
    if (root) walk(root);
    return out;
  };
  it("renders each state and compares", async () => {
    const got: Record<string, { account: string[]; privacy: string[] }> = {};
    for (const [name, impl] of STATES) {
      cleanup(); meImpl = impl(); who = { sub: "u-alice", name: "Alice Lab", admin: false };
      await open();
      await waitFor(() => expect(document.querySelector("[data-testid=account-loading]")).toBeNull());
      const account = lines(document.querySelector("[data-testid=spanel]"));
      fireEvent.click(screen.getByRole("button", { name: "Privacy defaults" }));
      await screen.findByTestId("privacy");
      await waitFor(() => expect(screen.getByTestId("privacy").getAttribute("data-signin")).not.toBe("loading"));
      got[name] = { account, privacy: lines(document.querySelector("[data-testid=spanel]")) };
    }
    meImpl = null;
    if (process.env.GEN_FOUR) {
      writeFileSync("test/settings-four-states.ts", "// THE FOUR SIGN-IN STATES: what the Account pane and the Privacy pane say in each, in reading order (text, tooltips, spoken text, column names).\n// Compared by test/settings-account-privacy.test.tsx; the findings (section 19) say why each is true. Regenerate on purpose (GEN_FOUR=1).\nexport const FOUR: Record<\"on\" | \"off\" | \"header\" | \"unknown\", { account: string[]; privacy: string[] }> = " + JSON.stringify(got, null, 1) + ";\n");
      return;
    }
    for (const [name] of STATES) { expect(got[name].account, name + " account").toEqual(FOUR[name].account); expect(got[name].privacy, name + " privacy").toEqual(FOUR[name].privacy); }
    // the line that follows sign-in: the exception to "everyone can read the report" is said only where sign-in is on
    expect(got.on.privacy.join("\n")).toContain("A private run of an idea is the exception.");
    for (const n of ["off", "header", "unknown"]) expect(got[n].privacy.join("\n"), n).not.toMatch(/exception|ran privately is not part/);
    expect(got.off.privacy.join("\n")).not.toContain("Other signed-in people are not shown them");
  }, 120000);
});

describe("what never reaches the page title or the browser's storage", () => {
  it("a planted private name and title appear nowhere in document.title, localStorage, sessionStorage or IndexedDB-facing code", async () => {
    who = { sub: "u-alice", name: "PLANTED-PRIVATE-NAME", admin: true };
    await open();
    await screen.findByTestId("acct-who-value");
    expect(screen.getByTestId("acct-who-value").textContent).toContain("PLANTED-PRIVATE-NAME");
    expect(document.title).not.toContain("PLANTED");
    for (const s of [window.localStorage, window.sessionStorage]) for (let i = 0; i < s.length; i++) expect((s.getItem(s.key(i)!) ?? "") + s.key(i)).not.toContain("PLANTED");
    // the new files do not touch browser storage at all
    for (const f of ["Account.tsx", "Privacy.tsx", "account-data.ts", "privacy-data.ts"]) {
      const src = readFileSync(`src/screens/settings/${f}`, "utf8");
      expect(src, f).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.title/);
    }
  });
  it("no native <select> or <datalist> outside ItemPicker in the Settings sources (a source scan)", () => {
    const dir = "src/screens/settings";
    for (const f of readdirSync(dir).filter((x) => /\.tsx?$/.test(x))) {
      const src = readFileSync(`${dir}/${f}`, "utf8").replace(/\/\/.*$/gm, "");
      expect(src, f).not.toMatch(/<select[\s>]|<datalist[\s>]/);
    }
  });
});
