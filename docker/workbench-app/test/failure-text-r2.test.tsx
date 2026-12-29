// rwr-failure-text-r2: a page error never shows a database, table or server message word for word. Only a 400, 404 or 409 body (the registry's own
// refusals) is shown; a 403, any other 4xx, a 5xx and a thrown fetch say a fixed sentence; a 200 that cannot be read says its own.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, renderHook, act, fireEvent } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, clearRequestLog, ApiError } from "../src/lib/api";
import { failureText } from "../src/lib/failure-text";
import { resetState, loadAccountState, getAccountError, setStartScreenSaved } from "../src/lib/state";
import { resetAppearance } from "../src/lib/appearance";
import { useLibrarySearch } from "../src/components/picker";
import { problem } from "../src/screens/documents/docs-data";
import { reviewProblem } from "../src/screens/review/review-data";
import { reasonOf } from "../src/screens/imports/imports-data";
import { why as refsWhy } from "../src/screens/document-editor/refs-data";
import { saveSetting, resetSetting, applyPreset, resetGroup, type Setting } from "../src/screens/settings/settings-data";

const PG = "permission denied for table user_settings";
const HOST = "db-primary.internal:5432";
const RAW = /permission denied|user_settings|db-primary|5432|ECONNREFUSED|SELECT|relation/i;
const row = { key: "library.show_suggestions", tier: "user", version: 0 } as unknown as Setting;
type Mode = { status: number; body: string } | "throw" | "html200";
const answer = (m: Mode) => async (): Promise<Response> => {
  if (m === "throw") throw new TypeError(`fetch failed: ECONNREFUSED ${HOST} ${PG}`);
  if (m === "html200") return new Response("<html>sign in</html>", { status: 200 });
  return new Response(JSON.stringify({ error: m.body }), { status: m.status });
};
const hostile: [string, Mode][] = [
  ["a 403 carrying a table name", { status: 403, body: `${PG} on ${HOST}` }],
  ["a 401", { status: 401, body: `${PG} ${HOST}` }],
  ["a 422", { status: 422, body: `relation "user_settings" ${HOST}` }],
  ["a 500", { status: 500, body: `SELECT * FROM user_settings failed at ${HOST}` }],
  ["a thrown fetch", "throw"],
];

beforeEach(() => { cleanup(); clearRequestLog(); resetState(); resetAppearance(); window.localStorage.clear(); window.sessionStorage.clear(); window.history.pushState({}, "", "/"); });
afterEach(() => setFetcher(async () => new Response("{}", { status: 200 })));

describe("failureText: the allow-list", () => {
  it("a 403 body from the database shows the fixed sentence (red on the base: it was word for word)", () => {
    expect(failureText(new ApiError(403, { error: PG }))).toEqual({ status: 403, message: "you are not allowed to do this" });
  });
  it("400, 404 and 409 bodies the registry owns are shown word for word", () => {
    for (const [s, t] of [[400, "x: must be true or false"], [404, "no such key"], [409, "changed since it was read"]] as const)
      expect(failureText(new ApiError(s, { error: t }))).toEqual({ status: s, message: t });
  });
  it("every other 4xx and every 5xx is a fixed sentence", () => {
    for (const s of [401, 405, 410, 422, 429]) expect(failureText(new ApiError(s, { error: PG })).message).toBe("the server did not accept this");
    for (const s of [500, 502, 503]) expect(failureText(new ApiError(s, { error: PG })).message).toBe("the server could not complete this");
  });
});

describe("the picker's search (components/picker/search.ts)", () => {
  for (const [name, m] of hostile) {
    it(`${name}: the error is a fixed sentence, none of the text`, async () => {
      setFetcher(answer(m));
      const { result } = renderHook(() => useLibrarySearch("vrm", { kind: "library" }, { debounceMs: 0 }));
      await waitFor(() => expect(result.current.error).not.toBeNull());
      expect(result.current.error).toMatch(/^(you are not allowed to do this|the server did not accept this|the server could not complete this|could not reach the server)$/);
      expect(String(result.current.error)).not.toMatch(RAW);
    });
  }
  it("a 200 that is not JSON says the 'could not be read' sentence", async () => {
    setFetcher(answer("html200"));
    const { result } = renderHook(() => useLibrarySearch("vrm", { kind: "library" }, { debounceMs: 0 }));
    await waitFor(() => expect(result.current.error).toBe("the answer could not be read"));
  });
});

describe("the account state error (lib/state.ts)", () => {
  for (const [name, m] of hostile) {
    it(`loadAccountState with ${name}: a fixed sentence`, async () => {
      setFetcher(answer(m));
      await loadAccountState();
      const e = getAccountError();
      expect(e).not.toBeNull();
      expect(e).not.toMatch(RAW);
    });
    it(`a save refused with ${name}: a fixed sentence`, async () => {
      setFetcher(answer(m));
      await act(async () => { await setStartScreenSaved("home" as never); });
      const e = getAccountError();
      expect(e).not.toBeNull();
      expect(e).not.toMatch(RAW);
    });
  }
  it("a 200 that is not JSON on the read says 'could not be read'", async () => {
    setFetcher(answer("html200"));
    await loadAccountState();
    expect(getAccountError()).toBe("the answer could not be read");
  });
  it("the registry's own 409/400 words are kept on a save", async () => {
    setFetcher(answer({ status: 400, body: "ui.start_screen: must be one of the offered screens" }));
    await act(async () => { await setStartScreenSaved("home" as never); });
    expect(getAccountError()).toBe("ui.start_screen: must be one of the offered screens");
  });
});

describe("Settings (DOM text)", () => {
  const open = async (m: Mode) => {
    setFetcher(async (url, init) => {
      const [path] = url.split("?");
      if (path === "/workbench/workspace/whoami") return new Response(JSON.stringify({ subject_sub: "u-a", actor_sub: "u-a", name: "u-a" }), { status: 200 });
      if (path === "/workbench/auth/me") return new Response(JSON.stringify({ mode: "forward-auth", kind: "user", subject_sub: "u-a", name: "u-a" }), { status: 200 });
      if (path.startsWith("/workbench/settings") && (init?.method ?? "GET") === "GET") return answer(m)();
      return new Response("{}", { status: 404 });
    });
    window.history.pushState({}, "", "/settings");
    render(<App />);
    await screen.findByTestId("settings");
  };
  for (const [name, m] of hostile) {
    it(`reading the settings with ${name}: the page shows none of it`, async () => {
      await open(m);
      // the card's "Show details" door is itself an allow-list (components/failure), so the sentence may be left out there; the page still says nothing raw
      await waitFor(() => expect(document.body.textContent).toMatch(/Your settings could not be read/));
      const more = screen.queryByRole("button", { name: "Show details" });
      if (more) fireEvent.click(more);
      expect(document.body.textContent).not.toMatch(RAW);
    });
  }
  it("a 200 that is not JSON is a failed read that says 'could not be read'", async () => {
    await open("html200");
    await waitFor(() => expect(document.body.textContent).toMatch(/Your settings could not be read/));
    expect(document.body.textContent).not.toMatch(/Nothing matches|No settings/i);
  });
  for (const [name, m] of hostile) {
    it(`a Settings write answered by ${name}: the result carries none of it`, async () => {
      setFetcher(answer(m));
      const r = await saveSetting(row, false);
      expect(r.ok).toBe(false);
      expect(JSON.stringify(r)).not.toMatch(RAW);
    });
  }
});

describe("the other sites judged 'same shape' (findings list)", () => {
  it("documents and review show a 400/409 body but not a 403 or a 5xx", () => {
    expect(problem(new ApiError(409, { error: "changed since it was read" }), "fb")).toBe("changed since it was read");
    expect(reviewProblem(new ApiError(400, { error: "bad part" }), "fb")).toBe("bad part");
    for (const s of [401, 403, 422, 500]) {
      expect(problem(new ApiError(s, { error: PG }), "fb")).toBe("fb");
      expect(reviewProblem(new ApiError(s, { error: PG }), "fb")).toBe("fb");
    }
  });
  it("imports reasonOf shows no server body at all: a text it knows is said in the app's own sentence, any other is the fallback", () => { // rw-imports-any-place (acceptance 6)
    for (const s of [400, 409, 413, 415, 422]) expect(reasonOf(new ApiError(s, { error: "own words" }), "fb")).toBe("fb");
    expect(reasonOf(new ApiError(404, { error: "no such job" }), "fb")).toBe("This item is no longer there. Nothing was changed. The list shows what is there now.");
    for (const s of [401, 403, 429, 500]) expect(reasonOf(new ApiError(s, { error: PG }), "fb")).toBe("fb");
  });
});

describe("fix round 1: References-tab why() and a 200 that cannot be read is not a save", () => {
  const T = "permission denied for table document_references";
  it("why(): 400/409 words kept; 401/403/413/422/429/5xx give the fallback", () => {
    expect(refsWhy(new ApiError(409, { error: "already attached" }), "fb")).toBe("already attached");
    expect(refsWhy(new ApiError(422, { error: "the claim states from no source to place a reference on" }), "fb")).toMatch(/states from no source/);
    expect(refsWhy(new ApiError(422, { error: "the quote is not in revision 4 of s-1" }), "fb")).toMatch(/not in revision 4/);
    for (const s of [401, 403, 413, 422, 429, 500]) expect(refsWhy(new ApiError(s, { error: T }), "fb")).toBe("fb");
  });
  it("a settings save, reset, preset and group reset answered by a 200 HTML body fail with 'the answer could not be read'", async () => {
    setFetcher(answer("html200"));
    for (const r of [await saveSetting(row, false), await resetSetting(row), await applyPreset("g", "p"), await resetGroup("g")]) {
      expect(r).toMatchObject({ ok: false, message: "the answer could not be read" });
    }
  });
  it("an account-state save answered by a 200 HTML body is an error, not a save", async () => {
    setFetcher(answer("html200"));
    let ok = true;
    await act(async () => { ok = await setStartScreenSaved("home" as never); });
    expect(ok).toBe(false);
    expect(getAccountError()).toBe("the answer could not be read");
  });
  const ALLOWED = [
    "the claim states from no source to place a reference on",
    "the source has neither text nor title to anchor a quote in",
    "the quote is not in revision 4 of s-1",
    "position 3-9 does not select the quote in revision 2 of s-1",
  ];
  it("every app-written 422 sentence the References tab can reach is shown whole (incl. the empty-quote one)", () => {
    for (const t of ALLOWED) expect(refsWhy(new ApiError(422, { error: t }), "fb")).toBe(t);
  });
  it("a 422 sentence with a prefix or a suffix of database text gives the fallback (pins ^ and $)", () => {
    for (const t of ALLOWED) {
      expect(refsWhy(new ApiError(422, { error: `${t}\npermission denied for table x` }), "fb")).toBe("fb");
      expect(refsWhy(new ApiError(422, { error: `permission denied for table x\n${t}` }), "fb")).toBe("fb");
      expect(refsWhy(new ApiError(422, { error: `${t} OBR01 trigger says no` }), "fb")).toBe("fb");
    }
  });
  it("a 403/409-shaped allowed sentence is not special: only 422 reaches the list, and a 403 with an allowed sentence is the fallback", () => {
    expect(refsWhy(new ApiError(403, { error: ALLOWED[0] }), "fb")).toBe("fb");
  });
});
