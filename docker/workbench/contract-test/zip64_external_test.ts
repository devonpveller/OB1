// HOST-ONLY cross-check (rwr-data-export-zip64): NOT in the image build gate (it lives outside src/). The export zip read by programs that
// are not ours: Python zipfile (python3 or python) and unzip, when they exist; a missing one prints "skipped: no <tool>" and that part does not run.
//   deno test --allow-read --allow-write --allow-run --allow-env contract-test/zip64_external_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { zipLayout, type ZipEntry, zipStore } from "../src/data_export/zip.ts";

const enc = new TextEncoder();
const GiB = 1024 ** 3;
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
async function have(cmd: string, args: string[]): Promise<boolean> {
  try { return (await new Deno.Command(cmd, { args, stdout: "null", stderr: "null" }).output()).success; } catch { return false; }
}
const PYTHON = (await have("python3", ["-c", "1"])) ? "python3" : (await have("python", ["-c", "1"])) ? "python" : "";
const UNZIP = await have("unzip", ["-v"]);
if (!PYTHON) console.log("skipped: no python");
if (!UNZIP) console.log("skipped: no unzip");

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
    const r = await new Deno.Command(PYTHON, { args: ["-I", `${d}/r.py`, `${d}/spec.json`], stdout: "piped", stderr: "piped" }).output();
    if (!r.success) throw new Error("python zipfile refused the archive: " + new TextDecoder().decode(r.stderr).split("\n").filter(Boolean).pop());
    return JSON.parse(new TextDecoder().decode(r.stdout));
  } finally { await Deno.remove(d, { recursive: true }); }
}

function many(n: number): ZipEntry[] {
  return Array.from({ length: n }, (_, i) => ({ name: `d/${i}.txt`, data: enc.encode(String(i)) }));
}

for (const n of [65534, 65535, 65536, 70000]) {
  Deno.test({ name: `external: ${n} small entries: python zipfile (crc of every entry) and unzip -t`, ignore: !PYTHON && !UNZIP, fn: async () => {
    const z = zipStore(many(n));
    const d = await Deno.makeTempDir({ prefix: "zip64-" });
    try {
      await Deno.writeFile(`${d}/x.zip`, z);
      if (PYTHON) {
        const py = await python({ path: `${d}/x.zip`, test: true });
        assertEquals(py.entries.length, n);
        assertEquals(py.bad, null);
        assertEquals(py.entries[n - 1][0], `d/${n - 1}.txt`);
      }
      if (UNZIP) {
        const t = await new Deno.Command("unzip", { args: ["-tq", `${d}/x.zip`], stdout: "piped", stderr: "piped" }).output();
        assert(t.success, "unzip -t: " + new TextDecoder().decode(t.stdout) + new TextDecoder().decode(t.stderr));
      }
    } finally { await Deno.remove(d, { recursive: true }); }
  } });
}

Deno.test({ name: "external: offsets past 4 GiB (virtual file of the real header segments): python zipfile opens every local header", ignore: !PYTHON, fn: async () => {
  const items = [{ name: "a.bin", size: 3 * GiB }, { name: "b/c.bin", size: 3 * GiB }, { name: "d.bin", size: 3 * GiB }, { name: "tiny.txt", size: 5 }];
  const lay = zipLayout(items.map((i) => ({ ...i, crc: 0 })));
  const segs: [number, string][] = lay.locals.map((l, i) => [lay.offsets[i], hex(l)]);
  segs.push([lay.cdOffset, hex(lay.central)], [lay.cdOffset + lay.central.length, hex(lay.tail)]);
  assert(lay.offsets[2] > 4 * GiB);
  const py = await python({ total: lay.total, segs });
  assertEquals(py.entries, items.map((i, k) => [i.name, i.size, i.size, lay.offsets[k]]));
} });
