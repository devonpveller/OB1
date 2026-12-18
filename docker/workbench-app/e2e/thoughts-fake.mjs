// A fake of the workbench's own-thoughts search (rwr-own-thoughts-search-api, used by the Ctrl+K overlay of rwr-search): the vitest suite
// (test/search.test.tsx) and the e2e stub (e2e/search.stub.mjs) both drive THIS one, so the two cannot drift. It copies the real route
// (OB1/docker/workbench/src/contracts/routes/own_thoughts.ts, repo/own_thoughts.ts, identity/own_thoughts.ts):
//   - GET /contract/own-thoughts/search?q=&limit=  the signed-in person's OWN thoughts only (the database function filters user_id = the
//     identity seam's subject; no parameter names a subject): newest first, text match (case-insensitive, the query's own characters literal);
//     q under 2 characters is 400; limit 1..50 (default 25);
//   - the answer is { private: true, query, results: [{kind:"thought", id, title, snippet, state:"current", lifecycle:null, page_class:null, date,
//     private:true, marker:"private to you", source?}] } (slot 818, rwr-search-source: `source` is the capture app label, present ONLY when the thought
//     records one: plain text, highlight markers and control characters removed, at most 60 characters; blank or absent = no key at all): no count, no total, no nested field; the snippet carries the inert <<HL>> markers around the
//     match, and a marker a thought holds in its own text is removed first (a thought cannot forge a highlight);
//   - B asking for words only A's thought holds gets the answer for no words at all: an empty list;
//   - a service key, an on-behalf caller or no identity (who === null) is refused 403 / 401 and nothing is read;
//   - Cache-Control: no-store, private.
// The fake is not the server: the server's own isolation is its lab's (run-own-thoughts-tests.ps1, run-search-overlay-tests.ps1).
export const MARKER = "private to you";
const HL_OPEN = "<<HL>>", HL_CLOSE = "<</HL>>";
const strip = (s) => s.split(HL_OPEN).join("").split(HL_CLOSE).join("");
const SNIPPET = 300;
// the route's sourceLabel (routes/own_thoughts.ts): a string, zero-width and bidi characters, markers and control characters out, 60 code points, '' when no visible character
const SOURCE_BLANKISH = /[\u0085\u00ad\u034f\u061c\u115f\u1160\u180e\u2800\u3164\ufe0f\uffa0\u{e0000}-\u{e007f}]/gu;
const SOURCE_VISIBLE = /[\p{L}\p{N}\p{P}\p{S}]/u;
export const sourceLabel = (v) => {
  if (typeof v !== "string") return "";
  const s = strip(v.replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, "").replace(/[\u0000-\u001f\u007f]+/g, " ")).replace(/^ +| +$/g, "");
  const cut = Array.from(s).slice(0, 60).join("").trim(); // cut first, then decide (same order as the route)
  return SOURCE_VISIBLE.test(cut.replace(SOURCE_BLANKISH, "")) ? cut : "";
};
const snippetOf = (src, q) => {
  const text = strip(src);
  const at = text.toLowerCase().indexOf(q.toLowerCase());
  if (at < 0) return text.slice(0, SNIPPET);
  const from = Math.max(0, at - Math.floor((SNIPPET - q.length) / 2));
  const to = Math.min(text.length, from + SNIPPET);
  const a = at - from, b = a + q.length, w = text.slice(from, to);
  return `${from > 0 ? "\u2026" : ""}${w.slice(0, a)}${HL_OPEN}${w.slice(a, b)}${HL_CLOSE}${w.slice(b)}${to < text.length ? "\u2026" : ""}`;
};

export function createThoughtsFake({ now = () => Date.now() } = {}) {
  let rows, seq;
  const reset = () => { rows = []; seq = 4700; };
  reset();
  // plant(owner sub, text, source?): a thought of that person's, optionally captured from an app (metadata.source: any JSON value; the database
  // function returns it only when it is a string)
  const plant = (owner, text, source = null) => { rows.push({ id: String(++seq), owner, text, source, at: new Date(now() - rows.length * 60_000).toISOString() }); return String(seq); };
  const err = (status, error) => ({ status, body: { error }, headers: { "cache-control": "no-store, private" } });
  // handle(who, method, url): who = { sub } | null
  function handle(who, method, url) {
    const u = new URL(url, "http://x");
    if (u.pathname !== "/workbench/contract/own-thoughts/search") return null;
    if (method !== "GET") return err(405, "method not allowed");
    if (!who || !who.sub) return err(403, "your own thoughts are searched for a signed-in person only");
    const q = (u.searchParams.get("q") ?? "").trim().slice(0, 200);
    if (q.length < 2) return err(400, "q needs at least 2 characters");
    const n = Math.min(50, Math.max(1, parseInt(u.searchParams.get("limit") ?? "", 10) || 25));
    const found = rows.filter((r) => r.owner === who.sub && r.owner !== "" && r.text.toLowerCase().includes(q.toLowerCase()))
      .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, n);
    return {
      status: 200, headers: { "cache-control": "no-store, private" },
      body: {
        private: true, query: q,
        results: found.map((r) => ({
          kind: "thought", id: r.id, title: strip(r.text.split("\n")[0]).slice(0, 120), snippet: snippetOf(r.text.slice(0, 600), q), state: "current", lifecycle: null,
          page_class: null, date: r.at, private: true, marker: MARKER, ...(sourceLabel(r.source) ? { source: sourceLabel(r.source) } : {}),
        })),
      },
    };
  }
  return { handle, reset, plant, rows: () => rows.map((r) => ({ ...r })) };
}
