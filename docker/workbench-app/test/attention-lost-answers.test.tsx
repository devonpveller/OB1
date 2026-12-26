// rw-lost-answers-honest: Settings > Attention after a LOST answer (dropped connection, 502, 503, 504, a 200 that is a page of HTML, no answer at all). The panel's
// writes (switch on / pause / off, do not track, track again, clear history) used to say "That did not work. Nothing was changed." for all of them. Now the panel is read
// again and says what is true in every state: "The answer did not come back. The panel now shows what is saved." (it shows the stored state, whether the write landed or
// not), or "may or may not" when that read fails too. A real refusal (400) says what it said before.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { Settings } from "../src/screens/settings/Settings";
import { ATTENTION_LOST } from "../src/screens/settings/Attention";
import { clearRequestLog, setFetcher } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { WRITE_LIMIT } from "../src/lib/lost-answer";
import { bindSubject, readAttention } from "../src/lib/attention";

type How = "drop" | "502" | "503" | "504" | "html200" | "hang";
const NOTICE = { counted: "Counted.", never_kept: "Never kept.", used_for: "Used.", private: "Private.", retention: "12 weeks.", untracked: "" };
let state: string | null; // null = never asked
let untracked: Set<string>;
let rows: number;
let plan: { path: RegExp; method: string; how: How; apply: boolean; readDown?: boolean } | null = null;
let readDown = false;
let readStatus = 502; let downAfterWrite: number | null = null; // the write answers, then the re-read of the panel fails (0 = a dropped connection)
const WHO = "u-alice";
const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
const view = () => ({ state: state ?? "off", asked: state !== null, rows, untracked: [...untracked].sort(), notice: NOTICE });

function connect() {
  setFetcher(async (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const [path] = url.split("?");
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (path === "/workbench/workspace/whoami") return j({ subject_sub: WHO, actor_sub: WHO, name: WHO });
    if (path === "/workbench/settings" && method === "GET") return j({ admin: false, settings: [] });
    if (path === "/workbench/contract/attention" && method === "GET") { if (readDown && readStatus === 0) throw new TypeError("Failed to fetch"); return readDown ? j({ error: "bad gateway" }, readStatus) : j(view()); }
    const apply = () => {
      if (path.endsWith("/state")) state = body.state;
      else if (path.endsWith("/untracked")) { if (method === "PUT") untracked.add(body.topic); else untracked.delete(body.topic); }
      else if (path.endsWith("/history/clear")) rows = 0;
    };
    if (path.startsWith("/workbench/contract/attention/") && method !== "GET") {
      if (plan && plan.method === method && plan.path.test(path)) {
        const p = plan; plan = null;
        if (p.apply) apply();
        if (p.readDown) readDown = true;
        if (p.how === "drop") throw new TypeError("Failed to fetch");
        if (p.how === "html200") return new Response("<html>Sign in</html>", { status: 200, headers: { "content-type": "text/html" } });
        if (p.how === "hang") return new Promise<Response>((_, no) => { init?.signal?.addEventListener("abort", () => no(new DOMException("aborted", "AbortError"))); });
        return j({ error: "gateway" }, Number(p.how));
      }
      apply();
      if (downAfterWrite !== null) { readDown = true; readStatus = downAfterWrite; }
      return path.endsWith("/state") ? j(view()) : path.endsWith("/history/clear") ? j({ deleted: 3 }) : j({ topic: body?.topic });
    }
    return j({}, 404);
  });
}
const open = async () => {
  connect(); bindSubject(WHO); await readAttention();
  render(<Settings subject={WHO} whoAnswered />);
  fireEvent.click(await screen.findByTestId("sec-attention"));
  await screen.findByTestId("attention");
};
const msg = () => screen.getByTestId("attention-msg").textContent ?? "";
beforeEach(() => {
  cleanup(); clearRequestLog(); resetState();
  state = "on"; untracked = new Set(["old-topic"]); rows = 3; plan = null; readDown = false; readStatus = 502; downAfterWrite = null; WRITE_LIMIT.ms = 60;
  window.localStorage.clear(); window.sessionStorage.clear(); window.history.pushState({}, "", "/");
});
afterEach(() => { cleanup(); WRITE_LIMIT.ms = 30000; });

const ACTIONS: { name: string; path: RegExp; method: string; go: () => void; holds: () => boolean; shows: RegExp }[] = [
  { name: "Pause", path: /\/state$/, method: "PUT", go: () => fireEvent.click(screen.getByTestId("attention-pause")), holds: () => state === "paused", shows: /paused/ },
  { name: "Switch off", path: /\/state$/, method: "PUT", go: () => fireEvent.click(screen.getByTestId("attention-off")), holds: () => state === "off", shows: /off/ },
  { name: "Do not track", path: /\/untracked$/, method: "PUT", go: () => { fireEvent.change(screen.getByTestId("attention-topic"), { target: { value: "new-topic" } }); fireEvent.click(screen.getByTestId("attention-untrack")); }, holds: () => untracked.has("new-topic"), shows: /new-topic/ },
  { name: "Track again", path: /\/untracked$/, method: "DELETE", go: () => fireEvent.click(screen.getByRole("button", { name: "Track again" })), holds: () => !untracked.has("old-topic"), shows: /^(?!.*old-topic)/s },
  { name: "Clear history", path: /history\/clear$/, method: "POST", go: () => { fireEvent.change(screen.getByTestId("attention-clear-typed"), { target: { value: "clear history" } }); fireEvent.click(screen.getByTestId("attention-clear")); }, holds: () => rows === 0, shows: /No events are held for you/ },
];
const SAID = "The answer did not come back. The panel now shows what is saved."; // the words themselves, not the exported constant
it("the exported constant is these words", () => { expect(ATTENTION_LOST).toBe(SAID); });

for (const a of ACTIONS) {
  describe(a.name, () => {
    for (const how of ["drop", "502", "503", "504", "html200", "hang"] as How[]) {
      for (const apply of [true, false]) {
        it(`${how}, ${apply ? "landed" : "not landed"}: the panel is read again and says so; never "Nothing was changed"`, async () => {
          await open();
          plan = { path: a.path, method: a.method, how, apply };
          a.go();
          await waitFor(() => expect(msg()).toBe(SAID), { timeout: 4000 });
          expect(a.holds()).toBe(apply);
          expect(document.body.textContent).not.toMatch(/Nothing was changed/);
          if (apply) await waitFor(() => expect(screen.getByTestId("attention").textContent).toMatch(a.shows)); // what the panel shows is what is stored
        });
      }
    }
    it("the read fails too: may or may not", async () => {
      await open();
      plan = { path: a.path, method: a.method, how: "502", apply: true, readDown: true };
      a.go();
      await waitFor(() => expect(msg()).toBe("The answer did not come back, so this may or may not have been saved. Reload the page to see what is saved."), { timeout: 4000 });
    });
  });
}
describe("the write answered and only the re-read of the panel failed", () => {
  for (const st of [502, 503, 403, 404, 0]) {
    for (const a of ACTIONS) {
      it(`${a.name}, the re-read answers ${st || "a dropped connection"}: it was saved, the panel could not be read again; never "lost" and never "Nothing was changed"`, async () => {
        await open();
        downAfterWrite = st;
        a.go();
        await waitFor(() => expect(msg()).toBe("That was saved, but the panel could not be read again. Reload the page to see it."), { timeout: 4000 });
        expect(a.holds()).toBe(true);
        expect(document.body.textContent).not.toMatch(/Nothing was changed|did not come back|may or may not/);
      });
    }
  }
});

describe("a real refusal", () => {
  it("a 400 says what it said before", async () => {
    await open();
    plan = { path: /\/untracked$/, method: "PUT", how: "503", apply: false };
    // a 400 is the server's own refusal: it is not read again
    setFetcher(async (url, init) => {
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/workbench/contract/attention/untracked") && method === "PUT") return j({ error: "bad topic" }, 400);
      if (url.startsWith("/workbench/contract/attention") && method === "GET") return j(view());
      if (url === "/workbench/workspace/whoami") return j({ subject_sub: WHO });
      return j({}, 404);
    });
    fireEvent.change(screen.getByTestId("attention-topic"), { target: { value: "new-topic" } });
    fireEvent.click(screen.getByTestId("attention-untrack"));
    await waitFor(() => expect(msg()).toBe("That was not accepted. Nothing was changed."));
  });
});
