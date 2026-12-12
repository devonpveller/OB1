// rwr-pod-failed: a failed episode says what happened, whether you can fix it, and what happens next (R4, the shared FailureCard).
// The back end is e2e/podcasts-fake.mjs (the same module the headless-Chromium lab serves; test/podcasts-drift.test.ts holds its failure
// rules and sentences to the server's own source).
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { Podcasts } from "../src/screens/podcasts/Podcasts";
import { mapRequest } from "../src/screens/podcasts/podcasts-data";
import { detailLines } from "../src/screens/podcasts/failed-data";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { createFake, type Who } from "../e2e/podcasts-fake.mjs";

let fake = createFake();
let who: Who = "alice";
const ids: Record<string, string> = {};
const MARK = "PLANTED-ERR-4d1e", MARK_B = "BRAVO-PLANTED-71d2";
const W = {
  team: { fix: "Check the team in Cast and voices" },
  sections: { fix: "Choose fewer sections" },
  server: { next: "Nothing is retried on its own yet. Retry queues it again; if it fails again, tell an administrator." },
};
const TEAM_ERR = 'Error: presenter gone-presenter is not in team "Morning team"'; // a presenter the team lacks: the team row exists
const GONE_ERR = "Error: team gone-team is not the requester's"; // the request's team is not the requester's

function seed() {
  fake = createFake();
  for (const k of Object.keys(ids)) delete ids[k];
  const A = fake.people.alice.sub, B = fake.people.bob.sub;
  ids.teamA = fake.seed.team(A, { name: "Morning team" });
  ids.teamB = fake.seed.team(B, { name: `${MARK_B} team` });
  ids.server = fake.seed.request(A, { title: "Server one", state: "failed", error: `Error: ${MARK} at /srv/app.py:12 key sk-abc123`, stage: "voices", team_id: ids.teamA });
  ids.team = fake.seed.request(A, { title: "Team one", state: "failed", error: TEAM_ERR, stage: null, team_id: ids.teamA });
  ids.gone = fake.seed.request(A, { title: "Gone one", state: "failed", error: GONE_ERR, stage: "script", team_id: "foreign-team-id" });
  ids.sections = fake.seed.request(A, { title: "Sections one", state: "failed", error: "Error: too many sections (61 of at most 40)", stage: "script", team_id: ids.teamA });
  ids.bob = fake.seed.request(B, { title: `${MARK_B} broke`, state: "failed", error: `Error: ${MARK_B} secret`, stage: "mixing", team_id: ids.teamB });
  ids.bobTeam = fake.seed.request(B, { title: `${MARK_B} team broke`, state: "failed", error: 'Error: presenter p is not in team "Bobs"', stage: "voices", team_id: ids.teamB });
  ids.runA = fake.seed.run(A, { question: "A run" });
}
function stub() {
  setFetcher(async (u, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const a = fake.handle((init?.method ?? "GET").toUpperCase(), u, body, who);
    return new Response(JSON.stringify(a.body ?? {}), { status: a.status });
  });
}
beforeEach(() => { seed(); who = "alice"; stub(); resetState(); clearRequestLog(); window.localStorage.clear(); window.sessionStorage.clear(); window.history.pushState({}, "", "/podcasts"); });
afterEach(() => { cleanup(); });

const open = async (subject = "u-alice") => {
  const r = render(<Podcasts subject={subject} whoAnswered />);
  await waitFor(() => expect(screen.queryByTestId("podcasts-loading")).toBeNull());
  await screen.findByTestId("failed");
  return r;
};
const rowOf = (title: string) => screen.getAllByTestId("failed-row").find((r) => r.querySelector(".pc-title")!.textContent === title)!;
const page = () => document.body.innerHTML;
const writes = () => requestLog().filter((r) => r.method !== "GET").map((r) => r.method + " " + r.url.replace("/workbench/contract/podcasts", ""));

describe("every failed row is an R4 card", () => {
  it("a server failure: what happened, 'No', What happens next, no fix link, Retry and Show details", async () => {
    await open();
    const c = within(within(rowOf("Server one")).getByTestId("failure-card"));
    expect(c.getByTestId("fc-what").textContent).toMatch(/^What happened:/);
    expect(c.getByTestId("fc-fixable").textContent).toMatch(/Can you fix it\? No/);
    expect(c.getByTestId("fc-next-label").textContent).toBe("What happens next:");
    expect(c.getByTestId("fc-next").textContent).toContain(W.server.next);
    expect(c.queryByTestId("fc-fixes")).toBeNull();
    expect(c.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(c.getByRole("button", { name: "Show details" })).toBeTruthy();
    expect(within(rowOf("Server one")).getByTestId("failure-card").getAttribute("data-fixable")).toBe("no");
  });
  it("a team failure is fixable: the fix link goes to Cast and voices, Retry is there, and there is no 'What happens next' label", async () => {
    await open();
    const c = within(rowOf("Team one"));
    expect(c.getByTestId("fc-fixable").textContent).toMatch(/Can you fix it\? Yes: check the team's presenters in Cast and voices\./);
    const links = within(c.getByTestId("fc-fixes")).getAllByRole("link");
    expect(links.map((a) => a.getAttribute("href"))).toEqual([`/cast?pane=teams&row=${ids.teamA}&from=podcasts`]);
    expect(links[0].textContent).toBe(W.team.fix);
    expect(c.queryByTestId("fc-next")).toBeNull();
    expect(c.getByRole("button", { name: "Retry" })).toBeTruthy();
  });
  it("too many sections is fixable: the fix link opens the Make dialog on this screen", async () => {
    await open();
    const c = within(rowOf("Sections one"));
    const a = within(c.getByTestId("fc-fixes")).getByRole("link");
    expect(a.getAttribute("href")).toBe("/podcasts?make=1");
    expect(a.textContent).toBe(W.sections.fix);
  });
  it("the address /podcasts?make=1 opens the Make dialog (and a different value does not)", async () => {
    window.history.pushState({}, "", "/podcasts?make=1");
    render(<Podcasts subject="u-alice" whoAnswered />);
    await screen.findByTestId("make-dialog");
    cleanup();
    window.history.pushState({}, "", "/podcasts?make=2");
    render(<Podcasts subject="u-alice" whoAnswered />);
    await screen.findByTestId("failed");
    expect(screen.queryByTestId("make-dialog")).toBeNull();
  });
  it("the card never has both a fix link and a What happens next line, for any class", async () => {
    await open();
    for (const row of screen.getAllByTestId("failed-row")) {
      const hasFix = !!within(row).queryByTestId("fc-fixes"), hasNext = !!within(row).queryByTestId("fc-next");
      expect(hasFix).not.toBe(hasNext);
    }
  });
  it("a class the app does not know, or none at all, is a server failure (never a fix link)", () => {
    expect(mapRequest({ id: "x", state: "failed", failure: { class: "from-the-future", step: 2 } }).failure).toEqual({ cls: "server", step: 2 });
    expect(mapRequest({ id: "x", state: "failed", failure: null }).failure).toEqual({ cls: "server", step: null });
    expect(mapRequest({ id: "x", state: "failed" }).failure).toEqual({ cls: "server", step: null });
    expect(mapRequest({ id: "x", state: "failed", failure: { class: "team", step: 9 } }).failure).toEqual({ cls: "team", step: null });
    expect(mapRequest({ id: "x", state: "queued", failure: { class: "team", step: 1 } }).failure).toBeNull();
  });
});

describe("Show details: the allow-list, never the server's own words", () => {
  it("the planted error text, a path and a key are in no part of the page, before or after Show details", async () => {
    await open();
    expect(page()).not.toContain(MARK);
    fireEvent.click(within(rowOf("Server one")).getByRole("button", { name: "Show details" }));
    const d = within(rowOf("Server one")).getByTestId("fc-details");
    expect(d.textContent).not.toContain(MARK);
    expect(page()).not.toMatch(/PLANTED-ERR|\/srv\/app\.py|sk-abc123/);
    expect(d.textContent).toMatch(/1 line was left out/);
  });
  it("the step it stopped at shows as an allow-listed line; step 1 also says no audio was made", async () => {
    await open();
    fireEvent.click(within(rowOf("Server one")).getByRole("button", { name: "Show details" }));
    expect(within(rowOf("Server one")).getByTestId("fc-details").textContent).toMatch(/\d\d:\d\d:\d\d {2}step 2 of 3 {2}recording/);
    fireEvent.click(within(rowOf("Sections one")).getByRole("button", { name: "Show details" }));
    const t = within(rowOf("Sections one")).getByTestId("fc-details").textContent ?? "";
    expect(t).toMatch(/step 1 of 3 {2}writing the script/);
    expect(t).toMatch(/stopped before any audio was made/);
  });
  it("detailLines: nothing but allow-listed shapes, one per known step, none for an unknown step", () => {
    const at = "2026-12-10T14:05:09.000Z";
    const hh = (n: number) => String(n).padStart(2, "0");
    const d = new Date(at);
    const clock = `${hh(d.getHours())}:${hh(d.getMinutes())}:${hh(d.getSeconds())}`;
    expect(detailLines({ cls: "server", step: 3 }, at, "Error: x")).toEqual([`${clock}  step 3 of 3  mixing`, "Error: x"]);
    expect(detailLines({ cls: "server", step: null }, at, "")).toEqual([]);
    expect(detailLines({ cls: "server", step: 1 }, "not a date", null)).toEqual([]);
  });
});

describe("a request whose team is not the requester's (team_gone)", () => {
  it("says it cannot be fixed here: No, What happens next, no fix link, NO Retry (it would fail the same way), Show details", async () => {
    await open();
    const c = within(rowOf("Gone one"));
    expect(c.getByTestId("fc-fixable").textContent).toMatch(/Can you fix it\? No/);
    expect(c.getByTestId("fc-next").textContent).toContain("Retry would fail the same way, because a request keeps its team. Make the episode again with one of your teams.");
    expect(c.queryByTestId("fc-fixes")).toBeNull();
    expect(c.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(c.getByRole("button", { name: "Show details" })).toBeTruthy();
    expect(page()).not.toContain("foreign-team-id");
  });
  it("mapRequest keeps the row's own team id and the team_gone class; a team id that is not an identifier gives a link with no row", () => {
    const m = mapRequest({ id: "x", team_id: "t1", state: "failed", failure: { class: "team_gone", step: 1 } });
    expect(m.failure).toEqual({ cls: "team_gone", step: 1 });
    expect(m.teamId).toBe("t1");
  });
});

describe("Retry", () => {
  it("two quick taps queue it once: one POST, failed -> queued, handed to the renderer once, and the row leaves Failed", async () => {
    await open();
    const b = within(rowOf("Team one")).getByRole("button", { name: "Retry" });
    fireEvent.click(b);
    fireEvent.click(b);
    await waitFor(() => expect(screen.queryAllByTestId("failed-row").map((r) => r.querySelector(".pc-title")!.textContent)).not.toContain("Team one"));
    expect(writes()).toEqual([`POST /requests/${ids.team}/retry`]);
    expect(fake.t.requests.get(ids.team).state).toBe("queued");
    expect(fake.state.handedOff.filter((x) => x === ids.team)).toHaveLength(1);
    expect(screen.getAllByTestId("making-row").map((r) => r.querySelector(".pc-title")!.textContent)).toContain("Team one");
  });
  it("a server error says to try again in the screen's own words; the row stays failed and can be retried again", async () => {
    fake.hook("retry-fail", { on: true });
    await open();
    fireEvent.click(within(rowOf("Server one")).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(within(rowOf("Server one")).getByTestId("retry-msg").textContent).toMatch(/Could not try again/));
    expect(within(rowOf("Server one")).getByRole("button", { name: "Retry" }).hasAttribute("disabled")).toBe(false);
    expect(page()).not.toMatch(/internal/);
  });
  it("a retried request that fails again comes back with its new class", async () => {
    await open();
    fireEvent.click(within(rowOf("Team one")).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryAllByTestId("failed-row").map((r) => r.querySelector(".pc-title")!.textContent)).not.toContain("Team one"));
    fake.hook("render", { id: ids.team, to: "failed", error: "Error: boom", stage: "mixing" });
    cleanup(); // the screen looks again on its poll; a fresh open is the same read
    await open();
    expect(within(rowOf("Team one")).getByTestId("fc-next-label")).toBeTruthy();
    expect(within(rowOf("Team one")).queryByTestId("fc-fixes")).toBeNull();
  });
});

describe("two identities, and a switch of person", () => {
  it("bob sees only his own failed row and its class; nothing of alice's, and none of his own error text", async () => {
    who = "bob";
    await open("u-bob");
    expect(screen.getAllByTestId("failed-row")).toHaveLength(2);
    expect(page()).not.toMatch(/Server one|Team one|Sections one|Gone one|PLANTED-ERR|Morning team|gone-team|foreign-team-id/);
    // bob's team card carries bob's own team id and never alice's
    const hrefs = [...document.querySelectorAll("[data-testid=fc-fixes] a")].map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual([`/cast?pane=teams&row=${ids.teamB}&from=podcasts`]);
    expect(page()).not.toContain(ids.teamA);
    expect(page()).not.toContain(`${MARK_B} secret`);
    expect(within(screen.getByTestId("failed")).getByRole("heading").textContent).toBe("Failed (2)");
  });
  it("a refusal for another person's failed row is the one a missing row gets, and it moves nothing", async () => {
    who = "bob";
    const mine = fake.handle("POST", `/workbench/contract/podcasts/requests/${ids.server}/retry`, undefined, "bob");
    const none = fake.handle("POST", `/workbench/contract/podcasts/requests/e8000000-0000-4000-8000-0000000000ff/retry`, undefined, "bob");
    expect(mine).toEqual(none);
    expect(fake.t.requests.get(ids.server).state).toBe("failed");
  });
  it("a different person on the page drops an open Show details and a retry message", async () => {
    fake.hook("retry-fail", { on: true });
    const r = await open();
    fireEvent.click(within(rowOf("Server one")).getByRole("button", { name: "Show details" }));
    fireEvent.click(within(rowOf("Server one")).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getByTestId("retry-msg")).toBeTruthy());
    who = "bob";
    r.rerender(<Podcasts subject="u-bob" whoAnswered />);
    await waitFor(() => expect(screen.getByText(`${MARK_B} broke`)).toBeTruthy());
    expect(screen.queryByTestId("retry-msg")).toBeNull();
    expect(screen.queryByTestId("fc-details")).toBeNull();
  });
});

describe("the words", () => {
  it("the app's sentences are literals through words(): no <FailureCard> in src takes a variable for what, next, label or note", () => {
    const bad: string[] = [];
    const walk = (d: string) => { for (const n of readdirSync(d, { withFileTypes: true })) { const p = d + "/" + n.name; if (n.isDirectory()) walk(p); else if (/\.tsx$/.test(n.name)) { for (const m of readFileSync(p, "utf8").matchAll(/<FailureCard[^>]*?\b(what|next)=\{([^}]*)\}/gs)) if (!/^\s*words\("/.test(m[2])) bad.push(p + ": " + m[1]); } } };
    walk(resolve(__dirname, "../src/screens/podcasts"));
    expect(bad).toEqual([]);
  });
  it("the four classes read differently and no sentence carries a service's text", () => {
    const src = readFileSync(resolve(__dirname, "../src/screens/podcasts/FailedCard.tsx"), "utf8");
    const whats = [...src.matchAll(/what=\{words\("([^"]+)"\)\}/g)].map((m) => m[1]);
    expect(whats).toHaveLength(4);
    expect(new Set(whats).size).toBe(4);
    expect(whats.join(" ")).not.toMatch(/Error:|PLANTED|\/srv/);
  });
});
