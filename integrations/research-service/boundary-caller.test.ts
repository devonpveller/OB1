// boundary-caller.test.ts - rw-brainstorm-gap-caller (slot 805): how the derived door treats handback_open's refusal.
//   deno test --allow-read boundary-caller.test.ts      (no database: the refusal itself is proven in the lab database,
//   docker/handback-caller-lab/run-handback-caller-lab.ps1; this proves the door turns it into its one fixed answer)
import { HANDBACK_REFUSED_CODE, handbackRefused, openHandback } from "./boundary.ts";

const eq = (a: unknown, b: unknown, m = "") => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};

Deno.test("only slot 805's fixed SQLSTATE is the caller refusal", () => {
  eq(HANDBACK_REFUSED_CODE, "RW805");
  eq(handbackRefused({ fields: { code: "RW805" } }), true);
  for (const e of [{ fields: { code: "22023" } }, { fields: { code: "rw805" } }, { fields: { code: "RW8050" } }, { fields: {} }, new Error("RW805"), null, undefined, "RW805", {}]) {
    eq(handbackRefused(e), false, JSON.stringify(e));
  }
});

Deno.test("the door catches the refusal BEFORE its generic failure and answers one fixed refusal (no job id, no row detail)", () => {
  const src = Deno.readTextFileSync(new URL("./index.ts", import.meta.url)).replace(/\r\n/g, "\n");
  const at = src.indexOf("if (handbackRefused(e)) {");
  const generic = src.indexOf("the derived door failed (");
  if (at < 0 || generic < 0 || at > generic) throw new Error("the refusal is mapped before the generic failure");
  const block = src.slice(at, src.indexOf("}\n", at));
  if (!block.includes('refused: "unavailable", handback_id: null') || !block.includes("status: 200")) throw new Error("fixed answer");
  if (/job_id|\be\b\.(message|fields)|item\.|deliver/.test(block.replace("handbackRefused(e)", ""))) throw new Error("the answer quotes nothing of the row, the item or the error");
  // the rollback runs first, so the derived job inserted in the same transaction is not left behind
  const catchAt = src.lastIndexOf("} catch (e) {", at);
  if (!src.slice(catchAt, at).includes('queryObject("ROLLBACK")')) throw new Error("rolled back first");
});

Deno.test("openHandback passes the door's deliver (with the stamped caller) untouched to the database function", async () => {
  const calls: unknown[][] = [];
  const c = { queryObject: (_t: string, a: unknown[] = []) => { calls.push(a); return Promise.resolve({ rows: [{ id: "h1" }] }); } };
  // deno-lint-ignore no-explicit-any
  const id = await openHandback(c as any, {
    item: { owner_sub: "sub-x", kind: "brainstorm", id: "t1", revision: 1 } as never, purpose: "brainstorm-gap" as never, jobId: null, state: "queued",
    record: {} as never, verdictId: "v", ownerView: null, deliver: { mm_channel: "C1", mm_root: "T1", caller: "workspace" },
  });
  eq(id, "h1");
  eq(JSON.parse(calls[0][9] as string), { mm_channel: "C1", mm_root: "T1", caller: "workspace" });
});
