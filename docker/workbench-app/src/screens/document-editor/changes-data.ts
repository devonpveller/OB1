// The proposed changes of one document, as the History tab and the tab strip's number show them (rwr-history-changes).
// It reads the existing list route (rwr-doc-changes-api) and adds none:
//   GET /workbench/documents/changes?path=&state=open&limit=200
//        { path, counts: { open, merged, discarded }, total, changes: [{ id, path, title, origin: { kind, ref, class }, state,
//          base_version, re_checked_against, document_moved_on, parts, overlaps, ... }] }       newest first
// WHAT IS KEPT. Only a title, a kind label, a base version and the version it was re-checked against, and the place of the row in
// the creation order. The server's change id, the path, the origin ref and everything else in the answer are dropped on read, so
// none of it can reach the page (text, attributes, address) or the console. Nothing is stored in the browser: the state lives in
// the hook below, which the document screen keys by person and document.
// WHICH PERSON. The route answers another person's document exactly like a missing one (404), and a document with no changes with
// an empty list: both are read here as "no changes", so a person who is not the owner sees nothing that tells the two apart.
// THE REVIEW LINK. The Review screen (rwr-doc-review) is not in this item. A row links to reviewHref(): the document's own address
// plus /review?change=<n>, n = the change's place among the open ones counted from the oldest (1 = oldest), which stays the same
// when a newer one is added. It carries no id, by design (the anchor forbids an id in the address).
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import { docHref, NOT_FOUND, problem } from "../documents/docs-data";

export const OPEN_LIMIT = 200; // the route's maximum; a document holds at most 50 open changes

export type OpenChange = {
  n: number;                   // place among the open changes, oldest = 1 (the Review link's `change`)
  title: string;
  kind: string;                // the origin's label (chat, research, refine, ...)
  base: number | null;         // the version the change was written against
  recheck: number | null;      // the version it was last checked against, when the document moved on since (else null)
};

export type ChangesView = {
  s: "loading" | "failed" | "ready";
  rows: OpenChange[];
  count: number | null;        // null until a read has answered; always rows.length, so the number and the list cannot disagree
  reload: () => Promise<void>;
};

const KIND_WORDS: Record<string, string> = { chat: "Chat", research: "Research", refine: "Refine" };
export const kindLabel = (kind: string) => KIND_WORDS[kind] ?? (kind ? kind.charAt(0).toUpperCase() + kind.slice(1) : "Unknown origin");

export const reviewHref = (docRef: string, n: number) => `${docHref(docRef)}/review?change=${n}`;

const whole = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;

export async function readOpenChanges(path: string): Promise<OpenChange[]> {
  let data: any;
  try {
    ({ data } = await api<any>("GET", `/workbench/documents/changes?path=${encodeURIComponent(path)}&state=open&limit=${OPEN_LIMIT}`));
  } catch (e) {
    if (problem(e, "") === NOT_FOUND) return []; // missing and someone else's read the same: no changes
    throw e;
  }
  if (!data || !Array.isArray(data.changes) || !data.counts || !whole(data.counts.open)) throw new Error("unexpected answer");
  const list: any[] = data.changes;
  // the number and the list come from one answer and must agree; if they do not, say nothing rather than show a wrong count
  if (list.length !== data.counts.open) throw new Error("count and list disagree");
  const out: OpenChange[] = [];
  list.forEach((c, i) => {
    if (!c || c.state !== "open" || typeof c.title !== "string" || !c.origin || typeof c.origin.kind !== "string") throw new Error("unexpected answer");
    out.push({
      n: list.length - i, title: c.title, kind: c.origin.kind,
      base: whole(c.base_version) ? c.base_version : null,
      recheck: whole(c.re_checked_against) ? c.re_checked_against : null,
    });
  });
  return out;
}

// One read for the document, started when the document screen opens it (so the number is on the tab before the tab is opened),
// and again whenever the History tab asks (it opens, or a restore moved the document on). A failed re-read keeps the list that was
// read before (it was true when read); only a first read that fails has nothing to show.
export function useChanges(path: string, subject: string): ChangesView {
  const [st, setSt] = useState<{ s: "loading" | "failed" | "ready"; rows: OpenChange[] }>({ s: "loading", rows: [] });
  const alive = useRef(true);
  const gen = useRef(0);
  const load = useCallback(async () => {
    const mine = ++gen.current;
    try {
      const rows = await readOpenChanges(path);
      if (alive.current && mine === gen.current) setSt({ s: "ready", rows });
    } catch {
      if (alive.current && mine === gen.current) setSt((r) => (r.s === "ready" ? r : { s: "failed", rows: [] }));
    }
  }, [path]);
  useEffect(() => {
    alive.current = true;
    setSt({ s: "loading", rows: [] }); // another person or document starts from nothing
    void load();
    return () => { alive.current = false; gen.current++; };
  }, [load, subject]);
  return { s: st.s, rows: st.rows, count: st.s === "ready" ? st.rows.length : null, reload: load };
}
