// "Find a second source" (rwr-source) opens the Start research dialog prefilled with the source it was opened from:
// /research/start?source=<id>. The address carries the source's id and nothing else; the dialog reads the title itself, only for a
// source in the shared library that is active (a hidden, cut-loose, erased, held or private one gives nothing, and says so), and a
// question the person has already begun is never replaced. Nothing is sent until the person has seen what would leave.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { titles } from "../src/lib/recent";
import { createFake, PEOPLE } from "../e2e/docs-fake.mjs";
import { createLibraryFake, SRC, SRC_HIDDEN, SRC_PRIVATE_A, SRC_HELD_A, PRIVATE_SRC_MARKER } from "../e2e/library-fake.mjs";
import { ROUTES } from "../src/routes";
import { startResearchBuilt } from "../src/lib/features";
import { sourceFromSearch } from "../src/screens/research-start/start-data";

const docs = createFake();
const lib = createLibraryFake({ docs });
let who: "alice" | "bob" = "alice";
let previews: any[] = [];
let slow: Promise<void> | null = null;

function wire() {
  previews = [];
  setFetcher(async (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const j = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    const p = url.split("?")[0];
    const me = PEOPLE[who];
    if (p === "/workbench/workspace/whoami") return j(200, { subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (p === "/workbench/auth/me") return j(200, { mode: "forward-auth", signed_in: true, kind: "user", subject_sub: me.sub, name: me.name });
    if (p === "/workbench/research/preview") {
      previews.push(body);
      return j(200, { ok: true, question: "clean: " + String(body.question).toLowerCase(), topic: "t", links: [], depth: { name: "standard", rounds: 2, max_fetch: 40, wall_ms: 600000 }, refusal: null });
    }
    if (slow && p.includes("/references/")) await slow;
    const r = lib.handle(who, method, url, body) ?? docs.handle(who, method, url, body);
    if (!r) return j(404, { error: "not found" });
    return j(r.status, r.body);
  });
}
async function open(href: string, as: "alice" | "bob" = "alice") {
  cleanup(); clearRequestLog(); resetState(); titles.clear(); lib.reset(); docs.reset(); who = as; slow = null;
  window.history.pushState({}, "", href);
  wire();
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("start-question")).toBeTruthy());
}
afterEach(() => cleanup());
beforeEach(() => { who = "alice"; });

describe("Find a second source", () => {
  it("the button is offered only because the Start research screen is built, and the flag cannot drift from the route table", () => {
    const start = ROUTES.find((r) => r.path === "/research/start");
    expect(!!start?.screen).toBe(startResearchBuilt);
  });
  it("prefills the question from the source's title and says where it came from", async () => {
    await open(`/research/start?source=${SRC(1)}`);
    await waitFor(() => expect((screen.getByTestId("start-question") as HTMLTextAreaElement).value).toBe("A second source for: SRC-SHARED Source 1"));
    await waitFor(() => expect(screen.getByTestId("start-from-source").textContent).toMatch(/source you were reading/i));
    await waitFor(() => expect(previews.length).toBeGreaterThan(0));
    expect(previews[0].attach).toEqual({ kind: "none" });
    await waitFor(() => expect(requestLog().some((r) => r.url.includes("/reader"))).toBe(false)); // the title, not the text
  });
  it("a question the person has begun is never replaced by the late answer", async () => {
    cleanup(); clearRequestLog(); resetState(); titles.clear(); lib.reset(); docs.reset(); who = "alice";
    let release!: () => void;
    slow = new Promise<void>((r) => { release = r; });
    window.history.pushState({}, "", `/research/start?source=${SRC(1)}`);
    wire();
    render(<App />);
    const q = (await screen.findByTestId("start-question")) as HTMLTextAreaElement;
    fireEvent.change(q, { target: { value: "my own question" } });
    release();
    await new Promise((r) => setTimeout(r, 200));
    expect(q.value).toBe("my own question");
  });
  it("a hidden, held, private-of-another or unknown source prefills nothing and says it is not available, with nothing of it on the page", async () => {
    for (const id of [SRC_HIDDEN, SRC_HELD_A, SRC_PRIVATE_A, "b3000000-0000-4000-8000-0000000000ee"]) {
      await open(`/research/start?source=${id}`, "bob");
      await waitFor(() => expect(screen.getByTestId("start-from-source").textContent).toMatch(/not available/i));
      await waitFor(() => expect((screen.getByTestId("start-question") as HTMLTextAreaElement).value).toBe(""));
      expect(document.body.textContent).not.toMatch(/SRC-SHARED Hidden|SRC-HELD|PRIVATE/);
      expect(previews).toHaveLength(0);
    }
  });
  it("the owner's own private source prefills nothing either: nothing of a private source leaves", async () => {
    await open(`/research/start?source=${SRC_PRIVATE_A}`);
    await waitFor(() => expect(screen.getByTestId("start-from-source").textContent).toMatch(/not available/i));
    await waitFor(() => expect((screen.getByTestId("start-question") as HTMLTextAreaElement).value).toBe(""));
    expect(document.body.textContent).not.toContain(PRIVATE_SRC_MARKER);
    await waitFor(() => expect(requestLog().some((r) => r.url.includes(SRC_PRIVATE_A) && !r.url.includes("/references/"))).toBe(false));
  });
  it("only a source id is read from the address", () => {
    expect(sourceFromSearch(`?source=${SRC(1)}`)).toBe(SRC(1));
    for (const s of ["?source=", "?source=abc", "?source=../../x", `?source=${SRC(1)}x`, "?source=%00", "?source=Some%20Title", ""]) expect(sourceFromSearch(s), s).toBeNull();
  });
});
