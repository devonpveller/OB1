// rwr-shell-fid: the left menu and top bar match the canvas (Main.dc.html, state Default): Housekeeping = Imports / What's shifting /
// Settings; Cast and voices and Your data live under Settings (their routes keep working); the Last / Locked document slot; the
// counts; no Colours toggle in the rail; a mini-player slot that is empty and takes no room; + Start research.
import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { render, screen, cleanup, within, waitFor, fireEvent } from "@testing-library/react";
import { App } from "../src/App";
import { ROUTES, matchRoute, activeMenuPath } from "../src/routes";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState, setLockedDocument, setLastDocument } from "../src/lib/state";
import { chooseLook } from "../src/lib/appearance";
import type { ShellData } from "../src/lib/shell-data";

const NONE: ShellData = { loaded: true, who: null, defaultSubject: false };
const load = (d: Partial<ShellData> = {}) => async () => ({ ...NONE, ...d });
const rail = () => screen.getByRole("navigation", { name: "Main" });

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState();
  document.documentElement.removeAttribute("data-theme");
  window.localStorage.clear(); window.sessionStorage.clear();
  window.history.pushState({}, "", "/");
  setFetcher(async () => new Response("{}", { status: 404 }));
});

// the strings the canvas rail draws on Main (Main.dc.html lines 80-94), in order
const CANVAS_RAIL = ["Everywhere", "Home", "Research", "Chat", "Documents", "Ideas", "Podcasts", "Library",
  "Last document", "Housekeeping", "Imports", "What's shifting", "Settings", "What moved where"];

describe("the rail matches the canvas", () => {
  it("groups and order: Everywhere (7), the document slot, Housekeeping = Imports / What's shifting / Settings, then What moved where", () => {
    render(<App load={load()} />);
    const nav = rail();
    const heads = [...nav.querySelectorAll(".sec")].map((e) => e.textContent);
    expect(heads).toEqual(["Everywhere", "Last document", "Housekeeping"]);
    const labels = within(nav).getAllByRole("link").map((a) => a.querySelector(".nav-label")?.textContent ?? a.textContent);
    expect(labels).toEqual(["Home", "Research", "Chat", "Documents", "Ideas", "Podcasts", "Library", "Imports", "What's shifting", "Settings", "What moved where"]);
    // document order of headings and entries is the canvas order (with the empty-slot line standing for the document)
    const text = [...nav.querySelectorAll(".sec, .nav .nav-label, .nav-title")].map((e) => e.textContent);
    expect(text.filter((t) => CANVAS_RAIL.includes(t!))).toEqual(CANVAS_RAIL.filter((t) => t !== "What moved where"));
  });
  it("Cast and voices and Your data are not rail entries; neither is Cleanup", () => {
    render(<App load={load()} />);
    const t = rail().textContent!;
    for (const s of ["Cast and voices", "Your data", "Cleanup", "Removals and trail"]) expect(t).not.toContain(s);
    expect(ROUTES.filter((r) => r.inMenu).map((r) => r.path)).toEqual(["/", "/research", "/chat", "/documents", "/ideas", "/podcasts", "/library", "/imports", "/removals", "/settings"]);
  });
  it("What's shifting points at the existing Removals screen and /removals keeps working", () => {
    window.history.pushState({}, "", "/removals");
    render(<App load={load()} />);
    expect(screen.getByTestId("nav-removals").textContent).toBe("What's shifting");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("What's shifting");
    expect(document.title).toBe("What's shifting - Research workbench");
    expect(screen.getByTestId("nav-removals").getAttribute("aria-current")).toBe("page");
  });
  it("an empty slot and a last document say 'Last document'; a locked one says 'Locked document' in the amber heading", () => {
    render(<App load={load()} />);
    expect(screen.getByTestId("doc-slot-title").textContent).toBe("Last document");
    expect(screen.getByTestId("doc-slot-title").className).not.toContain("sec-doc");
    cleanup();
    setLastDocument({ id: "x", ref: "e0000000-0000-4000-8000-0000000000e1", title: "Upgrading the workstation CPU" });
    render(<App load={load()} />);
    expect(screen.getByTestId("doc-slot").textContent).toBe("Upgrading the workstation CPU");
    expect(screen.getByTestId("doc-slot-title").textContent).toBe("Last document");
    cleanup();
    setLockedDocument({ id: "x", ref: "e0000000-0000-4000-8000-0000000000e1", title: "Upgrading the workstation CPU" });
    render(<App load={load()} />);
    expect(screen.getByTestId("doc-slot-title").textContent).toBe("Locked document");
    expect(screen.getByTestId("doc-slot-title").className).toContain("sec-doc");
    expect(readFileSync("src/styles.css", "utf8")).toMatch(/\.sec-doc\s*\{[^}]*amber/);
  });
  it("counts: Research 'N running', Imports 'N failed', Library 'sources, claims'; none on Podcasts or What's shifting (no invented number)", () => {
    render(<App load={load({ running: { n: 2, more: false }, failedJobs: { n: 1, more: false }, cleanup: { n: 4, more: false } })} />);
    return waitFor(() => {
      expect(screen.getByTestId("count-research").textContent).toBe("2 running");
      expect(screen.getByTestId("count-imports").textContent).toBe("1 failed");
      expect(screen.getByTestId("count-library").textContent).toBe("sources, claims");
      for (const id of ["count-podcasts", "count-removals", "count-cleanup", "count-settings"]) expect(screen.queryByTestId(id)).toBeNull();
    });
  });
});

describe("Cast and voices and Your data are reached from Settings", () => {
  it("their routes still match, are not menu entries, and mark Settings as the current entry", () => {
    for (const p of ["/cast", "/your-data"]) {
      const def = matchRoute(p);
      expect(def && def !== "overview" && def.screen).toBeTruthy();
      expect(activeMenuPath(p)).toBe("/settings");
    }
    expect(activeMenuPath("/cleanup")).toBe("/removals");
    expect(activeMenuPath("/settings")).toBe("/settings");
  });
  it("the old addresses open their screens (deep links and bookmarks)", () => {
    window.history.pushState({}, "", "/cast");
    render(<App load={load()} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Cast and voices");
    expect(screen.getByTestId("nav-settings").getAttribute("aria-current")).toBe("page");
    cleanup();
    window.history.pushState({}, "", "/your-data");
    render(<App load={load()} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Your data");
  });
  it("Settings lists both as links in its section list", async () => {
    setFetcher(async (u) => {
      const p = u.split("?")[0];
      if (p === "/workbench/settings") return new Response(JSON.stringify({ settings: [], admin: false, user: [], shared: [] }), { status: 200 });
      return new Response("{}", { status: 404 });
    });
    window.history.pushState({}, "", "/settings");
    render(<App load={load({ who: { subject: "u-alice", name: "Alice" }, whoDone: true })} />);
    const snav = await screen.findByTestId("snav");
    const cast = within(snav).getByTestId("sec-cast") as HTMLAnchorElement;
    const yd = within(snav).getByTestId("sec-your-data") as HTMLAnchorElement;
    expect([cast.textContent, cast.getAttribute("href")]).toEqual(["Cast and voices", "/cast"]);
    expect([yd.textContent, yd.getAttribute("href")]).toEqual(["Your data", "/your-data"]);
    fireEvent.click(cast);
    await waitFor(() => expect(window.location.pathname).toBe("/cast"));
  });
});

describe("the Colours toggle is gone from the rail; the theme is still settable", () => {
  it("no theme button anywhere in the shell, and no 'Colours' text", () => {
    render(<App load={load()} />);
    expect(screen.queryByTestId("theme")).toBeNull();
    expect(document.body.textContent).not.toContain("Colours");
    expect(readFileSync("src/shell/Rail.tsx", "utf8")).not.toMatch(/onTheme|Colours/);
  });
  it("the theme is still chosen through Settings > Appearance (lib/appearance, rendered by Settings)", async () => {
    const settings = readFileSync("src/screens/settings/Settings.tsx", "utf8");
    expect(settings).toContain('import { Appearance } from "./Appearance"');
    expect(readFileSync("src/screens/settings/Appearance.tsx", "utf8")).toMatch(/theme/i);
    await chooseLook({ theme: "dark" }, async () => null);
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });
});

describe("the top bar", () => {
  it("has a mini-player slot between the search box and + Start research: empty, hidden, no room", () => {
    render(<App load={load()} />);
    const bar = screen.getByTestId("topbar");
    const slot = screen.getByTestId("mini-player-slot");
    expect(slot.textContent).toBe("");
    expect(slot.children.length).toBe(0);
    expect(slot.hasAttribute("hidden")).toBe(true);
    expect(readFileSync("src/styles.css", "utf8")).toMatch(/\.mp-slot\[hidden\]\s*\{\s*display:\s*none/);
    const order = [...bar.querySelectorAll("[data-testid]")].map((e) => e.getAttribute("data-testid"));
    expect(order.indexOf("search-box")).toBeLessThan(order.indexOf("mini-player-slot"));
    expect(order.indexOf("mini-player-slot")).toBeLessThan(order.indexOf("start-research"));
  });
  it("has + Start research opening /research/start", () => {
    render(<App load={load()} />);
    const a = screen.getByTestId("start-research");
    expect(a.textContent).toBe("+ Start research");
    expect(a.getAttribute("href")).toBe("/research/start");
  });
});

describe("R2 and R1 in the shell", () => {
  it("no native <select> or <datalist> in the shell, and the controls sit in the frame before the screen (DOM order)", () => {
    render(<App load={load()} />);
    expect(document.querySelectorAll("select, datalist").length).toBe(0);
    for (const f of readdirSync("src/shell")) expect(readFileSync("src/shell/" + f, "utf8")).not.toMatch(/<select|<datalist/);
    const page = screen.getByTestId("page");
    const kids = [...page.querySelectorAll("[data-testid=topbar], [data-testid=rail], [data-testid=main]")].map((e) => e.getAttribute("data-testid"));
    expect(kids).toEqual(["topbar", "rail", "main"]);
  });
  it("nothing in main overflows sideways at 400px: the frame's CSS lets the rail wrap above and main shrink (the browser suite measures it)", () => {
    const css = readFileSync("src/styles.css", "utf8");
    expect(css).toMatch(/\.main\s*\{[^}]*min-width:\s*0/);
    expect(css).toMatch(/\.mp-slot\[hidden\]/);
  });
});
