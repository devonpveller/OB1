// node --test recipes/_shared/compile-notify.test.mjs
// rw-wiki-sweep-guard: what notify answers. true = the row the database answers with carries this text; anything else is not true,
// and the next notice asks the database again, whatever the refusal said.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { notify, forgetNotification, _resetNotifyForTests } from "./compile-notify.mjs";

async function withFetch(replies, fn) {
  const dir = mkdtempSync(join(tmpdir(), "notify-"));
  process.env.WIKI_NOTIFY_FILE = join(dir, "n.jsonl"); process.env.OPEN_BRAIN_URL = "http://door";
  const real = globalThis.fetch; let calls = 0; const origErr = console.error; console.error = () => {};
  globalThis.fetch = async () => { const r = replies[Math.min(calls++, replies.length - 1)]; if (r === "throw") throw new Error("down"); return new Response(r.body ?? "", { status: r.status }); };
  _resetNotifyForTests();
  try { return await fn(() => calls, () => { try { return readFileSync(process.env.WIKI_NOTIFY_FILE, "utf8").trim().split("\n").length; } catch { return 0; } }); } finally { globalThis.fetch = real; console.error = origErr; delete process.env.WIKI_NOTIFY_FILE; rmSync(dir, { recursive: true, force: true }); }
}
const N = (s) => ({ cls: "structural", subject: s, error: "e", outDir: "." });
const ROW = { status: 200, body: '{"subject":"a","error":"e","count":1}' };

test("true: the row shows this text; not true: a refusal, an unreachable door (both go to the ledger file)", async () => {
  await withFetch([ROW], async (calls, ledger) => { assert.equal(await notify(N("a")), true); assert.equal(ledger(), 0); });
  await withFetch([{ status: 500, body: "boom" }], async (calls, ledger) => { assert.equal(await notify(N("a")), false); assert.equal(ledger(), 1); });
  await withFetch(["throw"], async (calls, ledger) => { assert.equal(await notify(N("a")), false); assert.equal(ledger(), 1); });
});

test("N2 a yes without our row is no yes: another text (the first one of that subject), no body, something else", async () => {
  for (const body of ['{"subject":"a","error":"an older text"}', "", "null", "[]", "<html>"]) await withFetch([{ status: 200, body }], async () => assert.equal(await notify(N("a")), false, body));
});

test("N1 no refusal is final: a bare 404, and 'no such function' (the database rebuilds its list of functions), are asked again", async () => {
  for (const body of ["", '{"code":"PGRST202","message":"Could not find the function"}']) await withFetch([{ status: 404, body }, ROW], async (calls) => {
    assert.equal(await notify(N("a")), false);
    forgetNotification({ cls: "structural", subject: "a" });
    assert.equal(await notify(N("a")), true); assert.equal(calls(), 2);
  });
});
