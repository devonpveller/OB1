// What the Your data screen reads and writes (rwr-data-export). Every call goes through lib/api.ts (the one door), for the subject the
// server resolves: this code never names a user. The routes are the data-export routes of the workbench contract (GET and POST
// /workbench/contract/data-exports, GET .../data-exports/{id}; the zip itself is .../data-exports/{id}/file, opened by the browser).
// Nothing read here is stored in the browser, cached across people or logged, and nothing is sent to a model. The words shown for a
// refusal are the app's own, never the server's.
import { api, ApiError } from "../../lib/api";

export type ExportScope = "all" | "private" | "shared";
export type ExportFormat = "markdown_json" | "csl_json";
export type ExportEntry = {
  id: string;
  scope: string;
  format: string;
  state: string; // queued | running | ready | failed | expired
  createdAt: string;
  expiresAt: string | null;
  sizeBytes: number | null;
  problem: string | null;
};

export const EXPORTS_URL = "/workbench/contract/data-exports";
export const fileUrl = (id: string) => `${EXPORTS_URL}/${encodeURIComponent(id)}/file`;
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

function entry(x: any): ExportEntry {
  if (!x || typeof x.id !== "string" || typeof x.state !== "string") throw new Error("unexpected answer");
  return {
    id: x.id, scope: String(x.scope ?? ""), format: String(x.format ?? ""), state: x.state, createdAt: String(x.created_at ?? ""),
    expiresAt: str(x.expires_at), sizeBytes: typeof x.size_bytes === "number" ? x.size_bytes : null, problem: str(x.problem),
  };
}

export async function readExports(): Promise<ExportEntry[]> {
  const { data } = await api<any>("GET", EXPORTS_URL + "?limit=50");
  if (!data || !Array.isArray(data.exports)) throw new Error("unexpected answer");
  return data.exports.map(entry);
}

export type MakeOutcome = { kind: "queued"; entry: ExportEntry } | { kind: "busy" } | { kind: "failed" };
export async function makeExport(scope: ExportScope, format: ExportFormat): Promise<MakeOutcome> {
  try {
    const { data } = await api<any>("POST", EXPORTS_URL, { scope, format });
    return { kind: "queued", entry: entry(data) };
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) return { kind: "busy" };
    return { kind: "failed" };
  }
}

// ── words ──
// What an export holds today, in plain words (kept in step with the workbench's export catalog). Not everything of yours yet.
export const INCLUDED: string[] = [
  "your documents, with every saved version",
  "your ideas, with their revisions",
  "your private claims, sources and research reports",
  "sources you added that are still held, and ones now in the shared library",
  "the references in your documents",
  "your settings",
  "your saved items (reading list and favourites)",
  "your notification history",
];

export const SCOPES: { key: ExportScope; label: string; help: string }[] = [
  { key: "all", label: "All of mine", help: "Everything this export covers (listed above): both what is private and what you added that is shared." },
  { key: "private", label: "Only what is private", help: "What only you can see. Nothing you added to the shared library." },
  { key: "shared", label: "Only what I added that is shared", help: "The sources you added that now sit in the shared library." },
];
export const FORMATS: { key: ExportFormat; label: string; help: string }[] = [
  { key: "markdown_json", label: "Markdown and JSON", help: "Your text as Markdown files and everything else as JSON." },
  { key: "csl_json", label: "References only (CSL JSON)", help: "Only references, in the CSL JSON format that reference managers read." },
];
export const SCOPE_WORD: Record<string, string> = Object.fromEntries(SCOPES.map((s) => [s.key, s.label]));
export const FORMAT_WORD: Record<string, string> = Object.fromEntries(FORMATS.map((s) => [s.key, s.label]));
export const STATE_WORD: Record<string, string> = {
  queued: "waiting to start",
  running: "being made",
  ready: "ready to download",
  failed: "could not be made",
  expired: "expired: the file was deleted",
};
export const pending = (e: ExportEntry) => e.state === "queued" || e.state === "running";
export function size(n: number | null): string {
  if (n === null) return "";
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
export function day(iso: string | null): string {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" }) : "";
}
