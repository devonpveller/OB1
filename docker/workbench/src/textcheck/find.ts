// THE TEXT CHECK (rw-research-text-check; operator 2026-12-22): which parts of a person's own text are private details, found
// with fixed rules on this server before the text becomes internet searches. Pure: no I/O, no model, no clock.
//
// The contract (what is covered, with examples, and what is not) is contract.ts; the words the rules are made of are vocab.ts; the
// lists it is measured on are fixtures/. It does NOT find everything (measured in findings/rw-research-text-check.md), so nothing that
// shows its result may say that it does.
//
// What tells a private person's name from a public one: a CLUE (my neighbour X, I told X, Mrs X, a signature, a label, the
// signed-in person's own name) or another private detail in the same sentence. A name without a clue stays: measured, taking
// every full name out opened the window on 20 to 38 of 100 ordinary texts.
//
// Speed: every repeat below is bounded, so the time grows with the text's length only, and rule.ts refuses a text longer than the
// doors can send. Every pattern is one object, made here once and run with exec(): matchAll() makes a copy for every call, whose
// compiled form the engine forgets after a few garbage collections, so that a look after a quiet spell cost half a second. rule.ts
// has every pattern built (`heat`) before it looks at a text, outside the time a look may take.
import { words as WORDS } from "./words.ts";
import * as V from "./vocab.ts";

export type Kind = "address" | "postcode" | "email" | "phone" | "id" | "url" | "birthdate" | "name";
export interface Part { start: number; end: number; kind: Kind }
export interface Opts { ownName?: string; also?: readonly string[]; found?: string[]; late?: () => boolean }
/** Thrown when `late()` says so between two patterns: an unfinished look is never an answer. */
export class TooSlow extends Error {}

// ── patterns ──
// Written with \p{L}, \p{Lu}, \p{Ll} and the flag i, and turned into something the engine builds fast: a pattern with both the flag i
// and \p{L} takes it up to 0.4 s, and all of them together took 5 s. So the patterns read a copy of the text (`viewOf`) that knows
// only the first 256 characters: any other capital stands there as "À", any other letter as "à", any other sign as "¦". Then "a
// letter" is five ranges, and the engine needs one form of each pattern, not a second one for texts with wider characters. A pattern
// with the flag i reads that copy in small letters. The copies are as long as the text, so places are the same, and `each` hands on
// the text itself. (So "Łódź" and "Šódź" look alike to a pattern; no rule depends on telling them apart.)
const ALL: RegExp[] = [], SMALL = new WeakSet<RegExp>();
const K = (rx: RegExp): RegExp => { ALL.push(rx); return rx; };              // as it is: for short texts of our own (an address, one name)
const LU = "A-ZÀ-ÖØ-Þ", LL = "a-zß-öø-ÿ";
const stand = new Map<string, string>();
function standIn(c: string): string {
  if (c <= "ÿ") return c;
  let to = stand.get(c);
  if (to === undefined) {
    to = c === "€" ? "¤" : /[\p{Lu}\p{Lt}]/u.test(c) ? "À" : /[\p{L}\p{M}]/u.test(c) ? "à" : "¦";
    if (stand.size < 20_000) stand.set(c, to);
  }
  return to;
}
function viewOf(s: string): string {
  if (!/[^\0-ÿ]/.test(s)) return s;
  let v = "";
  for (let i = 0; i < s.length; i++) v += standIn(s[i]);
  return v;
}
function R(src: string, flags = "gu"): RegExp {
  const small = flags.includes("i");
  let out = "", set = false;
  for (let k = 0; k < src.length; k++) {
    const c = src[k];
    if (c === "\\") {
      const name = /^\\p\{(\w+)\}/.exec(src.slice(k, k + 8));
      if (!name) { out += c + src[++k]; continue; }
      const ranges = name[1] === "M" ? "" : name[1] === "N" ? "0-9" : small ? LL : name[1] === "Lu" ? LU : name[1] === "Ll" ? LL : LU + LL;
      if (!set && !ranges) throw new Error("\\p{M} outside a set"); // it is a small letter in the view
      out += set ? ranges : `[${ranges}]`;
      k += name[0].length - 1;
      continue;
    }
    if (c === "[" && !set) set = true; else if (c === "]") set = false;
    out += small ? standIn(c.toLowerCase()) : standIn(c);
  }
  const rx = K(new RegExp(out, "g"));
  if (small) SMALL.add(rx);
  return rx;
}
const P = (rx: RegExp) => R(rx.source, rx.flags);
// run three times: the engine builds a pattern at the first use, and its fast form at the second
const SAMPLE = "Mr A, 1 B St";
/** Runs every pattern on a tiny text, so that each is compiled when a person's text comes. A generator: the caller lets others in
 *  between when it takes long. Costs well under a millisecond when all are still compiled. */
export function* heat(): Generator<void> {
  for (const rx of ALL) {
    for (let i = 0; i < 3; i++) { rx.lastIndex = 0; rx.exec(SAMPLE); }
    rx.lastIndex = 0;
    yield;
  }
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&").replace(/'/g, "'").replace(/ /g, " {1,2}");
/** An alternation, the longest first, so that "born on" is not read as "born". */
const alt = (ws: readonly string[]) => [...new Set(ws)].sort((a, b) => b.length - a.length).map(esc).join("|");
/** The same with the first letter of each word small or large. */
const altCap = (ws: readonly string[]) => [...new Set(ws)].sort((a, b) => b.length - a.length).map((w) => // each word: "Mit freundlichen Grüßen", "My Neighbour"
  w.split(" ").map((x) => {
    const l = x[0].toLowerCase(), u = x[0].toUpperCase();
    return (l === u ? esc(x[0]) : `[${l}${u}]`) + esc(x.slice(1));
  }).join(" {1,2}")).join("|");
/** ... and all of it in capitals. */
const altAny = (ws: readonly string[]) => altCap(ws) + "|" + alt(ws.map((w) => w.toUpperCase()));
const both = (ws: readonly string[]) => alt([...ws, ...ws.map((w) => w.toUpperCase())]);

// one character in, one or more out, with the way back: offsets stay those of the text the person sees
const INVISIBLE = K(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/u), MARK = K(/^\p{M}$/u);
function fold(text: string): { s: string; at: number[] } {
  let s = ""; const at: number[] = []; let i = 0;
  for (const ch of text) {
    const c = ch.charCodeAt(0);
    if (c < 0x80) {
      s += c === 9 || c === 11 || c === 12 || c === 13 ? " " : ch;
      at.push(i++);
      continue;
    }
    if (!INVISIBLE.test(ch)) {
      let n = ch.normalize("NFKC");
      if (/[\u2010-\u2015\u2212]/.test(ch)) n = "-";
      else if (/[\u2018\u2019]/.test(ch)) n = "'";
      else if (/^[^\S\n]+$/.test(n)) n = " ";
      if (MARK.test(ch)) n = ch;
      for (let k = 0; k < n.length; k++) at.push(i);
      s += n;
    }
    i += ch.length;
  }
  at.push(text.length);
  return { s, at };
}

const digits = (s: string) => s.replace(/\D/g, "");
const luhn = (d: string) => { let t = 0; for (let i = 0; i < d.length; i++) { let x = +d[d.length - 1 - i]; if (i % 2) { x *= 2; if (x > 9) x -= 9; } t += x; } return t % 10 === 0; };
const mod97 = (v: string) => { const r = v.slice(4) + v.slice(0, 4); let m = 0; for (const c of r) for (const d of String(parseInt(c, 36))) m = (m * 10 + +d) % 97; return m === 1; };
const dayMonth = (a: string, b: string) => (+a >= 1 && +a <= 31 && +b >= 1 && +b <= 12) || (+b >= 1 && +b <= 31 && +a >= 1 && +a <= 12);
const isYear = (n: string) => /^(1[5-9]|20)\d\d$/.test(n);

// dates
const MONTH = "(?:jan(?:uary|uar|vier|eiro|uari)?|feb(?:ruary|ruar|ruari)?|f[ée]v(?:rier|ereiro)?|mar(?:ch|s|zo|ço|zec|ca)?|m[äa]rz|maart|apr(?:il|ile)?|avril|abril|may|mai|mayo|maio|maggio|mei|maj|june?|juni|juin|junio|junho|giugno|july?|juli|juillet|julio|julho|luglio|aug(?:ust|ustus|usti)?|ao[uû]t|agosto|sept?(?:ember|embre)?|septiembre|setembro|settembre|o[ck]t(?:ober|obre|ubre)?|outubro|ottobre|nov(?:ember|embre|iembre|embro)?|de[czs](?:ember|embre|iembre|embro)?|d[ée]cembre|dicembre|dicembre|gennaio|enero|febbraio|febrero|aprile|stycznia|lutego|marca|kwietnia|maja|czerwca|lipca|sierpnia|września|października|listopada|grudnia)\\.?";
const Y = "(?:19|20)\\d\\d", TH = "(?:st|nd|rd|th|er|º|°|\\.)?";
const DATE = `(?:\\d{1,2}${TH}\\s{1,2}(?:of\\s|de\\s|di\\s)?${MONTH},?\\s{1,2}(?:de\\s|del\\s)?${Y}|${MONTH}\\s{1,2}\\d{1,2}${TH},?\\s{1,2}${Y}|${Y} ?[-/.] ?\\d{1,2} ?[-/.] ?\\d{1,2}|\\d{1,2} ?[-/.] ?\\d{1,2} ?[-/.] ?(?:${Y}|\\d\\d(?!\\d))|\\d{1,2}[- ]${MONTH}[- ](?:${Y}|\\d\\d(?!\\d)))`;
const SHORT_DATE = `(?:\\d{1,2}${TH}\\s{1,2}(?:of\\s|de\\s|di\\s)?${MONTH}|${MONTH}\\s{1,2}\\d{1,2}(?:st|nd|rd|th)?)`;
const LINK = "(?:\\s{1,2}(?:is|was|ist|war|es|est|è|är|er|on|the|am|op|den|dem|le|el|il|em|in)){0,3}\\s{0,3}[:=]?\\s{0,3}";
const BORN_ON = R(`(?<![\\p{L}\\p{N}])(?:${alt(V.BORN_BEFORE)})(?:\\s{1,2}(?:in|at|à|en|a|w|i)\\s{1,2}\\p{L}[\\p{L}-]{1,24})?${LINK}(?:\\([^)]{0,12}\\)\\s{0,2})?(${DATE})`, "giu");
const BORN_AFTER = R(`(?<![\\d.,/-])(${DATE})(?:\\s{1,2}(?:in|i|w)\\s{1,2}\\p{L}{2,24})?[\\s,(]{1,3}(?:is\\s{1,2}(?:my|his|her|our|their)\\s{1,2}(?:\\p{Ll}{2,12}'s\\s{1,2})?)?(?:${alt(V.BORN_AFTER)})(?!\\p{L})`, "giu");
const BIRTHDAY = R(`(?<!\\p{L})(?:${alt(V.BIRTHDAYS)})(?!\\p{L})(?:'s)?${LINK}(${DATE})`, "giu");
const MY_BIRTHDAY = R(`(?<!\\p{L})(?:my|his|her|our|their|${alt(Object.values(V.RELATIONS).flatMap((r) => r.own))})\\s[^.?!\\n]{0,30}(?<!\\p{L})(?:${alt(V.BIRTHDAYS)})${LINK}(${SHORT_DATE})`, "giu");

// numbers with a label
const IS = "(?:is|was|lautet|ist|es|est|è|är|er|:|=|#)?";
const NUM = "([A-Z]{0,5}[ -]?\\d[\\dA-Z]{0,24}(?:[ ./-](?=[\\dA-Z]{0,11}\\d)[\\dA-Z]{1,12}){0,8})";
const NO = "(?:\\s{0,2}(?:number|numbers|no|nr|num|id|#)(?!\\p{L})\\.?)";
const LABELLED_ID = R(`(?<![\\p{L}\\p{N}])(?:${alt(V.ID_LABELS)})(?!\\p{L})${NO}?\\s{0,2}${IS}\\s{0,2}\\(?${NUM}`, "giu");
const NUMBERED_ID = R(`(?<![\\p{L}\\p{N}])(?:${alt(V.NUMBERED)})(?:${NO}|\\s{0,2}:)\\s{0,2}${IS}\\s{0,2}\\(?${NUM}`, "giu");
const MY_ACCOUNT = R(`\\b(?:my|his|her|our|their)\\s{1,2}(?:bank\\s{1,2})?(?:acct|account)\\s{0,2}(?:is|:)?\\s{0,2}\\(?${NUM}`, "giu");
const ACCOUNT = R(`(?<![\\p{L}\\p{N}])(?:${alt(V.ACCOUNTS)})\\s{1,2}\\(?([A-Z]{0,4}-?\\d[\\dA-Z-]{6,24})(?![\\p{L}\\d%]|[.,]\\d)`, "giu");
const CODE = R(`(?<![\\p{L}\\p{N}])(?:${alt(V.NUMBERED)})${NO}?\\s{0,2}:?\\s{0,2}(?!(?:ISO|IEC|DIN|EN|CVE|CWE|RFC|IEEE|NIST|ASTM|ANSI|UTF|GDPR|UN)\\b)([A-Z]{2,5}[-/]\\d[\\dA-Z]{1,12}(?:[-/][\\dA-Z]{1,12}){0,3})(?![\\p{L}\\d])`, "gu");
const SECRET = R("\\b(?:password|passcode|pin(?: code)?)\\s*(?:is|:|=)\\s*(\\S{4,100})", "giu");
const IBAN = P(/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g);
const CARD = P(/(?<![\d.,-])\d(?:[ -]?\d){12,18}(?![\d,.]\d|\d)/g);
const PLAIN_IDS = [
  P(/(?<![\d-])(?!000|666|9)\d{3}-\d{2}-\d{4}(?![\d-])/g),                                     // US social security
  P(/\b[A-Z]{2} ?\d{2} ?\d{2} ?\d{2} ?[A-D]\b/g),                                               // UK national insurance
  P(/\b[A-Z]{6}\d{2}[A-EHLMPRST]\d{2}[A-Z]\d{3}[A-Z]\b/g),                                      // Italian tax code
  P(/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g),                                                          // Brazilian CPF
];
const DNI = P(/\b(\d{8}|[XYZ]\d{7})-?([A-Z])\b/g), PESEL = P(/\b\d{11}\b/g);
const NORDIC_ID = P(/(?<![\d-])(?:19|20)?(\d{2})(\d{2})(\d{2})[-+]\d{4}(?![\d-])/g);
const NIR = P(/(?<!\d)[12] ?\d{2} ?(?:0[1-9]|1[0-2]) ?\d[\dAB] ?\d{3} ?\d{3}(?: ?\d{2})?(?!\d)/g);

// web addresses and e-mail
const URL_FULL = P(/\b(?:https?:\/\/|www\.)[^\s<>"`\]]{1,2000}/giu);
const URL_BARE = P(/(?<![\p{L}\p{N}@./:_-])(?:[a-z0-9-]{1,40}\.){1,4}[a-z]{2,10}\/[^\s<>"`\]]{1,500}/giu);
const PUBLIC_ID = P(/\bdoi:?\s*10\.\S{1,200}|\b10\.\d{4,9}\/\S{1,200}|\barXiv:?\s*\d{4}\.\d{1,6}|\bISBN(?:-1[03])?:?\s*[\dX -]{10,17}|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b(?:sha\d+:)?[0-9a-f]{32,128}\b|\bCAS(?: No\.?)?\s*[\d-]{5,14}/giu);
const EMAIL = P(/(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]{1,64}@(?:[\p{L}\p{N}-]{1,63}\.){1,6}\p{L}{2,24}/gu);
const EMAIL_AT = P(/(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]{1,64} {0,2}[[({] ?at ?[\])}] {0,2}[\p{L}\p{N}-]{1,63}(?: {0,2}(?:[[({] ?dot ?[\])}]|\.) {0,2}[\p{L}\p{N}-]{1,63}){1,5}/giu);
const EMAIL_DOT = P(/(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]{1,64} at [\p{L}\p{N}-]{1,63} dot (?:com|org|net|edu|co|de|nl|fr|uk|io)\b/giu);

// addresses
const T = "\\p{Lu}[\\p{L}\\p{M}'.-]{0,24}";                       // a word with a capital, or all capitals
const HOUSE = "(?!0)\\d{1,5}[a-zA-Z]?(?:[-/]\\d{1,4}[a-zA-Z]?)?";
const FLAT = "(?:(?:Flat|Apt|Apartment|Unit|Suite|FLAT|APT|UNIT|flat|apt|unit)\\.?\\s{1,2}(?:(?:\\w{0,3}\\d\\w{0,3}|[A-Za-z]),?\\s{1,2})?)?";
const UNIT = "(?:,?\\s{0,2}(?:Apt|Apartment|Flat|Unit|Suite|Ste|APT|FLAT|UNIT|#)\\.?\\s{0,2}#?\\w{1,5}\\b)?";
const WAYS = [...V.STREETS, ...V.STREETS_SHORT, ...V.STREETS_WEAK];
const WEAK = new Set(V.STREETS_WEAK.map((w) => w.toLowerCase()));
const STREET_EN = R(`${FLAT}(?<![\\d.,$€£#])\\b(${HOUSE}),? {1,2}((?:(?:${T}|\\d{1,3}(?:st|nd|rd|th|ST|ND|RD|TH))\\s{1,2}){1,4}(${both(WAYS)}))\\b(?!-\\p{L})(?!\\s(?:19|20)\\d\\d\\b(?!\\s\\d))(?:\\s(?:NW|NE|SW|SE|N|S|E|W)\\b)?${UNIT}`);
const STREET_LOWER = R(`${FLAT}(?<![\\d.,$€£#])\\b(${HOUSE})\\s{1,2}((?:[\\p{L}'-]{2,20}\\s{1,2}){1,3})(${alt(WAYS)})(?![\\p{L}\\p{N}-])\\.?`, "giu");
const STREET_NUMBER = R(`(?<!\\p{L})((?:${T}\\s{1,2}){1,3}(?:${both(V.STREETS)})),?\\s{1,2}(?:(?:no\\.?|nr\\.?|number|#)\\s{0,2})?(${HOUSE})(?![\\p{L}\\d%]|[.,]\\d)`);
const UNIT_STREET = R(`(?<!\\p{L})(?:Flat|Apt|Apartment|Unit|FLAT|APT|UNIT|flat|apt|unit)\\.?\\s{1,2}\\w{0,3}\\d\\w{0,3},\\s{1,2}(?:${T}\\s{1,2}){1,3}(?:${both(WAYS)})(?![\\p{L}\\p{N}-])`);
const HOME_STREET = R(`\\b(?:I|we|my|our|We|My|Our)\\b[^.?!\\n]{0,40}\\b(?:live|lives|lived|living|house|home|flat|apartment|moved|moving|address)\\b[^.?!\\n]{0,12}?\\b(?:on|at|in|to|is)\\s{1,2}((?:${T}\\s{1,2}){1,3}(?:${alt([...V.STREETS, "Close", "Drive", "Court", "Gardens", "Grove", "Way", "Place", "Row"])}))\\b`);
const EU_BEFORE = "(?:(?:van|von|eerste|tweede|derde|grote|kleine|oude|nieuwe|korte|lange|alte|neue|gro(?:ß|ss)e|obere|untere|hintere|vordere|sankt|st\\.|gamle|nye|gamla|nya)\\s{1,2})?";
const EU_ONE = R(`(?<![\\p{L}-])${EU_BEFORE}([\\p{L}-]{2,30}(?:${alt(V.STREET_ENDS)}))\\s{1,2}(\\d{1,4})\\s?[a-z]?(?![\\p{L}\\d%])(?:[-/]\\d{1,4}[a-z]?)?(?![.,]\\d)`, "giu");
const EU_CAPITAL = R(`(?<![\\p{L}-])${EU_BEFORE.replace(/\(\?:([\p{L}|\\.()?:]+)\)\\s/u, (m) => m.replace(/(^\(\?:|\|)(\p{Ll})/gu, (_x, a, c) => a + c.toUpperCase()))}(\\p{Lu}[\\p{L}-]{1,30}(?:${both(V.STREET_ENDS_CAPITAL)}))\\s{1,2}(\\d{1,4})\\s?[a-zA-Z]?(?![\\p{L}\\d%])(?:[-/]\\d{1,4}[a-z]?)?(?![.,]\\d)`);
const EU_TWO = R(`(?<!\\p{L})(?:\\p{Lu}[\\p{L}.-]{1,24}\\s{1,2}){1,3}(?:Straße|Strasse|STRASSE|Str\\.|Allee|Platz|Weg|Damm|Straat|STRAAT|Laan)\\s{1,2}(\\d{1,4})\\s?[a-z]?(?![\\p{L}\\d%])`);
const EU_TWO_LOWER = R(`(?<!\\p{L})\\p{L}{3,24}\\s(?:straße|strasse|straat)\\s{1,2}(\\d{1,4})\\s?[a-z]?(?![\\p{L}\\d%])`, "giu");
const EU_AT = R("(?<!\\p{L})(?:Am|An der|An den|Im|In der|In den|Zum|Zur|Auf dem|Auf der|Unter den)\\s{1,2}(?:\\p{Lu}[\\p{L}-]{1,24}\\s{1,2}){1,2}\\d{1,3}\\s?[a-z]?(?=,?\\s{1,2}\\d{5}\\b)");
const RUE_LOWER = R("\\b\\d{1,4}(?:\\s?(?:bis|ter|quater))?,?\\s{1,2}(?:rue|impasse|allée|chemin|quai)\\s{1,2}(?:de la|de l'|du|des|de|d')\\s{0,2}[\\p{L}'-]{3,24}", "giu");
const EU_SMALL = R(`(?<![\\p{L}-])([\\p{Ll}][\\p{Ll}-]{1,30}(?:${alt(V.STREET_ENDS_CAPITAL.filter((w) => w !== "tie" && w !== "katu"))}))\\s{1,2}(\\d{1,4})\\s?[a-z]?(?![\\p{L}\\d%]|[.,]\\d| ?(?:km|m|meter|uhr|euro|jahre|personen|jaar|minuten)(?!\\p{L}))`);
const RUE_SMALL = R("(?<![\\p{L}\\d.,/-])\\d{1,4}(?:\\s?(?:bis|ter|quater))?,?\\s{1,2}(?:rue|boulevard|impasse|avenue|chemin|allée)\\s{1,2}((?:[\\p{Ll}][\\p{Ll}'-]{2,20}\\s{0,2}){1,2})(?!\\p{L})", "gu");
const FRENCH_WAY = /^(?:rue|avenue|boulevard|place|chemin|impasse|allée|quai|route|cours|square)$/i;
const FRENCH_GOES_ON = /^(?:est|sont|était|dans|pour|avec|sans|qui|que|mais|sur|pas|the|and|was|has|had|with|near|for|when|what|which|does|can|will|are|isn't|floods?|please|paris|lyon|names?|numbers?)$/;
const CALLE = R("(?<!\\p{L})(?:Calle|CALLE|C\\/|Avenida|AVENIDA|Avda\\.?|Av\\.|Plaza|Paseo|Carrer|Camino|Via|VIA|Viale|VIALE|Piazza|PIAZZA|Corso|CORSO|Vicolo|Rua|RUA|Travessa|Alameda|Largo|Praça|ul\\.|Ul\\.|al\\.|os\\.|pl\\.)\\s{0,2}(?:(?:de|del|della|dei|da|das|do|dos|la|las|los|di)\\s{1,2}){0,2}\\p{Lu}[\\p{L}'.-]{0,24}(?:\\s{1,2}(?:(?:de|del|da|das|do|dos|la|e|y)\\s{1,2}){0,2}\\p{Lu}[\\p{L}'.-]{0,24}){0,3},?\\s{0,2}(?:n[º°.]\\s{0,2})?(\\d{1,5})[a-zA-Z]?(?:[/-]\\d{1,4}[a-z]?)?(?:,\\s{0,2}\\d{1,2}\\s?[ºª°o](?:\\s{0,2}[A-Z]\\b)?)?");
const CALLE_LOWER = R("(?<!\\p{L})(?:calle|c\\/|avda\\.?|rua|viale|vicolo|piazza|ul\\.|via (?=de[il]|di|d'))\\s{0,2}(?:[\\p{L}'-]{2,24}\\s{1,2}){0,3}[\\p{L}'-]{3,24},?\\s{1,2}(\\d{1,4})[a-z]?(?:[/-]\\d{1,4}[a-z]?)?(?![\\p{L}\\d%]|[.,]\\d)", "gu");
/** Titles that a French street would otherwise take for its next word. */
const NO_TITLE = "(?!(?:Dr|Prof|Mr|Mrs|Ms|Mme|Mlle|Herr|Frau)(?!\\p{L}))";
const RUE = R("\\b\\d{1,4}(?:\\s?(?:bis|ter|quater))?,?\\s{1,2}(?:rue|avenue|av\\.|boulevard|bd|place|chemin|impasse|allée|quai|route|cours|square)\\s{1,2}(?:(?:de la|de l'|du|des|de|d'|la|le|les)\\s{0,2})?\\p{Lu}[\\p{L}'-]{0,24}(?:[ -](?:(?:de|du|des|la|et) {1,2})?" + NO_TITLE + "\\p{Lu}[\\p{L}'-]{0,24}){0,3}", "giu");
const PO_BOX = R("\\b(?:P\\.?\\s?O\\.?\\s{0,2}Box|Postfach|Postbus|Apartado(?: de correos)?|Casella postale|Boîte postale)\\s{0,2}#?\\d[\\d ]{0,9}", "giu");
const JAPAN = R("(?<![\\d-])\\d{1,2}-\\d{1,2}(?:-\\d{1,3})?\\s{1,3}\\p{Lu}\\p{L}{1,24}(?:-(?:cho|machi|dori|ku|shi))?(?=,?\\s[^.?!]{0,30}-(?:ku|shi|cho|machi)\\b)|(?<![\\d-])\\d{1,2}-\\d{1,2}-\\d{1,3}\\s{1,3}\\p{Lu}\\p{L}{1,24}-(?:cho|machi|dori)");
const AFTER_HOUSE = R("^(?:-?[A-Z]\\b)?(?:,?\\s{0,2}(?:appartement|appt?\\.?|apto\\.?|apartamento|piso|whg\\.?|wohnung|m\\.|flat|unit|apt\\.?|interno|int\\.)\\s{0,2}\\w{1,5}\\b|,\\s{0,2}\\d{1,2}[A-Z]\\b)?(?:,\\s{0,2}\\d{1,2}\\.?\\s{0,2}(?:th|tv|mf|sal|OG|Stock|etage|piso)\\b\\.?(?:\\s{0,2}(?:th|tv|mf)\\b\\.?)?)?", "iu");
const PUBLIC_ADDRESS = /^(?:(?:10|11) Downing Street|1600 Pennsylvania Ave(?:nue)?|221B Baker Street|\d{1,2} Wall Street)$/i;
const YEAR_WORD = /\b(?:in|since|the|of|from|by|until|and|after|before|during|between|to|circa|early|late)\s+$/i;
const AT_HOME = /(?:^|\b(?:at|near|address(?: is)?:?|addr\.?|lives? (?:at|on|in)|lived (?:at|on|in)|living (?:at|on|in)|moved (?:to|from)|house (?:at|on)|home (?:at|on|is)|flat (?:at|on)|property (?:at|on)|outside|opposite|behind|next to|by|visit|to|from|on|for|of))\s*:?\s*$/i;
const HOME_CUE = /\b(?:at|near|address(?: is)?:?|live[sd]? (?:on|in)|living (?:on|in)|moved (?:to|from)|outside|opposite|behind|next to)\s*:?\s*$/i;
const ENDS_HERE = /^\s*(?:$|[,.;:?!)(|/\n-])/;
const WAY_WORD = K(new RegExp(`(?<=\\s)(?:${both([...WAYS, ...WAYS.map((w) => w.toLowerCase())])})(?![\\p{L}\\p{N}-])`, "gu"));
/** "Dr", "St", "Hill" end a street and also begin a title or stand in a name. So a street ends at the first word that completes it when
 *  a line break or a full stop follows there ("14 Elm Street\nDr. ..."; not "St." itself, as in "12 St. Mary's Road"), or when what
 *  the longer reading takes runs on into a word with a capital ("14 Elm Street Dr Maren", "14 Elm Street Maren St. John"). */
function streetEnd(v: string, after: string): number {
  const ends: { word: string; end: number }[] = []; // the words that complete a street: one that has a name before it
  WAY_WORD.lastIndex = 0;
  for (let m; (m = WAY_WORD.exec(v));) if (/\p{L}/u.test(v.slice(0, m.index).replace(/^\S*\d\S*,?\s/, ""))) ends.push({ word: m[0].toLowerCase(), end: m.index + m[0].length });
  for (const w of ends) {
    const rest = v.slice(w.end);
    if (/^\.{0,2}\s*\n/.test(rest)) return w.end;
    if (/^\.\s/.test(rest) && w.word !== "st") return w.word === "dr" ? ends[0].end : w.end;
  }
  return ends.length > 1 && /^\.? {1,2}\p{Lu}[\p{Ll}']/u.test(after) ? ends[0].end : v.length;
}
const NEXT_WORD = /^\s{1,2}([\p{L}'-]+)/u;

// postcodes
const PC_UK = P(/\b[A-Z]{1,2}\d[A-Z\d]?\s\d[ABD-HJLNP-UW-Z]{2}\b/g), PC_CA = P(/\b[ABCEGHJ-NPRSTVXY]\d[A-Z] ?\d[A-Z]\d\b/g);
const PC_IE = P(/\b[AC-FHKNPRTV-Y]\d[\dW] (?=[\dA-Z]{0,3}[A-Z])[\dAC-FHKNPRTV-Y]{4}\b/g);
const PC_NL = P(/\b\d{4} ?(?!AD|BC|CE|UK|US|EU|AM|PM|KG|KM|MB|GB)[A-Z]{2}(?=,?\s{1,2}\p{Lu}\p{L}{2,24})/gu), PC_NL2 = P(/(?<=\p{Lu}\p{Ll}{2,24},? )\d{4} (?!AD|BC|CE|UK|US|EU|AM|PM|KG|KM|MB|GB)[A-Z]{2}\b/gu);
const PC_LABEL = P(/(?<!\p{L})(?:zip(?: code)?|post ?code|postal code|plz|postleitzahl|cep|eircode|kod pocztowy|code postal|c[oó]digo postal|cap|postnummer|pin ?code)\s{0,2}(?:is|:)?\s{0,2}([A-Z]?\d[\dA-Z]{2,4}(?:[ -]?[\dA-Z]{2,4})?)\b/giu);
const PC_BESIDE = P(/^((?:,?\s{0,3}(?!\d)[\p{L}.'-]{1,24}(?!\p{L})){0,5},?\s{0,3})(\d{5}-\d{3,4}|\d{5}|\d{6}|\d{4}-\d{3}|\d{3} \d{2}|\d{3}-\d{4}|\d{2}-\d{3}|\d{4}\s?[A-Z]{2}\b|\d{4}|[A-Za-z]{1,2}\d[A-Za-z\d]? ?\d[A-Za-z]{2}\b)(?![\d%]|[.,]\d)/u);

// phone numbers
const PH_PLUS = P(/(?<![\w.])(?:\+|00(?=[1-9]))\d{1,3}(?:[ ().-]{0,3}\d){6,13}(?!\d)/g);
const PH_US = P(/(?<![\w.,-])(?:1[ .-])?(?:\([2-9]\d\d\) ?|[2-9]\d\d([ .-]))[2-9]\d\d[ .-]\d{4}(?![\d-]|[.,]\d|\s?%)/g);
const PH_US_TOLL = P(/(?<![\w-])(?:\(\d{3}\)\s?|\d{3}[-.])\d{3}[-.]\d{4}(?![\d-])/g);
const PH_BR = P(/(?<![\w-])\(\d{2}\)\s?9?\d{4}[- ]\d{4}(?!\d)/g);
const PH_ZERO = P(/(?<![\w.,/-])\(?0\d{1,4}\)?(?:[ ./-]{1,2}\d{2,8}){1,5}(?![\d,.]\d|\d|%)/g);
const PH_MOBILE = P(/(?<![\w.,/-])(?:07\d{9}|0[67]\d{8}|01[567]\d{8,9}|04\d{8}|08[35-9]\d{7})(?![\w%-]|[.,]\d)/g); // typed in one go: the mobile numbers of UK, NL, FR, DE, AU, IE
const PH_WORD = P(/(?<!\p{L})(?:phone|telephone|tel|mobile|mob|cell|móvil|movil|handy|whatsapp|call(?: me)?|ring|text(?: me)?|reach (?:me|us|him|her)|(?:my|his|her|their|our) number|number is|fax|telefono?|tel[ée]fono|telefoon|telefonnummer|telefoonnummer|t[ée]l[ée]phone|telefone|portable|celular|komórka|appelez)(?!\p{L})[^\d+\n]{0,20}(\(?\d(?:[ ().-]{0,2}\d){6,12})(?!\d|[,.]\d)/giu);

// names
const W = "(?<![\\p{L}\\p{M}])(?:\\p{Lu}[\\p{Ll}\\p{M}]{1,24}(?:['-]?\\p{Lu}[\\p{Ll}\\p{M}]{1,24}){0,3}|\\p{Lu}'\\p{Lu}\\p{Ll}{1,24})(?![\\p{L}\\p{M}])";
const PART = "St\\.|van der|van den|van de|van|von|de la|de|da|dos|del|der|di|al|el|bin|ben|le|ter|ten";
const TITLE = `(?:${alt([...V.TITLES, ...V.TITLES_ELSEWHERE, "Dr", "Prof"].flatMap((t) => [t, t.toLowerCase(), t.toUpperCase()]))})\\.? {1,3}`;
const TITLE_RX = K(new RegExp(`^${TITLE}`, "u"));
const MORE = `(?: {1,3}(?:\\p{Lu}\\. {1,3})?(?:(?:${PART}) {1,3})?(?:${W}))`;
const ST = `(?:${TITLE}(?:St\\.? {1,2})?)?`; // "Dr. St. John"; without a title "St. Louis" is a town
const RUN = `(${ST}(?:${W})${MORE}{0,3})`, RUN2 = `(${ST}(?:${W})${MORE}{1,3})`;
const ONE = `${ST}(?:${W})${MORE}{0,3}`;
const LIST = `(${ONE}(?:(?:, | (?:${alt(V.AND)}) )${ONE}){0,4})`;
const SPLIT = new RegExp(`, | (?:${alt(V.AND)}) (?=\\p{Lu})`, "u");
const CAPS = "(?<!\\p{L})\\p{Lu}{2,24}(?: \\p{Lu}{2,24}){1,3}(?!\\p{L})";
const FULL_NAME = R(RUN2);
const EN = V.RELATIONS.en.people, ADJ = "(?:\\p{Ll}[\\p{Ll}-]{1,20} {1,3}){0,2}";
const CALLED = `(?:,| \\(|:|'s)? {1,3}(?:(?:'s )?name is {1,3}|(?:${alt(V.NAMED)}) {1,3}){0,2}`;
const RELATION = Object.values(V.RELATIONS).map((r) => R(`(?<!\\p{L})(?:${altCap(r.own)}) {1,3}${ADJ}(?:${altCap(r.people)})(?!\\p{L})(?:${CALLED})\\(?${LIST}`));
const THEIR_RELATION = R(`\\b(?:[Hh]is|[Hh]er|[Tt]heir) {1,3}${ADJ}(?:${altCap(EN)})(?!\\p{L}),? {1,3}${LIST}`);
const THE_JOB_NAME = R(`\\b[Tt]he {1,3}(?:${alt(EN)}), {1,3}${RUN},`);
const IS_MY_RELATION = R(`${RUN2} {1,3}(?:is|was|er|ist|es|est|är|è) {1,3}(?:${alt(Object.values(V.RELATIONS).flatMap((r) => r.own))}) {1,3}(?:${alt(Object.values(V.RELATIONS).flatMap((r) => r.people))})(?!\\p{L})`);
const MINE = `(?:${alt(Object.values(V.RELATIONS).flatMap((r) => r.own))}) {1,3}(?:${alt(Object.values(V.RELATIONS).flatMap((r) => r.people))})`;
const NAME_THEN_RELATION = R(`${RUN}(?:, {1,3}${MINE}(?= {0,2}(?:[,.;:?!)\\n]|$))| {0,3}\\(${MINE}\\))`);
const A_RELATION = R(`(?<!\\p{L})(?:[Aa]|[Aa]n|[Oo]ne|[Aa]nother|[Tt]he|[Ss]omeone) {1,3}(?:(?:${alt(EN)}) {1,3}(?:of (?:mine|ours) {1,3})?)?(?:called|named) {1,3}${RUN}`);
const THE_JOB_AFTER = R(`${RUN2}, {1,3}(?:the|a|our) {1,3}(?:${alt(EN)})(?= {0,2}(?:[,.;:?!\\n]|$))`);
const FRIEND_OF_MINE = R(`\\b(?:${alt(EN)}) {1,3}of (?:mine|ours),? {1,3}(?:(?:called|named) {1,3})?${RUN}`);
const TENANT_NAME = R(`\\b(?:[Pp]atient|[Tt]enant|[Cc]lient|[Cc]ustomer|[Ll]andlord|[Ee]mployee|[Pp]upil|[Ss]tudent) {1,3}${RUN2}`);
const NAME_LABEL = R(`(?<!\\p{L})(?:(?:[Ff]irst|[Ll]ast|[Ff]ull|[Ss]econd) ?[Nn]ame|[Ff]orename|[Ss]urname|[Vv]orname|[Nn]achname|[Vv]oornaam|[Aa]chternaam|[Nn]aam|[Nn]om|[Pp]rénom|[Nn]ombre|[Aa]pellidos?|[Nn]ome|[Cc]ognome|[Nn]avn|[Nn]amn|[Ii]mię|[Nn]azwisko|[Nn]ame|NAME|[Pp]atient|PATIENT|[Tt]enant|TENANT|[Cc]lient|CLIENT|[Cc]ustomer|CUSTOMER|[Cc]ontact|[Aa]ttn|[Ee]mployee|[Aa]pplicant|[Ll]andlord|[Rr]ecipient|[Oo]wner|[Bb]uyer|[Ss]eller|[Ss]igned|[Cc]are of|[Cc]/[Oo]) {0,3}: {0,3}(${ONE}|${CAPS})`);
const I_TOLD = R(`\\b(?:I|[Ww]e) {1,3}(?:\\p{Ll}{1,20} {1,3})?(?:told|asked|emailed|e-mailed|called|texted|met|saw|visited|messaged|phoned|know|owe|paid|lent|spoke (?:to|with)|talked (?:to|with)) {1,3}(?:with {1,3})?${RUN}`);
const MET_WITH = R(`(?:^|[.\\n]\\s{0,3})(?:Met|Spoke|Talked|Lunch|Call|Meeting) {1,3}(?:with|to) {1,3}${RUN}`);
const WROTE_TO_ME = R(`${RUN} {1,3}(?:has {1,3})?(?:emailed|e-mailed|called|texted|told|asked|messaged|phoned|owes|lent|sold) {1,3}(?:me|us)\\b`);
const FROM_HERE = R(`${RUN} {1,3}(?:from|in|at) {1,3}(?:HR|work|next door|upstairs|downstairs|the office|my office|our office|payroll|reception|across the (?:road|street|hall)|(?:number|no\\.?|flat|apartment) {1,2}\\d{1,4})(?!\\p{L})`);
const DEAR = R(`(?<!\\p{L})(?:${altCap(V.GREETINGS)}) {1,3}${RUN}(?= {0,3}(?:,|!|$|\\n))`);
const FIRST_WORD = "(?:(?:\\p{Lu}\\.? {1,2}){1,2})?";
const SIGNED = R(`(?<!\\p{L})(?:${altAny(V.CLOSINGS)})(?: {0,2}[,.!-]{0,2} {1,3}| {0,2}[,.!-]{0,2} {0,3}\\n[\\n ]{0,6})(${FIRST_WORD}(?:${ONE}|${CAPS}))`);
const SIGNED_SHORT = R(`(?:^|[\\n.!?]) {0,3}(?:${altAny(V.SHORT_CLOSINGS)})(?: {0,2}, {0,3}| {0,2}[,.!-]{0,2} {0,3}\\n[\\n ]{0,6})(${FIRST_WORD}(?:${ONE}|${CAPS}))(?= {0,3}(?:$|\\n|\\.? {0,3}$))`);
const ASK_NAME = R(`(?:^|[.\\n]\\s{0,3})(?:Ask|Tell|Remind|Invite|Email|Text|Phone|Call|Pay) {1,3}${RUN} {1,3}(?:whether|if|to|about|for|on|at|that|when)\\b`);
const MY_NAME_IS = R(`(?<!\\p{L})(?:[Mm]y name is|[Mm]y name's|[Ii]ch heiße|[Mm]ein Name ist|[Ii]k heet|[Mm]ijn naam is|[Jj]e m'appelle|[Mm]e llamo|[Mm]i chiamo|[Mm]e chamo|[Jj]eg hedder|[Jj]ag heter|[Nn]azywam się) {1,3}${RUN}`);
const I_AM = R(`(?<!\\p{L})(?:[Ii](?: am|'m)|[Ii]ch bin|[Ii]k ben|[Jj]e suis|[Ss]oy|[Ss]ono|[Ss]ou|[Jj]eg er|[Jj]ag är|[Jj]estem) {1,3}${RUN2}`);
const NAME_IS = R(`\\b[Nn]ame {1,3}(?:is {1,3})?${RUN2}`);
const TITLED = R(`(?<!\\p{L})(${alt([...V.TITLES, ...V.TITLES.map((t) => t.toLowerCase()), "MR", "MRS", ...V.TITLES_ELSEWHERE])})\\.? {1,2}((?:(?:Dr|Prof)\\.? {1,2}){0,2}(?:\\p{Lu}\\.? {1,2}){0,2}(?:St\\.? {1,2})?(?:${W})${MORE}{0,2}|\\p{Lu}{3,24}(?!\\p{L}))`);
const TITLED_LOWER = R(`(?<![\\p{L}\\d]|\\d )(?:mr|mrs|ms|miss|dr)\\.? (\\p{Ll}{3,24})(?![\\p{L}'-])`);
const DOCTOR = R(`(?<!\\p{L})(?:[Dd]r|DR|[Dd]octor|[Pp]rof)\\.? {1,2}(?!(?:Dr|Prof)(?!\\p{L}))((?:\\p{Lu}\\.? {1,2}){0,2}(?:St\\.? {1,2})?(?:${W})${MORE}{0,2}|\\p{Lu}{3,24}(?!\\p{L}))`);
const AGAIN = P(/(?<![\p{L}\p{M}])\p{Lu}[\p{L}\p{M}'-]{2,49}/gu);
const SENTENCE_END = P(/(?<!\b(?:Mr|Mrs|Ms|Dr|Prof))[.?!]\s|\n/g);
const FIRST = /\b(?:I|[Mm]y|[Mm]e|[Oo]ur|[Uu]s|[Ww]e)\b/;
const MYSELF = new RegExp(`(?<!\\p{L})(?:${altCap(V.MYSELF.filter((w) => w !== "i" && w !== "us" && w !== "I"))}|I|i|us|Us)(?![\\p{L}.-])`, "u");
const CARE = /\b(?:prescri\w+|referred|diagnos\w+|examined|operated|recommended|advised|put me|told|surgery|appointment|practice|clinic|scan|blood test|medication|dose|tablets)\b/i;

const NOT_NAME = new Set(`i i'm i'd i've the a an in on at is it he she we you they and or but if so no yes dr mr mrs what which who why when how does do did can will should would could are was has have please thanks thank hello also this that these those my our
  english german french dutch spanish italian polish swedish danish norwegian finnish portuguese greek turkish russian ukrainian irish scottish welsh american canadian australian british european asian african indian pakistani chinese japanese korean arab arabic mexican brazilian
  catholic protestant christian muslim jewish hindu buddhist january february march april may june july august september october november december monday tuesday wednesday thursday friday saturday sunday
  google amazon apple microsoft facebook whatsapp ikea netflix nhs covid adhd parkinson alzheimer parkinson's alzheimer's crohn's sir madam team all everyone colleagues folks guys there world welt mundo monde mondo everybody friends siri alexa chatgpt cortana jude vietnam america grüße grüsse gruß grüßen regards wishes damen herren name address tel phone mobile e-mail email postcode contact mein meine unser unsere mesdames messieurs señores`.split(/\s+/));
const ORG = /\b(?:University|College|Institute|Museum|Hospital|Clinic|School|Council|Department|Ministry|Bank|Company|Ltd|Limited|Inc|GmbH|Corp|LLC|Group|Energy|Center|Centre|Foundation|Association|Society|Court|Street|Road|Avenue|Lane|Park|Station|Airport|Library|Church|Insurance|River|Lake|Mount|Bay|North|South|East|West|Saint|Medicare|Codice|National|Team|Support|Service|Services|Customer|Office|Committee)\b/;
const PLACE2 = K(/^(?:New York|Los Angeles|San \p{L}+|Santa \p{L}+|São \p{L}+|Sao \p{L}+|Buenos Aires|Rio de Janeiro|Hong Kong|New \p{L}+|Great Britain|United \p{L}+|Costa Rica|Puerto Rico|Sri Lanka|Las Vegas|Cape Town|Den Haag|Bad \p{L}+|Le \p{L}+|La \p{L}+|El \p{L}+)$/u);

export function find(text: string, o: Opts = {}): Part[] {
  const { s, at } = fold(text), view = viewOf(s), small = view.toLowerCase();
  const got: Part[] = [];
  const blocked: Array<[number, number]> = [];       // public things (a link, a doi): nothing inside is read again
  const free = (a: number, b: number) => !blocked.some(([x, y]) => a < y && b > x);
  /** Takes a find in; true when it adds something. Two finds may want the same characters ("0117" of a phone number is also a
   *  postcode beside a street): the longer one gives the kind, and all that either of them saw is taken out, so that no find ever
   *  leaves the rest of another one behind. A name takes only what no other kind has. */
  const put = (a: number, b: number, kind: Kind): boolean => {
    while (b > a && /[\s.,;:]/.test(s[b - 1])) b--;
    while (a < b && /[\s,;:]/.test(s[a])) a++;
    if (b <= a || !free(a, b)) return false;
    const hits = got.filter((p) => a < p.end && b > p.start);
    if (hits.some((p) => p.start <= a && p.end >= b)) return false;
    const others = kind === "name" ? hits.filter((p) => p.kind !== "name") : [];
    if (others.length) {
      let from = a, added = false;
      for (const p of [...others.sort((x, y) => x.start - y.start), { start: b, end: b }]) {
        if (p.start > from && /\p{L}{2}/u.test(s.slice(from, p.start))) added = put(from, p.start, "name") || added;
        from = Math.max(from, p.end);
      }
      return added;
    }
    const longest = hits.reduce((x, p) => (p.end - p.start >= x.end - x.start ? p : x), { start: a, end: b, kind });
    for (const p of hits) got.splice(got.indexOf(p), 1);
    got.push({ start: Math.min(a, ...hits.map((p) => p.start)), end: Math.max(b, ...hits.map((p) => p.end)), kind: longest.kind });
    return true;
  };
  const each = (rx: RegExp, f: (m: RegExpExecArray, a: number) => unknown) => { // a number that f returns is where to go on, always behind a
    if (o.late?.()) throw new TooSlow("too slow");
    rx.lastIndex = 0;
    const over = SMALL.has(rx) ? small : view;
    for (let m; (m = rx.exec(over));) {
      const next = m[0] ? rx.lastIndex : rx.lastIndex + 1, a = m.index, seen = m[0];
      for (let g = 1; g < m.length; g++) if (m[g] !== undefined) { const i = a + seen.lastIndexOf(m[g]); m[g] = s.slice(i, i + m[g].length); }
      m[0] = s.slice(a, a + seen.length);
      const to = f(m, a);
      rx.lastIndex = typeof to === "number" && to > a ? to : next;
    }
  };
  const whole = (rx: RegExp, kind: Kind) => each(rx, (m, a) => put(a, a + m[0].length, kind));
  // group g of match m, as offsets (the group's text is looked up inside the match, last place first)
  const grp = (m: RegExpExecArray, a: number, g: string): [number, number] => { const i = a + m[0].lastIndexOf(g); return [i, i + g.length]; };
  const known = (w: string) => WORDS().has(w.toLowerCase());

  // 1. web addresses: taken out when a part of them is personal, otherwise left whole and not read again
  const link = (raw0: string, a: number, full: boolean) => {
    const raw = raw0.replace(/[).,;:!?']+$/, "");
    let u: URL | null = null;
    try { u = new URL(/^https?:/i.test(raw) ? raw : "https://" + raw); } catch { /* not one */ }
    if (u ? personalUrl(u, s.slice(Math.max(0, a - 48), a)) : full && /@/.test(raw)) put(a, a + raw.length, "url"); else if (full) blocked.push([a, a + raw.length]);
  };
  each(URL_FULL, (m, a) => link(m[0], a, true));
  each(URL_BARE, (m, a) => { if (free(a, a + 1)) link(m[0], a, false); });
  // public numbers that look like others
  each(PUBLIC_ID, (m, a) => { blocked.push([a, a + m[0].length]); });

  // 2. e-mail
  each(EMAIL, (m, a) => { if (!/^git@/i.test(m[0])) put(a, a + m[0].length, "email"); });
  whole(EMAIL_AT, "email");
  whole(EMAIL_DOT, "email");

  // 3. birth dates (a full date; 1915 or later: nobody older is a living private person)
  const birth = (m: RegExpExecArray, a: number) => { const y = /(?:19|20)\d\d/.exec(m[1]); if (!y || +y[0] >= 1915) put(...grp(m, a, m[1]), "birthdate"); };
  for (const rx of [BORN_ON, BORN_AFTER, BIRTHDAY, MY_BIRTHDAY]) each(rx, birth);

  // 4. account, card and identity numbers
  each(IBAN, (m, a) => { const v = m[0].replace(/ /g, ""); if (v.length >= 15 && v.length <= 34 && digits(v).length >= 9 && mod97(v)) put(a, a + m[0].length, "id"); });
  each(CARD, (m, a) => { const d = digits(m[0]); if (/^(?:4|5[1-5]|2[2-7]|3[47]|6)/.test(d) && luhn(d)) put(a, a + m[0].length, "id"); });
  for (const rx of PLAIN_IDS) whole(rx, "id");
  each(DNI, (m, a) => { if ("TRWAGMYFPDXBNJZSQVHLCKE"[+m[1].replace(/[XYZ]/, (c) => String("XYZ".indexOf(c))) % 23] === m[2]) put(a, a + m[0].length, "id"); });
  each(PESEL, (m, a) => { const d = m[0]; const w = [1, 3, 7, 9, 1, 3, 7, 9, 1, 3]; const c = (10 - w.reduce((t, x, i) => t + x * +d[i], 0) % 10) % 10; if (c === +d[10] && +d.slice(2, 4) % 20 >= 1 && +d.slice(2, 4) % 20 <= 12 && +d.slice(4, 6) >= 1 && +d.slice(4, 6) <= 31) put(a, a + 11, "id"); });
  each(NORDIC_ID, (m, a) => { if (dayMonth(m[2], m[3]) && +m[2] <= 12 || dayMonth(m[1], m[2]) && +m[2] <= 12) put(a, a + m[0].length, "id"); });
  each(NIR, (m, a) => { if (/ /.test(m[0])) put(a, a + m[0].length, "id"); });
  const takeId = (m: RegExpExecArray, a: number) => { const g = m[1].replace(/[ ./-]+$/, ""); if (digits(g).length >= 5) put(...grp(m, a, g), "id"); };
  for (const rx of [LABELLED_ID, NUMBERED_ID, MY_ACCOUNT, ACCOUNT, CODE]) each(rx, takeId);
  each(SECRET, (m, a) => put(...grp(m, a, m[1]), "id"));

  // 5. street and postal addresses
  const addr: Array<[number, number]> = [];
  const putA = (a: number, b: number) => { if (put(a, b, "address")) { while (/[\s.,;:]/.test(s[b - 1])) b--; addr.push([a, b]); } };
  const before = (a: number) => s.slice(Math.max(0, a - 24), a);
  const goesOn = (b: number) => { // what follows belongs to the sentence, not to a thing "street" is a part of
    const rest = s.slice(b, b + 40);
    // ... or the next detail: a number, a label, something found already ("... policy number HX-20391144")
    if (ENDS_HERE.test(rest) || /^\.? {1,2}(?:[(+]?\d|\p{L}[\p{L}-]{1,11}:|\p{Lu}{1,2}\d|(?:phone|tel|mobile|mail|web)\b)/u.test(rest) || got.some((p) => p.start >= b && p.start <= b + 16 && !/[?!\n]|\.(?! ?\d)/.test(s.slice(b + 1, p.start) + s[p.start]))) return true;
    const w = NEXT_WORD.exec(rest)?.[1];
    return w !== undefined && (V.SENTENCE_WORDS.has(w.toLowerCase()) || !known(w));
  };
  // "3 May 1987 Maren St. John", "Lindenweg 12 Aoife Hill O'Rourke": the number belongs to the detail before it
  const noHouse = (a: number) => got.some((p) => (p.kind === "birthdate" || p.kind === "address") && p.start <= a && p.end > a);
  // "555-010-4477 Aoife Hill O'Rourke": is the number a house or the end of another one, is "Hill" a street or a name? Nobody can tell,
  // so the words with a capital that run on go with it: half a name never stays
  const runsOn = (a: number, b: number) => /[\d-],? ?$/.test(before(a)) ? /^(?:\.? {1,2}\p{Lu}[\p{Ll}'][\p{L}'-]*){0,3}/u.exec(s.slice(b, b + 60))![0].length : 0;
  const houseNo = (h: string) => /^\d+/.exec(h)![0];
  // the streets with the number behind them come first: their number is not the house number of what follows
  each(EU_ONE, (m, a) => { if (!isYear(m[2])) putA(a, a + m[0].length); });
  each(EU_CAPITAL, (m, a) => { if (!isYear(m[2]) && !/^(?:Brigade|Renegade|Upgrade|Necktie|Norweg|Stammplatz|Arbeitsplatz)$/i.test(m[1])) putA(a, a + m[0].length); });
  each(EU_SMALL, (m, a) => { if (!isYear(m[2]) && !known(m[1]) && !V.NO_STREET.has(m[1].toLowerCase())) putA(a, a + m[0].length); });
  each(EU_TWO, (m, a) => { // it begins on its own line, and at a title that is a part of it: "Maren Halvorsen Dr. Mill Str. 12"
    const head = m[0].slice(0, m[0].lastIndexOf(m[1])), title = [...head.matchAll(/(?<=\s)(?:Dr|Prof|St)\.? /g)].at(-1);
    const from = Math.max(head.lastIndexOf("\n") + 1, title?.index ?? 0);
    if (!isYear(m[1])) putA(a + from, a + m[0].length);
  });
  for (const rx of [EU_TWO_LOWER, CALLE, CALLE_LOWER]) each(rx, (m, a) => { if (!isYear(m[1])) putA(a, a + m[0].length); });
  each(STREET_EN, (m, a) => {
    if (isYear(houseNo(m[1])) && YEAR_WORD.test(before(a)) || PUBLIC_ADDRESS.test(m[0])) return;
    const b = a + streetEnd(m[0], s.slice(a + m[0].length, a + m[0].length + 6)), way = b < a + m[0].length ? /\S+$/.exec(s.slice(a, b))![0] : m[3];
    if (noHouse(a)) return;
    if (WEAK.has(way.toLowerCase()) && !/^\p{L}/u.test(m[0]) && !HOME_CUE.test(before(a)) && !goesOn(b) && !/^\s\p{Lu}/u.test(s.slice(b, b + 2)) && !/^(?:Dr|Ct|Sq|Pl)$/.test(way)) return;
    if (s.slice(a + m[0].indexOf(m[2]), b).split(/\s+/).slice(0, -1).some((w) => V.NOT_IN_STREET.has(w.toLowerCase()) && w !== "High")) return;
    putA(a, b === a + m[0].length ? b + runsOn(a, b) : b);
  });
  each(STREET_LOWER, (m, a) => {
    const b = a + streetEnd(m[0], s.slice(a + m[0].length, a + m[0].length + 6)), way = b < a + m[0].length ? /\S+$/.exec(s.slice(a, b))![0] : m[3];
    const names = m[2].trim().split(/\s+/);
    if (noHouse(a) || FRENCH_WAY.test(names[0])) return;
    if (/\n/.test(s.slice(a, b))) return a + m[0].indexOf("\n"); // small letters give no hint that a line goes on
    if (names.some((w) => V.NOT_IN_STREET.has(w.toLowerCase())) || PUBLIC_ADDRESS.test(m[0]) || isYear(houseNo(m[1])) && YEAR_WORD.test(before(a))) return;
    // "14 elm street": the plain words for a street need no more than that it is not "the 3 ... street food ...". The others are
    // ordinary words too, so what follows has to fit
    const strong = !WEAK.has(way.toLowerCase()), next = /^ {1,2}(\p{Ll}[\p{L}'-]*)(?! {0,2}:)/u.exec(s.slice(b, b + 40))?.[1];
    if (strong && !V.STREET_THINGS.has(next ?? "") && !/\b(?:a|an|the|this|these|those|only|about|all|over|under|top|than|per|x|for|within|every|some)\s+$/i.test(before(a))) { putA(a, b); return; }
    const ends = m[0].endsWith(".") && b === a + m[0].length || goesOn(b) || /^ {1,2}\p{Lu}/u.test(s.slice(b, b + 3));
    if (!ends) return;
    if (!strong && names.some((w) => !known(w) && !/^st$/i.test(w))) { putA(a, b); return; }
    // a cue before it, or the address stands between commas or line ends by itself
    if (AT_HOME.test(before(a)) || (/(?:^|[\n.,;:(|/-])\s*$/.test(s.slice(Math.max(0, a - 3), a)) || got.some((p) => p.end <= a && p.end >= a - 2) || /\d[\p{L}\d]{0,3} $/u.test(before(a)) || /^(?:dr|ct|sq|pl)$/i.test(way) && /\p{Lu}\p{L}+ $/u.test(before(a))) && ends) putA(a, b);
  });
  each(STREET_NUMBER, (m, a) => {
    const b = a + m[0].length;
    if (isYear(houseNo(m[2])) || /nightmare on\s+$/i.test(before(a)) || !ENDS_HERE.test(s.slice(b, b + 3)) && !goesOn(b)) return;
    if (AT_HOME.test(before(a)) || /(?:^|[\n,;:(])\s*$/.test(s.slice(Math.max(0, a - 3), a))) putA(a, b);
  });
  each(UNIT_STREET, (m, a) => putA(a, a + m[0].length));
  for (const rx of [EU_AT, RUE_LOWER, PO_BOX]) each(rx, (m, a) => putA(a, a + m[0].length));
  each(RUE, (m, a) => {
    if (!/\p{Lu}/u.test(m[0])) return;
    // it takes up to four words; when a name runs on behind them ("12 rue des Lilas Maren St. John"), only the first is the street's
    const words = m[0].match(/\p{Lu}[\p{L}'-]*/gu)!.length, after = s.slice(a + m[0].length, a + m[0].length + 6);
    const long = words > 3 && /^ {1,2}\p{Lu}/u.test(after) || /[ -]St$/.test(m[0]) && /^\. \p{Lu}/u.test(after), first = /^.*?\d.*?\p{Lu}[\p{L}'-]*/u.exec(m[0]);
    putA(a, a + (long && first ? first[0].length : m[0].length));
  });
  each(RUE_SMALL, (m, a) => {
    const w = m[1].split(/\s+/).filter(Boolean), k = w.findIndex((x) => FRENCH_GOES_ON.test(x)), take = k < 0 ? w : w.slice(0, k);
    if (take.length) putA(a, a + m[0].indexOf(m[1]) + m[1].indexOf(take.at(-1)!) + take.at(-1)!.length);
  });
  for (const x of addr) {
    AFTER_HOUSE.lastIndex = 0;
    const m = AFTER_HOUSE.exec(small.slice(x[1], x[1] + 32));
    if (m?.[0]) { x[1] += m[0].length; put(x[0], x[1], "address"); }
  }
  each(JAPAN, (m, a) => putA(a, a + m[0].length));             // number-first blocks, only with the district word that marks them
  each(HOME_STREET, (m, a) => putA(...grp(m, a, m[1])));       // a street without a number, only when the writer says it is a home

  // 6. postcodes: the exact forms alone, the plain numbers only beside an address or a label
  each(PC_UK, (m, a) => { if (!/\s\d(?:GB|TB)$/.test(m[0])) put(a, a + m[0].length, "postcode"); });
  whole(PC_CA, "postcode");
  whole(PC_IE, "postcode");
  for (const rx of [PC_NL, PC_NL2]) each(rx, (m, a) => { if (!isYear(m[0].slice(0, 4))) put(a, a + m[0].length, "postcode"); });
  each(PC_LABEL, (m, a) => put(...grp(m, a, m[1]), "postcode"));
  for (const [, e] of addr) {
    PC_BESIDE.lastIndex = 0;
    const m = PC_BESIDE.exec(view.slice(e, e + 60));
    if (m && !(/^\d{4}$/.test(m[2]) && isYear(m[2]) && /(?:^|[\s,])\p{Ll}\p{L}*,?\s*$/u.test(m[1]))) {
      // digits that go on after it ("0117 496 012") are no postcode, whatever they are: all of them, or none
      const from = e + m[1].length, on = /^\d+$/.test(m[2]) ? /^(?:[ /-]\d{2,8}){1,4}(?![\d\p{L}%]|[.,]\d)/u.exec(s.slice(e + m[0].length, e + m[0].length + 40)) : null;
      put(from, e + m[0].length + (on?.[0].length ?? 0), on ? "phone" : "postcode");
    }
  }

  // 7. phone numbers
  const notDate = (v: string) => !/^\d{1,4}[-/.]\d{1,2}[-/.](?:19|20)?\d\d\b/.test(v) || /^0\d\.\d\d\.\d\d\.\d\d/.test(v);
  const inOne = (i: number) => got.find((p) => p.kind !== "postcode" && p.start <= i && p.end > i);
  const upTo = (a: number, v: string) => s.slice(a, Math.min(a + v.length, ...got.filter((p) => p.kind !== "postcode" && p.start > a).map((p) => p.start))).replace(/\D+$/, "");
  each(PH_PLUS, (m, a) => { // ("0044" can stand inside a bank account number)
    const at = inOne(a);
    if (at) return at.end;
    put(a, a + upTo(a, m[0]).length, "phone");
  });
  each(PH_US, (m, a) => { if (m[1] !== " " || !/00$/.test(m[0]) && (!/\d\s$/.test(s.slice(Math.max(0, a - 2), a)) || got.some((p) => p.start <= a - 2 && p.end > a - 2))) put(a, a + m[0].length, "phone"); });
  whole(PH_US_TOLL, "phone");
  whole(PH_BR, "phone");
  each(PH_ZERO, (m, a) => { // digits run on into the next detail ("0117 496 0123 14 Elm Street"): up to it, and whole groups of at most 12 digits
    const at = inOne(a);
    if (at) return at.end;
    let v = upTo(a, m[0]);
    while (digits(v).length > 12) v = v.replace(/[^\d]+\d+$/, "");
    if (digits(v).length < 9 && digits(m[0]).length <= 12) v = m[0]; // its last group was taken for a house number ("06 12 34 56 78 Dr. ...")
    if (digits(v).length >= 9 && notDate(v)) put(a, a + v.length, "phone");
    return a + v.length;
  });
  whole(PH_MOBILE, "phone");
  each(PH_WORD, (m, a) => { if (notDate(m[1]) && !/^(?:19|20)\d\d[ -]/.test(m[1])) put(...grp(m, a, m[1]), "phone"); });

  // digits that go on behind a number that was found belong to it, or to a detail that ran into it: never half of them
  for (const p of got.filter((p) => p.kind === "id" || p.kind === "phone" || p.kind === "postcode")) {
    const more = /^(?:[ ./-]{1,2}\d{5,14}|(?:[ ./-]{1,2}\d{2,8}){2,5})(?![\d\p{L}%]|[.,]\d)/u.exec(s.slice(p.end, Math.min(p.end + 60, ...got.filter((q) => q.start >= p.end).map((q) => q.start))));
    if (more) put(p.start, p.end + more[0].length, p.kind);
  }

  // 8. names of people: only with a sign that the person is somebody the writer knows, or beside another private detail
  let ends: number[] | null = null;
  const sentence = (a: number) => {
    if (!ends) { ends = [0]; each(SENTENCE_END, (m, i) => { ends!.push(i + m[0].length); }); ends.push(s.length); }
    let lo = 0, hi = ends.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (ends[mid] <= a) lo = mid; else hi = mid; }
    return s.slice(ends[lo], ends[hi]);
  };
  const taken: string[] = [];
  const nameAt = (a: number, run: string, plain = false, titled = false) => {
    let v = run;
    for (let m; (m = /^([\p{L}']+)\s+(?=\S)/u.exec(v)) && NOT_NAME.has(m[1].toLowerCase()) && !TITLE_RX.test(v);) { a += m[0].length; v = v.slice(m[0].length); }
    const bare = () => v.replace(TITLE_RX, "").split(/\s+/);
    while (bare().length > 1 && NOT_NAME.has(bare().at(-1)!.toLowerCase())) v = v.replace(/\s+\S+$/, "");
    const ws = bare();
    if (NOT_NAME.has(ws[0].toLowerCase()) || !titled && (ORG.test(v) || PLACE2.test(v))) return;
    if (plain && (ws.length < 2 || ws.every(known))) return;
    if (put(a, a + v.length, "name")) taken.push(...ws.filter((w) => /^\p{Lu}/u.test(w) && w.length >= 3));
  };
  const nm = (rx: RegExp, plain = false) => each(rx, (m, a) => nameAt(grp(m, a, m[1])[0], m[1], plain));
  const names = (m: RegExpExecArray, a: number) => { // "Emma and Noah", "Emma, Noah and Li"
    let i = grp(m, a, m[1])[0];
    for (const w of m[1].split(SPLIT)) { i = s.indexOf(w, i); nameAt(i, w); i += w.length; }
  };
  for (const rx of RELATION) each(rx, names);
  each(THEIR_RELATION, (m, a) => { if (FIRST.test(sentence(a))) names(m, a); });
  each(THE_JOB_NAME, (m, a) => { if (FIRST.test(sentence(a))) nameAt(grp(m, a, m[1])[0], m[1]); });
  nm(NAME_THEN_RELATION);
  each(A_RELATION, (m, a) => { if (FIRST.test(sentence(a))) nameAt(grp(m, a, m[1])[0], m[1]); });
  each(THE_JOB_AFTER, (m, a) => { if (/\b(?:I|my|me|our|us|we|i|i'd|I'd)\b/i.test(sentence(a))) nameAt(a, m[1]); });
  nm(FRIEND_OF_MINE);
  nm(TENANT_NAME, true);
  each(NAME_LABEL, (m, a) => { nameAt(grp(m, a, m[1])[0], m[1]); return a + m[0].indexOf(":") + 1; }); // "Contact: Name: ..."
  for (const rx of [I_TOLD, MET_WITH, WROTE_TO_ME, FROM_HERE, DEAR, SIGNED, SIGNED_SHORT, ASK_NAME, MY_NAME_IS]) nm(rx);
  nm(I_AM, true);
  nm(IS_MY_RELATION);
  nm(NAME_IS, true);
  const isPublic = (v: string, a: number) => {
    const w = v.replace(/'s$/, "").split(/\s+/).at(-1)!, n = w[0].toUpperCase() + w.slice(1).toLowerCase();
    return V.NO_PERSON.has(n) || V.PUBLIC_SURNAMES.has(n) && !MYSELF.test(s.slice(Math.max(0, a - 150), a + 150));
  };
  each(TITLED, (m, a) => {
    if (isPublic(m[2], a) || (/^(?:MR|MRS|MS|Miss|miss|ms)$/.test(m[1]) || /^\p{Lu}+$/u.test(m[2])) && m[2].split(/\s+/).every(known)) return;
    nameAt(a, m[0], false, true);
  });
  each(TITLED_LOWER, (m, a) => { if (!isPublic(m[1], a) && (!known(m[1]) || V.PUBLIC_SURNAMES.has(m[1][0].toUpperCase() + m[1].slice(1)))) put(a, a + m[0].length, "name"); });
  // Is [a, b) beside another private detail? In the same sentence, or with one line break or full stop between, as in a contact block
  // or on an envelope: then the name ends its line and the detail follows, or the name stands alone between two such ends.
  const near = got.filter((p) => p.kind !== "name");
  const beside = (a: number, b: number): boolean => {
    const alone = /(?:^|[\n.;|] {0,3})$/.test(s.slice(Math.max(0, a - 4), a)) && /^ {0,2}(?:$|[\n.;|])/.test(s.slice(b, b + 3));
    return near.some((p) => {
      if (p.start > b + 60 || a > p.end + 60) return false;
      const gap = p.start >= b ? s.slice(b, p.start) : a >= p.end ? s.slice(p.end, a) : null;
      if (gap === null) return false;
      const stop = /(?<!\b(?:geb|tel|addr|no|nr|str|st|ph|mob|b))[.?!] (?! {0,2}[|/;-])/i.test(gap);
      if (!stop && !/\n/.test(gap)) return true;
      if (p.start >= b && (!stop && /^\W{0,3}\n{1,2}[^\n]{0,20}$/.test(gap) || /^\. {1,3}(?:\p{L}[\p{L}-]{1,11}[:.]? ){0,2}$/u.test(gap))) return true;
      return alone && /^[^\n.]{0,4}(?:\.{0,2},? {0,3}\n{1,2}|\.{1,2} {1,3})[^\n]{0,20}$/.test(gap);
    });
  };
  /** A name's words up to the next detail: "Maren Halvorsen Flat 3, 9 ...", "Dr Halvorsen Dr. Mill Str. 12". */
  const nameRun = (a: number, v: string) => s.slice(a, Math.min(a + v.length, ...near.filter((p) => p.start > a).map((p) => p.start))).trimEnd();
  each(DOCTOR, (m, a) => {
    if (isPublic(m[1], a) || /^\p{Lu}+$/u.test(m[1]) && known(m[1])) return;
    const t = sentence(a), prof = /^prof/i.test(m[0]);
    if (!prof && (FIRST.test(t) || !/ /.test(m[1]) && CARE.test(t)) || near.length && beside(a, a + nameRun(a, m[0]).length)) nameAt(a, nameRun(a, m[0]), false, true);
  });
  // two or more name words beside a detail. Words that are all in the dictionary are no name (the town after an address: "Newton Abbot")
  if (near.length) each(FULL_NAME, (m, a) => {
    const inside = near.find((p) => p.start <= a && p.end > a);
    if (inside) return inside.end;
    const run = nameRun(a, m[0]), b = a + run.length;
    if (!/\s/.test(run)) return b;
    if (beside(a, b)) nameAt(a, run, true);
  });
  // the signed-in person's own full name, in any letters (plain text, never a pattern)
  const own = (o.ownName ?? "").normalize("NFKC").trim().replace(/\s+/g, " ");
  if (own.includes(" ")) {
    const low = s.toLowerCase(), w = own.toLowerCase();
    if (low.length === s.length) for (let i = low.indexOf(w); i >= 0; i = low.indexOf(w, i + w.length)) if (!/\p{L}/u.test(s[i - 1] ?? "") && !/\p{L}/u.test(s[i + w.length] ?? "")) { put(i, i + w.length, "name"); taken.push(...own.split(" ").filter((x) => x.length >= 3)); }
  }
  // the same name again, by any of its words (o.also: the names found in the other gaps of the same question)
  const again = new Set([...taken, ...(o.also ?? [])]);
  if (again.size) each(AGAIN, (m, a) => { for (const w of [m[0], m[0].replace(/'s$/, "")]) if (again.has(w)) { put(a, a + w.length, "name"); return; } });
  o.found?.push(...taken);

  return got.map((p) => ({ start: at[p.start], end: at[p.end - 1] + (text.codePointAt(at[p.end - 1])! > 0xffff ? 2 : 1), kind: p.kind })).sort((x, y) => x.start - y.start);
}

const SHARE_HOST = K(/(?:^|\.)(?:docs|drive|calendar|photos|forms|sites|meet)\.google\.com$|(?:^|\.)(?:forms\.gle|photos\.app\.goo\.gl|maps\.app\.goo\.gl|1drv\.ms|onedrive\.live\.com|sharepoint\.com|we\.tl|wetransfer\.com|icloud\.com|calendly\.com|docsend\.com|teams\.live\.com|whereby\.com)$/i);
const SHARE_PATH: Array<[RegExp, RegExp]> = [[/(?:^|\.)zoom\.us$/i, /^\/(?:j|my|w|s|rec)\//i], [/(?:^|\.)teams\.microsoft\.com$/i, /^\/(?:l|meet)\//i], [/(?:^|\.)dropbox\.com$/i, /^\/(?:s|scl|sh|t|l|request)\//i],
  [/(?:^|\.)box\.com$/i, /^\/(?:s|file|folder)\//i], [/(?:^|\.)linkedin\.com$/i, /^\/(?:in|pub)\//i], [/(?:^|\.)facebook\.com$/i, /^\/(?:profile\.php|people\/)/i], [/(?:^|\.)discord\.(?:gg|com)$/i, /^\/(?:invite\/|\w+$)/i], [/(?:^|\.)wa\.me$/i, /^\/\+?\d{8,}/]];
/** Sites where one name after the host is somebody's page. Whose, a rule cannot tell: it counts as private when it is written like a
 *  person's name (jonas.weber.9) or the writer says "my", "his", "her". "facebook.com/nasa" stays. */
const PROFILE_HOST = K(/^(?:www\.|m\.)?(?:facebook|fb|instagram|threads|tiktok|twitter|x|github|snapchat|pinterest|strava|t)\.(?:com|net|me)$/i);
const NAME_LIKE = K(/^@?\p{L}{2,20}[._-]\p{L}{2,20}(?:[._-]?\d{1,8})?$/u);
const MAP_HOST = K(/(?:^|\.)(?:google\.[a-z.]{2,6}|openstreetmap\.org|bing\.com|maps\.apple\.com)$/i);
const OWN_PAGE = K(/\b(?:my|our|his|her|their)\s(?:\w+\s){0,2}(?:blog|web ?site|site|web ?page|page|shop|store|profile|account|cv|resume|portfolio|linkedin|facebook|instagram|photos?|pictures|album|calendar|channel|link)\b[^?!\n]{0,20}$/i);
const PERSON_PATH = K(/\/(?:~|(?:users?|profiles?|people|members?|in|u)\/)([^/]+)/i);
export function personalUrl(u: URL, before = ""): boolean {
  if (u.username || u.password) return true;
  if (SHARE_HOST.test(u.hostname)) return true;
  if (SHARE_PATH.some(([h, p]) => h.test(u.hostname) && p.test(u.pathname))) return true;
  const rest = u.pathname + u.search + u.hash;
  let dec = rest; try { dec = decodeURIComponent(rest); } catch { /* */ }
  if (/[^\s/@=&?]+@[\w-]+\.\w{2,}/.test(dec)) return true;
  const seg = dec.split(/[?#]/)[0].split("/").filter(Boolean);
  if (PROFILE_HOST.test(u.hostname) && seg.length === 1 && (NAME_LIKE.test(seg[0]) || /\b(?:my|his|her|their|our)\b[^?!\n]{0,24}$/i.test(before))) return true;
  if (OWN_PAGE.test(before)) return true;
  const page = PERSON_PATH.exec(dec);
  if (page && (/\/~/.test(page[0]) || NAME_LIKE.test(page[1]))) return true;
  if (MAP_HOST.test(u.hostname) && /maps|search|directions/.test(u.hostname + u.pathname)) {
    const place = dec.replace(/[+_]/g, " ").replace(/[/?&=,]/g, "\n");
    if (/\d/.test(place) && find(place).some((p) => p.kind === "address")) return true;
  }
  if (/\/(?:invite|invitation|unsubscribe|reset|verify|magic-link|s|share|shared)\/[\w-]{5,}/i.test(u.pathname)) return true;
  if (/\/users?\/[^/]+\/(?:settings|account|orders|profile|messages)\b/i.test(u.pathname)) return true;
  return /[?&#](?:e-?mail|token|access_token|key|api_?key|auth|surname|customer|(?:first|last|full)_?name|postcode|address|dob|sig|signature|password|pwd|session|sid|code|invite|user|uid|phone)=[^&#]+/i.test(rest);
}
