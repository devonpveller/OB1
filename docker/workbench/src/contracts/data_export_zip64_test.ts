// deno test --allow-env src/contracts/data_export_zip64_test.ts (pure TypeScript: it runs in the image build gate; the host-only python/unzip
// cross-check is contract-test/zip64_external_test.ts)
// rwr-data-export-zip64: the export zip is a valid ZIP64 archive past 65,535 entries or 4 GiB, and an archive under both limits is
// the same bytes as before. A strict reader written from the spec (src/export/zip_strict_read.ts) that is NOT the writer. Archives past 4 GiB are laid out
// from names, sizes and crcs only (zipLayout): no 4 GiB buffer is ever made.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { zipLayout, type ZipEntry, zipStore } from "../data_export/zip.ts";
import { readArchive, type Read } from "../export/zip_strict_read.ts";
import { runJob } from "../data_export/jobs.ts";
import { getJob, listJobs } from "../data_export/jobs.ts";
import type { Db } from "./db.ts";

const enc = new TextEncoder();
const GiB = 1024 ** 3;

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha = async (b: Uint8Array<ArrayBuffer>) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", b)));

function many(n: number): ZipEntry[] {
  return Array.from({ length: n }, (_, i) => ({ name: `d/${i}.txt`, data: enc.encode(String(i)) }));
}
const readBuf = (z: Uint8Array): Read => (at, len) => z.subarray(at, at + len);

for (const n of [65534, 65535, 65536, 70000]) {
  Deno.test(`zip64: ${n} small entries read back whole with an independent reader (strict reader)`, async () => {
    const z = zipStore(many(n));
    const a = readArchive(z.length, readBuf(z));
    assertEquals(a.entries.length, n);
    assertEquals(a.zip64, n >= 65535);
    assertEquals(a.entries[n - 1].name, `d/${n - 1}.txt`);
  });
}

// three entries of 3 GiB: the third starts past 6 GiB, the central directory past 9 GiB. Only headers are real.
function virtualRead(lay: ReturnType<typeof zipLayout>, at: number, len: number): Uint8Array {
  const segs: [number, Uint8Array][] = lay.locals.map((l: Uint8Array, i: number) => [lay.offsets[i], l]);
  segs.push([lay.cdOffset, lay.central], [lay.cdOffset + lay.central.length, lay.tail]);
  const b = new Uint8Array(len);
  for (const [a, d] of segs) {
    const lo = Math.max(a, at), hi = Math.min(a + d.length, at + len);
    if (lo < hi) b.set(d.subarray(lo - a, hi - a), lo - at);
  }
  return b;
}
function virtual(items: { name: string; size: number }[]) {
  const lay = zipLayout(items.map((i) => ({ ...i, crc: 0 })));
  const segs: [number, Uint8Array][] = lay.locals.map((l, i) => [lay.offsets[i], l]);
  segs.push([lay.cdOffset, lay.central], [lay.cdOffset + lay.central.length, lay.tail]);
  const read: Read = (at, len) => {
    const b = new Uint8Array(len);
    for (const [a, d] of segs) {
      const lo = Math.max(a, at), hi = Math.min(a + d.length, at + len);
      if (lo < hi) b.set(d.subarray(lo - a, hi - a), lo - at);
    }
    return b;
  };
  return { lay, segs, read };
}

Deno.test("zip64: entries whose offsets pass 4 GiB get ZIP64 end records that the strict reader accepts (no real buffer)", () => {
  const items = [{ name: "a.bin", size: 3 * GiB }, { name: "b/c.bin", size: 3 * GiB }, { name: "d.bin", size: 3 * GiB }, { name: "tiny.txt", size: 5 }];
  const v = virtual(items);
  assert(v.lay.zip64 && v.lay.total > 9 * GiB);
  assert(v.lay.offsets[2] > 4 * GiB, "the plant is real: an offset past 4 GiB");
  const a = readArchive(v.lay.total, v.read);
  assert(a.zip64);
  assertEquals(a.entries.map((e) => [e.name, e.size, e.csize, e.offset]), items.map((i, k) => [i.name, i.size, i.size, v.lay.offsets[k]]));
});

Deno.test("zip64: an offset past 4 GiB with SMALL entries needs only the offset in the central extra (the local header stays 32-bit)", () => {
  const items = [{ name: "big.bin", size: 4 * GiB + 10 }, { name: "after.txt", size: 7 }];
  const v = virtual(items);
  const a = readArchive(v.lay.total, v.read);
  assertEquals(a.entries[1].offset, v.lay.offsets[1]);
  assert(a.entries[1].offset > 0xffffffff);
  assertEquals(v.lay.locals[1].length, 30 + "after.txt".length, "no ZIP64 extra in the small entry's local header");
});

Deno.test("zip64: the limit is exact - 4 GiB - 2 bytes stays plain, 4 GiB - 1 and 65,535 entries turn ZIP64 on", () => {
  assertEquals(zipLayout([{ name: "a", size: 0xfffffffe - 100, crc: 0 }]).zip64, false);
  assertEquals(zipLayout([{ name: "a", size: 0xffffffff, crc: 0 }]).zip64, true);
  assertEquals(zipLayout(many(65534).map((e) => ({ name: e.name, size: 1, crc: 0 }))).zip64, false);
  assertEquals(zipLayout(many(65535).map((e) => ({ name: e.name, size: 1, crc: 0 }))).zip64, true);
});

Deno.test("zip64: exact boundaries - an entry of exactly 0xFFFFFFFF bytes, and an entry at offset exactly 0xFFFFFFFF, carry ZIP64 fields", () => {
  // M6 (size > U32): the entry's own size is saturated, so the extra is mandatory
  const s = zipLayout([{ name: "a", size: 0xffffffff, crc: 0 }]);
  assertEquals(s.locals[0].length, 30 + 1 + 20);
  assertEquals(new DataView(s.locals[0].buffer).getUint32(18, true), 0xffffffff);
  assertEquals(readArchive(s.total, (at, len) => virtualRead(s, at, len)).entries[0].size, 0xffffffff);
  // M10 (the end-record test `offset > U32`): the central directory itself starts at exactly 0xFFFFFFFF, so the end record is saturated
  const e = zipLayout([{ name: "a", size: 0xffffffff - 31, crc: 0 }]);
  assertEquals(e.cdOffset, 0xffffffff);
  assertEquals(e.zip64, true);
  assertEquals(e.tail.length, 98);
  assertEquals(readArchive(e.total, (at, len) => virtualRead(e, at, len)).zip64, true);
  // M9 (offset > U32): the second entry starts at exactly 0xFFFFFFFF
  const first = 0xffffffff - (30 + 1);
  const o = zipLayout([{ name: "a", size: first, crc: 0 }, { name: "b", size: 3, crc: 0 }]);
  assertEquals(o.offsets[1], 0xffffffff);
  const a = readArchive(o.total, (at, len) => virtualRead(o, at, len));
  assertEquals(a.entries[1].offset, 0xffffffff);
  // the central entry of b holds a ZIP64 extra (id 1, 8 bytes: just the offset)
  const bAt = 46 + 1;
  const bv = new DataView(o.central.buffer, bAt);
  assertEquals(bv.getUint32(42, true), 0xffffffff);
  assertEquals(bv.getUint16(30, true), 12);
  assertEquals(bv.getUint16(46 + 1, true), 1);
});

Deno.test("zip64: an archive under both limits is byte-identical to the old writer's output (no ZIP64 record anywhere)", async () => {
  const z = zipStore([{ name: "a.txt", data: enc.encode("hello") }, { name: "d/b.json", data: enc.encode("{}\n") }, { name: "empty", data: new Uint8Array() }]);
  assertEquals(z.length, 294);
  // sha256 of the output of the pre-zip64 zipStore (data_export/zip.ts at OB1 6822aa4f) for these entries
  assertEquals(await sha(z), "c19f8437e6316f57722fc65f5be1bd763f2d38de693abb883a6a1040bc07af16");
  const dv = new DataView(z.buffer);
  for (let i = 0; i + 4 <= z.length; i++) assert(dv.getUint32(i, true) !== 0x06064b50 && dv.getUint32(i, true) !== 0x07064b50, "no ZIP64 end record or locator");
});

// ---- the cap and the two people --------------------------------------------------------------------------------------------------
function jobsDb() {
  const jobs = new Map<string, { owner: string; state: string; problem: string | null; size: number | null; entries: number | null }>();
  const files: string[] = [];
  const db: Db = {
    query: <T>(sql: string, args: unknown[] = []) => {
      const q = sql.replace(/\s+/g, " ").trim();
      if (/^UPDATE public\.data_export_jobs SET state = 'running'/.test(q)) {
        const j = jobs.get(args[0] as string);
        if (j && j.owner === args[1] && j.state === "queued") { j.state = "running"; return Promise.resolve([{ id: args[0] }] as T[]); }
        return Promise.resolve([] as T[]);
      }
      if (/^SELECT scope, format FROM public\.data_export_jobs/.test(q)) return Promise.resolve([{ scope: "all", format: "markdown_json" }] as T[]);
      if (/SET state = 'failed', problem = \$3 WHERE id = \$1 AND owner_sub = \$2/.test(q)) {
        const j = jobs.get(args[0] as string)!; j.state = "failed"; j.problem = args[2] as string; return Promise.resolve([] as T[]);
      }
      if (/^INSERT INTO public\.data_export_files/.test(q)) { files.push(args[0] as string); return Promise.resolve([] as T[]); }
      if (/^SELECT .* FROM public\.data_export_jobs WHERE id = \$1 AND owner_sub = \$2/.test(q)) {
        const j = jobs.get(args[0] as string);
        return Promise.resolve((j && j.owner === args[1] ? [{ id: args[0], state: j.state, problem: j.problem, size_bytes: j.size, entries: j.entries }] : []) as T[]);
      }
      if (/count\(\*\)/.test(q)) return Promise.resolve([{ n: [...jobs.values()].filter((j) => j.owner === args[0]).length }] as T[]);
      if (/^SELECT .* FROM public\.data_export_jobs WHERE owner_sub = \$1/.test(q)) {
        return Promise.resolve([...jobs].filter(([, j]) => j.owner === args[0]).map(([id, j]) => ({ id, state: j.state, problem: j.problem })) as T[]);
      }
      return Promise.resolve([] as T[]);
    },
    tx: (fn) => fn(db),
  };
  return { db, jobs, files };
}

Deno.test("cap: an over-cap export is refused with the same sentence, stores no file, and person B sees nothing of A's failed export", async () => {
  const { db, jobs, files } = jobsDb();
  jobs.set("job-a", { owner: "user-a", state: "queued", problem: null, size: null, entries: null });
  const kind = { kind: "documents", label: "Documents", scope: "private", collect: () => Promise.resolve({ rows: [{ big: "x".repeat(4000) }] }) };
  const prev = Deno.env.get("DATA_EXPORT_MAX_BYTES");
  Deno.env.set("DATA_EXPORT_MAX_BYTES", "2048");
  try {
    // deno-lint-ignore no-explicit-any
    await runJob({ db, log: () => {}, kinds: [kind as any] } as any, "user-a", "job-a");
  } finally { if (prev === undefined) Deno.env.delete("DATA_EXPORT_MAX_BYTES"); else Deno.env.set("DATA_EXPORT_MAX_BYTES", prev); }
  assertEquals(jobs.get("job-a")!.state, "failed");
  assertEquals(jobs.get("job-a")!.problem, "the export is too large; ask for a smaller scope");
  assertEquals(files, []);
  assertEquals((await getJob(db, { sub: "user-a" }, "job-a"))?.problem, "the export is too large; ask for a smaller scope");
  assertEquals(await getJob(db, { sub: "user-b" }, "job-a"), null);
  assertEquals(await listJobs(db, { sub: "user-b" }, 50), { exports: [], total: 0 });
});
