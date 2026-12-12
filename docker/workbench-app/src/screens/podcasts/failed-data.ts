// rwr-pod-failed: the fix addresses and the details of a FAILED episode's R4 card. The server sends a class (team | sections | server) and the
// step it stopped at, never its own text as an answer: the sentences the card shows are literals in FailedCard.tsx (words("...")). The server's
// stored error text is handed to the card ONLY as a details line, where the allow-list (components/failure/failure-data.ts) shows it whole or
// counts it as left out. test/podcasts-drift.test.ts holds the three `next` sentences to logic/pod_failure.ts FAILURE_NEXT.
import { castHref } from "../../lib/fixlink";
import type { Failure } from "./podcasts-data";

// where each fix goes: Cast and voices (until Studio lands, the fix falls back there) or the Make dialog of this screen
// The team fix opens Cast and voices on Teams with THIS request's own team marked. The id is the one on the person's own request row (the
// server only lists the caller's rows); a value that is not a plain identifier is dropped, leaving the tab mark and a note.
export const teamFix = (teamId: string) => castHref({ pane: "teams", row: teamId, from: "podcasts" });
export const FIX_TO = { sections: "/podcasts?make=1" } as const;

const STEP_LINE = ["", "writing the script", "recording", "mixing"] as const;
const two = (n: number) => String(n).padStart(2, "0");

/** The log lines the card may filter: the step it stopped at (and, at step 1, that no audio was made), in the allow-listed shapes, then the
 *  server's stored error line, which the allow-list will count as left out unless it is itself one of the shapes. */
export function detailLines(f: Failure, failedAtIso: string, rawError: string | null): string[] {
  const t = Date.parse(failedAtIso);
  const out: string[] = [];
  if (Number.isFinite(t) && f.step !== null) {
    const d = new Date(t);
    const clock = `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
    out.push(`${clock}  step ${f.step} of 3  ${STEP_LINE[f.step]}`);
    if (f.step === 1) out.push(`${clock}  stopped before any audio was made`);
  }
  if (rawError && rawError.trim()) out.push(rawError);
  return out;
}
