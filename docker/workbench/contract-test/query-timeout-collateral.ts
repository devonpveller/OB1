// rw-db-query-timeout, case 14(b) (test 2, S2): another person's reads and writes while ONE export of <MIB> MiB is inserted through the real pool, as the role the workbench uses.
//   docker run ... -e DB_USER=ob_workbench ... deno run --config /app/deno.json --allow-all /ct/query-timeout-collateral.ts <MIB>
// Prints one line per statement (OK or the error and its time), the stall of the event loop while the export was inserted, and checks that the bytes arrived intact (length and
// SHA-256 computed by the database against the one computed here). Red = a bystander statement is cut (DbTimeoutError, or the SERVER's 57014 because our thread did not read).
// Also measures the other synchronous work of an export at this size: the zip's crc32 and the zip itself (data_export/zip.ts), each as the longest event-loop stall.
import { pool, query } from "/app/src/db/pool.ts";
import { crc32, zipStore } from "/app/src/data_export/zip.ts";

const mib = Number(Deno.args[0] ?? "32");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let worst = 0, last = performance.now(), ticking = true;
const tick = (async () => { while (ticking) { await sleep(5); const n = performance.now(); worst = Math.max(worst, n - last - 5); last = n; } })();
const stall = async (label: string, f: () => unknown | Promise<unknown>) => {
  worst = 0; last = performance.now(); const t0 = performance.now();
  await f();
  await sleep(20);
  console.log(`${label}: took ${Math.round(performance.now() - t0)} ms, longest event-loop stall ${Math.round(worst)} ms`);
};

const zip = new Uint8Array(mib * 1048576);
for (let i = 0; i < zip.length; i++) zip[i] = (i * 31 + (i >> 8)) & 255;
await stall(`crc32 of ${mib} MiB (data_export/zip.ts)`, () => crc32(zip));
await stall(`zipStore of one ${mib} MiB entry`, () => zipStore([{ name: "documents/a.bin", data: zip }]));

const sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", zip))].map((x) => x.toString(16).padStart(2, "0")).join("");
await query("CREATE TABLE IF NOT EXISTS public.lab_w(id serial primary key, name text)").catch(() => {});
const owner = "lab-collateral-" + crypto.randomUUID().slice(0, 8);
const job = (await query<{ id: string }>(`INSERT INTO public.data_export_jobs (owner_sub, scope, format) VALUES ($1, 'everything', 'markdown_json') RETURNING id`, [owner]))[0].id;
const cs = await Promise.all([1, 2, 3, 4].map(() => pool.connect()));
await Promise.all(cs.map((c) => c.queryObject("SELECT 1")));
cs.forEach((c) => c.release());
const name = "coll-" + crypto.randomUUID();
const t = (n: string, f: () => Promise<unknown>) => { const p = performance.now(); return f().then(() => console.log(`${n}: OK ${Math.round(performance.now() - p)} ms`), (e) => console.log(`${n}: ${(e as Error).name} ${Math.round(performance.now() - p)} ms ${(e as Error).message.slice(0, 100)}`)); };
const others = [
  t("read of 2 MB", () => query("SELECT repeat('x', 1000) AS x, g FROM pg_sleep(0.2), generate_series(1,2000) g")),
  t("read with an argument", () => query("SELECT $1::text, pg_sleep(0.2)::text", ["a"])),
  t("write RETURNING 200 rows", () => query("INSERT INTO public.lab_w(name) SELECT $1 FROM pg_sleep(0.2), generate_series(1,200) RETURNING id, name", [name])),
];
await sleep(50);
worst = 0; last = performance.now();
await Promise.all([...others, t(`export insert of ${mib} MiB`, () => query("/*limit:bulk*/ INSERT INTO public.data_export_files (job_id, bytes, sha256) VALUES ($1, $2, $3)", [job, zip, sha]))]);
console.log(`longest event-loop stall while the export was inserted: ${Math.round(worst)} ms`);
const back = (await query<{ n: string; h: string }>("SELECT length(bytes)::text AS n, encode(sha256(bytes), 'hex') AS h FROM public.data_export_files WHERE job_id = $1", [job]))[0];
console.log(`stored bytes: ${back.n} (want ${zip.length}); sha256 ${back.h === sha ? "identical" : "DIFFERENT"}`);
console.log("rows of the write:", (await query<{ n: number }>("SELECT count(*)::int AS n FROM public.lab_w WHERE name=$1", [name]))[0].n, "generations", (pool as { generations: number }).generations);
ticking = false;
await tick;
Deno.exit(0);
