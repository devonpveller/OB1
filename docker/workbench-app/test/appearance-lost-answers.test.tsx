// rw-lost-answers-honest: the look (theme, accent, density, text size) and the saved themes after a LOST answer (dropped connection, 502, 503, 504, a 200 that is an
// HTML page, no answer at all). The store reads the account again before it says anything: landed (nothing is said, the choice is stored), not landed (the "Not saved"
// sentence it always had), another browser wrote (the stale sentence) or the read fails too ("may or may not"). The fake is e2e/appearance-fake.mjs, the same one the other
// appearance tests use (a port of the registry's rules).
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { SETTLE_DELAYS, WRITE_LIMIT } from "../src/lib/lost-answer";
import { chooseLook, deleteSavedTheme, getAppearance, resetAppearance, resetToWorkbenchDefault, saveTheme, syncAppearanceSubject, applySavedTheme } from "../src/lib/appearance";
import { createFake, type Fake } from "../e2e/appearance-fake.mjs";

type How = "drop" | "502" | "503" | "504" | "html200" | "hang";
let FAKE: Fake;
let plan: { method: string; key: RegExp; how: How; apply: boolean; readDown?: boolean; other?: [string, unknown] } | null = null;
let readDown = false;
let puts: string[] = [];
let me = "u-alice"; let onRead: (() => void) | null = null; let failOne = false; let failAll = false;
const guard = async () => null;
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });

function connect() {
  setFetcher(async (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const [path] = url.split("?");
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (path === "/workbench/workspace/whoami") return json({ subject_sub: me, actor_sub: me, name: me });
    if (path === "/workbench/auth/me") return json({ mode: "forward-auth", kind: "user", subject_sub: me });
    if (!path.startsWith("/workbench/settings")) return json({}, 404);
    if (method === "GET" && onRead) { const f = onRead; onRead = null; f(); if (failOne) { failOne = false; return json({ error: "bad gateway" }, 502); } }
    if (method === "GET" && failAll) return json({ error: "bad gateway" }, 502);
    if (method === "GET" && readDown) return json({ error: "bad gateway" }, 502);
    if ((method === "PUT" || method === "DELETE")) puts.push(`${method} ${path}`);
    if (plan && plan.method === method && plan.key.test(path)) {
      const p = plan; plan = null;
      if (p.apply) FAKE.handle({ method, url, sub: me, body });
      if (p.other) FAKE.plant("u-alice", p.other[0], p.other[1]);
      if (p.readDown) readDown = true;
      if (p.how === "drop") throw new TypeError("Failed to fetch");
      if (p.how === "html200") return new Response("<html>Sign in</html>", { status: 200, headers: { "content-type": "text/html" } });
      if (p.how === "hang") return new Promise<Response>((_, no) => { init?.signal?.addEventListener("abort", () => no(new DOMException("aborted", "AbortError"))); });
      return json({ error: "gateway" }, Number(p.how));
    }
    const r = FAKE.handle({ method, url, sub: me, body });
    return r ? json(r.body, r.status) : json({}, 404);
  });
}
const loaded = async () => {
  connect();
  syncAppearanceSubject("u-alice");
  for (let i = 0; i < 200 && getAppearance().status !== "ready"; i++) await new Promise((r) => setTimeout(r, 10));
  expect(getAppearance().status).toBe("ready");
};
beforeEach(() => {
  clearRequestLog(); resetState(); resetAppearance();
  FAKE = createFake(); plan = null; readDown = false; puts = []; me = "u-alice"; onRead = null; failOne = false; failAll = false;
  SETTLE_DELAYS.ms = [0, 5, 10]; WRITE_LIMIT.ms = 60;
  window.localStorage.clear(); window.sessionStorage.clear();
});
afterEach(() => { SETTLE_DELAYS.ms = [0, 2500, 6000]; WRITE_LIMIT.ms = 30000; resetAppearance(); });
const HOWS: How[] = ["drop", "502", "503", "504", "html200", "hang"];

describe("a look choice (theme)", () => {
  for (const how of HOWS) {
    it(`${how}, landed: stored, no sentence, one write`, async () => {
      await loaded();
      plan = { method: "PUT", key: /ui\.theme$/, how, apply: true };
      expect(await chooseLook({ theme: "dark" }, guard)).toBe(true);
      expect(getAppearance().error).toBeNull();
      expect(getAppearance().stored.theme).toBe(true);
      expect(FAKE.store.get("u-alice|ui.theme")?.value).toBe("dark");
      expect(puts.filter((p) => /ui\.theme$/.test(p)).length).toBe(1);
    });
  }
  for (const how of ["drop", "502", "html200"] as How[]) {
    it(`${how}, not landed: the Not saved sentence (after a read)`, async () => {
      await loaded();
      plan = { method: "PUT", key: /ui\.theme$/, how, apply: false };
      expect(await chooseLook({ theme: "dark" }, guard)).toBe(false);
      expect(getAppearance().error).toMatch(/^Not saved \(Theme\): (could not reach the server|the server could not complete this|the answer could not be read)\. It applies on this device only until it is saved\.$/);
      expect(FAKE.store.has("u-alice|ui.theme")).toBe(false);
    });
  }
  it("another browser wrote a different theme: the stale sentence, and the page shows the latest", async () => {
    await loaded();
    plan = { method: "PUT", key: /ui\.theme$/, how: "502", apply: false, other: ["ui.theme", "light"] };
    expect(await chooseLook({ theme: "dark" }, guard)).toBe(false);
    expect(getAppearance().error).toBe("Changed on another browser. Showing the latest values.");
    expect(getAppearance().look.theme).toBe("light");
  });
  it("the read fails too: may or may not, and the look stays on this device", async () => {
    await loaded();
    plan = { method: "PUT", key: /ui\.theme$/, how: "502", apply: true, readDown: true };
    expect(await chooseLook({ theme: "dark" }, guard)).toBe(false);
    expect(getAppearance().error).toBe("Theme: The answer did not come back, so this may or may not have been saved. Reload the page to see what is saved.");
    expect(getAppearance().look.theme).toBe("dark");
  });
  it("a real refusal (400) says what it said, with no read", async () => {
    await loaded();
    plan = null;
    FAKE.registry.find((r: any) => r.key === "ui.theme")!.validation = { enum: ["light"] };
    await chooseLook({ theme: "dark" }, guard);
    expect(getAppearance().error).toMatch(/^Not saved \(Theme\): /);
    expect(getAppearance().error).not.toMatch(/may or may not/);
  });
});

describe("saved themes", () => {
  it("save, 502, landed: in the list, no sentence, one write", async () => {
    await loaded();
    plan = { method: "PUT", key: /ui\.saved_themes$/, how: "502", apply: true };
    expect(await saveTheme("Evening", guard)).toEqual({ ok: true });
    expect(getAppearance().saved.map((t) => t.name)).toEqual(["Evening"]);
    expect(getAppearance().error).toBeNull();
    expect(puts.filter((p) => /saved_themes$/.test(p)).length).toBe(1);
  });
  for (const how of HOWS) {
    it(`save, ${how}, landed: ok`, async () => {
      await loaded();
      plan = { method: "PUT", key: /ui\.saved_themes$/, how, apply: true };
      expect((await saveTheme("Evening", guard)).ok).toBe(true);
      expect(getAppearance().error).toBeNull();
    });
  }
  it("save, drop, not landed: Not saved, the list is unchanged", async () => {
    await loaded();
    plan = { method: "PUT", key: /ui\.saved_themes$/, how: "drop", apply: false };
    const r = await saveTheme("Evening", guard);
    expect(r).toEqual({ ok: false, message: "Not saved: could not reach the server" });
    expect(getAppearance().saved).toEqual([]);
  });
  it("save, 502, the read fails too: may or may not", async () => {
    await loaded();
    plan = { method: "PUT", key: /ui\.saved_themes$/, how: "502", apply: true, readDown: true };
    const r = await saveTheme("Evening", guard);
    expect(r).toEqual({ ok: false, message: "The answer did not come back, so this may or may not have been saved. Reload the page to see what is saved." });
  });
  it("delete, 504, landed: gone from the list", async () => {
    await loaded();
    expect((await saveTheme("Evening", guard)).ok).toBe(true);
    plan = { method: "PUT", key: /ui\.saved_themes$/, how: "504", apply: true };
    expect(await deleteSavedTheme("Evening", guard)).toBe(true);
    expect(getAppearance().saved).toEqual([]);
    expect(getAppearance().error).toBeNull();
  });
  it("delete, 504, not landed: still listed, Not saved", async () => {
    await loaded();
    expect((await saveTheme("Evening", guard)).ok).toBe(true);
    plan = { method: "PUT", key: /ui\.saved_themes$/, how: "504", apply: false };
    expect(await deleteSavedTheme("Evening", guard)).toBe(false);
    expect(getAppearance().saved.map((t) => t.name)).toEqual(["Evening"]);
    expect(getAppearance().error).toBe("Not saved: the server could not complete this");
  });
  it("apply a saved theme, drop, landed: the look is stored", async () => {
    await loaded();
    expect((await chooseLook({ accent: "rose" }, guard))).toBe(true);
    expect((await saveTheme("Rosy", guard)).ok).toBe(true);
    await chooseLook({ accent: "teal" }, guard);
    plan = { method: "PUT", key: /ui\.accent$/, how: "drop", apply: true };
    expect(await applySavedTheme("Rosy", guard)).toBe(true);
    expect(FAKE.store.get("u-alice|ui.accent")?.value).toBe("rose");
    expect(getAppearance().error).toBeNull();
  });
});

describe("back to the workbench default", () => {
  it("one key's delete is lost and landed: the reset still succeeds, no sentence", async () => {
    await loaded();
    expect(await chooseLook({ theme: "dark", accent: "rose" }, guard)).toBe(true);
    plan = { method: "DELETE", key: /ui\.accent$/, how: "502", apply: true };
    expect(await resetToWorkbenchDefault(guard)).toBe(true);
    expect(getAppearance().error).toBeNull();
    expect(FAKE.store.has("u-alice|ui.accent")).toBe(false);
    expect(getAppearance().stored.accent).toBe(false);
  });
  it("one key's delete is lost and did not land: Not saved, and the key stays stored", async () => {
    await loaded();
    expect(await chooseLook({ accent: "rose" }, guard)).toBe(true);
    plan = { method: "DELETE", key: /ui\.accent$/, how: "drop", apply: false };
    expect(await resetToWorkbenchDefault(guard)).toBe(false);
    expect(getAppearance().error).toMatch(/^Not saved \(Accent colour\): could not reach the server/);
    expect(getAppearance().stored.accent).toBe(true);
  });
});

describe("the person changes while the read-back of a lost answer is out", () => {
  for (const readOk of [true, false]) {
    it(`saved themes, not landed, read ${readOk ? "answers" : "fails"}: nothing of alice's sentence reaches bob`, async () => {
      await loaded();
      plan = { method: "PUT", key: /ui\.saved_themes$/, how: "502", apply: false };
      onRead = () => { me = "u-bob"; syncAppearanceSubject("u-bob"); };
      failOne = !readOk;
      const r = await saveTheme("Mine", guard);
      expect(r.ok).toBe(false);
      await new Promise((r2) => setTimeout(r2, 50));
      expect(getAppearance().error, "bob's page must carry none of alice's sentence").toBeNull();
    });
    it(`theme, not landed, read ${readOk ? "answers" : "fails"}: nothing of alice's sentence reaches bob`, async () => {
      await loaded();
      plan = { method: "PUT", key: /ui\.theme$/, how: "502", apply: false };
      onRead = () => { me = "u-bob"; syncAppearanceSubject("u-bob"); };
      failOne = !readOk;
      await chooseLook({ theme: "dark" }, guard);
      await new Promise((r2) => setTimeout(r2, 50));
      expect(getAppearance().error, "bob's page must carry none of alice's sentence").toBeNull();
    });
  }
  it("theme: every read fails after the switch: alice's 'may or may not' is not written for bob", async () => {
    await loaded();
    plan = { method: "PUT", key: /ui\.theme$/, how: "502", apply: false };
    onRead = () => { me = "u-bob"; failAll = true; syncAppearanceSubject("u-bob"); };
    await chooseLook({ theme: "dark" }, guard);
    await new Promise((r2) => setTimeout(r2, 120));
    expect(String(getAppearance().error ?? "")).not.toMatch(/answer did not come back|Theme: /);
  });
});

describe("a 408 or 499 is a lost answer: the cause text is the server's trouble", () => {
  for (const code of ["408", "499"]) {
    it(`theme answered ${code}, the read shows the old choice`, async () => {
      await loaded();
      plan = { method: "PUT", key: /ui\.theme$/, how: code as never, apply: false };
      await chooseLook({ theme: "dark" }, guard);
      expect(getAppearance().error).toBe("Not saved (Theme): the server could not complete this. It applies on this device only until it is saved.");
    });
  }
});

describe("a key is named in plain words, never by its stored name", () => {
  const CASES: [string, Record<string, string>, RegExp][] = [
    ["ui.theme", { theme: "dark" }, /ui\.theme$/], ["ui.accent", { accent: "rose" }, /ui\.accent$/], ["ui.density", { density: "compact" }, /ui\.density$/], ["ui.text_size", { textSize: "16" }, /ui\.text_size$/],
  ];
  const NAME: Record<string, string> = { "ui.theme": "Theme", "ui.accent": "Accent colour", "ui.density": "Density", "ui.text_size": "Text size" };
  for (const [key, patch, re] of CASES) {
    it(`${key}: not landed says (${NAME[key]}); unknown says ${NAME[key]}: ...; neither shows the key`, async () => {
      await loaded();
      plan = { method: "PUT", key: re, how: "502", apply: false };
      await chooseLook(patch as never, guard);
      expect(getAppearance().error).toBe(`Not saved (${NAME[key]}): the server could not complete this. It applies on this device only until it is saved.`);
      plan = { method: "PUT", key: re, how: "502", apply: true, readDown: true };
      await chooseLook(patch as never, guard);
      expect(getAppearance().error).toBe(`${NAME[key]}: The answer did not come back, so this may or may not have been saved. Reload the page to see what is saved.`);
      expect(getAppearance().error).not.toMatch(/ui\./);
    });
  }
});
