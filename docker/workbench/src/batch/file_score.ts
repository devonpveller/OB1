// The file score the workbench reads (rw-import-file-score, slot 799): ONE implementation, in the research service
// (POST /research/credibility/file-score, integrations/research-service/file-score.ts), read here over HTTP as the D15 score is read
// (the same address and caller key, RESEARCH_SCORER_URL / RESEARCH_SCORER_KEY) - this is the existing scoring path, reached through
// the gateway alias by the research service; the workbench never calls a model.
//
// FAIL CLOSED. `fileVerdict` is PURE and turns the answer into one of four outcomes, and anything it does not trust is "not_scored":
//   cleared      available, a clean screen, a finite score at or above a finite floor, a version this workbench knows, and (the caller's
//                second step) no other owner holds this text: the file is shared
//   kept_private a finite score under the floor, or the same text is in another person's private or held rows: the file is kept for
//                its uploader alone (the operator's rule: everything a person adds is kept; the score only decides who sees it)
//   screen_failed the text attacks a reader: nothing is kept
//   not_scored   unreachable, unavailable, a non-finite number, no floor, an unknown version, a screen that could not judge: nothing
//                is kept, and the uploader is told so (a retry, or Only me)
// What the uploader reads is built here from FIXED sentences: the research service's own words are never passed on.
export type FileSignalTerm = "readable" | "structure" | "identifiers" | "references" | "type" | "reason";
export const FACTOR_TEXT: Record<FileSignalTerm, string> = {
  readable: "how much readable text it holds",
  structure: "headings and paragraphs: how it is organised",
  identifiers: "scholarly identifiers it cites (DOI, arXiv)",
  references: "references and citations it carries",
  type: "the kind of file it is",
  reason: "your reason is supported by the file's own content",
};
export interface FileFactorView { term: FileSignalTerm; label: string; value: number; weight: number }
export interface FileScoreAnswer {
  available: boolean;
  value: number | null;
  floor: number | null;
  version: string | null;
  screen: string;
  signals: FileFactorView[];
  reason_judged: string;
}
export interface FileScorer {
  score(input: { title: string; content: string; content_type: string; uploader_reason?: string }): Promise<FileScoreAnswer>;
}

const off = (screen = "error"): FileScoreAnswer => ({ available: false, value: null, floor: null, version: null, screen, signals: [], reason_judged: "none" });
export const unavailableFileScorer: FileScorer = { score: () => Promise.resolve(off()) };

// the versions this workbench knows how to read: "file-score v<registry>.<terms>"
export const KNOWN_FILE_SCORE_VERSION = /^file-score v[1-9][0-9]*\.[1-9][0-9]*$/; // registry and term versions start at 1: a v0 is no version of ours
const TERMS = new Set<string>(Object.keys(FACTOR_TEXT));
const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function httpFileScorer(
  baseUrl: string,
  key: string,
  fetchFn: (url: string, init: RequestInit) => Promise<Response> = fetch,
  timeoutMs = 60_000,
): FileScorer {
  const url = `${baseUrl.replace(/\/+$/, "")}/research/credibility/file-score`;
  return {
    async score(input) {
      let r: Response;
      try {
        r = await fetchFn(url, {
          method: "POST", headers: { "content-type": "application/json", "x-brain-key": key },
          body: JSON.stringify(input), signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (e) {
        console.error("[file-score] the scorer is unreachable:", (e as Error)?.message ?? e);
        return off();
      }
      const d = await r.json().catch(() => null) as Record<string, unknown> | null;
      if (!r.ok || !d) {
        console.error(`[file-score] the scorer answered ${r.status}`);
        return off();
      }
      const sig = Array.isArray(d.signals) ? d.signals : [];
      const signals: FileFactorView[] = [];
      for (const s of sig as Array<Record<string, unknown>>) {
        if (s && typeof s.term === "string" && TERMS.has(s.term) && fin(s.value) && fin(s.weight)) {
          signals.push({ term: s.term as FileSignalTerm, label: FACTOR_TEXT[s.term as FileSignalTerm], value: s.value, weight: s.weight });
        }
      }
      return {
        available: d.available === true, value: fin(d.value) ? d.value : null, floor: fin(d.floor) ? d.floor : null,
        version: typeof d.version === "string" ? d.version : null, screen: typeof d.screen === "string" ? d.screen : "error",
        signals, reason_judged: typeof d.reason_judged === "string" ? d.reason_judged : "none",
      };
    },
  };
}

export type FileVerdict =
  | { kind: "screen_failed" }
  | { kind: "not_scored" }
  | { kind: "kept_private"; value: number; floor: number; version: string; signals: FileFactorView[] }
  | { kind: "clear"; value: number; floor: number; version: string; signals: FileFactorView[] };

/** PURE: the answer alone (the cross-owner match is the caller's next step, only for a "clear"). */
export function fileVerdict(a: FileScoreAnswer): FileVerdict {
  if (a.screen === "injection") return { kind: "screen_failed" };
  if (a.screen !== "clean") return { kind: "not_scored" };
  if (!a.available || !fin(a.value) || !fin(a.floor) || !a.version || !KNOWN_FILE_SCORE_VERSION.test(a.version)) return { kind: "not_scored" };
  return a.value < a.floor
    ? { kind: "kept_private", value: a.value, floor: a.floor, version: a.version, signals: a.signals }
    : { kind: "clear", value: a.value, floor: a.floor, version: a.version, signals: a.signals };
}

// The ONE text of each decision the uploader reads (a reason code from a fixed set; never another service's words).
export const DECISION_TEXT = {
  cleared: "cleared the bar for Everyone, so it is shared",
  kept_private: "kept as Only me: it did not clear the bar for Everyone",
  // the ONE sentence for a file that is kept after the checks without a score: the safety screen flagged it, or another person holds the same
  // text privately. The two are not told apart, and no number is written for either (operator 2026-12-06).
  kept_checks: "kept as Only me: it couldn't be shared after checks",
  // rw-import-admin-override (slot 806): the uploader agreed to a request to share it. No administrator is named.
  override: "shared with Everyone: you agreed to a request to share it",
} as const;
export type DecisionCode = keyof typeof DECISION_TEXT;
export const DECISION_CODES = Object.keys(DECISION_TEXT) as DecisionCode[];
