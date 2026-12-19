// The remembered span of the Library time strip, kept with the ACCOUNT (rwr-lib-timeline, slot 807): ONE user-tier settings key,
// library.timeline_span, read and written through the workbench's own /workbench/settings routes for whoever the server says is
// signed in. The browser keeps nothing (no localStorage, cookie or console output); the value is a preset name or two dates plus a
// "hidden" flag, never text from a document.
//
// One person per hook: the Library remounts it for a different person (no reload), and an answer that arrives after that is dropped
// (it belongs to the person who is gone). A write is queued and versioned (a second browser that wrote first is a 409: the page then
// reads the account again and writes the person's choice on top of it - the person's last click wins, and it is said).
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, isSubjectChanged } from "./api";
import { pageSubject } from "./page-subject";
import { stateEpoch } from "./state";
import { readSettings } from "./settings-read";
import { DEFAULT_SPAN, decodeSpan, encodeSpan, type Remembered } from "./timeline";

export const SPAN_KEY = "library.timeline_span";
const url = `/workbench/settings/${encodeURIComponent(SPAN_KEY)}`;

export type Failure = { what: string; detail: string };
export type SpanPhase = "loading" | "ready" | "failed" | "unsupported";
export interface SpanStore {
  phase: SpanPhase;
  remembered: Remembered;
  failure: Failure | null; // a failed read (R4: what happened, Retry, Show details)
  saveNote: string | null; // a write that was not kept, or was merged with another browser's
  retry: () => void;
  set: (next: Remembered) => void;
}

const describe = (e: unknown, doing: string): Failure => {
  // rwr-callers-subject: the server says the session is someone else's (412 subject_changed): nothing was read, and the sentence names nobody
  if (isSubjectChanged(e)) return { what: "the signed-in person changed", detail: `${doing}: nothing was read` };
  if (e instanceof ApiError) return { what: "the server answered with a problem", detail: `${doing}: HTTP ${e.status}` };
  return { what: "the server could not be reached", detail: `${doing}: no answer (${e instanceof Error ? e.name : "error"})` };
};

// `enabled` is false until the page knows who is signed in: a read made for nobody would be thrown away at once
export function useRememberedSpan(enabled = true): SpanStore {
  const [phase, setPhase] = useState<SpanPhase>("loading");
  const [remembered, setRemembered] = useState<Remembered>(DEFAULT_SPAN);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [saveNote, setSaveNote] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const alive = useRef(true);
  const version = useRef(0);
  const touched = useRef(0); // bumped by every choice: a read that was started before it never overwrites it
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const mark = touched.current;
    setPhase("loading"); setFailure(null);
    readSettings(pageSubject()).then(
      (data) => {
        if (!live || !alive.current) return;
        const list = Array.isArray(data.settings) ? (data.settings as { key?: unknown; value?: unknown; version?: unknown }[]) : [];
        const row = list.find((s) => s && s.key === SPAN_KEY);
        if (!row) { setPhase("unsupported"); return; } // this server has no such key (slot 807 not applied): the strip works, but forgets
        version.current = typeof row.version === "number" ? row.version : 0;
        const got = row.value === null || row.value === undefined ? null : decodeSpan(row.value);
        if (touched.current === mark) setRemembered(got ?? DEFAULT_SPAN);
        setPhase("ready");
      },
      (e) => {
        if (!live || !alive.current) return;
        setFailure(describe(e, "Reading GET /workbench/settings"));
        setPhase("failed");
      },
    );
    return () => { live = false; };
  }, [tries, enabled]);

  // every write carries the subject captured when the choice was made (not the live page's): if the person changed meanwhile the server
  // refuses it (412 subject_changed) instead of accepting it for the new person
  const put = async (value: string, v: number, who: string | null): Promise<number> => {
    const { data } = await api<{ version?: number }>("PUT", url, { value, version: v }, { expectSubject: who });
    return typeof data.version === "number" ? data.version : v + 1;
  };
  const set = useCallback((next: Remembered) => {
    touched.current++;
    setRemembered(next);
    setSaveNote(null);
    if (phase === "unsupported") return; // nothing to write to: the choice holds on this page only
    const value = encodeSpan(next);
    const mine = pageSubject(); // the person this choice is for
    const myEpoch = stateEpoch();
    // re-checked before EACH awaited write: the page, the account-state epoch AND the person (a person who changed gets nothing written)
    const still = () => alive.current && stateEpoch() === myEpoch && pageSubject() === mine;
    const notKept = () => { if (alive.current) setSaveNote("Your span was not kept: the signed-in person changed, so nothing was written."); };
    const run = async () => {
      if (!still()) return;
      try {
        version.current = await put(value, version.current, mine);
      } catch (e) {
        if (!alive.current) return;
        if (isSubjectChanged(e)) { notKept(); return; }
        if (e instanceof ApiError && e.status === 409) {
          try {
            const data = await readSettings(mine);
            if (!still()) return;
            const row = (Array.isArray(data.settings) ? (data.settings as { key?: unknown; version?: unknown }[]) : []).find((s) => s && s.key === SPAN_KEY);
            version.current = typeof row?.version === "number" ? row.version : 0;
            if (!still()) return;
            version.current = await put(value, version.current, mine);
            if (alive.current) setSaveNote("Your span had been changed in another browser. What you chose here replaced it.");
            return;
          } catch (e2) { if (isSubjectChanged(e2)) { notKept(); return; } /* falls through to the plain failure */ }
        }
        if (alive.current) setSaveNote("Your span was not kept on the server. It still applies on this page. Choose it again to retry.");
      }
    };
    chain.current = chain.current.then(run, run);
  }, [phase]);

  return { phase, remembered, failure, saveNote, retry: () => setTries((n) => n + 1), set };
}
