// Data export jobs (rwr-data-export): ask for an export, build it in the background, list and read the caller's own, serve the
// zip of a ready one, let it expire. The tables are init-data-export.sql (slot 793).
//
// PER USER: owner_sub is the identity seam's subject; EVERY statement here filters on it, so another person's job is never
// selected, counted or served. A refusal for another person's job (an admin who is not the owner included) and a job that is
// not there are ONE answer: null, which the route turns into the same 404 body. A job that is not ready (queued, running,
// failed, expired) has no file, and its file is the same 404.
//
// EXPIRY: a ready job expires DATA_EXPORT_TTL_DAYS after it is ready (default 7, 1..30). Expiry deletes the file's row, so
// the bytes are gone from the database, not hidden; the job stays as an 'expired' line. The sweep runs on every read here, on
// every start, and on a timer (startExpirySweeper), so a file is gone within the sweep interval of its expiry and never
// served after it (the read checks expires_at itself).
import type { Db } from "../contracts/db.ts";
import type { RegistryReader } from "../contracts/registry.ts";
import { REGISTRY, requireRegistered } from "../contracts/registry.ts";
import { Conflict } from "../contracts/repo/lifecycle.ts";
import { postNotification } from "../contracts/repo/system.ts";
import { ownerKey } from "../middleware/identity.ts";
import { type ExportContext, type ExportDocument, EXPORT_KINDS, type ExportKind, type ExportFile, kindsFor } from "./catalog.ts";
import { type ZipEntry, zipStore } from "./zip.ts";

export interface JobRow {
  id: string;
  scope: string;
  format: string;
  state: string;
  created_at: string;
  ready_at: string | null;
  expires_at: string | null;
  size_bytes: number | null;
  entries: number | null;
  problem: string | null;
}
const COLS = `id::text AS id, scope, format, state, created_at, ready_at, expires_at, size_bytes, entries, problem`;

export interface ExportDeps {
  db: Db;
  registry: RegistryReader;
  exportDocuments?: (sub: string) => Promise<ExportDocument[]>;
  log: (msg: string) => void;
  kinds?: ExportKind[]; // tests only: the catalog under test
}

export function ttlDays(env = (k: string) => Deno.env.get(k)): number {
  const n = Number(env("DATA_EXPORT_TTL_DAYS"));
  return Number.isInteger(n) && n >= 1 && n <= 30 ? n : 7;
}
export function maxBytes(env = (k: string) => Deno.env.get(k)): number {
  const n = Number(env("DATA_EXPORT_MAX_BYTES"));
  return Number.isInteger(n) && n >= 1024 ? n : 200 * 1024 * 1024;
}

const enc = new TextEncoder();
const README = `This folder is an export of your own data from the research workbench.\n\n` +
  `export.json lists what is here. Each kind of data has a <kind>.json file; documents, ideas, private sources and reports also\n` +
  `have a Markdown file each. The download is yours alone and is deleted when it expires.\n`;

// Build the zip of one person's export. Pure over the context: no write, no network.
export async function buildExportZip(ctx: ExportContext, scope: string, format: string, kinds: ExportKind[] = EXPORT_KINDS, now = new Date()): Promise<{ zip: Uint8Array<ArrayBuffer>; entries: number }> {
  const chosen = kindsFor(scope, kinds);
  const entries: ZipEntry[] = [];
  const manifest: { kind: string; label: string; count: number; file: string }[] = [];
  const csl: unknown[] = [];
  const addText = (f: ExportFile) => entries.push({ name: f.name, data: enc.encode(f.text) });
  for (const k of chosen) {
    if (format === "csl_json" && !k.csl) continue;
    const out = await k.collect(ctx);
    if (format === "csl_json") {
      csl.push(...k.csl!(out.rows));
      manifest.push({ kind: k.kind, label: k.label, count: out.rows.length, file: "references.csl.json" });
      continue;
    }
    addText({ name: `${k.kind}.json`, text: JSON.stringify(out.rows, null, 2) + "\n" });
    for (const f of out.files ?? []) addText(f);
    manifest.push({ kind: k.kind, label: k.label, count: out.rows.length, file: `${k.kind}.json` });
  }
  if (format === "csl_json") addText({ name: "references.csl.json", text: JSON.stringify(csl, null, 2) + "\n" });
  addText({ name: "export.json", text: JSON.stringify({ format, scope, generated_at: now.toISOString(), kinds: manifest }, null, 2) + "\n" });
  addText({ name: "README.txt", text: README });
  return { zip: zipStore(entries), entries: entries.length };
}

async function sweep(db: Db): Promise<void> {
  await db.query(`DELETE FROM public.data_export_files f USING public.data_export_jobs j WHERE j.id = f.job_id AND j.state = 'ready' AND j.expires_at <= now()`);
  await db.query(`UPDATE public.data_export_jobs SET state = 'expired' WHERE state = 'ready' AND expires_at <= now()`);
  await db.query(`UPDATE public.data_export_jobs SET state = 'failed', problem = 'the export was interrupted; ask for it again'
                   WHERE state IN ('queued', 'running') AND created_at < now() - interval '30 minutes'`);
}
export const expireNow = sweep;

export function startExpirySweeper(db: Db, everyMs = 10 * 60 * 1000): ReturnType<typeof setInterval> {
  const run = () => sweep(db).catch((e) => console.error("[data-export] expiry sweep failed:", String((e as Error)?.message ?? e).slice(0, 200)));
  run();
  return setInterval(run, everyMs);
}

export async function createJob(deps: ExportDeps, who: { sub: string }, b: { scope: string; format: string }): Promise<JobRow> {
  await requireRegistered(deps.registry, REGISTRY.dataExportScopes, b.scope);
  await requireRegistered(deps.registry, REGISTRY.dataExportFormats, b.format);
  await sweep(deps.db);
  const busy = await deps.db.query(`SELECT 1 FROM public.data_export_jobs WHERE owner_sub = $1 AND state IN ('queued', 'running') LIMIT 1`, [who.sub]);
  if (busy.length) throw new Conflict("an export of yours is already being made");
  // the database holds the rule (uq_data_export_jobs_active: one queued or running job per person): five simultaneous asks leave one
  let row: JobRow;
  try {
    row = (await deps.db.query<JobRow>(
      `INSERT INTO public.data_export_jobs (owner_sub, scope, format) VALUES ($1, $2, $3) RETURNING ${COLS}`, [who.sub, b.scope, b.format]))[0];
  } catch (e) {
    if ((e as { fields?: { code?: string } })?.fields?.code === "23505") throw new Conflict("an export of yours is already being made");
    throw e;
  }
  // in the background: the request is answered now, the zip is built after
  setTimeout(() => runJob(deps, who.sub, row.id).catch((e) => deps.log(`data export ${row.id} crashed: ${String((e as Error)?.message ?? e).slice(0, 200)}`)), 0);
  return row;
}

export async function runJob(deps: ExportDeps, sub: string, id: string): Promise<void> {
  const claimed = await deps.db.query(
    `UPDATE public.data_export_jobs SET state = 'running', started_at = now() WHERE id = $1 AND owner_sub = $2 AND state = 'queued' RETURNING id`, [id, sub]);
  if (!claimed.length) return;
  const job = (await deps.db.query<{ scope: string; format: string }>(`SELECT scope, format FROM public.data_export_jobs WHERE id = $1 AND owner_sub = $2`, [id, sub]))[0];
  try {
    const { zip, entries } = await buildExportZip({ db: deps.db, sub, exportDocuments: deps.exportDocuments }, job.scope, job.format, deps.kinds ?? EXPORT_KINDS);
    if (zip.length > maxBytes()) throw new TooLarge();
    const sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", zip))].map((x) => x.toString(16).padStart(2, "0")).join("");
    const days = ttlDays();
    await deps.db.tx(async (t) => {
      await t.query(`/*limit:bulk*/ INSERT INTO public.data_export_files (job_id, bytes, sha256) VALUES ($1, $2, $3)`, [id, zip, sha]);
      await t.query(
        `UPDATE public.data_export_jobs SET state = 'ready', ready_at = now(), expires_at = now() + make_interval(days => $3), size_bytes = $4, entries = $5, problem = NULL
          WHERE id = $1 AND owner_sub = $2`, [id, sub, days, zip.length, entries]);
    });
    // the notification: informational, entity under the caller's own documents folder, so only they see it (the bell's rule)
    await postNotification(deps.db, {
      class: "informational", subject: "Your data export is ready to download", slug: null,
      entity: `document:documents/${await ownerKey(sub)}/exports/${id}`,
    });
  } catch (e) {
    const phrase = e instanceof TooLarge ? "the export is too large; ask for a smaller scope" : "the export could not be made; ask for it again";
    deps.log(`data export ${id} failed: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
    // rw-db-query-timeout (review 1, follow-up 1): never over a job that became 'ready' (the transaction's COMMIT may have been applied without its answer, or the
    // notification failed after it): the expiry sweep looks for 'ready' and deletes the stored file only then
    await deps.db.query(`UPDATE public.data_export_jobs SET state = 'failed', problem = $3 WHERE id = $1 AND owner_sub = $2 AND state <> 'ready'`, [id, sub, phrase]);
  }
}
class TooLarge extends Error {}

export async function listJobs(db: Db, who: { sub: string }, limit: number): Promise<{ exports: JobRow[]; total: number }> {
  await sweep(db);
  const total = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.data_export_jobs WHERE owner_sub = $1`, [who.sub]))[0].n;
  const exports = await db.query<JobRow>(`SELECT ${COLS} FROM public.data_export_jobs WHERE owner_sub = $1 ORDER BY created_at DESC, id LIMIT $2`, [who.sub, limit]);
  return { exports, total };
}

export async function getJob(db: Db, who: { sub: string }, id: string): Promise<JobRow | null> {
  await sweep(db);
  return (await db.query<JobRow>(`SELECT ${COLS} FROM public.data_export_jobs WHERE id = $1 AND owner_sub = $2`, [id, who.sub]))[0] ?? null;
}

// The zip of a READY job of the caller's, not past its expiry; else null (not theirs, not there, not ready, expired: one answer).
export async function fileOf(db: Db, who: { sub: string }, id: string): Promise<{ bytes: Uint8Array<ArrayBuffer>; sha256: string } | null> {
  await sweep(db);
  const r = await db.query<{ bytes: Uint8Array<ArrayBuffer>; sha256: string }>(
    `/*limit:bulk*/ SELECT f.bytes, f.sha256 FROM public.data_export_files f JOIN public.data_export_jobs j ON j.id = f.job_id
      WHERE j.id = $1 AND j.owner_sub = $2 AND j.state = 'ready' AND j.expires_at > now()`, [id, who.sub]);
  return r[0] ?? null;
}
