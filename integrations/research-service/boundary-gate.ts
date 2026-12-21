/**
 * THE GATE of the request boundary (research-workbench rw-boundary-core, plan 09 sections 2-3, PD0a; operator
 * 2026-11-04, D1: "the model proposes, the pure token gate decides; the title template is the fallback").
 *
 * PURE: no I/O, no clock, no randomness, no model. `gate()` is a function of (candidate, evidence snapshot, deny
 * set, lexicon, personal fields) only, so a recorded verdict re-runs to the same verdict (boundary-gate.test.ts).
 *
 * A candidate question is accepted only if ALL hold (section 3.2):
 *   - every token (NFKC, lowercase, [\p{L}\p{N}]+ - the tokeniser prompt-private.ts uses) is in the allow set
 *     FRAME u LEXICON u EVIDENCE, and none is in DENY (DENY always wins);
 *   - every token holding a digit appears in EVIDENCE (numbers are never lexicon words);
 *   - no run of COPY_RUN (4) consecutive tokens is copied from a personal field, unless the same run is on a fetched
 *     public page (a page's own phrase);
 *   - 3-60 tokens and at most 300 characters.
 * EVIDENCE = every token of the public pages fetched for this request (title + text). ENTITIES (shared entity
 * names) are NOT used until PD1 has cleaned them (decision D8).
 * DENY = the owner's identity tokens, every id-shaped token in the item (hex runs >= 8, a token >= 8 long mixing
 * letters and digits: Gmail ids, UUID groups, tracking ids) and every token of a URL in the item that is not one of
 * the request's public links.
 *
 * Also here, because they decide what may leave: link canonicalisation and the private-host list (section 2.3).
 */
import { LEXICON_COUNT, LEXICON_SHA256, LEXICON_SOURCE, LEXICON_WORDS } from "./boundary-lexicon.ts";

/** Bumped on any change to the rules here; every verdict records it. */
// pd0c-1 (rw-boundary-digest round 2): the private-host list gained the meeting / invite / share-link rule (shareLink)
// pd0b-1 (rw-boundary-ideas, 420 reviewer R-F1): a non-public item link's FRAME words are not denied (an unreachable link
// no longer refuses a plain question or the template's frame); ownerGate (an owner's approved question, plan 09 D7)
// pd0b-2 (rw-boundary-ideas round 2, tester T1): DENY entries normalised like a question (denyKeys); a token that is 2-3
// deny entries written together is denied (segmentsIntoDeny); an identity's adjacent parts joined / initialled (identityJoins)
// pd0b-3 (round 3, tester T6 - the coordinator's stopping rule): the confusable skeleton on both sides (skeleton); a
// token containing a 5+ letter identity part or a 6+ letter prefix of one (containsIdentity); initials in any position
// pd0b-4 (round 4, tester T7): the leetspeak digits 3 4 5 7 8 9 in the skeleton; @ $ | ! inside a word read as a letter (tokens)
// pd0b-5 (round 5, reviewer R4-1): tokens() splits on @ $ | ! again; the deny checks read a symbol inside a word BOTH
// as a separator and as its leet letter (deniedIn), and deny when either reading matches
// pd0b-6 (rw-idea-topics-first, operator 2026-12-20 "Relax for topic words", an ALLOW-LIST after test attempt 1): gate()
// takes the OWNER's own topic words (`owned`, from topicGate) as allowed ONLY when they are on the public terms list
// (PUBLIC_TERMS, below) or a year; topicGate judges a topic phrase
export const BOUNDARY_VERSION = "pd0b-6";
export const COPY_RUN = 4;
export const MIN_TOKENS = 3;
export const MAX_TOKENS = 60;
export const MAX_CHARS = 300;
export const MAX_TOPIC_CHARS = 80;

/** Round 2 (tester TF1): THE string the gate judges and the boundary stores - NFKC, then every Default_Ignorable_Code_Point
 *  and every format character (Cf: soft hyphen U+00AD, zero-width U+200B-U+200D, word joiner U+2060, BOM U+FEFF,
 *  bidi marks ...) removed, BEFORE tokenising, so an invisible character can neither split a token past the gate nor
 *  survive into a shared row. NFKC runs again after the strip (a removal can join two halves NFKC composes). */
export function cleanText(s: string): string {
  return String(s ?? "").normalize("NFKC").replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu, "").normalize("NFKC");
}

/** Round 4 (tester T7) + round 5 (reviewer R4-1): a leetspeak SYMBOL between two letters / digits (`d@na`,
 *  `qu|llfeather`, `qu!llfeather`) may stand for a letter - or may be a separator (`dana@home`, `dana!harbor`). The
 *  DENY checks read BOTH ways and deny when either matches (deniedIn); every other use of tokens() - the lexicon and
 *  evidence rules, the stored topic, the template's words - keeps the plain split on the symbol. `$5`, a sentence's
 *  `!` and an EMAIL's @ (one followed by a domain) are never read as letters. Each symbol maps to ONE letter, so the
 *  two readings share character offsets. */
const LEET_SYMBOL: Record<string, string> = { "@": "a", "$": "s", "|": "l", "!": "i" };
const LEET_INSIDE = /(?<=[\p{L}\p{N}])(?:[$|!]|@(?![\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}))+(?=[\p{L}\p{N}])/gu;
const TOKEN_RX = /[\p{L}\p{N}]+/gu;

interface Span { w: string; start: number; end: number }
function spans(s: string): Span[] {
  const out: Span[] = [];
  for (const m of s.matchAll(TOKEN_RX)) out.push({ w: m[0], start: m.index!, end: m.index! + m[0].length });
  return out;
}
const lowered = (s: string) => cleanText(s).toLowerCase();
const leetText = (low: string) => low.replace(LEET_INSIDE, (m) => [...m].map((c) => LEET_SYMBOL[c]).join(""));

export function tokens(s: string): string[] {
  return spans(lowered(s)).map((x) => x.w);
}
/** The leet reading's tokens (a symbol inside a word read as its letter): `d@na` -> `dana`. */
export function leetTokens(s: string): string[] {
  return spans(leetText(lowered(s))).map((x) => x.w);
}

/** Round 2 (tester TF7): DENY matching normalises plurals - a token and a denied token match when their STEMS match:
 *  a trailing "es" after s / x / z / ch / sh, else a trailing "s" (not "ss"), is dropped from words of 4+ letters.
 *  Possessives need nothing more ("Dana's" is the tokens dana + s). Hyphen-, space- or punctuation-joined variants
 *  ("Quill-feather", "Quill feather") are caught by joining 2 or 3 consecutive tokens and matching that too. */
export function stem(w: string): string {
  if (w.length < 4) return w;
  if (/(s|x|z|ch|sh)es$/.test(w)) return w.slice(0, -2);
  if (w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}
export const JOIN_MAX = 3;

/** Round 4 (tester T6, the coordinator's stopping rule 1): THE confusable skeleton every deny comparison uses, on both
 *  sides - a vetted subset of Unicode UTS #39 confusables (confusables.txt, the targets Latin): Cyrillic and Greek
 *  letters that look like a Latin letter (lowercase, and the lowercase of the capitals that do), the small-capital /
 *  IPA Latin look-alikes, and the digits 0 -> o, 1 -> l (and i -> l, below). Fullwidth and other compatibility forms are already folded by
 *  NFKC (cleanText); combining marks are dropped (NFD, then every \p{M}), so an accent cannot hide a name either. */
const CONFUSABLE: Record<string, string> = {
  // Cyrillic
  "\u0430": "a", "\u0432": "b", "\u0435": "e", "\u0451": "e", "\u0450": "e", "\u0454": "e", "\u0456": "l", "\u0457": "l",
  "\u0458": "j", "\u043A": "k", "\u043C": "m", "\u043D": "h", "\u043E": "o", "\u0440": "p", "\u0441": "c", "\u0442": "t",
  "\u0443": "y", "\u0445": "x", "\u0455": "s", "\u04BB": "h", "\u0501": "d", "\u051B": "q", "\u051D": "w", "\u04AF": "y",
  "\u04CF": "l", "\u0475": "v", "\u0461": "w", "\u0491": "r", "\u0433": "r", "\u0434": "d", "\u043F": "n", "\u0438": "u",
  // Greek
  "\u03B1": "a", "\u03B2": "b", "\u03B3": "y", "\u03B5": "e", "\u03B7": "n", "\u03B9": "l", "\u03BA": "k", "\u03BD": "v",
  "\u03BF": "o", "\u03C1": "p", "\u03C4": "t", "\u03C5": "u", "\u03C7": "x", "\u03C9": "w", "\u03F2": "c", "\u03F3": "j",
  "\u03B6": "z", "\u03BC": "u", "\u03C2": "c", "\u03C3": "o",
  // Latin look-alikes and digits
  "\u0131": "l", "\u0237": "j", "\u0251": "a", "\u0261": "g", "\u0269": "l", "\u029F": "l", "\u026A": "l", "\u1D00": "a",
  "\u0280": "r", "\u0274": "n", "\u1D04": "c", "\u1D0F": "o", "\u0299": "b", "\u0262": "g", "\u029C": "h", "\u1D0B": "k",
  "\u1D0D": "m", "\u1D18": "p", "\u1D1B": "t", "\u1D1C": "u", "\u1D20": "v", "\u1D21": "w", "\u028F": "y", "\u1D22": "z",
  "\u00F8": "o", "\u0142": "l", "\u0111": "d", "\u0127": "h", "\u00DF": "ss", "\u00E6": "ae", "\u0153": "oe",
  "0": "o", "1": "l",
  // round 4 (tester T7): the rest of the leetspeak digits (the symbols @ $ | ! are joined into their word by tokens())
  "3": "e", "4": "a", "5": "s", "7": "t", "8": "b", "9": "g",
  // i, l, 1 and their look-alikes are ONE letter here (UTS #39 folds 1 / I / | into l; a leet "qu1llfeather" writes 1
  // for i): the skeleton is only ever compared with another skeleton, so the merge costs nothing but a rare over-deny
  "i": "l",
};
export function skeleton(w: string): string {
  let out = "";
  for (const ch of String(w ?? "").toLowerCase().normalize("NFD").replace(/\p{M}/gu, "")) out += CONFUSABLE[ch] ?? ch;
  return out.normalize("NFC");
}
/** The deny matcher's tokens: the question's own tokens, each through the skeleton. */
const skelTokens = (s: string): string[] => tokens(s).map(skeleton);

/** Round 4 (stopping rule 2): the owner's IDENTITY parts (display name parts, an email's LOCAL part - not its domain),
 *  skeletonised, letters only. denySet attaches them to the set it returns; a hand-built set has none attached, so
 *  every alphabetic part of its entries counts. */
export const IDENTITY_CONTAINS_MIN = 5;   // a token CONTAINING a part this long is denied
export const IDENTITY_PREFIX_MIN = 6;     // a token that is a prefix this long of a part is denied (truncation)
export interface DenyEntries extends ReadonlySet<string> { identityParts?: readonly string[] }
export function identityPartsOf(identity: string[]): string[] {
  const out = new Set<string>();
  for (const s of identity) {
    const c = cleanText(s);
    const local = c.includes("@") ? c.slice(0, c.indexOf("@")) : c;
    for (const p of skelTokens(local)) if (/^\p{L}+$/u.test(p)) out.add(p);
  }
  return [...out];
}
function partsOf(deny: DenyEntries): string[] {
  if (deny.identityParts) return [...deny.identityParts];
  const out = new Set<string>();
  for (const d of deny) for (const p of skelTokens(d)) if (/^\p{L}+$/u.test(p)) out.add(p);
  return [...out];
}

/** Round 3 (tester T1): the DENY entries in ONE normal form - each entry is cleaned and tokenised exactly as a
 *  question is (NFKC, zero-width / soft hyphen / every Cf stripped, lowercased, separators dropped), and both its parts
 *  and its separator-free join are kept, each also by stem. A hand-built set ("Dana Quillfeather") and denySet's own
 *  tokens therefore meet a question token the same way. */
export function denyKeys(deny: ReadonlySet<string>): Set<string> {
  const keys = new Set<string>();
  const put = (w: string) => { if (w) { keys.add(w); keys.add(stem(w)); } };
  for (const d of deny) {
    const parts = skelTokens(d);
    for (const p of parts) put(p);
    if (parts.length > 1) put(parts.join(""));
  }
  return keys;
}

/** Round 3 (tester T1) + round 4 (stopping rule 3): `w` read as deny entries written together with no separator
 *  ("danaquillfeather", "quillfeatherdana"), where an identity part's INITIAL may stand for it in any position
 *  ("quillfeatherd", "qdana", "dquillfeatherq"): 2..SEG_MAX pieces, each a deny key of 2+ characters or one initial,
 *  at least one a key of 3+. */
const SEG_MAX = 4;
function segmentsIntoDeny(w: string, keys: ReadonlySet<string>, initials: ReadonlySet<string>): boolean {
  if (w.length < 3) return false;
  const reach: Array<Map<number, boolean>> = Array.from({ length: w.length + 1 }, () => new Map());
  reach[0].set(0, false);
  for (let i = 0; i < w.length; i++) {
    for (const [n, long] of reach[i]) {
      if (n >= SEG_MAX) continue;
      const step = (j: number, isLong: boolean) => {
        const l = long || isLong;
        if (!reach[j].has(n + 1) || (l && !reach[j].get(n + 1))) reach[j].set(n + 1, l);
      };
      if (initials.has(w[i])) step(i + 1, false);
      for (let j = i + 2; j <= w.length; j++) if (keys.has(w.slice(i, j))) step(j, j - i >= 3);
    }
  }
  for (const [n, long] of reach[w.length]) if (n >= 2 && long) return true;
  return false;
}

/** Round 4 (stopping rule 2): ONE token that CONTAINS an identity part of 5+ letters, or is a 6+ letter prefix of one
 *  (by stem too). Single tokens only: a join of two innocent neighbours ("big rant" for Grant) is not judged this way. */
function containsIdentity(w: string, parts: readonly string[]): boolean {
  for (const s of new Set([w, stem(w)])) {
    for (const p of parts) {
      if (p.length >= IDENTITY_CONTAINS_MIN && s.includes(p)) return true;
      if (s.length >= IDENTITY_PREFIX_MIN && s.length < p.length && p.startsWith(s)) return true;
    }
  }
  return false;
}

/** The indices of `t` that a DENY entry matches: a token itself, or a run of 2-3 tokens whose concatenation does,
 *  each compared by stem - and (round 3, T1) a token or run that is 2-3 deny entries written together. gate(),
 *  ownerGate(), the template and the link-path rule all use this one function, so they deny the same tokens. */
export function deniedIndices(t: string[], deny: DenyEntries): Set<number> {
  const keys = denyKeys(deny);
  const parts = partsOf(deny);
  const initials = new Set(parts.map((p) => p[0]));
  const matches = (s: string) => keys.has(s) || keys.has(stem(s)) || segmentsIntoDeny(s, keys, initials) || segmentsIntoDeny(stem(s), keys, initials);
  const sk = t.map(skeleton);
  const hit = new Set<number>();
  for (let i = 0; i < sk.length; i++) {
    if (containsIdentity(sk[i], parts)) hit.add(i);
    let joined = "";
    for (let n = 0; n < JOIN_MAX && i + n < sk.length; n++) {
      joined += sk[i + n];
      if (matches(joined)) for (let k = i; k <= i + n; k++) hit.add(k);
    }
  }
  return hit;
}

/** Round 5 (reviewer R4-1): THE deny check over a TEXT. Every symbol inside a word is read BOTH ways - as its leet
 *  letter and as a separator - in every combination (`d@na!home`: @ a letter, ! a separator), and deniedIndices runs
 *  over each reading; a hit is mapped back to every plain token it overlaps. Indices are those of tokens(s). Past
 *  LEET_COMBOS_MAX symbols the readings are: all letters, all separators, and each single symbol flipped from each. */
export const LEET_COMBOS_MAX = 8;
export function deniedIn(s: string, deny: DenyEntries): Set<number> {
  const low = lowered(s);
  const plain = spans(low);
  const hit = deniedIndices(plain.map((x) => x.w), deny);
  const pos: number[] = [];
  for (const m of low.matchAll(LEET_INSIDE)) for (let k = 0; k < m[0].length; k++) pos.push(m.index! + k);
  if (!pos.length) return hit;
  const masks: number[][] = [];
  if (pos.length <= LEET_COMBOS_MAX) {
    for (let b = 1; b < 1 << pos.length; b++) masks.push(pos.filter((_p, i) => b & (1 << i)));
  } else {
    masks.push(pos);
    for (const p of pos) { masks.push([p]); masks.push(pos.filter((q) => q !== p)); }
  }
  for (const letters of masks) {
    const chars = [...low.split("")];
    for (const p of letters) chars[p] = LEET_SYMBOL[chars[p]] ?? chars[p];
    const reading = spans(chars.join(""));
    for (const i of deniedIndices(reading.map((x) => x.w), deny)) {
      const { start, end } = reading[i];
      plain.forEach((x, k) => { if (x.start < end && x.end > start) hit.add(k); });
    }
  }
  return hit;
}

/** The frame vocabulary: question and research words a public question may always use (checked in, versioned with
 *  BOUNDARY_VERSION). Every one is also an ordinary common word: none names anything. */
export const FRAME: ReadonlySet<string> = new Set((`
a about above according across after against all also among an analysis and any applied approach approaches are
area areas as aspects assess assessed at available based be been before benefit benefits best between both but by
can case cases cause caused causes change changes characteristics common compare compared comparison conditions
consensus consequences considerations context cost costs could current currently data debate define defined
definition describe described design designs details develop developed development difference differences different
do does done during effect effective effectiveness effects efficacy elsewhere empirical evaluate evaluated evaluation
evidence example examples exist existing experience experiences explain explained explanation extent factors
far findings for found framework frameworks from function functions future general generally given guidance guide
guidelines had has have history how however impact impacts implementation implications important improve in include
includes including influence information into introduction is issue issues it its key kind kinds known latest
lessons less limitations limits literature long main major may mean meaning measure measured measures mechanism
mechanisms method methods might model models more most much need needed new not notable of on one or options other
outcome outcomes over overview particular performance perspective perspectives possible practice practices present
problem problems process processes properties public publicly published purpose quality question questions range
rate rates reason reasons recent recently relate related relationship relationships relative relevant report reported
reports research researched researchers result results review reviews risk risks role says scope several short should
show shown shows similar since so some source sources standard standards state status studies study subject such
summary support supported suggest survey systematic than that the their them then theory there these they this those
through time to today topic toward trade trends trial trials type types typical typically under understand
understanding understood use used uses using value various versus view views was way ways were what when where whether
which while who why widely will with within without work works would year years
`).trim().split(/\s+/));

export interface Lexicon { version: string; source: string; count: number; words: ReadonlySet<string> }

/** The lexicon's word list, LF-joined: a checkout that turned the module's line ends into CRLF (git autocrlf on
 *  Windows) must change neither a word nor the hash. A template literal's cooked value already turns CRLF into LF
 *  (measured: a CRLF copy of boundary-lexicon.ts passes boundary-gate.test.ts); this is the belt to those braces. */
export const lexiconText = (): string => LEXICON_WORDS.replace(/\r/g, "");

let lexiconCache: Lexicon | null = null;
/** The checked-in lexicon (boundary-lexicon.ts). Its version is the sha256 of its words (verified by the tests). */
export function lexicon(): Lexicon {
  if (!lexiconCache) {
    lexiconCache = { version: LEXICON_SHA256, source: LEXICON_SOURCE, count: LEXICON_COUNT, words: new Set(lexiconText().split("\n")) };
  }
  return lexiconCache;
}

export interface PublicPage { url: string; title: string; text: string; sha256: string }
export interface Evidence { pages: PublicPage[] }

export type GateCode = "length" | "denied_token" | "token_not_allowed" | "number_not_in_evidence" | "personal_copy";
export type GateResult = { ok: true } | { ok: false; code: GateCode; tokens: string[] };

const hasDigit = (t: string) => /\p{N}/u.test(t);

function grams(seq: string[], n: number): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i + n <= seq.length; i++) out.add(seq.slice(i, i + n).join(" "));
  return out;
}

/** The evidence as the gate reads it: every token, and every COPY_RUN-gram, of each page's title and text. */
export function evidenceTokens(ev: Evidence): { set: Set<string>; runs: Set<string> } {
  const set = new Set<string>();
  const runs = new Set<string>();
  for (const p of ev.pages) {
    for (const part of [p.title, p.text]) {
      const t = tokens(part);
      for (const w of t) set.add(w);
      for (const g of grams(t, COPY_RUN)) runs.add(g);
    }
  }
  return { set, runs };
}

const NONE: ReadonlySet<string> = new Set();

/** THE GATE (pure). `personal` = the item's personal field texts (titles, bodies, subjects, replies...). `owned`
 *  (rw-idea-topics-first, the ONE operator-approved relaxation): the words of the OWNER's own topic phrase that topicGate
 *  passed - allowed besides FRAME u LEXICON u EVIDENCE only when they are ALSO on the public terms list (or a year): an
 *  allow-list, so an owned word that is on no list is refused here too, whatever topicGate said. Every other rule (DENY,
 *  the length, the 4-gram copy rule) holds unchanged. Empty by default: every caller but the owner's idea path passes nothing. */
export function gate(candidate: string, ev: Evidence, deny: ReadonlySet<string>, lex: Lexicon, personal: string[], owned: ReadonlySet<string> = NONE): GateResult {
  const c = cleanText(candidate).trim();
  const t = tokens(c);
  if (t.length < MIN_TOKENS || t.length > MAX_TOKENS || c.length > MAX_CHARS) return { ok: false, code: "length", tokens: [] };
  const e = evidenceTokens(ev);
  const di = deniedIn(c, deny);
  const denied = t.filter((_w, i) => di.has(i));
  if (denied.length) return { ok: false, code: "denied_token", tokens: [...new Set(denied)] };
  const offList = t.filter((w) => !hasDigit(w) && !FRAME.has(w) && !lex.words.has(w) && !e.set.has(w) && !(owned.has(w) && publicTerms().has(w)));
  if (offList.length) return { ok: false, code: "token_not_allowed", tokens: [...new Set(offList)] };
  const numbers = t.filter((w) => hasDigit(w) && !e.set.has(w) && !(owned.has(w) && (YEAR.test(w) || publicTerms().has(w))));
  if (numbers.length) return { ok: false, code: "number_not_in_evidence", tokens: [...new Set(numbers)] };
  const mine = new Set<string>();
  for (const f of personal) for (const g of grams(tokens(f), COPY_RUN)) mine.add(g);
  const copied = [...grams(t, COPY_RUN)].filter((g) => mine.has(g) && !e.runs.has(g));
  if (copied.length) return { ok: false, code: "personal_copy", tokens: [...new Set(copied.flatMap((g) => g.split(" ")))] };
  return { ok: true };
}

// ── DENY ─────────────────────────────────────────────────────────────────────────────────────
/** An id-shaped token: a hex run of 8 or more, or a token of 8 or more mixing letters and digits. */
export function idShaped(t: string): boolean {
  return /^[0-9a-f]{8,}$/.test(t) || (t.length >= 8 && /\p{N}/u.test(t) && /\p{L}/u.test(t));
}

export interface DenyInput {
  ownerSub: string;
  identity: string[];                 // the owner's identity strings (display name, email, usernames)
  fields: Record<string, string>;     // the personal fields (their id-shaped tokens)
  links: string[];                    // every URL in the item
  publicLinks: string[];              // the request's public links (canonical): their tokens are not denied
  id?: string;                        // the private inlet id
}

/** Round 3 (tester T1): an identity string's ADJACENT parts written together - every run of 2-3 consecutive parts
 *  joined ("danaquillfeather"), and the same with one part cut to its initial ("dquillfeather", "danaq") while another
 *  part of 3+ letters stays whole. deniedIndices also reads a token as deny entries written together in any order; these
 *  add the initialled forms no plain segmentation can reach. */
export function identityJoins(s: string): string[] {
  const parts = tokens(s).filter((p) => /^\p{L}+$/u.test(p));
  const out = new Set<string>();
  for (let i = 0; i < parts.length; i++) {
    for (let n = 2; n <= JOIN_MAX && i + n <= parts.length; n++) {
      const run = parts.slice(i, i + n);
      out.add(run.join(""));
      for (let k = 0; k < run.length; k++) {
        if (run[k].length < 2 || !run.some((p, m) => m !== k && p.length >= 3)) continue;
        out.add(run.map((p, m) => (m === k ? p[0] : p)).join(""));
      }
    }
  }
  return [...out];
}

export function denySet(d: DenyInput): Set<string> & { identityParts: string[] } {
  const out = Object.assign(new Set<string>(), { identityParts: identityPartsOf(d.identity) });
  const add = (s: string) => { for (const w of tokens(s)) out.add(w); };
  add(d.ownerSub);
  for (const s of d.identity) {
    add(s);
    // an email's local part and domain arrive as tokens already; a display name's parts too
    for (const v of identityJoins(s)) out.add(v);
  }
  if (d.id) add(d.id);
  for (const f of Object.values(d.fields)) for (const w of tokens(f)) if (idShaped(w)) out.add(w);
  const pub = new Set(d.publicLinks);
  for (const l of d.links) {
    const canon = canonicalLink(l);
    if ("url" in canon && pub.has(canon.url)) {
      // a public link's own tokens are public, but its query string and fragment were not part of it
      try {
        const u = new URL(l);
        add(u.search);
        add(u.hash);
        add(u.username);
        add(u.password);
      } catch { /* */ }
      continue;
    }
    // rw-boundary-ideas (420 reviewer R-F1): every token of a link that is not one of the request's public links is
    // denied EXCEPT the frame vocabulary - a frame word names nothing, so an unreachable `https://news.example.org/about`
    // in an item no longer refuses "What is known about ..." nor the template's own frame ("what ... about")
    for (const w of tokens(l)) if (!FRAME.has(w)) out.add(w);
  }
  return out;
}

// ── links ────────────────────────────────────────────────────────────────────────────────────
export type LinkRefusal = "not_a_url" | "scheme" | "userinfo" | "private_host" | "token_path" | "id_in_path" | "identity_in_path";

/** decodeURIComponent that never throws (round 2, TF5): null for a malformed escape. */
export function safeDecode(s: string): string | null {
  try { return decodeURIComponent(s); } catch { return null; }
}

/** Round 2 (tester TF3): a public link's PATH goes through the same rules as a question's tokens. The link is refused
 *  when any token of its decoded, cleaned path is id-shaped (`idShaped`: a hex run of 8 or more characters, or a token
 *  of 8 or more characters mixing letters and digits - the threshold, whatever the segment's length) or matches DENY
 *  (identity, the item's own ids, by stem and by joined runs). The host's labels are judged by the id-shaped rule only
 *  (the name is resolved before any fetch, so it must not carry an id; an identity rule there would refuse every host
 *  of the owner's own email domain - "gmail com"); privateHost and the resolver judge where it points. */
export function linkPathRefusal(url: string, deny: ReadonlySet<string>): LinkRefusal | null {
  let u: URL;
  try { u = new URL(url); } catch { return "not_a_url"; }
  const decoded = u.pathname.split("/").map(safeDecode);
  if (decoded.some((x) => x === null)) return "token_path";
  // the host's labels too: a name is looked up (DNS) before any fetch, so an id or identity in it must not leave either
  const t = tokens(decoded.join(" "));
  if (t.some(idShaped) || tokens(u.hostname).some(idShaped)) return "id_in_path";
  if (deniedIn(decoded.join(" "), deny).size) return "identity_in_path";
  return null;
}

/** The private-host list (versioned with BOUNDARY_VERSION): a URL here is never public. */
const PRIVATE_HOST_SUFFIXES = [".ts.net", ".local", ".internal", ".lan", ".home.arpa", ".localhost", ".openbrain", ".ai-stack"];
const GOOGLE_PRIVATE_PATHS = /^\/(mail|calendar|drive|docs|document|spreadsheets|presentation|forms|u\/\d+)(\/|$)/i;
const TOKEN_SEGMENT = /^(unsubscribe|unsub|manage|preferences?|email-preferences|subscription|subscriptions|optout|opt-out|view-in-browser|webversion|web-version|viewonline|track|click)$/i;

function ipv4Private(h: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

/** Round 2 (tester TF6): the wildcard-DNS services that turn a name into any address (127.0.0.1.nip.io ...) - the same
 *  list as intake-fetch.ts WILDCARD_DNS (boundary-gate.test.ts checks they agree; this module imports nothing but the
 *  lexicon). The names are refused here; what any OTHER name resolves to is judged at fetch time (boundary.ts). */
export const WILDCARD_DNS = [
  "nip.io", "sslip.io", "xip.io", "traefik.me", "localtest.me", "lvh.me", "vcap.me",
  "lacolhost.com", "fbi.com", "readme.localtest.me", "1u.ms", "nip.direct",
];

export function privateHost(u: URL): boolean {
  const h = u.hostname.toLowerCase().replace(/\.+$/, "");
  if (WILDCARD_DNS.some((w) => h === w || h.endsWith("." + w))) return true;
  if (/^[0-9.]+$/.test(h) && !/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(h)) return true;   // a numeric host form
  if (!h.includes(".")) return true;                     // localhost, a container name, a bare host
  if (h.startsWith("[")) return true;                    // any IPv6 literal: never a public link here
  if (ipv4Private(h)) return true;
  if (h === "mail.google.com" || h.startsWith("accounts.") || h === "myaccount.google.com") return true;
  if ((h === "google.com" || h.endsWith(".google.com")) && GOOGLE_PRIVATE_PATHS.test(u.pathname)) return true;
  if (shareLink(h, u.pathname)) return true;
  return PRIVATE_HOST_SUFFIXES.some((s) => h === s.slice(1) || h.endsWith(s));
}

// ── rw-boundary-digest round 2 (tester F1): meeting, invite and share links ────────────────────────
// A link that opens a MEETING, a shared FILE or a personal page is the user's, not a public page: its code (a Meet
// code is letters and hyphens - not id-shaped) would become a shared job, a shared sources.url and a second user's
// read. Rules first, lists for the hosts no rule reaches. Versioned with BOUNDARY_VERSION; a URL here is never public.
/** Hosts whose EVERY page is the user's (meeting rooms, file drops, personal pages, booking pages, workspace apps). */
const SHARE_HOSTS = [
  "meet.google.com", "drive.google.com", "docs.google.com", "sites.google.com", "calendar.google.com", "chat.google.com",
  "hangouts.google.com", "keep.google.com", "photos.google.com", "contacts.google.com", "classroom.google.com",
  "jamboard.google.com", "script.google.com", "lookerstudio.google.com", "datastudio.google.com", "groups.google.com",
  "forms.gle", "goo.gl", "photos.app.goo.gl", "meet.goto.com", "global.gotomeeting.com", "app.gotomeeting.com", "gotomeet.me",
  "whereby.com", "meet.jit.si", "teams.live.com", "chime.aws", "bluejeans.com",
  "dl.dropboxusercontent.com", "1drv.ms", "onedrive.live.com", "we.tl", "wetransfer.com", "mega.nz", "drive.proton.me",
  "docsend.com", "icloud.com", "www.icloud.com", "forms.office.com", "forms.microsoft.com", "calendly.com", "cal.com",
  "notion.site", "docs.zoho.com", "docs.zoho.eu", "workdrive.zoho.com", "workdrive.zoho.eu", "sharepoint.com",
];
/** Host suffixes whose every page is the user's (tenant subdomains). */
const SHARE_SUFFIXES = [".sharepoint.com", ".notion.site", ".slack.com", ".my.webex.com", ".whereby.com"];
/** host (suffix match) + a path that is a meeting / share / file / invite. */
const SHARE_PATHS: Array<[string, RegExp]> = [
  ["zoom.us", /^\/(j|my|w|s|wc|rec|meeting|webinar)\//i], ["zoom.com", /^\/(j|my|w|s|wc|rec|meeting|webinar)\//i],
  ["zoomgov.com", /^\/(j|my|w|s|wc|rec)\//i],
  ["teams.microsoft.com", /^\/(l\/(meetup-join|meetup|chat|channel|team|file|message|entity)|meet)\b/i],
  ["webex.com", /^\/(meet|join|wbxmjs|m|webappng|mw3300)\b/i],
  ["gotomeeting.com", /^\/(join|meeting)\b/i], ["goto.com", /^\/(join|meeting)\b/i],
  ["dropbox.com", /^\/(s|scl|sh|t|l|request|transfer|preview)\//i], ["box.com", /^\/(s|file|folder|v|notes)\//i],
  ["airtable.com", /^\/(shr|app|embed|invite)/i], ["notion.so", /^\/./], ["figma.com", /^\/(file|design|board|proto|deck|slides)\//i],
  ["miro.com", /^\/(app|welcomeonboard)\//i], ["loom.com", /^\/(share|embed)\//i], ["trello.com", /^\/(b|c|invite)\//i],
  ["discord.gg", /^\/./], ["discord.com", /^\/invite\//i], ["zoho.com", /^\/(file|folder|meeting|meet)\b/i],
  ["office.com", /^\/(r|x|w|p|o|e)\//i], ["live.com", /^\/(redir|embed|edit)\b/i],
];
/** A path segment that hands out access (the rule for the hosts no list reaches): a share / invite / join segment
 *  followed by another segment, or a Meet-shaped code (xxx-xxxx-xxx). */
const SHARE_SEGMENT = /^(share|shared|sharing|invite|invitation|join|meeting|meetings|meetup-join)$/i;
const MEET_CODE = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/i;

export function shareLink(host: string, path: string): boolean {
  const h = host.toLowerCase().replace(/\.+$/, "");
  const bare = h.replace(/^www\./, "");
  if (SHARE_HOSTS.includes(h) || SHARE_HOSTS.includes(bare)) return true;
  if (SHARE_SUFFIXES.some((s) => h.endsWith(s))) return true;
  // a meeting host by its first label (meet.<anything>, meeting(s).<anything>, join.<anything>)
  if (/^(meet|meeting|meetings|join|video|conference|conf)\./.test(bare)) return true;
  for (const [suffix, rx] of SHARE_PATHS) if ((bare === suffix || bare.endsWith("." + suffix)) && rx.test(path)) return true;
  // Google's own share shapes on any google host: /file/, /open (?id= is dropped with the query), /folders/, /share
  if ((bare === "google.com" || bare.endsWith(".google.com")) && /^\/(file|open|folders|uc|share|a\/[^/]+\/(file|open))(\/|$)/i.test(path)) return true;
  const segs = path.split("/").filter(Boolean).map((x) => safeDecode(x) ?? x);
  for (let i = 0; i < segs.length; i++) {
    if (MEET_CODE.test(segs[i])) return true;
    if (SHARE_SEGMENT.test(segs[i]) && i + 1 < segs.length) return true;
    if (/\.ics$/i.test(segs[i])) return true;   // a calendar file
  }
  return false;
}

/** A path that carries a per-recipient token (unsubscribe, preferences, view-in-browser, `/p/<token>`, a segment
 *  of more than 40 hex / base64 characters). */
export function tokenPath(u: URL): boolean {
  const segs = u.pathname.split("/").filter(Boolean);
  for (let i = 0; i < segs.length; i++) {
    const s = safeDecode(segs[i]);
    if (s === null) return true;   // round 2 (TF5): a malformed percent-encoding is no public link
    if (TOKEN_SEGMENT.test(s)) return true;
    if (s.toLowerCase() === "p" && i + 1 < segs.length) return true;
    if (s.length > 40 && /^[A-Za-z0-9+/=_-]+$/.test(s)) return true;
  }
  return false;
}

/** Canonical public form of a link: http(s), no userinfo, no query string, no fragment, lowercase host, no default
 *  port. A refusal names why. The query string is DROPPED: a link that only works with it is not public (its fetch
 *  without the query then fails and the link is dropped). */
export function canonicalLink(raw: string): { url: string } | { refused: LinkRefusal } {
  let u: URL;
  try { u = new URL(cleanText(String(raw ?? "")).trim()); } catch { return { refused: "not_a_url" }; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { refused: "scheme" };
  if (u.username || u.password) return { refused: "userinfo" };
  if (privateHost(u)) return { refused: "private_host" };
  if (tokenPath(u)) return { refused: "token_path" };
  const port = u.port && !((u.protocol === "http:" && u.port === "80") || (u.protocol === "https:" && u.port === "443")) ? `:${u.port}` : "";
  return { url: `${u.protocol}//${u.hostname.toLowerCase()}${port}${u.pathname || "/"}` };
}

// ── the fallback ─────────────────────────────────────────────────────────────────────────────
/** The template from a fetched page's title with DENY tokens removed (section 3.2 step 4); null when nothing is left. */
export function templateQuestion(title: string, deny: ReadonlySet<string>): { question: string; topic: string } | null {
  const kept: string[] = [];
  const frameLen = tokens("What is publicly known about").length;
  const tt = tokens(title);
  const di = deniedIn(title, deny);
  for (const [i, w] of tt.entries()) {
    if (di.has(i)) continue;
    if (kept.length + frameLen >= MAX_TOKENS) break;
    const next = [...kept, w].join(" ");
    if (`What is publicly known about "${next}"?`.length > MAX_CHARS) break;
    kept.push(w);
  }
  if (!kept.length) return null;
  const t = kept.join(" ");
  return { question: `What is publicly known about "${t}"?`, topic: t.slice(0, MAX_TOPIC_CHARS).trim() };
}

/** rw-boundary-ideas (plan 09 D7): THE OWNER'S approved question on an idea that could not be phrased. The owner
 *  consents to its words, so the lexicon / evidence / copy rules do not apply - but the identity deny list does, and so
 *  do ids and the length rule: a DENY token (the owner's identity, the item's ids, a non-public link's words) or an
 *  id-shaped token anywhere refuses it. PURE, like gate(). */
export function ownerGate(candidate: string, deny: ReadonlySet<string>): GateResult {
  const c = cleanText(candidate).trim();
  const t = tokens(c);
  if (t.length < MIN_TOKENS || t.length > MAX_TOKENS || c.length > MAX_CHARS) return { ok: false, code: "length", tokens: [] };
  const di = deniedIn(c, deny);
  const denied = t.filter((w, i) => di.has(i) || idShaped(w));
  if (denied.length) return { ok: false, code: "denied_token", tokens: [...new Set(denied)] };
  return { ok: true };
}

/** A topic label for an accepted model question: its own (gate-passed) tokens, at most 80 characters. */
export function topicOf(question: string): string {
  const t = tokens(question).join(" ");
  return t.length <= MAX_TOPIC_CHARS ? t : t.slice(0, MAX_TOPIC_CHARS).replace(/\s+\S*$/, "");
}

// ── rw-idea-topics-first: THE OWNER'S TOPIC PHRASE (operator 2026-12-20, "Relax for topic words") ──────────────────────
/** A topic phrase is a subject, not a sentence: at most this many words (and MAX_TOPIC_CHARS characters). */
export const MAX_TOPIC_WORDS = 4;
/** The one number a topic may hold: a year. */
export const YEAR = /^(1[89]|20)\d\d$/;
export type TopicCode =
  | "length" | "sentence" | "denied_token" | "email" | "handle" | "url_path" | "address" | "person_name" | "number"
  | "token_not_allowed" | "personal_copy";
export type TopicResult = { ok: true; topic: string; owned: Set<string> } | { ok: false; code: TopicCode; tokens: string[] };

const EMAIL_RX = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
const HANDLE_RX = /(?:^|[^\p{L}\p{N}.])@([\p{L}\p{N}_.-]+)/gu;
const URLISH_RX = /\b(?:https?:\/\/|www\.)[^\s<>"'`)\]]+/giu;
const STREET = "street|st|avenue|ave|road|rd|lane|ln|boulevard|blvd|drive|dr|court|ct|place|pl|way|terrace|parkway|pkwy|highway|hwy|crescent|close|square|sq|apt|apartment|suite|unit|floor";
const ADDRESS_RX = new RegExp(`\\b\\d{1,6}[a-z]?\\s+(?:[\\p{L}'-]+\\s+){0,3}(?:${STREET})\\b\\.?|\\b(?:apt|apartment|suite|unit)\\s*#?\\s*\\d+\\b|\\b(?:po|p\\.o\\.)\\s*box\\s*\\d+`, "giu");
const HONORIFIC = /^(mr|mrs|ms|miss|mx|dr|prof|sir|madam|dame|lord|lady|rev|fr|sr|jr)$/i;
const RELATION = /^(friend|wife|husband|partner|boss|colleague|coworker|son|daughter|mother|father|mom|mum|dad|brother|sister|uncle|aunt|cousin|neighbour|neighbor|manager|client|landlord|grandma|grandpa|grandmother|grandfather|niece|nephew|girlfriend|boyfriend|fiance|fiancee|kid|child|baby)$/i;
const SPEECH = /^(said|says|told|tells|asked|asks|emailed|called|texted|wrote|wants|thinks|met|messaged|replied|mentioned|suggested)$/i;
const TITLE_CASE = /^\p{Lu}\p{Ll}+$/u;

/** What the note says about its own words: every token of an email, a handle, a URL, a street address and a word that
 *  reads as a PERSON'S NAME there. PURE. Name rules (conservative; a false hit only refuses a topic, which then falls back
 *  to the private run): a Title-case word off the lexicon after an honorific (Dr Smith), a relation (my friend Marisol)
 *  or a speech verb (told Marisol), before a speech verb (Marisol said) or a possessive (Marisol's), and every word of a
 *  run of 2+ Title-case words off the lexicon (Marisol Featherstone). */
export function noteFacts(personal: string[], lex: Lexicon): { email: Set<string>; handle: Set<string>; url: Set<string>; address: Set<string>; name: Set<string>; words: Set<string> } {
  const f = { email: new Set<string>(), handle: new Set<string>(), url: new Set<string>(), address: new Set<string>(), name: new Set<string>(), words: new Set<string>() };
  const off = (w: string) => { const l = w.toLowerCase(); return !FRAME.has(l) && !lex.words.has(l); };
  for (const raw of personal) {
    const s = cleanText(raw);
    for (const w of tokens(s)) f.words.add(w);
    for (const m of s.matchAll(EMAIL_RX)) for (const w of tokens(m[0])) f.email.add(w);
    for (const m of s.matchAll(HANDLE_RX)) for (const w of tokens(m[1])) f.handle.add(w);
    for (const m of s.matchAll(URLISH_RX)) for (const w of tokens(m[0])) f.url.add(w);
    for (const m of s.matchAll(ADDRESS_RX)) for (const w of tokens(m[0])) if (!FRAME.has(w)) f.address.add(w);
    // names: on the note as written (case kept), word by word
    const ws = [...s.matchAll(/[\p{L}\p{N}]+(?:['’]s\b)?/gu)].map((m) => m[0]);
    const bare = (w: string) => w.replace(/['’]s$/, "");
    for (let i = 0; i < ws.length; i++) {
      const w = bare(ws[i]);
      if (!TITLE_CASE.test(w) || !off(w)) continue;
      const prev = ws[i - 1] ? bare(ws[i - 1]) : "", next = ws[i + 1] ? bare(ws[i + 1]) : "";
      const run = (TITLE_CASE.test(prev) && off(prev)) || (TITLE_CASE.test(next) && off(next));
      if (HONORIFIC.test(prev) || RELATION.test(prev) || SPEECH.test(prev) || SPEECH.test(next) || /['’]s$/.test(ws[i]) || run) {
        f.name.add(w.toLowerCase());
      }
    }
  }
  return f;
}

/** rw-idea-topics-first: THE TOPIC GATE (pure). A topic phrase the local model found in the OWNER's own idea may carry
 *  words beyond the lexicon and the link evidence ONLY from the curated public terms list (PUBLIC_TERMS_WORDS: tools,
 *  products, technical terms) or a year - the ONE relaxation the operator approved (2026-12-20), as an ALLOW-LIST - when
 *  `relax` is true, which only the owner's own idea, for the search egress, ever sets (boundary.ts ownerRelaxation).
 *  Such a word must also be the note's own word (never invented). Accepted risk: a lexicon word that is also a name
 *  ("rose", "hope") leaves like any common word. Still refused, relax or not (belt and braces on top of the allow-list): more than MAX_TOPIC_WORDS
 *  words or any sentence punctuation (a sentence); a DENY token; an email, a handle, a URL or a URL path, a street
 *  address; a word that reads as a person's name in the note (noteFacts); a number other than a year; a run of
 *  COPY_RUN words copied from the note. `owned` = the off-list words the phrase was allowed (they pass gate() for the
 *  question formed from this topic, and only for it). */
export function topicGate(phrase: string, ev: Evidence, deny: ReadonlySet<string>, lex: Lexicon, personal: string[], relax: boolean,
  facts = noteFacts(personal, lex)): TopicResult {
  const c = cleanText(String(phrase ?? "")).replace(/\s+/g, " ").trim();
  if (!c || c.length > MAX_TOPIC_CHARS) return { ok: false, code: "length", tokens: [] };
  if (/@/.test(c)) return { ok: false, code: /[\p{L}\p{N}]@[\p{L}\p{N}-]+\./u.test(c) ? "email" : "handle", tokens: [] };
  if (/[/\\]|:\/\/|\bwww\./i.test(c)) return { ok: false, code: "url_path", tokens: [] };
  if (/[.!?;:,"“”()[\]{}]/.test(c)) return { ok: false, code: "sentence", tokens: [] };
  const t = tokens(c);
  if (!t.length) return { ok: false, code: "length", tokens: [] };
  if (t.length > MAX_TOPIC_WORDS) return { ok: false, code: "sentence", tokens: [] };
  const di = deniedIn(c, deny);
  const denied = t.filter((_w, i) => di.has(i));
  if (denied.length) return { ok: false, code: "denied_token", tokens: [...new Set(denied)] };
  const numbers = t.filter((w) => hasDigit(w) && !YEAR.test(w));
  if (numbers.length) return { ok: false, code: "number", tokens: [...new Set(numbers)] };
  for (const [code, set] of [["person_name", facts.name], ["email", facts.email], ["handle", facts.handle], ["address", facts.address]] as const) {
    const hit = t.filter((w) => set.has(w));
    if (hit.length) return { ok: false, code, tokens: [...new Set(hit)] };
  }
  // two Title-case words off every list, side by side, as the model wrote them: a name it did not copy from the note
  const raw = c.split(/\s+/);
  for (let i = 0; i + 1 < raw.length; i++) {
    const a = raw[i], b = raw[i + 1];
    if (TITLE_CASE.test(a) && TITLE_CASE.test(b) && !lex.words.has(a.toLowerCase()) && !lex.words.has(b.toLowerCase()) && !FRAME.has(a.toLowerCase()) && !FRAME.has(b.toLowerCase())) {
      return { ok: false, code: "person_name", tokens: [a.toLowerCase(), b.toLowerCase()] };
    }
  }
  const e = evidenceTokens(ev);
  const offList = t.filter((w) => !FRAME.has(w) && !lex.words.has(w) && !e.set.has(w));
  if (offList.some((w) => facts.url.has(w))) return { ok: false, code: "url_path", tokens: [...new Set(offList.filter((w) => facts.url.has(w)))] };
  // THE ALLOW-LIST (coordinator ruling after test attempt 1): a word off the lexicon and the link evidence may leave only
  // when it is on the public terms list (or a year) AND is the note's own word; every other word is refused, whatever its
  // shape - a name, a spelled-out email, a handle, a street, a codename are refused by being on no list
  const terms = publicTerms();
  const notAllowed = offList.filter((w) => !relax || !facts.words.has(w) || !(terms.has(w) || YEAR.test(w)));
  if (notAllowed.length) return { ok: false, code: "token_not_allowed", tokens: [...new Set(notAllowed)] };
  const mine = new Set<string>();
  for (const f of personal) for (const g of grams(tokens(f), COPY_RUN)) mine.add(g);
  const copied = [...grams(t, COPY_RUN)].filter((g) => mine.has(g) && !e.runs.has(g));
  if (copied.length) return { ok: false, code: "personal_copy", tokens: [...new Set(copied.flatMap((g) => g.split(" ")))] };
  return { ok: true, topic: t.join(" "), owned: new Set(relax ? offList : []) };
}

// ── rw-idea-topics-first: THE PUBLIC TERMS LIST ─────────────────────────────────────────────────────────────────────────
// rw-idea-topics-first (operator 2026-12-20, "Relax for topic words"; coordinator ruling after test attempt 1: an ALLOW-LIST,
// never shape detection). THE PUBLIC TERMS LIST: well-known products, tools, formats and technical terms that are NOT in the
// gate's lexicon (boundary-lexicon.ts: SCOWL common English, no proper nouns) and that the owner's own idea may carry into a
// search question. Curated by hand for this repository (no third-party source, no licence notice needed); single lowercase
// [a-z0-9] tokens; nothing here is a person's given or family name (terms that double as names - julia, lora, haskell, perl,
// scala, jenkins, django, hugo, loki - were left OUT on purpose; public-terms-2 (review 1): cassandra, poe and arduino too). A change is a reviewed commit: bump PUBLIC_TERMS_VERSION, and
// boundary-topics.test.ts re-checks the sha256 and the count. Kept HERE, beside FRAME, so the gate module stays pure and
// self-contained (boundary-gate.test.ts: its only import is the lexicon).
export const PUBLIC_TERMS_VERSION = "public-terms-2";
export const PUBLIC_TERMS_COUNT = 172;
/** sha256 of the terms joined with "
" (sorted, unique). */
export const PUBLIC_TERMS_SHA256 = "baabe601f703a4143049a9ea8d04bd4cc0fae6d6fcb59ed7d4d2103000627a31";
export const PUBLIC_TERMS_WORDS = `
3d abs ansible anthropic apache api apis archlinux bitbucket bluetooth btrfs caddy centos chatgpt chromeos clickhouse
clojure cnc cobol conda containerd cplusplus cpu cpus csharp csv debian deno dhcp dns docker elasticsearch
embeddings esp32 esp8266 ethernet ev evs ext4 forgejo fortran freebsd ftp git gitea github gitlab golang
gpt gpu gpus grafana graphql grpc haproxy hdd hdmi homeassistant http https huggingface hyperv imap influxdb
ios ipados ipv4 ipv6 iscsi javascript json jupyter k8s keras kotlin kubernetes kvm ldap lidar lifepo4
linux litellm llm llms lorawan lxc lxd macos mariadb matlab memcached mistral mongodb mppt mqtt mysql
nextjs nfs nginx nodejs nodered nosql npm numpy nvme oauth ollama openai openbsd openhab opensearch opensuse
openvpn pcie petg pgvector php pla pnpm podman postgres postgresql prometheus proxmox pytorch qemu redis rhel
saml sata scipy sftp smb smtp sql sqlite ssd ssds ssh ssl tailscale tensorflow terraform timescaledb
tls toml tpu traefik truenas ubuntu unraid usb virtualbox vite vlan vllm vmware vpn vram vue
wasm webassembly webpack wifi wireguard xen xml yaml zerotier zfs zigbee zwave
`;

let termsCache: ReadonlySet<string> | null = null;
/** The public terms list (PUBLIC_TERMS, below), as a set. */
export function publicTerms(): ReadonlySet<string> {
  if (!termsCache) termsCache = new Set(PUBLIC_TERMS_WORDS.split(/\s+/).filter(Boolean));
  return termsCache;
}
