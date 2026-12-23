/**
 * Email enrichment artifact — the bridge from the podcast pipeline to the email.
 *
 * Chain reordered (2026-06-08, operator): the email now waits for the podcast
 * and is enriched by its research. The podcast pipeline (link-enrich.ts) writes
 * this artifact after producing the episode; the digest's PodcastBriefSection
 * reads it and renders a richer "researched feeds" block + episode link +
 * follow-ups. If the artifact is missing or stale, the section is omitted and
 * the email still goes out (the email-always-arrives invariant holds).
 *
 * Shared by producer (link-enrich) and consumer (digest section).
 */

export interface EnrichedArticle {
  title: string;
  url: string;
  keyPoints: string[]; // [SOURCED]/[INFERRED] — grounded to the article
  preliminary: string[]; // [UNCERTAIN] — "preliminary research suggests…"
  gaps: string[]; // [GAP] — open questions
  emailOnly: boolean; // couldn't enrich → narrate the caveat
  /** rw-link-lookup-repair: email-only because the article's address could not be looked up tonight (it was not opened and is not tried again by itself) */
  lookupFailed?: boolean;
}
export interface EnrichedSegment {
  label: string; // gmail label, e.g. "brain/ai/nate b jones"
  items: EnrichedArticle[];
}
/** A gap-dive question that resolved overnight (D5 carryover) — answered. */
export interface ResolvedFollowUp {
  question: string;
  title: string;
  url: string;
  keyPoints: string[]; // grounded findings from the dive
}
export interface EmailEnrichment {
  generatedAt: string;
  date: string;
  /** The LOCAL routine date this run belongs to (ROUTINE_DATE, mr-routine-outage).
   *  `date` is the UTC date of generatedAt and differs in the local evening. */
  routineDate?: string;
  episode: {
    name: string;
    title: string;
    /** Open the episode in Open Notebook's UI (user-facing / Tailnet). */
    viewUrl: string | null;
    /** Direct audio download (user-facing / Tailnet). */
    downloadUrl: string | null;
  } | null;
  segments: EnrichedSegment[];
  followUps: string[]; // OPEN questions not (yet) turned into a dive
  /** Gap dives that resolved since yesterday — "answered since yesterday". */
  resolvedFollowUps?: ResolvedFollowUp[];
  /** Gap dives submitted but still running — "digging deeper overnight". */
  pendingFollowUps?: string[];
  /** rw-link-lookup-repair: how many article links could not be looked up tonight (absent = all could) */
  linkCheck?: { tried: number; couldNotCheck: number; degraded: boolean };
}

/** Strip tags/citations to email-ready prose. */
function clean(s: string): string {
  return String(s || "")
    .replace(/\[Source[^\]]*\]/gi, "")
    .replace(/\s+/g, " ")
    .replace(/^[-•*\s]+/, "")
    .trim();
}

/** Parse a tagged synthesis into email-ready bullet groups. */
export function parseSynthesisForEmail(
  synthesis: string,
): { keyPoints: string[]; preliminary: string[]; gaps: string[] } {
  const keyPoints: string[] = [], preliminary: string[] = [], gaps: string[] = [];
  for (const raw of String(synthesis || "").split("\n")) {
    const line = raw.trim();
    let m: RegExpMatchArray | null;
    if ((m = line.match(/^\[(?:SOURCED|INFERRED)\]\s*(.+)$/i))) keyPoints.push(clean(m[1]));
    else if ((m = line.match(/^\[UNCERTAIN\]\s*(.+)$/i))) preliminary.push(clean(m[1]));
    else if ((m = line.match(/^\[GAP\]\s*(.+)$/i))) gaps.push(clean(m[1]));
  }
  return { keyPoints, preliminary, gaps };
}

/**
 * Load the enrichment artifact, accepting it only if recent (the digest runs
 * minutes after the podcast). Returns null on missing/stale/unparseable — the
 * caller then omits the section and the email still sends.
 */
export async function loadEnrichment(
  path: string,
  maxAgeMs = 12 * 3600 * 1000,
  now: () => number = Date.now,
): Promise<EmailEnrichment | null> {
  try {
    const data = JSON.parse(await Deno.readTextFile(path)) as EmailEnrichment;
    const age = now() - new Date(data.generatedAt).getTime();
    if (!(age >= 0 && age < maxAgeMs)) return null; // stale → ignore
    return data;
  } catch {
    return null;
  }
}
