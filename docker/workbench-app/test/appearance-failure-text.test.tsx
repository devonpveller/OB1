// rwr-suggest-key fix round 3: Settings > Appearance never shows the server's or the network's own text on a failed save or read
// (lib/appearance.ts message() went through ApiError.message / Error.message). The same rule as every other Settings write
// (lib/failure-text.ts): 4xx keeps the registry's words, 5xx says a fixed sentence, a thrown fetch says "could not reach the server".
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { getAppearance, loadAppearance, saveTheme, resetAppearance, syncAppearanceSubject } from "../src/lib/appearance";
import { createFake, type Fake } from "../e2e/appearance-fake.mjs";

const RAW = /database says|relation|user_settings|ECONNREFUSED|10\.1\.2\.3|5432/i;
const DB_TEXT = "database says: relation user_settings does not exist";
let FAKE: Fake;
type Mode = "none" | "500" | "502" | "throw" | "400";
let writeFail: Mode = "none";
let readFail: Mode = "none";

function connect() {
  setFetcher(async (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const [path] = url.split("?");
    const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
    if (path === "/workbench/workspace/whoami") return json({ subject_sub: "u-alice", actor_sub: "u-alice", name: "u-alice" });
    if (path === "/workbench/auth/me") return json({ mode: "forward-auth", kind: "user", subject_sub: "u-alice", name: "u-alice" });
    if (path.startsWith("/workbench/settings")) {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      const mode = method === "GET" ? readFail : writeFail;
      if (mode === "throw") throw new TypeError("fetch failed: ECONNREFUSED 10.1.2.3:5432 " + DB_TEXT);
      if (mode === "500") return json({ error: DB_TEXT }, 500);
      if (mode === "502") return new Response("<html>bad gateway 10.1.2.3:5432 relation user_settings</html>", { status: 502 });
      if (mode === "400") return json({ error: "ui.theme: must be one of the offered themes" }, 400);
      const r = FAKE.handle({ method, url, sub: "u-alice", body });
      if (r) return json(r.body, r.status);
    }
    return json({}, 404);
  });
}
async function openAppearance() {
  connect();
  window.history.pushState({}, "", "/settings");
  render(<App />);
  await screen.findByTestId("settings");
  await screen.findByTestId("spanel");
  const ap = screen.queryByTestId("appearance");
  if (ap) return ap;
  fireEvent.click(await screen.findByRole("button", { name: "Appearance" }));
  return await screen.findByTestId("appearance");
}
const choose = async (name: string) => { fireEvent.click(screen.getByRole("radio", { name })); await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); };

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); resetAppearance();
  FAKE = createFake(); writeFail = "none"; readFail = "none";
  window.localStorage.clear(); window.sessionStorage.clear(); window.history.pushState({}, "", "/");
});
afterEach(() => { vi.restoreAllMocks(); });

describe("Settings > Appearance: a failed save never prints the server's text", () => {
  for (const mode of ["500", "502", "throw"] as const) {
    it(`choosing a theme while the write answers ${mode}: the page says a fixed sentence and none of the raw text`, async () => {
      const ap = await openAppearance();
      writeFail = mode;
      await choose("Dark");
      await waitFor(() => expect(within(ap).queryByTestId("ap-error")).not.toBeNull());
      const text = within(ap).getByTestId("ap-error").textContent ?? "";
      expect(text).toMatch(mode === "throw" ? /could not reach the server/ : /the server could not complete this/);
      expect(text).toMatch(/It applies on this device only until it is saved/);
      expect(document.body.textContent).not.toMatch(RAW);
    });
  }
  it("a registry refusal (400) keeps its own words", async () => {
    const ap = await openAppearance();
    writeFail = "400";
    await choose("Dark");
    await waitFor(() => expect(within(ap).queryByTestId("ap-error")).not.toBeNull());
    expect(within(ap).getByTestId("ap-error").textContent).toMatch(/must be one of the offered themes/);
  });
  for (const mode of ["500", "throw"] as const) {
    it(`saving a named theme while the write answers ${mode}: the result and the page say a fixed sentence`, async () => {
      await openAppearance();
      writeFail = mode;
      const r = await saveTheme("My look", async () => null);
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.message).toBe(mode === "throw" ? "Not saved: could not reach the server" : "Not saved: the server could not complete this");
        expect(r.message).not.toMatch(RAW);
      }
      expect(getAppearance().error ?? "").not.toMatch(RAW);
    });
  }
});

describe("lib/appearance: a failed read never prints the server's text", () => {
  for (const mode of ["500", "502", "throw"] as const) {
    it(`reading the account while the read answers ${mode}: status failed, a fixed sentence`, async () => {
      connect();
      readFail = mode;
      syncAppearanceSubject("u-alice");
      await loadAppearance();
      const a = getAppearance();
      expect(a.status).toBe("failed");
      expect(a.error).toBe(mode === "throw" ? "could not reach the server" : "the server could not complete this");
      expect(a.error ?? "").not.toMatch(RAW);
    });
  }
});
