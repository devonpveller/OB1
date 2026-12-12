// rwr-fix-link: what the R4 FailureCard may show under "Show details". Server text is never shown as it came: every line of it goes
// through this ALLOW-LIST. A line is kept only if it is, whole, one of the shapes below (a clock time, then a fixed step or outcome
// phrase with numbers only); every other line is left out and only COUNTED ("N lines were left out"). There is no redaction: a line
// is shown whole or not at all, so a name, a path, a key or a sentence a service wrote cannot ride along on an allowed line.
// Adding a shape is a reviewed change to this file (and a case in test/fixlink.test.tsx).
const T = String.raw`\d{2}:\d{2}:\d{2}`;
const GAP = " {1,2}";
export const DETAIL_LINES: RegExp[] = [
  new RegExp(`^${T}${GAP}step \\d{1,2} of \\d{1,2}${GAP}(reading the source|writing the script|recording|mixing|saving the episode|fetching|reading)$`),
  new RegExp(`^${T}${GAP}(stopped; the script was kept|stopped before any audio was made|stopped before anything was changed)$`),
  new RegExp(`^${T}${GAP}queued for retry at \\d{2}:\\d{2}$`),
  new RegExp(`^${T}${GAP}(no answer after \\d{1,3} s|the server answered with status [45]\\d{2}|the connection dropped)$`),
  new RegExp(`^${T}${GAP}\\d{1,4} pages is over the \\d{1,4} page limit for one episode$`),
];

export const MAX_DETAIL_LINES = 50; // lines kept
const MAX_SCAN = 500; // lines looked at (the rest are counted without being read)
const MAX_LINE = 120;

export type SafeDetails = { lines: string[]; omitted: number };

/** The allow-listed lines of some raw log text (a string with newlines, or an array of lines), and how many lines were left out. */
export function safeDetails(raw: string | readonly string[] | null | undefined): SafeDetails {
  if (raw === null || raw === undefined) return { lines: [], omitted: 0 };
  const all = typeof raw === "string" ? raw.slice(0, 200_000).split(/\r?\n/) : raw.slice(0, MAX_SCAN * 4).flatMap((x) => String(x).slice(0, 5000).split(/\r?\n/));
  const lines: string[] = [];
  let omitted = 0;
  all.forEach((l, i) => {
    if (l.trim() === "") return;
    if (i >= MAX_SCAN || lines.length >= MAX_DETAIL_LINES) { omitted++; return; }
    const t = l.replace(/\s+$/, "");
    if (t.length <= MAX_LINE && DETAIL_LINES.some((re) => re.test(t))) lines.push(t);
    else omitted++;
  });
  return { lines, omitted };
}

/** The card's own words (what happened, what happens next): control characters out, blanks folded, bounded. They are the app's words;
 *  a caller never passes a service's text here (Show details is the one door for that). */
export const plainText = (s: unknown, max = 300): string =>
  String(s ?? "").replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
