// What the Details tab reads (rwr-doc-details-export). Every number on the tab comes from a read that already exists, so the tab and
// the tab it links to cannot disagree: Sources from the References tab's holder rows, gaps from the Coverage tab's own list (the tab
// is handed it), versions from the History tab's list, words and sections from the text in the box. Nothing is kept in the browser,
// nothing here names a user, and a number that could not be read is not shown (never a zero in its place).
//   GET documents/references?path=         the holder rows            { references: [{ origin, ... }] }
//   GET documents/versions?path=&limit=1   { current_version, unsaved_changes, total }
import { readHolders, type HolderRow } from "./refs-data";
import { readVersions } from "./history-data";

export type Facts = {
  sources: { total: number; cited: number; attached: number } | null;   // null: the read failed
  versions: { total: number; current: number | null; unsaved: boolean } | null;
};

const FENCE = /^\s*(```|~~~)/;
// the document's own words: the front matter, the citation markers and the code are not counted, and a link keeps its text
export function bodyText(md: string): string {
  let t = md.replace(/\r\n?/g, "\n");
  if (/^---\n/.test(t)) { const end = t.indexOf("\n---", 4); if (end >= 0) t = t.slice(t.indexOf("\n", end + 1) + 1); }
  const out: string[] = [];
  let fenced = false;
  for (const line of t.split("\n")) {
    if (FENCE.test(line)) { fenced = !fenced; continue; }
    if (!fenced) out.push(line);
  }
  return out.join("\n")
    .replace(/\{\{ref:[0-9a-fA-F-]{36}\}\}|\{\{\/ref\}\}|\[@ref:[0-9a-fA-F-]{36}\]/g, " ")
    .replace(/\[\[(?:[^\]|\n]*\|)?([^\]\n]*)\]\]/g, "$1")
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, "$1");
}
export function wordCount(md: string): number {
  return (bodyText(md).match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;
}
// the headings (a section is a heading), outside code
export function sectionCount(md: string): number {
  return bodyText(md).split("\n").filter((l) => /^#{1,6}\s+\S/.test(l)).length;
}
// "documents/k-a/Hardware/cpu.md" -> "Hardware"; a document at the top of the person's folder -> "" (no folder)
export function folderOf(path: string): string {
  const parts = path.replace(/^documents\//, "").split("/");
  const rest = parts.slice(1, -1).filter((s) => !/^\.(trash|archive)$/.test(s));
  return rest.join(" / ");
}

export async function readFacts(path: string): Promise<Facts> {
  const [h, v] = await Promise.allSettled([readHolders(path), readVersions(path)]);
  let sources: Facts["sources"] = null;
  if (h.status === "fulfilled") {
    const rows: HolderRow[] = h.value;
    const attached = rows.filter((r) => r.origin === "added").length;
    sources = { total: rows.length, attached, cited: rows.length - attached };
  }
  const versions: Facts["versions"] = v.status === "fulfilled" ? { total: v.value.total, current: v.value.current, unsaved: v.value.unsaved } : null;
  return { sources, versions };
}
