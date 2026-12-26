// node --test recipes/_shared/compile-notify.test.mjs
// rw-wiki-sweep-guard: what notify answers. true = the database took it (or the ledger is the designated sink because the contract
// function does not exist); "ledger" = it did not and the file has it. Only the database's own error code ends the asking.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { notify, forgetNotification, _resetNotifyForTests } from "./compile-notify.mjs";

async function withFetch(replies, fn) {
  const dir = mkdtempSync(join(tmpdir(), "notify-"));
  process.env.WIKI_NOTIFY_FILE = join(dir, "n.jsonl"); process.env.OPEN_BRAIN_URL = "http://door";
  const real = globalThis.fetch; let calls = 0; const origErr = console.error; console.error = () => {};
  globalThis.fetch = async () => { const r = replies[Math.min(calls++, replies.length - 1)]; if (r === "throw") throw new Error("down"); return new Response(r.body ?? "", { status: r.status }); };
  _resetNotifyForTests();
  try { return await fn(() => calls); } finally { globalThis.fetch = real; console.error = origErr; delete process.env.WIKI_NOTIFY_FILE; rmSync(dir, { recursive: true, force: true }); }
}
const N = (s) => ({ cls: "structural", subject: s, error: "e", outDir: "." });

test("the database's yes is true; a refusal, a 500 and an unreachable door are \"ledger\"", async () => {
  await withFetch([{ status: 200 }], async () => assert.equal(await notify(N("a")), true));
  await withFetch([{ status: 500, body: "boom" }], async () => assert.equal(await notify(N("a")), "ledger"));
  await withFetch(["throw"], async () => assert.equal(await notify(N("a")), "ledger"));
});

test("a bare 404 (a proxy, a restarting door) is a refusal: the next notice asks the database again", async () => {
  await withFetch([{ status: 404, body: "" }, { status: 200 }], async (calls) => {
    assert.equal(await notify(N("a")), "ledger");
    forgetNotification({ cls: "structural", subject: "a" });
    assert.equal(await notify(N("a")), true); assert.equal(calls(), 2);
  });
});

test("only the database's own 'no such function' ends the asking; then the ledger is the designated sink", async () => {
  await withFetch([{ status: 404, body: '{"code":"PGRST202","message":"Could not find the function"}' }], async (calls) => {
    assert.equal(await notify(N("a")), true);
    assert.equal(await notify(N("b")), true); assert.equal(calls(), 1, "not asked again");
  });
});
