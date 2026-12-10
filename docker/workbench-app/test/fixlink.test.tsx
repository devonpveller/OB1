// rwr-fix-link: the shared R4 FailureCard (what happened / can you fix it / fix link / Retry / Show details, or What happens next)
// and the Settings deep-link arrival (pane + row, scrolled to, highlighted, the banner "Opened from <screen>", Clear highlight).
import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { render, screen, fireEvent, cleanup, within, waitFor, act } from "@testing-library/react";
import { App } from "../src/App";
import { Settings } from "../src/screens/settings/Settings";
import { FailureCard } from "../src/components/failure";
import { safeDetails } from "../src/components/failure/failure-data";
import { settingsHref, parseFixLink } from "../src/lib/fixlink";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";

const MARK = "PLANTED-SECRET-7c1e";
const DETAILS = ["05:02:11  step 3 of 4  recording", "05:02:12  stopped; the script was kept"].join("\n");

beforeEach(() => { cleanup(); clearRequestLog(); resetState(); window.history.pushState({}, "", "/"); });

describe("FailureCard: the two R4 branches", () => {
  it("user-fixable: names what happened, says yes, links to the setting, offers Retry and Show details", () => {
    let retried = 0;
    render(
      <FailureCard what="The team that voices it has no voice set for Quinn." fixable fixes={[{ label: "Open Cast and voices", to: settingsHref({ pane: "user-digest", row: "podcast.team", from: "podcasts" }) }]}
        next="After the fix, Retry makes the episode." onRetry={() => { retried++; }} details={DETAILS} />,
    );
    const card = screen.getByTestId("failure-card");
    expect(card.getAttribute("data-fixable")).toBe("yes");
    expect(within(card).getByTestId("fc-what").textContent).toMatch(/What happened:.*no voice set for Quinn/);
    expect(within(card).getByTestId("fc-fixable").textContent).toMatch(/Can you fix it\?\s*Yes/);
    const link = within(card).getByRole("link", { name: "Open Cast and voices" }) as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("/settings?pane=user-digest&row=podcast.team&from=podcasts");
    expect(within(card).getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Show details" })).toBeTruthy();
    expect(within(card).queryByTestId("fc-next-label")).toBeNull(); // the "What happens next" branch is the other one
    fireEvent.click(within(card).getByRole("button", { name: "Retry" }));
    expect(retried).toBe(1);
  });

  it("not fixable: What happens next, no fix link even if one is passed, still Retry and Show details", () => {
    render(
      <FailureCard what="The script model did not answer." fixable={false} next="It retries by itself at 06:00 and has been reported to the admin."
        fixes={[{ label: "SHOULD NOT SHOW", to: "/settings?pane=user-digest" }] as never} onRetry={() => {}} details={DETAILS} />,
    );
    const card = screen.getByTestId("failure-card");
    expect(card.getAttribute("data-fixable")).toBe("no");
    expect(within(card).getByTestId("fc-fixable").textContent).toMatch(/Can you fix it\?\s*No/);
    expect(within(card).getByTestId("fc-next").textContent).toMatch(/What happens next:.*06:00/);
    expect(within(card).queryByRole("link")).toBeNull();
    expect(card.textContent).not.toMatch(/SHOULD NOT SHOW/);
    expect(within(card).getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Show details" })).toBeTruthy();
  });

  it("a fix link that is not an in-app path is not drawn as a link", () => {
    for (const to of ["https://evil.example/x", "//evil.example/x", "javascript:alert(1)", "/a\\b"]) {
      cleanup();
      render(<FailureCard what="x" fixable fixes={[{ label: "Go", to }]} />);
      expect(screen.queryByRole("link"), to).toBeNull();
    }
  });

  it("Retry fires once on a double click, and says Retrying until the parent moves on; a refused retry unlocks it", async () => {
    let n = 0;
    let fail: (() => void) | null = null;
    render(<FailureCard what="x" fixable={false} next="y" onRetry={() => { n++; return new Promise<void>((_, rej) => { fail = () => rej(new Error("no")); }); }} />);
    const b = screen.getByRole("button", { name: "Retry" });
    fireEvent.click(b); fireEvent.click(b); fireEvent.doubleClick(b);
    expect(n).toBe(1);
    expect(screen.getByRole("button", { name: /Retrying/ }).hasAttribute("disabled")).toBe(true);
    await act(async () => { fail!(); await new Promise((r) => setTimeout(r, 0)); });
    expect(screen.getByRole("button", { name: "Retry" }).hasAttribute("disabled")).toBe(false);
  });

  it("a synchronous retry handler also fires once on a double click", () => {
    let n = 0;
    render(<FailureCard what="x" fixable={false} next="y" onRetry={() => { n++; }} />);
    const b = screen.getByRole("button", { name: "Retry" });
    fireEvent.click(b); fireEvent.click(b);
    expect(n).toBe(1);
  });

  it("has no native select or datalist", () => {
    const { container } = render(<FailureCard what="x" fixable fixes={[{ label: "Go", to: "/settings" }]} onRetry={() => {}} details={DETAILS} />);
    fireEvent.click(screen.getByRole("button", { name: "Show details" }));
    expect(container.querySelector("select, datalist, [role=listbox], [role=option]")).toBeNull();
  });
});

describe("FailureCard: Show details goes through the allow-list", () => {
  it("is closed until asked, then shows the allow-listed lines whole", () => {
    render(<FailureCard what="x" fixable={false} next="y" details={DETAILS} />);
    expect(screen.queryByTestId("fc-details")).toBeNull();
    const b = screen.getByRole("button", { name: "Show details" });
    expect(b.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(b);
    expect(screen.getByRole("button", { name: "Hide details" }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("fc-details").textContent).toContain("05:02:11  step 3 of 4  recording");
    expect(screen.getByTestId("fc-details").textContent).toContain("stopped; the script was kept");
  });

  it("a planted marker in server error text never shows: alone, appended to an allowed line, prefixed, in a name, or in a multi-line blob", () => {
    const raw = [
      `${MARK}`,
      `05:02:11  step 3 of 4  recording ${MARK}`,
      `${MARK} 05:02:11  step 3 of 4  recording`,
      `05:02:12  voice for "${MARK}" not found in team "x"`,
      `Traceback (most recent call last):\n  File "/srv/${MARK}.py", line 9`,
      `05:02:12  stopped; the script was kept`,
      `05:02:12‮  stopped; the script was kept`,
    ];
    for (const input of [raw.join("\n"), raw]) {
      const s = safeDetails(input);
      expect(JSON.stringify(s)).not.toContain(MARK);
      expect(s.lines).toEqual(["05:02:12  stopped; the script was kept"]);
      expect(s.omitted).toBeGreaterThan(3);
    }
    cleanup();
    render(<FailureCard what="x" fixable={false} next="y" details={raw.join("\n")} />);
    fireEvent.click(screen.getByRole("button", { name: "Show details" }));
    expect(document.body.textContent).not.toContain(MARK);
    expect(screen.getByTestId("fc-details").textContent).toMatch(/left out/); // the count of what was not shown, never the text
  });

  it("nothing allowed: says so, shows no raw text; absent details: no Show details button", () => {
    render(<FailureCard what="x" fixable={false} next="y" details={`${MARK} at /srv/app.py:12`} />);
    fireEvent.click(screen.getByRole("button", { name: "Show details" }));
    expect(screen.getByTestId("fc-details").textContent).not.toContain(MARK);
    expect(screen.getByTestId("fc-details").textContent).toMatch(/left out/);
    cleanup();
    render(<FailureCard what="x" fixable={false} next="y" />);
    expect(screen.queryByRole("button", { name: "Show details" })).toBeNull();
  });

  it("bounds: a huge blob is capped and never throws", () => {
    const big = Array.from({ length: 5000 }, () => `05:00:00  step 1 of 4  recording`).join("\n") + "\n" + "z".repeat(100000);
    const s = safeDetails(big);
    expect(s.lines.length).toBeLessThanOrEqual(50);
  });
});

describe("the fix-link address", () => {
  it("carries only keys and a screen slug: never a title, never a stray parameter", () => {
    expect(settingsHref({ pane: "user-digest", row: "podcast.team", from: "podcasts" })).toBe("/settings?pane=user-digest&row=podcast.team&from=podcasts");
    const h = settingsHref({ pane: "user-digest", row: "podcast.team", from: `My secret ${MARK} title` as never });
    expect(h).not.toContain(MARK);
    expect(h).not.toMatch(/from=/);
    expect(settingsHref({ pane: `bad pane ${MARK}`, row: "a b" })).toBe("/settings");
    expect(parseFixLink("?pane=user-digest&row=podcast.team&from=podcasts&x=1")).toEqual({ pane: "user-digest", row: "podcast.team", from: "podcasts" });
    expect(parseFixLink("?pane=" + encodeURIComponent("<script>"))).toBeNull();
    expect(parseFixLink("")).toBeNull();
  });
});

// ---- the Settings arrival -------------------------------------------------------------------------------------
type Row = { key: string; tier: "user" | "admin"; type: string; section: string; position: number; label: string; help: string; default: unknown; env: null; validation: Record<string, unknown>; editable: boolean; tag: string };
const R = (o: Partial<Row> & Pick<Row, "key" | "tier" | "type" | "section" | "label">): Row => ({ position: 10, help: "", default: null, env: null, validation: {}, editable: true, tag: o.tier === "admin" ? "admin_all" : "only_you", ...o });
const REG: Row[] = [
  R({ key: "ui.start_screen", tier: "user", type: "enum", section: "ui", label: "Start screen", validation: { enum: ["home", "library"] } }),
  R({ key: "refinery.brainstorm", tier: "user", type: "boolean", section: "refinery", label: "Brainstorm on my ideas", default: true }),
  R({ key: "refinery.dormancy_days", tier: "user", type: "integer", section: "refinery", position: 20, label: `Days before a quiet idea goes dormant ${"x".repeat(0)}`, default: 14, validation: { min: 1, max: 365 } }),
  R({ key: "podcast.format", tier: "user", type: "string", section: "digest", label: "Starting format for a new episode" }),
  R({ key: "podcast.team", tier: "user", type: "string", section: "digest", position: 30, label: "The team that voices my daily episode" }),
  R({ key: "podcast.archive_destination", tier: "admin", type: "string", section: "digest", position: 40, label: "ADMINONLY archive" }),
];
function connect(admin = false, failList = false) {
  setFetcher(async (url, init) => {
    const method = init?.method ?? "GET";
    const [path] = url.split("?");
    const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
    if (path === "/workbench/workspace/whoami") return j({ subject_sub: "u-a", actor_sub: "u-a", name: "a" });
    if (path === "/workbench/auth/me") return j({ mode: "forward-auth", kind: "user", subject_sub: "u-a", name: "a" });
    if (path === "/workbench/settings" && method === "GET") return failList ? j({ error: `boom ${MARK}` }, 500) : j({ admin, settings: REG.filter((k) => k.tier === "user").map((k) => ({ ...k, value: null, is_default: true, version: 0, updated_at: null })) });
    if (path === "/workbench/settings/admin" && method === "GET") return admin ? j({ settings: REG.filter((k) => k.tier === "admin").map((k) => ({ ...k, value: null, is_default: true, version: 0, updated_at: null })) }) : j({ error: "no" }, 403);
    return j({}, 404);
  });
}
const arrive = async (search: string, admin = false) => {
  connect(admin);
  window.history.pushState({}, "", "/settings" + search);
  render(<App />);
  await screen.findByTestId("spanel");
};

describe("Settings: arrival from a fix link", () => {
  it("opens the right pane, highlights the row, shows 'Opened from Podcasts' and the row's label, and Clear highlight removes both", async () => {
    await arrive("?pane=user-digest&row=podcast.format&from=podcasts");
    expect(screen.getByTestId("section-title").textContent).toBe("Daily digest and podcast");
    const row = await screen.findByTestId("setting-podcast.format");
    await waitFor(() => expect(row.getAttribute("data-arrive")).toBe("true"));
    expect(screen.getByTestId("setting-podcast.team").hasAttribute("data-arrive")).toBe(false); // only that one row
    const banner = screen.getByTestId("arrival-banner");
    expect(banner.textContent).toMatch(/Opened from Podcasts/);
    expect(banner.textContent).toMatch(/Starting format for a new episode/);
    expect((within(banner).getByRole("link", { name: /Back to Podcasts/ }) as HTMLAnchorElement).getAttribute("href")).toBe("/podcasts");
    fireEvent.click(within(banner).getByRole("button", { name: "Clear highlight" }));
    await waitFor(() => expect(screen.queryByTestId("arrival-banner")).toBeNull());
    expect(screen.getByTestId("setting-podcast.format").hasAttribute("data-arrive")).toBe(false);
    expect(window.location.search).toBe(""); // a reload does not bring it back
    expect(screen.getByTestId("section-title").textContent).toBe("Daily digest and podcast"); // the pane stays open
  });

  it("scrolls the row into view", async () => {
    const calls: string[] = [];
    (window.HTMLElement.prototype as any).scrollIntoView = function (this: HTMLElement) { calls.push(this.getAttribute("data-key") ?? ""); };
    await arrive("?pane=user-refinery&row=refinery.dormancy_days&from=imports");
    await waitFor(() => expect(calls).toContain("refinery.dormancy_days"));
    expect(screen.getByTestId("arrival-banner").textContent).toMatch(/Opened from Imports/);
  });

  it("a link to a missing row lands on the pane with a plain note, never a blank page", async () => {
    await arrive("?pane=user-digest&row=podcast.gone&from=podcasts");
    expect(screen.getByTestId("section-title").textContent).toBe("Daily digest and podcast");
    expect(screen.getByTestId("setting-podcast.format")).toBeTruthy();
    const b = await screen.findByTestId("arrival-banner");
    expect(b.textContent).toMatch(/Opened from Podcasts/);
    expect(b.textContent).toMatch(/not on this page|no longer|could not find/i);
    expect(b.textContent).not.toMatch(/podcast\.gone/); // the key is not echoed
    expect(document.querySelector("[data-arrive]")).toBeNull();
    expect(within(b).queryByRole("button", { name: "Clear highlight" })).toBeNull();
    fireEvent.click(within(b).getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByTestId("arrival-banner")).toBeNull();
  });

  it("a pane that does not exist, or an admin pane for a non-admin, opens the first pane with a plain note and shows no admin setting", async () => {
    await arrive("?pane=admin-digest&row=podcast.archive_destination&from=podcasts");
    expect((await screen.findByTestId("arrival-banner")).textContent).toMatch(/not available to you/);
    expect(document.body.textContent).not.toMatch(/ADMINONLY/);
    expect(screen.getByTestId("spanel")).toBeTruthy();
    cleanup();
    await arrive("?pane=nope&row=x");
    expect((await screen.findByTestId("arrival-banner")).textContent).toMatch(/Opened from a link\. That part of Settings is not available to you/);
  });

  it("an admin arriving at an admin pane row highlights it", async () => {
    await arrive("?pane=admin-digest&row=podcast.archive_destination&from=imports", true);
    const row = await screen.findByTestId("setting-podcast.archive_destination");
    await waitFor(() => expect(row.getAttribute("data-arrive")).toBe("true"));
  });

  it("a plain /settings has no banner and no highlight; a link with only a pane opens it with the banner and nothing highlighted", async () => {
    await arrive("");
    expect(screen.queryByTestId("arrival-banner")).toBeNull();
    cleanup();
    await arrive("?pane=user-refinery&from=podcasts");
    expect(screen.getByTestId("section-title").textContent).toBe("My ideas");
    expect((await screen.findByTestId("arrival-banner")).textContent).toMatch(/Opened from Podcasts/);
    expect(document.querySelector("[data-arrive]")).toBeNull();
  });

  it("an unknown 'from' is never printed", async () => {
    await arrive(`?pane=user-digest&row=podcast.format&from=${encodeURIComponent("Secret " + MARK)}`);
    expect(document.body.textContent).not.toContain(MARK);
    expect((await screen.findByTestId("arrival-banner")).textContent).toMatch(/Opened from a link/);
  });

  it("the page title and the address carry no private title, only the screen's name and the keys", async () => {
    await arrive("?pane=user-digest&row=podcast.format&from=podcasts");
    expect(document.title).toBe("Settings - Research workbench");
    expect(window.location.href).not.toContain("Starting");
    expect(window.location.search).toBe("?pane=user-digest&row=podcast.format&from=podcasts");
  });

  it("the settings frame has no native select", async () => {
    await arrive("?pane=user-digest&row=podcast.format&from=podcasts");
    expect(document.querySelector("select, datalist")).toBeNull();
  });
});

describe("Settings: its own failure is an R4 card", () => {
  it("a failed read says what happened, that you cannot fix it here, what happens next, Retry, and shows no server text", async () => {
    connect(false, true);
    render(<Settings />);
    const f = await screen.findByTestId("settings-failed");
    expect(within(f).getByTestId("failure-card").getAttribute("data-fixable")).toBe("no");
    expect(f.textContent).toMatch(/What happened:/);
    expect(f.textContent).toMatch(/What happens next:/);
    fireEvent.click(within(f).getByRole("button", { name: "Show details" }));
    expect(document.body.textContent).not.toContain(MARK);
    connect(false);
    fireEvent.click(within(f).getByRole("button", { name: /Try again|Retry/ }));
    expect(await screen.findByTestId("spanel")).toBeTruthy();
  });
});

describe("styles", () => {
  const strip = (c: string) => c.replace(/\/\*[\s\S]*?\*\//g, "");
  it("failure.css is scoped to .fcard and keeps long words from overflowing", () => {
    const css = readFileSync("src/components/failure/failure.css", "utf8");
    const sels = [...strip(css).matchAll(/(?:^|[}{;])\s*([^{}@;]+)\{/g)].flatMap((m) => m[1].split(",").map((s) => s.trim())).filter(Boolean);
    expect(sels.length).toBeGreaterThan(5);
    for (const s of sels) expect(s, s).toMatch(/^\.fcard(\s|$|\.|\[|:)/);
    expect(css).toMatch(/overflow-wrap:\s*anywhere/);
    expect(css).toMatch(/min-width:\s*0/);
  });
  it("the arrival highlight is styled under .settings, through tokens", () => {
    const css = readFileSync("src/screens/settings/settings.css", "utf8");
    expect(css).toMatch(/\.settings \.srow\[data-arrive="true"\]\s*\{[^}]*var\(--amber/);
    expect(css).toMatch(/\.settings \.arrival[^{]*\{/);
  });
});
