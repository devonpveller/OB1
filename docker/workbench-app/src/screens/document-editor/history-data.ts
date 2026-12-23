// What the History tab reads and writes (rwr-doc-history). Every call goes through lib/api.ts (the one door); this file never
// names a user, never sends a user field, and keeps nothing in the browser (no storage, no cache, no title). The routes are the
// workbench's own (routes/documents_versions.ts); the server decides whose document a path is, and another person's answers
// exactly like a missing one (404), so nothing here tells them apart either.
//   GET  documents/versions?path=&limit=&before=   { path, current_version, unsaved_changes, total, versions: [{ version, commit, saved_at,
//                                                  author, message, snapshots: [{ id, name, kind, version, created_at }] }], next }
//                                                  newest first; `next` is the `before` of the following page, null at the end
//   GET  documents/compare?path=&from=&to=         { path, from, to, identical, added, removed, diff } git's diff of two versions, read-only
//   POST documents/snapshot { path, name }         -> 201 { snapshot, current_version }: a named marker on the newest version
//   POST documents/restore-version { path, version } -> { restored, unchanged, from_version, version, snapshot, hash }: first "Before
//                                                  restoring vN" is kept as a snapshot, then the old text is written as a NEW version
// The proposed-changes list (rwr-doc-changes-api) is NOT read here: that back end does not exist yet, so the tab shows no such
// section, no number on the tab and no "re-checked against vN" flag, and sends no such request. A later item adds its own reader.
import { api } from "../../lib/api";
import { NOT_FOUND, problem } from "../documents/docs-data";

export const NAME_MAX = 120;          // the server's limit on a snapshot's name (characters)
export const PAGE = 100;              // versions read per request (the server's default; its maximum is 500)
export const DIFF_LINES = 60;         // lines of the comparison shown before "and N more lines"

export type Snapshot = { id: string; name: string; kind: "named" | "before_restore"; version: number; created_at: string };
export type VersionRow = { version: number; commit: string; saved_at: string; message: string; snapshots: Snapshot[] };
export type VersionPage = { current: number | null; unsaved: boolean; total: number; versions: VersionRow[]; next: number | null };
export type Compare = { identical: boolean; added: number; removed: number; diff: string };
export type Restored = { restored: boolean; unchanged: boolean; from: number; version: number; snapshot: Snapshot | null };

const isSnap = (s: any): s is Snapshot => !!s && typeof s.id === "string" && typeof s.name === "string" && Number.isInteger(s.version) && typeof s.created_at === "string";
const isRow = (v: any): v is VersionRow => !!v && Number.isInteger(v.version) && v.version >= 1 && typeof v.saved_at === "string" && Array.isArray(v.snapshots) && v.snapshots.every(isSnap);

const q = (path: string) => `path=${encodeURIComponent(path)}`;

export async function readVersions(path: string, before: number | null = null, signal?: AbortSignal): Promise<VersionPage> {
  const { data } = await api<any>("GET", `/workbench/documents/versions?${q(path)}&limit=${PAGE}${before == null ? "" : `&before=${before}`}`, undefined, signal ? { signal } : {});
  if (!data || !Array.isArray(data.versions) || !data.versions.every(isRow) || !Number.isInteger(data.total)) throw new Error("unexpected answer");
  return {
    current: Number.isInteger(data.current_version) ? data.current_version : null,
    unsaved: data.unsaved_changes === true,
    total: data.total,
    versions: data.versions.map((v: any) => ({ version: v.version, commit: String(v.commit ?? ""), saved_at: v.saved_at, message: typeof v.message === "string" ? v.message : "", snapshots: v.snapshots })),
    next: Number.isInteger(data.next) ? data.next : null,
  };
}

export async function readCompare(path: string, from: number, to: number): Promise<Compare> {
  const { data } = await api<any>("GET", `/workbench/documents/compare?${q(path)}&from=${from}&to=${to}`);
  if (!data || typeof data.diff !== "string" || typeof data.identical !== "boolean") throw new Error("unexpected answer");
  return { identical: data.identical, added: Number(data.added) || 0, removed: Number(data.removed) || 0, diff: data.diff };
}

export async function makeSnapshot(path: string, name: string): Promise<Snapshot> {
  const { data } = await api<any>("POST", "/workbench/documents/snapshot", { path, name });
  if (!isSnap(data?.snapshot)) throw new Error("unexpected answer");
  return data.snapshot;
}

export async function restoreTo(path: string, version: number): Promise<Restored> {
  const { data } = await api<any>("POST", "/workbench/documents/restore-version", { path, version });
  if (!data || typeof data.restored !== "boolean" || !Number.isInteger(data.version)) throw new Error("unexpected answer");
  return { restored: data.restored, unchanged: data.unchanged === true, from: Number(data.from_version) || version, version: data.version, snapshot: isSnap(data.snapshot) ? data.snapshot : null };
}

// ── what a version says about itself, in words ──
// The server's commit message names the document's path, so it is never put on the screen: only what KIND of save it was.
export function whatChanged(message: string, version: number): string {
  if (/^documents: create /.test(message)) return "Created";
  if (/^documents: merge change into /.test(message)) return "Merged a proposed change";
  const r = /^documents: restore .* to v(\d+)$/.exec(message);
  if (r) return `Restored from v${r[1]}`;
  if (/^documents: (edit|recover) /.test(message)) return version === 1 ? "Created" : "Edited";
  return version === 1 ? "Created" : "Saved"; // a version made inside another writer's commit: its message is withheld by the server
}

export type DiffLine = { kind: "add" | "del" | "ctx" | "hunk"; text: string };
// the body of git's diff: from the first hunk header on, without the file headers and the "no newline" notes
export function diffLines(diff: string): DiffLine[] {
  const out: DiffLine[] = [];
  let inHunk = false;
  for (const l of diff.split("\n")) {
    if (l.startsWith("diff --git")) { inHunk = false; continue; }
    if (l.startsWith("@@")) { inHunk = true; out.push({ kind: "hunk", text: l.replace(/^(@@[^@]*@@).*$/, "$1") }); continue; }
    if (!inHunk || l.startsWith("\\")) continue;
    out.push({ kind: l.startsWith("+") ? "add" : l.startsWith("-") ? "del" : "ctx", text: l.slice(1) });
  }
  return out;
}

// the words for a refusal: the server's own sentence for a 4xx (it never echoes the caller's input), the document's one sentence for
// a 404 (missing and someone else's read the same), else a plain "nothing was changed"
export function historyProblem(e: unknown, what: "read" | "compare" | "snapshot" | "restore"): string {
  const fallback = what === "read" ? "Could not read the history of this document."
    : what === "compare" ? "Could not read the difference between the versions. Nothing was changed."
    : what === "snapshot" ? "The snapshot was not created. Nothing was changed."
    : "Not restored. Nothing was changed.";
  return problem(e, fallback);
}
export { NOT_FOUND };
