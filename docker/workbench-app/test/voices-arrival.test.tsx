// rwr-pod-failed: arriving on Cast and voices from a failed episode's fix link (/cast?pane=teams&from=podcasts), the rwr-fix-link pattern:
// the pane opens, the control the fix is about is marked (data-arrive), a banner says where you came from, Clear highlight removes both.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { App } from "../src/App";
import { castHref, parseFixLink } from "../src/lib/fixlink";
import { setFetcher } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { createFake } from "../e2e/voices-fake.mjs";

let fake = createFake();
let who: "alice" | "bob" = "alice";
const ids: Record<string, string> = {};
beforeEach(() => {
  fake = createFake();
  const A = fake.people.alice.sub;
  const v = fake.seed.voice(A, { voice: "bm_george", speed: 1 });
  const p = fake.seed.presenter(A, { name: "Morgan", role: "host", voice_id: v });
  ids.teamA = fake.seed.team(A, { name: "Morning team", members: [p], user_seat: 0 });
  const B = fake.people.bob.sub;
  const vb = fake.seed.voice(B, { voice: "am_adam", speed: 1 });
  const pb = fake.seed.presenter(B, { name: "Bobbie", role: "host", voice_id: vb });
  ids.teamB = fake.seed.team(B, { name: "Bobs team", members: [pb], user_seat: 0 });
  who = "alice";
  setFetcher(async (u, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const a = fake.handle((init?.method ?? "GET").toUpperCase(), u, body, who);
    return new Response(JSON.stringify(a.body), { status: a.status });
  });
  resetState(); window.localStorage.clear();
});
afterEach(() => { cleanup(); });

const openAt = async (url: string) => {
  window.history.pushState({}, "", url);
  render(<App />);
  await waitFor(() => expect(screen.queryByTestId("voices-loading")).toBeNull());
  await screen.findByTestId("voices");
  await waitFor(() => expect(screen.queryAllByTestId("row").length).toBeGreaterThan(0));
};

describe("the address", () => {
  it("castHref carries only a tab id and a screen slug; anything else is dropped", () => {
    expect(castHref({ pane: "teams", from: "podcasts" })).toBe("/cast?pane=teams&from=podcasts");
    expect(castHref({ pane: "teams" })).toBe("/cast?pane=teams");
    expect(castHref({ pane: "not a tab!" })).toBe("/cast");
    expect(castHref({ pane: "teams", from: "evil" as never })).toBe("/cast?pane=teams");
    expect(parseFixLink("?pane=teams&from=podcasts")).toEqual({ pane: "teams", from: "podcasts" });
  });
});

describe("arriving from Podcasts", () => {
  it("opens Teams, marks the Teams tab, names where you came from, and has Back to Podcasts and Clear highlight", async () => {
    await openAt("/cast?pane=teams&from=podcasts");
    expect(screen.getByTestId("tab-teams").getAttribute("aria-selected")).toBe("true");
    expect(document.querySelectorAll("[data-arrive]")).toHaveLength(1);
    expect(screen.getByTestId("tab-teams").getAttribute("data-arrive")).toBe("true");
    const b = within(screen.getByTestId("arrival-banner"));
    expect(screen.getByTestId("arrival-banner").textContent).toMatch(/^Opened from Podcasts\. Teams is highlighted below\./);
    expect(b.getByRole("link", { name: "Back to Podcasts" }).getAttribute("href")).toBe("/podcasts");
    expect(b.getByRole("button", { name: "Clear highlight" })).toBeTruthy();
  });
  it("Clear highlight removes the banner and the mark, keeps the tab, and leaves a plain /cast address", async () => {
    await openAt("/cast?pane=teams&from=podcasts");
    fireEvent.click(screen.getByRole("button", { name: "Clear highlight" }));
    expect(screen.queryByTestId("arrival-banner")).toBeNull();
    expect(document.querySelectorAll("[data-arrive]")).toHaveLength(0);
    expect(window.location.pathname + window.location.search).toBe("/cast");
    expect(screen.getByTestId("tab-teams").getAttribute("aria-selected")).toBe("true");
  });
  it("a pane that is not a tab opens the first tab with a plain note, marks nothing, and never echoes the pane", async () => {
    await openAt("/cast?pane=ZZ-PLANTED&from=podcasts");
    expect(document.querySelectorAll("[data-arrive]")).toHaveLength(0);
    expect(screen.getByTestId("tab-presenters").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("arrival-banner").textContent).toMatch(/not there/);
    expect(document.body.innerHTML).not.toContain("ZZ-PLANTED");
    expect(within(screen.getByTestId("arrival-banner")).getByRole("button", { name: "Dismiss" })).toBeTruthy();
  });
  it("an unknown from slug reads 'a link' and prints none of its text; no arrival params means no banner", async () => {
    await openAt("/cast?pane=teams&from=EVIL-PLANTED");
    expect(screen.getByTestId("arrival-banner").textContent).toMatch(/^Opened from a link\./);
    expect(document.body.innerHTML).not.toContain("EVIL-PLANTED");
    cleanup();
    await openAt("/cast");
    expect(screen.queryByTestId("arrival-banner")).toBeNull();
    expect(document.querySelectorAll("[data-arrive]")).toHaveLength(0);
  });
  it("choosing another tab afterwards is the person's own: the Teams mark stays until cleared, the banner stays", async () => {
    await openAt("/cast?pane=teams&from=podcasts");
    fireEvent.click(screen.getByTestId("tab-formats"));
    expect(screen.getByTestId("tab-formats").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("tab-teams").getAttribute("data-arrive")).toBe("true");
  });
});

describe("the exact team row (&row=<team id>)", () => {
  it("the team's row is marked and opened, the tab is not marked, and the banner names the team", async () => {
    await openAt(`/cast?pane=teams&row=${ids.teamA}&from=podcasts`);
    await waitFor(() => expect(document.querySelectorAll("[data-arrive]")).toHaveLength(1));
    const mark = document.querySelector("[data-arrive]")!;
    expect(mark.getAttribute("data-testid")).toBe("row");
    expect(mark.getAttribute("data-id")).toBe(ids.teamA);
    expect(screen.getByTestId("tab-teams").hasAttribute("data-arrive")).toBe(false);
    await waitFor(() => expect(screen.getByTestId("editor-name").textContent).toBe("Morning team"));
    expect(screen.getByTestId("arrival-banner").textContent).toMatch(/^Opened from Podcasts\. Morning team is highlighted below\./);
    fireEvent.click(screen.getByRole("button", { name: "Clear highlight" }));
    expect(document.querySelectorAll("[data-arrive]")).toHaveLength(0);
    expect(window.location.pathname + window.location.search).toBe("/cast");
  });
  it("a row that is not in the person's list falls back to the tab mark and a plain note, and the id asked for is never printed", async () => {
    await openAt("/cast?pane=teams&row=ZZ-NOT-A-TEAM-1&from=podcasts");
    await waitFor(() => expect(screen.getByTestId("arrival-banner").textContent).toMatch(/not in your list/));
    expect(document.querySelectorAll("[data-arrive]")).toHaveLength(1);
    expect(screen.getByTestId("tab-teams").getAttribute("data-arrive")).toBe("true");
    expect(document.body.innerHTML).not.toContain("ZZ-NOT-A-TEAM-1");
  });
  it("two identities: bob arriving with ALICE's team id marks nothing of hers, prints nothing of hers, and falls back to the tab", async () => {
    who = "bob";
    window.history.pushState({}, "", `/cast?pane=teams&row=${ids.teamA}&from=podcasts`);
    render(<App />);
    await waitFor(() => expect(screen.queryByTestId("voices-loading")).toBeNull());
    await waitFor(() => expect(screen.queryAllByTestId("row").length).toBeGreaterThan(0));
    await waitFor(() => expect(screen.getByTestId("arrival-banner").textContent).toMatch(/not in your list/));
    expect(screen.queryAllByTestId("row").map((x) => x.getAttribute("data-id"))).not.toContain(ids.teamA);
    expect([...document.querySelectorAll("[data-arrive]")].map((e) => e.getAttribute("data-testid"))).toEqual(["tab-teams"]);
    expect(document.body.innerHTML).not.toContain("Morning team");
    expect(document.body.innerHTML).not.toContain(ids.teamA);
  });
  it("a row id that is not a plain identifier is dropped from the address (castHref) and never reaches the screen", () => {
    expect(castHref({ pane: "teams", row: "a b", from: "podcasts" })).toBe("/cast?pane=teams&from=podcasts");
    expect(castHref({ pane: "teams", row: "t1", from: "podcasts" })).toBe("/cast?pane=teams&row=t1&from=podcasts");
    expect(castHref({ pane: "teams", row: "x".repeat(65) })).toBe("/cast?pane=teams");
  });
});
