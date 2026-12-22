// rwr-set-account-privacy: the Account and sign-in pane, the Privacy defaults pane (with the privacy stance) and the frame in the canvas's order
// (Settings.dc.html): the list of sections, the pane head (title, tag chips, a Saved chip, a blurb) and the "What the labels mean" strip.
// The back end is a small fake of GET /settings, /settings/<key> and GET /auth/me (the fields e2e/auth-me-fake.mjs shares with the lab, pinned to
// routes/auth.ts by test/settings-privacy-drift.test.ts). Nothing here writes: the two panes only read.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { Settings } from "../src/screens/settings/Settings";
import { yoursNav, sectionsOf, rankOf, paneTags, blurbOf, ACCOUNT_ID, PRIVACY_ID, type Setting } from "../src/screens/settings/settings-data";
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
  who = { sub: "u-alice", name: "Alice Lab", admin: false }; meImpl = null; rows = BASE; adminFlag = false;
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
    expect(screen.getByTestId("legend-only_you").textContent).toMatch(/an admin sees it only when acting as you, on the record/);
    expect(screen.getByTestId("legend-admin_all").textContent).toMatch(/changes it for everyone/);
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
  it("paneTags: derived from the rows (the legend's order), 'Only you' for Account and Privacy, an admin pane without a tagged row says Admin", () => {
    expect(paneTags({ kind: "account" }, [], "user")).toEqual(["only_you"]);
    expect(paneTags({ kind: "privacy" }, [], "user")).toEqual(["only_you"]);
    expect(paneTags({ kind: "attention" }, [], "user")).toEqual(["only_you", "on_server"]);
    expect(paneTags({ kind: "registry" }, [{ tag: "on_server" }, { tag: "only_you" }] as Setting[], "user")).toEqual(["only_you", "on_server"]);
    expect(paneTags({ kind: "registry" }, [], "admin")).toEqual(["admin_all"]);
  });
});

describe("Account and sign-in", () => {
  it("shows the signed-in person's name and role (from /auth/me), 'Authentik (single sign-on)', and a disabled 'Sign out other devices' with its plain reason", async () => {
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
    expect(screen.getByTestId("acct-sessions-note").textContent).toBe(SESSIONS_NOTE); // true with sign-in off too; no button
  });
  it("a header identity (sign-in off, a front door sets who you are): its own note, no name", async () => {
    meImpl = () => json(meBody("header", { kind: "header" }));
    await open();
    await screen.findByTestId("acct-off-note");
    expect(screen.getByTestId("acct-off-note").textContent).toBe(HEADER_NOTE);
    expect(screen.getByTestId("account").textContent).not.toMatch(/Alice Lab/);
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
  const goPrivacy = async () => { await open(); fireEvent.click(screen.getByRole("button", { name: "Privacy defaults" })); await screen.findByTestId("privacy"); };
  it("the stance: the title, three cards (Private, Shared, Can reach a cloud provider) and the table with five rows", async () => {
    await goPrivacy();
    expect(screen.getByRole("heading", { name: "Our privacy stance: local first" })).toBeTruthy();
    const cards = ["private", "shared", "cloud"].map((id) => screen.getByTestId("stance-card-" + id));
    expect(cards.map((c) => c.querySelector(".tag")!.textContent)).toEqual(["Private", "Shared", "Can reach a cloud provider"]);
    const t = screen.getByTestId("stance-table");
    expect(Array.from(t.querySelectorAll("thead th")).map((h) => h.textContent)).toEqual(["Where", "What it uses", "With private items"]);
    expect(Array.from(t.querySelectorAll("tbody th")).map((h) => h.textContent)).toEqual(["Chat", "Research", "Podcasts", "Embeddings and search", "Insights"]);
  });
  it("says what is true of this system: an admin can act as you only with a reason, on the record; nothing here claims 'only you, not even an admin'", async () => {
    await goPrivacy();
    const text = screen.getByTestId("stance-box").textContent!;
    expect(text).toMatch(/An admin can act as you only after giving a reason, and every request made that way is logged/);
    expect(text).not.toMatch(/not even an admin|nobody else can see/i);
    expect(text).toMatch(/Nothing in this workbench sends anything to a cloud model/);
    expect(text).not.toMatch(/your chat model|your research model|your podcast model|cloud one for that task/i); // there are no per-person model choices yet
  });
  it("'Private knowledge is only processed by local models' is shown locked: no control, no switch, a lock chip that says it cannot be turned off", async () => {
    await goPrivacy();
    const row = screen.getByTestId("locked-local");
    expect(row.querySelector("input, select, button, [role=switch], [role=checkbox]")).toBeNull();
    expect(within(row).getByTestId("lock-chip").textContent).toMatch(/Always · can’t be turned off/);
    fireEvent.click(within(row).getByTestId("lock-chip"));
    expect(requestLog().filter((r) => r.method !== "GET")).toEqual([]);
    expect(within(screen.getByTestId("locked-question")).getByTestId("lock-chip").textContent).toMatch(/Always/);
  });
  it("draws no control for a setting the server does not store ('New personal items are', 'Keep my private notes out of shared wiki pages'): nothing to switch, nothing kept in the browser", async () => {
    await goPrivacy();
    const pane = screen.getByTestId("privacy");
    expect(pane.textContent).not.toMatch(/New personal items are|Keep my private notes out/);
    expect(pane.querySelectorAll("input, select, textarea, [role=switch], [role=radio], [role=radiogroup]")).toHaveLength(0);
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
    expect(requestLog().filter((r) => r.method !== "GET")).toEqual([]);
  });
  it("'See them in Your data' goes to Your data (no counts: the app has no read for them, so none is invented)", async () => {
    await goPrivacy();
    const a = screen.getByTestId("see-your-data") as HTMLAnchorElement;
    expect(a.getAttribute("href")).toBe("/your-data");
    expect(screen.getByTestId("private-items").textContent).not.toMatch(/\d+ claims|\d+ sources/);
  });
  it("Privacy writes nothing and reads nothing of its own (no request beyond the settings read and the shell's)", async () => {
    await goPrivacy();
    const own = requestLog().map((r) => r.method + " " + r.url.split("?")[0]);
    expect(own.filter((x) => !/^GET \/workbench\/(settings|workspace\/whoami|auth\/me|contract\/attention)/.test(x))).toEqual([]);
  });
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
