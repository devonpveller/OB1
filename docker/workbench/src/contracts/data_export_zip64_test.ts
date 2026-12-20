// deno test --allow-read --allow-write --allow-run --allow-env src/contracts/data_export_zip64_test.ts
// rwr-data-export-zip64: the export zip is a valid ZIP64 archive past 65,535 entries or 4 GiB, and an archive under both limits is
// the same bytes as before. Two readers that are NOT the writer: a strict reader written here from the spec (tail first, as unzip does)
// and the host's Python zipfile (and unzip for the real files). Archives past 4 GiB are laid out from names, sizes and crcs only
// (zipLayout) and handed to Python as a virtual file: no 4 GiB buffer is ever made and nothing large touches the disk.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { zipLayout, type ZipEntry, zipStore } from "../data_export/zip.ts";
import { runJob } from "../data_export/jobs.ts";
import { getJob, listJobs } from "../data_export/jobs.ts";
import type { Db } from "./db.ts";

const enc = new TextEncoder();
const GiB = 1024 ** 3;

interface Found { name: string; size: number; csize: number; offset: number }
type Read = (at: number, len: number) => Uint8Array;

// The strict reader: end record, ZIP64 locator when a field is saturated, ZIP64 end record, then every central entry and the local
// header it points at. Throws on anything a conforming reader would refuse.
export function readArchive(total: number, read: Read): { entries: Found[]; zip64: boolean } {
  const u = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
  const e = read(total - 22, 22);
  if (u(e).getUint32(0, true) !== 0x06054b50) throw new Error("no end of central directory at the tail");
  let count = u(e).getUint16(10, true), cdSize = u(e).getUint32(12, true), cdOff = u(e).getUint32(16, true);
  let end = total - 22, zip64 = false;
  if (count === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) {
    zip64 = true;
    const loc = u(read(total - 22 - 20, 20));
    if (loc.getUint32(0, true) !== 0x07064b50) throw new Error("saturated end record but no ZIP64 locator");
    const at = Number(loc.getBigUint64(8, true));
    const r = u(read(at, 56));
    if (r.getUint32(0, true) !== 0x06064b50) throw new Error("locator does not point at a ZIP64 end record");
    if (Number(r.getBigUint64(4, true)) !== 44) throw new Error("ZIP64 end record size");
    count = Number(r.getBigUint64(32, true)); cdSize = Number(r.getBigUint64(40, true)); cdOff = Number(r.getBigUint64(48, true));
    if (at !== cdOff + cdSize) throw new Error("ZIP64 end record does not follow the central directory");
    end = at;
  }
  if (cdOff + cdSize !== end) throw new Error("central directory does not end where the end records begin");
  const cd = read(cdOff, cdSize);
  const dv = u(cd);
  const out: Found[] = [];
  let p = 0;
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error(`bad central entry ${n}`);
    let size = dv.getUint32(p + 24, true), csize = dv.getUint32(p + 20, true), off = dv.getUint32(p + 42, true);
    const nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
    const name = new TextDecoder().decode(cd.subarray(p + 46, p + 46 + nl));
    let x = p + 46 + nl; const xe = x + xl;
    while (x < xe) {
      const id = dv.getUint16(x, true), sz = dv.getUint16(x + 2, true);
      if (id === 1) {
        let q = x + 4;
        if (size === 0xffffffff) { size = Number(dv.getBigUint64(q, true)); q += 8; }
        if (csize === 0xffffffff) { csize = Number(dv.getBigUint64(q, true)); q += 8; }
        if (off === 0xffffffff) { off = Number(dv.getBigUint64(q, true)); q += 8; }
        if (q !== x + 4 + sz) throw new Error(`ZIP64 extra of ${name} is not exactly the saturated fields`);
      }
      x += 4 + sz;
    }
    const lh = u(read(off, 30));
    if (lh.getUint32(0, true) !== 0x04034b50) throw new Error(`no local header for ${name} at ${off}`);
    const lname = new TextDecoder().decode(read(off + 30, lh.getUint16(26, true)));
    if (lname !== name) throw new Error(`local header names ${lname}, central names ${name}`);
    // the local header agrees with the central one: a size that needs 64 bits is 0xFFFFFFFF there with the ZIP64 extra, else the same number
    const lsz = lh.getUint32(22, true), lxl = lh.getUint16(28, true);
    if (size >= 0xffffffff ? lsz !== 0xffffffff || lxl !== 20 : lsz !== size || lxl !== 0) throw new Error(`local header of ${name} disagrees on the size`);
    out.push({ name, size, csize, offset: off });
    p += 46 + nl + xl + cl;
  }
  if (p !== cdSize) throw new Error("central directory has trailing bytes");
  return { entries: out, zip64 };
}

const PY = `
import sys, json, zipfile, io
class V(io.RawIOBase):
    def __init__(s, spec):
        s.t = spec["total"]; s.p = 0; s.segs = [(a, bytes.fromhex(h)) for a, h in spec["segs"]]
    def seekable(s): return True
    def readable(s): return True
    def tell(s): return s.p
    def seek(s, o, w=0):
        s.p = o if w == 0 else (s.p + o if w == 1 else s.t + o); return s.p
    def read(s, n=-1):
        if n < 0 or s.p + n > s.t: n = s.t - s.p
        b = bytearray(n)
        for a, d in s.segs:
            lo, hi = max(a, s.p), min(a + len(d), s.p + n)
            if lo < hi: b[lo - s.p:hi - s.p] = d[lo - a:hi - a]
        s.p += n; return bytes(b)
    def readinto(s, b):
        d = s.read(len(b)); b[:len(d)] = d; return len(d)
spec = json.load(open(sys.argv[1]))
zf = zipfile.ZipFile(V(spec) if spec.get("segs") else spec["path"])
res = []
for i in zf.infolist():
    if spec.get("segs"): zf.open(i).close()  # reads and checks the local header
    res.append([i.filename, i.file_size, i.compress_size, i.header_offset])
bad = zf.testzip() if spec.get("test") else None
print(json.dumps({"entries": res, "bad": bad}))
`;
async function python(spec: unknown): Promise<{ entries: [string, number, number, number][]; bad: string | null }> {
  const d = await Deno.makeTempDir({ prefix: "zip64-" });
  try {
    await Deno.writeTextFile(`${d}/spec.json`, JSON.stringify(spec));
    await Deno.writeTextFile(`${d}/r.py`, PY);
    const r = await new Deno.Command("python", { args: ["-I", `${d}/r.py`, `${d}/spec.json`], stdout: "piped", stderr: "piped" }).output();
    if (!r.success) throw new Error("python zipfile refused the archive: " + new TextDecoder().decode(r.stderr).split("\n").filter(Boolean).pop());
    return JSON.parse(new TextDecoder().decode(r.stdout));
  } finally { await Deno.remove(d, { recursive: true }); }
}
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha = async (b: Uint8Array<ArrayBuffer>) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", b)));

function many(n: number): ZipEntry[] {
  return Array.from({ length: n }, (_, i) => ({ name: `d/${i}.txt`, data: enc.encode(String(i)) }));
}
const readBuf = (z: Uint8Array): Read => (at, len) => z.subarray(at, at + len);

for (const n of [65534, 65535, 65536, 70000]) {
  Deno.test(`zip64: ${n} small entries read back whole with an independent reader (strict reader, python zipfile, unzip)`, async () => {
    const z = zipStore(many(n));
    const a = readArchive(z.length, readBuf(z));
    assertEquals(a.entries.length, n);
    assertEquals(a.zip64, n >= 65535);
    assertEquals(a.entries[n - 1].name, `d/${n - 1}.txt`);
    const d = await Deno.makeTempDir({ prefix: "zip64-" });
    try {
      await Deno.writeFile(`${d}/x.zip`, z);
      const py = await python({ path: `${d}/x.zip`, test: true });
      assertEquals(py.entries.length, n);
      assertEquals(py.bad, null, "python's crc check of every entry");
      assertEquals(py.entries[n - 1][0], `d/${n - 1}.txt`);
      const t = await new Deno.Command("unzip", { args: ["-tq", `${d}/x.zip`], stdout: "piped", stderr: "piped" }).output();
      assert(t.success, "unzip -t: " + new TextDecoder().decode(t.stdout) + new TextDecoder().decode(t.stderr));
    } finally { await Deno.remove(d, { recursive: true }); }
  });
}

// three entries of 3 GiB: the third starts past 6 GiB, the central directory past 9 GiB. Only headers are real.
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

Deno.test("zip64: entries whose offsets pass 4 GiB get ZIP64 end records that both independent readers accept (no real buffer)", async () => {
  const items = [{ name: "a.bin", size: 3 * GiB }, { name: "b/c.bin", size: 3 * GiB }, { name: "d.bin", size: 3 * GiB }, { name: "tiny.txt", size: 5 }];
  const v = virtual(items);
  assert(v.lay.zip64 && v.lay.total > 9 * GiB);
  assert(v.lay.offsets[2] > 4 * GiB, "the plant is real: an offset past 4 GiB");
  const a = readArchive(v.lay.total, v.read);
  assert(a.zip64);
  assertEquals(a.entries.map((e) => [e.name, e.size, e.csize, e.offset]), items.map((i, k) => [i.name, i.size, i.size, v.lay.offsets[k]]));
  const py = await python({ total: v.lay.total, segs: v.segs.map(([at, d]) => [at, hex(d)]) });
  assertEquals(py.entries, items.map((i, k) => [i.name, i.size, i.size, v.lay.offsets[k]]));
});

Deno.test("zip64: an offset past 4 GiB with SMALL entries needs only the offset in the central extra (the local header stays 32-bit)", async () => {
  const items = [{ name: "big.bin", size: 4 * GiB + 10 }, { name: "after.txt", size: 7 }];
  const v = virtual(items);
  const a = readArchive(v.lay.total, v.read);
  assertEquals(a.entries[1].offset, v.lay.offsets[1]);
  assert(a.entries[1].offset > 0xffffffff);
  assertEquals(v.lay.locals[1].length, 30 + "after.txt".length, "no ZIP64 extra in the small entry's local header");
  const py = await python({ total: v.lay.total, segs: v.segs.map(([at, d]) => [at, hex(d)]) });
  assertEquals(py.entries[1], ["after.txt", 7, 7, v.lay.offsets[1]]);
});

Deno.test("zip64: the limit is exact - 4 GiB - 2 bytes stays plain, 4 GiB - 1 and 65,535 entries turn ZIP64 on", () => {
  assertEquals(zipLayout([{ name: "a", size: 0xfffffffe - 100, crc: 0 }]).zip64, false);
  assertEquals(zipLayout([{ name: "a", size: 0xffffffff, crc: 0 }]).zip64, true);
  assertEquals(zipLayout(many(65534).map((e) => ({ name: e.name, size: 1, crc: 0 }))).zip64, false);
  assertEquals(zipLayout(many(65535).map((e) => ({ name: e.name, size: 1, crc: 0 }))).zip64, true);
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
