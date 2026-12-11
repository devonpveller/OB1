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
beforeEach(() => {
  fake = createFake();
  const A = fake.people.alice.sub;
  const v = fake.seed.voice(A, { voice: "bm_george", speed: 1 });
  const p = fake.seed.presenter(A, { name: "Morgan", role: "host", voice_id: v });
  fake.seed.team(A, { name: "Morning team", members: [p], user_seat: 0 });
  setFetcher(async (u, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const a = fake.handle((init?.method ?? "GET").toUpperCase(), u, body, "alice");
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

describe("from the failed episode", () => {
  it("the team fix link on Podcasts is exactly the Cast address", async () => {
    const { FIX_TO } = await import("../src/screens/podcasts/failed-data");
    expect(FIX_TO.team).toBe(castHref({ pane: "teams", from: "podcasts" }));
  });
});
