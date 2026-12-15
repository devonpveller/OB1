// rwr-suggest-key fix round 2: a failed Settings write never carries the server's body when the server (5xx) or the network (0) failed; the
// registry's own 4xx wording is kept. One function (failure) serves every write path: a key (PUT, DELETE) and the admin limits (preset, reset).
import { describe, it, expect, afterEach } from "vitest";
import { setFetcher } from "../src/lib/api";
import { saveSetting, resetSetting, applyPreset, resetGroup, type Setting } from "../src/screens/settings/settings-data";

const RAW = "database says: relation user_settings does not exist";
const row = { key: "library.show_suggestions", tier: "user", version: 0 } as unknown as Setting;
const admin = { key: "research.x", tier: "admin", version: 0 } as unknown as Setting;
const answer = (status: number, text = RAW) => setFetcher(async () => new Response(JSON.stringify({ error: text }), { status, headers: { "content-type": "application/json" } }));
afterEach(() => setFetcher(async () => new Response("{}", { status: 200 })));

const paths: [string, () => Promise<any>][] = [
  ["PUT a user key", () => saveSetting(row, false)],
  ["PUT an admin key", () => saveSetting(admin, false)],
  ["DELETE a user key", () => resetSetting(row)],
  ["DELETE an admin key", () => resetSetting(admin)],
  ["PUT a limits preset", () => applyPreset("g", "p")],
  ["DELETE a limits group", () => resetGroup("g")],
];

describe("a server error never reaches the person as the server's text", () => {
  for (const [name, call] of paths) {
    for (const status of [500, 502, 503]) {
      it(`${name} answering ${status}: a fixed sentence, status kept, nothing of the body`, async () => {
        answer(status);
        const r = await call();
        expect(r.ok).toBe(false);
        expect(r.status).toBe(status);
        expect(r.message).toBe("the server could not complete this");
        expect(JSON.stringify(r)).not.toMatch(/database says|relation|user_settings/i);
      });
    }
    it(`${name} that never answers (a thrown fetch): "could not reach the server", nothing of the error`, async () => {
      setFetcher(async () => { throw new TypeError("ECONNREFUSED 10.1.2.3:5432 database says no"); });
      const r = await call();
      expect(r).toMatchObject({ ok: false, status: 0, message: "could not reach the server" });
    });
    it(`${name} refused by the registry (400, 409): the server's own words are kept`, async () => {
      answer(400, "library.show_suggestions: must be true or false");
      expect((await call()).message).toBe("library.show_suggestions: must be true or false");
      answer(409, "changed since it was read");
      expect(await call()).toMatchObject({ status: 409, message: "changed since it was read" });
    });
  }
});
