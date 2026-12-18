// What the Export tab reads and writes (rwr-doc-details-export). Every call goes through lib/api.ts (the one door); nothing here names a
// user, and nothing is kept in the browser (the file is handed to the browser's own download and not kept).
//   GET /workbench/export?path=&format=&style=[&version=N]   the file, or 422 { error, references?: [{ number, reason, ... }],
//                                                             blocking_findings?: [{ detail }] } - a broken citation or a failed layout
//                                                             check is REFUSED with its reason and no file; headers x-export-version, x-export-id
//   GET /workbench/exports?path=                             the person's own runs of this document { exports: [{ id, version, status, ... }] }
//   GET /workbench/exports/<id>/file                         a passed run's file again
//   GET /workbench/export/about                              the styles and formats
// Only a 422 body is ever shown (it is the document's own problem, in words); a 403, a 5xx, a 404 and anything else is ONE fixed sentence
// here: the server's text for those is never put on the screen.
import { api, ApiError, raw } from "../../lib/api";

export type FormatKey = "pdf" | "docx" | "md";
export const FORMATS: { key: FormatKey; label: string }[] = [
  { key: "pdf", label: "PDF" }, { key: "docx", label: "Word" }, { key: "md", label: "Markdown" },
];
export type Style = { key: string; title: string; default: boolean };
export type Run = { id: string; format: string; style: string; status: "passed" | "blocked"; version: number | null; filename: string; created_at: string };
export type Made = { ok: true; blob: Blob; filename: string; version: number | null; warnings: number } | { ok: false; refused: boolean; message: string; reasons: string[] };

const enc = encodeURIComponent;
export const GENERIC = "The export could not be made. Nothing was exported.";
export const GONE = "That document or version is not there any more. Nothing was exported.";

export async function readStyles(): Promise<Style[]> {
  const { data } = await api<any>("GET", "/workbench/export/about");
  const s = Array.isArray(data?.styles) ? data.styles : [];
  return s.filter((x: any) => x && typeof x.key === "string").map((x: any) => ({ key: x.key, title: String(x.title ?? x.key), default: x.default === true }));
}

export async function readRuns(path: string): Promise<Run[]> {
  const { data } = await api<any>("GET", `/workbench/exports?path=${enc(path)}&limit=50`);
  if (!data || !Array.isArray(data.exports)) throw new Error("unexpected answer");
  return data.exports
    .filter((r: any) => r && typeof r.id === "string" && (r.status === "passed" || r.status === "blocked"))
    .map((r: any) => ({
      id: r.id, format: String(r.format ?? ""), style: String(r.style ?? ""), status: r.status, version: Number.isInteger(r.version) && r.version >= 1 ? r.version : null,
      filename: String(r.filename ?? ""), created_at: String(r.created_at ?? ""),
    }));
}

// the reasons of a refusal, from the 422 body only: a reference's number and reason, a finding's detail; short, plain text
const clip = (s: unknown) => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 240);
export function reasonsOf(body: any): string[] {
  const out: string[] = [];
  for (const r of Array.isArray(body?.references) ? body.references : []) {
    if (r && typeof r.reason === "string") out.push(`Reference ${Number.isInteger(r.number) ? r.number : "?"}: ${clip(r.reason)}`);
  }
  for (const f of Array.isArray(body?.blocking_findings) ? body.blocking_findings : []) if (f && typeof f.detail === "string") out.push(clip(f.detail));
  return out.slice(0, 20);
}

export function exportUrl(path: string, format: string, style: string, version: number | null): string {
  return `/workbench/export?path=${enc(path)}&format=${enc(format)}&style=${enc(style)}${version == null ? "" : `&version=${version}`}`;
}

async function fromResponse(r: Response, fallbackName: string): Promise<Made> {
  if (r.ok) {
    const v = Number(r.headers.get("x-export-version"));
    const cd = r.headers.get("content-disposition") ?? "";
    const name = /filename="([^"\r\n]{1,200})"/.exec(cd)?.[1] ?? fallbackName;
    return { ok: true, blob: await r.blob(), filename: name, version: Number.isInteger(v) && v >= 1 ? v : null, warnings: Number(r.headers.get("x-export-warnings")) || 0 };
  }
  if (r.status === 422) {
    let body: any = {};
    try { body = JSON.parse(await r.text()); } catch { body = {}; }
    const reasons = reasonsOf(body);
    const head = typeof body?.error === "string" ? clip(body.error) : "";
    return { ok: false, refused: true, message: head || "The export was refused. Nothing was exported.", reasons };
  }
  try { await r.body?.cancel(); } catch { /* nothing */ }
  return { ok: false, refused: false, message: r.status === 404 ? GONE : GENERIC, reasons: [] };
}

export async function makeExport(path: string, format: string, style: string, version: number | null): Promise<Made> {
  try {
    return await fromResponse(await raw(exportUrl(path, format, style, version)), "export");
  } catch (e) {
    return { ok: false, refused: false, message: e instanceof ApiError && e.status === 404 ? GONE : GENERIC, reasons: [] };
  }
}
export async function fetchRunFile(id: string): Promise<Made> {
  try {
    return await fromResponse(await raw(`/workbench/exports/${enc(id)}/file`), "export");
  } catch {
    return { ok: false, refused: false, message: GENERIC, reasons: [] };
  }
}
