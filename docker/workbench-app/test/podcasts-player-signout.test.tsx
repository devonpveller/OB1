// rwr-pod-player fix round 2: probe adopted from tester attempt 2
// the signed-out person's episode must not keep playing. Harness copied in shape from test/library-strip.test.tsx.
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor, act } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { titles } from "../src/lib/recent";
import { getPlayer, playEpisode, resetPlayerForTests } from "../src/lib/player";
import { createFake, PEOPLE } from "../e2e/docs-fake.mjs";
import { createLibraryFake, SRC, CLAIM_SHARED } from "../e2e/library-fake.mjs";
import { createSavedFake } from "../e2e/saved-fake.mjs";

const docs = createFake();
const lib = createLibraryFake({ docs });
const saved = createSavedFake();
let signedOut = false;
let holdDelete: Promise<void> | null = null;
let deletes = 0;
function wire() {
  setFetcher(async (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const j = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    const p = url.split("?")[0];
    const me = PEOPLE.alice;
    if (method === "DELETE" && p.includes("library.recent")) { deletes++; if (holdDelete) await holdDelete; }
    if (p === "/workbench/workspace/whoami") return signedOut ? j(401, { error: "sign in" }) : j(200, { subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (p === "/workbench/auth/me") return j(200, { mode: "forward-auth", signed_in: !signedOut, kind: signedOut ? "anonymous" : "user", subject_sub: signedOut ? null : me.sub, name: me.name });
    if (p === "/workbench/contract/sessions") return j(200, { sessions: [] });
    if (p === "/workbench/intake/jobs") return j(200, { jobs: [] });
    if (p === "/workbench/contract/cleanup/sources") return j(200, { sources: [], total: 0 });
    if (p === "/workbench/contract/cleanup/reopen-candidates") return j(200, { candidates: [] });
    const r = lib.handle("alice", method, url, body) ?? saved.handle(me, method, url, body) ?? docs.handle("alice", method, url, body);
    if (!r) return j(404, { error: `no fake for ${method} ${url}` });
    return j(r.status, r.body);
  });
}
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe("P8 (S8): sign-out closes the player before the clear-on-sign-out write settles", () => {
  it("the episode stops at once, while the account write is still in flight", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function () { return Promise.resolve(); });
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function () {});
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(function () {});
    cleanup(); resetState(); resetPlayerForTests(); titles.clear(); lib.reset(); docs.reset(); saved.reset(); signedOut = false; deletes = 0;
    lib.plantAccount("alice", "library.recent", [{ kind: "source", id: SRC(1) }, { kind: "claim", id: CLAIM_SHARED }]);
    lib.plantAccount("alice", "library.clear_on_signout", true);
    window.history.pushState({}, "", "/library");
    wire();
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("strip").getAttribute("data-ready")).toBe("true"));
    act(() => playEpisode("e7000000-0000-4000-8000-000000000002", "ALICE-PRIVATE-EPISODE"));
    expect(getPlayer().id).not.toBeNull();
    let open!: () => void;
    holdDelete = new Promise<void>((r) => { open = r; });
    signedOut = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(30500); });
    await waitFor(() => expect(deletes).toBe(1)); // the clear is in flight, held
    const during = { id: getPlayer().id, mp: screen.getByTestId("mini-player-slot").textContent, src: document.querySelector("audio")!.getAttribute("src") };
    console.log("P8 while the clear is held:", JSON.stringify(during));
    expect(during.id).toBeNull();
    expect(during.mp).toBe("");
    expect(during.src).toBeNull();
    await act(async () => { open(); holdDelete = null; await Promise.resolve(); });
  });
});
