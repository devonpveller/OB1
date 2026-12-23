// THE TEXT CHECK (rw-research-text-check; operator 2026-12-22): which parts of a person's own text are private details, found
// with fixed rules on this server before the text becomes internet searches. Pure: no I/O, no model, no clock.
//
// The contract (what is covered, with examples, and what is not) is contract.ts; the lists it is measured on are fixtures/.
// It does NOT find everything (about one detail in five in texts it had never seen, findings/rw-research-text-check.md),
// so nothing that shows its result may say that it does.
//
// What tells a private person's name from a public one: a CLUE (my neighbour X, I told X, X emailed me, Dear X, a label, the
// signed-in person's own name) or another private detail in the same sentence. A name without a clue stays: measured, taking
// every full name out opened the window on 20 to 38 of 100 ordinary texts.
//
// Speed: every repeat below is bounded and every pattern is built once, so the time grows with the text's length only; rule.ts
// refuses a text longer than the doors can send. A new pattern keeps both (textcheck_test.ts, "speed").
import { words as WORDS } from "./words.ts";

export type Kind = "address" | "postcode" | "email" | "phone" | "id" | "url" | "birthdate" | "name";
export interface Part { start: number; end: number; kind: Kind }
export interface Opts { ownName?: string; also?: readonly string[]; found?: string[]; late?: () => boolean }
/** Thrown when `late()` says so between two patterns: an unfinished look is never an answer. */
export class TooSlow extends Error {}

// one character in, one or more out, with the way back: offsets stay those of the text the person sees
function fold(text: string): { s: string; at: number[] } {
  let s = ""; const at: number[] = []; let i = 0;
  for (const ch of text) {
    if (!/[\p{Cf}\p{Default_Ignorable_Code_Point}]/u.test(ch)) {
      let n = ch.normalize("NFKC");
      if (/[‐-―−]/.test(ch)) n = "-";
      if (/[‘’]/.test(ch)) n = "'";
      if (/[^\S\n]/.test(n)) n = " ";
      if (/^\p{M}$/u.test(ch)) n = ch;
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

const MONTH = "(?:jan(?:uary|uar|vier|eiro|uari)?|feb(?:ruary|ruar|ruari)?|f[ée]v(?:rier|ereiro)?|mar(?:ch|s|zo|ço)?|m[äa]rz|maart|apr(?:il|ile)?|avril|abril|may|mai|mayo|maio|maggio|mei|maj|june?|juni|juin|junio|junho|giugno|july?|juli|juillet|julio|julho|luglio|aug(?:ust|ustus)?|ao[uû]t|agosto|sept?(?:ember|embre)?|septiembre|setembro|settembre|o[ck]t(?:ober|obre|ubre)?|outubro|ottobre|nov(?:ember|embre|iembre|embro)?|de[czs](?:ember|embre|iembre|embro)?|d[ée]cembre|dicembre|gennaio|enero|febbraio|febrero|aprile)\\.?";
const DATE = `(?:\\d{1,2}(?:st|nd|rd|th)?\\.?\\s+(?:of\\s+|de\\s+)?${MONTH}(?:,?\\s+(?:de\\s+)?(?:19|20)\\d\\d)|${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+(?:19|20)\\d\\d|(?:19|20)\\d\\d[-/.]\\d{1,2}[-/.]\\d{1,2}|\\d{1,2}[-/.]\\d{1,2}[-/.](?:19|20)?\\d\\d)`;
const SHORT_DATE = `(?:\\d{1,2}(?:st|nd|rd|th)?\\.?\\s+(?:of\\s+)?${MONTH}|${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?)`;

const T = "\\p{Lu}[\\p{L}\\p{M}'.-]{0,24}";                       // a word with a capital
const SUFFIX = "Street|St|Avenue|Ave|Road|Rd|Lane|Ln|Boulevard|Blvd|Drive|Dr|Court|Ct|Place|Pl|Way|Terrace|Parkway|Pkwy|Highway|Hwy|Crescent|Cres|Close|Square|Sq|Gardens|Grove|Row|Mews|Walk|Quay|Hill|Rise|Circle|Trail|View|Parade|Vale|Meadows?|Esplanade|Wharf";
const UNIT = "(?:,?\\s*(?:Apt|Apartment|Flat|Unit|Suite|Ste|#)\\.?\\s*#?\\w{1,5}\\b)";
const FLOOR = "(?:-?[A-Z]\\b)?(?:,?\\s*(?:appartement|appt?\\.?|apto\\.?|apartamento|piso|whg\\.?|wohnung|m\\.|flat|unit|apt\\.?|interno|int\\.)\\s*\\w{1,5}\\b|,\\s*\\d{1,2}[A-Z]\\b)?(?:,\\s*\\d{1,2}\\.?\\s*(?:th|tv|mf|sal|OG|Stock|etage|piso)\\b\\.?(?:\\s*(?:th|tv|mf)\\b\\.?)?)?";
const PUBLIC_ADDRESS = /^(?:(?:10|11) Downing Street|1600 Pennsylvania Ave(?:nue)?|221B Baker Street|\d{1,2} Wall Street)$/i;

const RELATION = "neighbou?r|friend|wife|husband|partner|boss|colleague|coworker|co-worker|son|daughter|mother|father|mom|mum|dad|brother|sister|uncle|aunt|cousin|manager|client|patient|tenant|landlord|landlady|lodger|flatmate|roommate|housemate|cleaner|nanny|builder|plumber|electrician|lawyer|solicitor|accountant|therapist|doctor|dentist|teacher|student|employee|assistant|customer|grandma|grandpa|grandmother|grandfather|grandson|granddaughter|niece|nephew|girlfriend|boyfriend|fianc[ée]e?|kid|child|baby|stepson|stepdaughter|mother-in-law|father-in-law|brother-in-law|sister-in-law";
const WORK = "surgeon|nurse|gp|midwife|physio|vet|contractor|roofer|agent|carer|childminder|instructor|coach";
const FOREIGN_REL = "Frau|Mann|Nachbar(?:in)?|Vermieter(?:in)?|Freund(?:in)?|Sohn|Tochter|Mutter|Vater|Chef(?:in)?|Bruder|Schwester|buurman|buurvrouw|vrouw|man|zoon|dochter|huisbaas|voisine?|femme|mari|fils|fille|propriétaire|vecin[oa]|mujer|marido|esposa?|hij[oa]|jefe|caser[oa]|vicin[oa]|moglie|marito|figli[oa]|nabo|kone|søn|datter|granne|fru|sąsiad(?:ka)?|żona|mąż";
const FIRST = /\b(?:I|[Mm]y|[Mm]e|[Oo]ur|[Uu]s)\b/;
const HONOR = "(?:Mr|Mrs|Ms|Miss|Mx|Dr|Prof|Herr|Frau|Mme|Mlle|Monsieur|Madame|Señora?|Sra?|Signora?)\\.? {1,3}";
const HONOR_RX = new RegExp(`^${HONOR}`, "u");
const NOT_NAME = new Set("i i'm i'd i've the a an in on at is it he she we you they and or but if so no yes dr mr mrs what which who why when how does do did can will should english german french dutch spanish italian polish swedish danish american british indian chinese japanese january february march april may june july august september october november december monday tuesday wednesday thursday friday saturday sunday google amazon apple microsoft facebook whatsapp nhs covid adhd".split(" "));
const ORG = /\b(?:University|College|Institute|Museum|Hospital|Clinic|School|Council|Department|Ministry|Bank|Company|Ltd|Limited|Inc|GmbH|Corp|LLC|Group|Energy|Center|Centre|Foundation|Association|Society|Court|Street|Road|Avenue|Lane|Park|Station|Airport|Library|Church|Insurance|River|Lake|Mount|Bay|North|South|East|West|Saint|Street|Medicare|Codice|National)\b/;
const PLACE2 = /^(?:New York|Los Angeles|San \p{L}+|Santa \p{L}+|São \p{L}+|Sao \p{L}+|Buenos Aires|Rio de Janeiro|Hong Kong|New \p{L}+|Great Britain|United \p{L}+|Costa Rica|Puerto Rico|Sri Lanka|Las Vegas|Cape Town|Den Haag|Bad \p{L}+|Le \p{L}+|La \p{L}+|El \p{L}+)$/u;

const born = `\\b(?:date of birth|d\\.?o\\.?b\\.?|birth ?date|birthday|geburtsdatum|geboortedatum|data di nascita|fecha de nacimiento|date de naissance|born|geboren|geb\\.|n[ée]e?|nacid[oa]|nat[oa]|nascid[oa]|født|född|ur\\.|urodzon[ya]|data urodzenia|f[øo]dselsdato|f[öo]delsedatum|data de nascimento)(?:\\s+(?:is|was|on|am|op|le|el|il|em|den|the)){0,3}\\s{0,3}[:=]?\\s{0,3}`;
const LONE = "iban|ssn|social security|national insurance|n\\.?i\\.? n(?:o|umber)|bsn|sin|nhs|nino|steuer-?id|steuernummer|kontonummer|dni|nie|nif|pesel|cpf|cpr|cnp|aadhaar|personnummer|medicare|medicaid|passport|reisepass|paspoort|sort code|routing number|driver'?s licen[cs]e|driving licen[cs]e|tax id|tin|mrn|patient id|curp|pps(?:n)?|tfn|utr|tax reference";
const WITH_NO = "account|acct|bank account|policy|member(?:ship)?|customer|cust|client|insurance|patient|case|claim|employee|student|reference|booking|contract|card|konto|licen[cs]e";
const IS = "(?:is|lautet|ist|es|est|è|är|er|:|=|#)?";
const NUM = "([A-Z]{0,5}[ -]?\\d[\\dA-Z]{0,24}(?:[ ./-](?=[\\dA-Z]{0,11}\\d)[\\dA-Z]{1,12}){0,8})";
const W = "(?<![\\p{L}\\p{M}])(?:\\p{Lu}[\\p{Ll}\\p{M}]{1,24}(?:['-]?\\p{Lu}[\\p{Ll}\\p{M}]{1,24}){0,3}|\\p{Lu}'\\p{Lu}\\p{Ll}{1,24})";
const PART = "van der|van den|van de|van|von|de la|de|da|dos|del|der|di|al|el|bin|ben|le|ter|ten";
const RUN = `((?:${HONOR})?(?:${W})(?: {1,3}(?:\\p{Lu}\\. {1,3})?(?:(?:${PART}) {1,3})?(?:${W})){0,3})`;
const RUN2 = `((?:${HONOR})?(?:${W})(?: {1,3}(?:\\p{Lu}\\. {1,3})?(?:(?:${PART}) {1,3})?(?:${W})){1,3})`;
const BORN_ON = new RegExp(`${born}(?:\\([^)]{0,12}\\)\\s*)?(${DATE})`, "giu");
const BIRTHDAY = new RegExp(`\\b(?:my|his|her|our|their)\\b[^.?!\\n]{0,30}\\bbirthday(?:\\s+(?:is|was|on))*\\s+(${SHORT_DATE})`, "giu");
const LABELLED_ID = new RegExp(`\\b(?:${LONE})\\b(?:\\s*(?:number|no|nr|id|#)\\b\\.?)?\\s*${IS}\\s*${NUM}`, "giu");
const NUMBERED_ID = new RegExp(`\\b(?:${WITH_NO})\\s*(?:(?:number|no|nr|id)\\b\\.?|#|:)\\s*${IS}\\s*${NUM}`, "giu");
const MY_ACCOUNT = new RegExp(`\\b(?:my|his|her|our|their)\\s+(?:bank\\s+)?(?:acct|account)\\s*(?:is|:)?\\s*${NUM}`, "giu");
const STREET_EN = new RegExp(`(?:\\b(?:Flat|Apt|Apartment|Unit|Suite)\\.?\\s*\\w{1,5},?\\s+)?\\b(\\d{1,5})[a-zA-Z]?(?:[-/]\\d{1,4}[a-z]?)?,?\\s+((?:(?:${T}|\\d{1,3}(?:st|nd|rd|th))\\s+){1,4}(?:${SUFFIX}))\\b(?!\\s+\\d{4}\\b)(?:\\s+(?:NW|NE|SW|SE|N|S|E|W)\\b)?${UNIT}?`, "gu");
const FLAT_AFTER = new RegExp(`^${FLOOR}`, "iu");
const HOME_STREET = new RegExp(`\\b(?:I|we|my|our)\\b[^.?!\\n]{0,40}\\b(?:live|lives|lived|living|house|home|flat|apartment|moved|moving|address)\\b[^.?!\\n]{0,12}?\\b(?:on|at|in|to|is)\\s+((?:${T}\\s+){1,3}(?:${SUFFIX}))\\b`, "gu");
const THE_JOB_NAME = new RegExp(`\\b[Tt]he {1,3}(?:${RELATION}|${WORK}), {1,3}${RUN},`, "gu");
const THEIR_RELATION = new RegExp(`\\b(?:[Hh]is|[Hh]er|[Tt]heir) {1,3}(?:ex-)?(?:${RELATION}),? {1,3}${RUN}`, "gu");
const FULL_NAME = new RegExp(RUN2, "gu");
const MY_RELATION = new RegExp(`\\b(?:[Mm]y|[Oo]ur) {1,3}(?:\\p{Ll}{1,20} {1,3})?(?:ex-)?(?:${RELATION}),? {1,3}(?:called {1,3}|named {1,3}|is {1,3})?${RUN}`, "gu");
const TENANT_NAME = new RegExp(`\\b(?:[Pp]atient|[Tt]enant|[Cc]lient|[Cc]ustomer|[Ll]andlord|[Ee]mployee|[Pp]upil|[Ss]tudent) {1,3}${RUN2}`, "gu");
const NAME_LABEL = new RegExp(`\\b(?:[Nn]ame|[Pp]atient|[Tt]enant|[Cc]lient|[Cc]ustomer|[Cc]ontact|[Aa]ttn|[Ee]mployee|[Aa]pplicant|[Ll]andlord|[Rr]ecipient|[Oo]wner|[Bb]uyer|[Ss]eller|[Cc]are of|[Cc]/[Oo]) {0,3}:? {0,3}(?<=: {0,3})${RUN}`, "gu");
const I_TOLD = new RegExp(`\\b(?:I|[Ww]e) {1,3}(?:\\p{Ll}{1,20} {1,3})?(?:told|asked|emailed|e-mailed|called|texted|met|saw|visited|messaged|phoned|know|spoke (?:to|with)|talked (?:to|with)) {1,3}(?:with {1,3})?${RUN}`, "gu");
const MET_WITH = new RegExp(`(?:^|[.\\n]\\s{0,3})(?:Met|Spoke|Talked|Lunch|Call|Meeting) {1,3}(?:with|to) {1,3}${RUN}`, "gu");
const WROTE_TO_ME = new RegExp(`${RUN} {1,3}(?:has {1,3})?(?:emailed|e-mailed|called|texted|told|asked|messaged|phoned|owes) {1,3}(?:me|us)\\b`, "gu");
const DEAR = new RegExp(`\\b(?:[Dd]ear|[Hh]i|[Hh]ello) {1,3}${RUN}(?= {0,3},)`, "gu");
const REGARDS = new RegExp(`\\b(?:[Rr]egards|[Ss]incerely|[Cc]heers|[Bb]est wishes|[Yy]ours truly|[Mm]any thanks),? {1,3}${RUN}`, "gu");
const ASK_NAME = new RegExp(`(?:^|[.\\n]\\s{0,3})(?:Ask|Tell|Remind|Invite|Email|Text|Phone|Call|Pay) {1,3}${RUN} {1,3}(?:whether|if|to|about|for|on|at|that|when)\\b`, "gu");
const MY_NAME_IS = new RegExp(`\\b(?:[Mm]y name is|[Mm]y name's) {1,3}${RUN}`, "gu");
const I_AM = new RegExp(`\\bI(?: am|'m) {1,3}${RUN2}`, "gu");
const FOREIGN_RELATION = new RegExp(`\\b(?:[Mm]eine?|[Mm]ijn|[Mm]on|[Mm]a|[Mm]i|[Mm]io|[Mm]ia|[Mm]in|[Mm]oja|[Mm]ój) {1,3}(?:${FOREIGN_REL}),? {1,3}${RUN}`, "gu");
const IS_MY_RELATION = new RegExp(`${RUN2} {1,3}(?:is|was|er|ist|es|est|är) {1,3}(?:my|our|mein|meine|min|mon|ma|mi|mijn) {1,3}(?:${RELATION}|${FOREIGN_REL})\\b`, "gu");
const NAME_IS = new RegExp(`\\b[Nn]ame {1,3}(?:is {1,3})?${RUN2}`, "gu");

export function find(text: string, o: Opts = {}): Part[] {
  const { s, at } = fold(text);
  const got: Part[] = [];
  const blocked: Array<[number, number]> = [];       // parts already judged (a public link, a doi): nothing inside is read again
  const free = (a: number, b: number) => !blocked.some(([x, y]) => a < y && b > x);
  const put = (a: number, b: number, kind: Kind) => {
    while (b > a && /[\s.,;:]/.test(s[b - 1])) b--;
    while (a < b && /[\s,;:]/.test(s[a])) a++;
    if (b <= a || !free(a, b)) return;
    got.push({ start: a, end: b, kind }); blocked.push([a, b]);
  };
  const each = (rx: RegExp, f: (m: RegExpMatchArray, a: number) => void) => { if (o.late?.()) throw new TooSlow("too slow"); for (const m of s.matchAll(rx)) f(m, m.index!); };
  // group g of match m, as offsets (the group's text is looked up inside the match, last place first)
  const grp = (m: RegExpMatchArray, a: number, g: string): [number, number] => { const i = a + m[0].lastIndexOf(g); return [i, i + g.length]; };

  // 1. web addresses: taken out when a part of them is personal, otherwise left whole and not read again
  each(/\b(?:https?:\/\/|www\.)[^\s<>"`\]]{1,2000}/giu, (m, a) => {
    const raw = m[0].replace(/[).,;:!?']+$/, "");
    let u: URL | null = null; try { u = new URL(/^www/i.test(raw) ? "https://" + raw : raw); } catch { /* */ }
    if (u ? personalUrl(u) : /@/.test(raw)) put(a, a + raw.length, "url"); else blocked.push([a, a + raw.length]);
  });
  // public numbers that look like others
  each(/\bdoi:?\s*10\.\S{1,200}|\b10\.\d{4,9}\/\S{1,200}|\barXiv:?\s*\d{4}\.\d+|\bISBN(?:-1[03])?:?\s*[\dX -]{10,17}|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b(?:sha\d+:)?[0-9a-f]{32,128}\b|\bCAS(?: No\.?)?\s*[\d-]{5,14}/giu, (m, a) => blocked.push([a, a + m[0].length]));

  // 2. e-mail
  each(/(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]{1,64}@(?:[\p{L}\p{N}-]{1,63}\.){1,6}\p{L}{2,24}/gu, (m, a) => { if (!/^git@/i.test(m[0])) put(a, a + m[0].length, "email"); });
  each(/(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]{1,64} {0,2}[[({] ?at ?[\])}] {0,2}[\p{L}\p{N}-]{1,63}(?: {0,2}(?:[[({] ?dot ?[\])}]|\.) {0,2}[\p{L}\p{N}-]{1,63}){1,5}/giu, (m, a) => put(a, a + m[0].length, "email"));
  each(/(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]{1,64} at [\p{L}\p{N}-]{1,63} dot (?:com|org|net|edu|co|de|nl|fr|uk|io)\b/giu, (m, a) => put(a, a + m[0].length, "email"));

  // 3. birth dates (a full date; 1915 or later: nobody older is a living private person)
  each(BORN_ON, (m, a) => { const y = /(?:19|20)\d\d/.exec(m[1]); if (!y || +y[0] >= 1915) put(...grp(m, a, m[1]), "birthdate"); });
  each(BIRTHDAY, (m, a) => put(...grp(m, a, m[1]), "birthdate"));

  // 4. account, card and identity numbers
  each(/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g, (m, a) => { const v = m[0].replace(/ /g, ""); if (v.length >= 15 && v.length <= 34 && digits(v).length >= 9 && mod97(v)) put(a, a + m[0].length, "id"); });
  each(/(?<![\d.,-])\d(?:[ -]?\d){12,18}(?![\d,.]\d|\d)/g, (m, a) => { const d = digits(m[0]); if (/^(?:4|5[1-5]|2[2-7]|3[47]|6)/.test(d) && luhn(d)) put(a, a + m[0].length, "id"); });
  each(/(?<![\d-])(?!000|666|9)\d{3}-\d{2}-\d{4}(?![\d-])/g, (m, a) => put(a, a + m[0].length, "id"));
  each(/\b[A-Z]{2} ?\d{2} ?\d{2} ?\d{2} ?[A-D]\b/g, (m, a) => put(a, a + m[0].length, "id"));
  each(/\b[A-Z]{6}\d{2}[A-EHLMPRST]\d{2}[A-Z]\d{3}[A-Z]\b/g, (m, a) => put(a, a + m[0].length, "id"));
  each(/\b(\d{8}|[XYZ]\d{7})-?([A-Z])\b/g, (m, a) => { if ("TRWAGMYFPDXBNJZSQVHLCKE"[+m[1].replace(/[XYZ]/, (c) => String("XYZ".indexOf(c))) % 23] === m[2]) put(a, a + m[0].length, "id"); });
  each(/\b\d{11}\b/g, (m, a) => { const d = m[0]; const w = [1, 3, 7, 9, 1, 3, 7, 9, 1, 3]; const c = (10 - w.reduce((t, x, i) => t + x * +d[i], 0) % 10) % 10; if (c === +d[10] && +d.slice(2, 4) % 20 >= 1 && +d.slice(2, 4) % 20 <= 12 && +d.slice(4, 6) >= 1 && +d.slice(4, 6) <= 31) put(a, a + 11, "id"); });
  each(/(?<![\d-])(?:19|20)?(\d{2})(\d{2})(\d{2})[-+]\d{4}(?![\d-])/g, (m, a) => { if (dayMonth(m[2], m[3]) && +m[2] <= 12 || dayMonth(m[1], m[2]) && +m[2] <= 12) put(a, a + m[0].length, "id"); });
  each(/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g, (m, a) => put(a, a + m[0].length, "id"));
  each(/(?<!\d)[12] ?\d{2} ?(?:0[1-9]|1[0-2]) ?\d[\dAB] ?\d{3} ?\d{3}(?: ?\d{2})?(?!\d)/g, (m, a) => { if (/ /.test(m[0])) put(a, a + m[0].length, "id"); });
  const takeId = (m: RegExpMatchArray, a: number) => { const g = m[1].replace(/[ ./-]+$/, ""); if (digits(g).length >= 5) put(...grp(m, a, g), "id"); };
  each(LABELLED_ID, takeId);
  each(NUMBERED_ID, takeId);
  each(MY_ACCOUNT, takeId);
  each(/\b(?:password|passcode|pin(?: code)?)\s*(?:is|:|=)\s*(\S{4,100})/giu, (m, a) => put(...grp(m, a, m[1]), "id"));

  // 5. street and postal addresses
  const addr: Array<[number, number]> = [];
  const putA = (a: number, b: number) => { const n = got.length; put(a, b, "address"); if (got.length > n) addr.push([got[n].start, got[n].end]); };
  const yearHead = (a: number, n: string) => isYear(n) && /\b(?:in|since|the|of|from|by|until|and|after|before|during|between|to|circa|early|late)\s+$/i.test(s.slice(Math.max(0, a - 14), a));
  each(STREET_EN, (m, a) => {
    if (yearHead(a, m[1]) || PUBLIC_ADDRESS.test(m[0])) return; putA(a, a + m[0].length); });
  each(/\b(?:at|near|on|to|from|address(?: is)?:?|for|of)\s+(\d{1,5}[a-z]?\s+(?:[\p{L}'-]{1,24}\s{1,3}){1,3}(?:street|st|avenue|ave|road|rd|lane|ln|drive|close|crescent|court|terrace|place|blvd|boulevard|way))(?=\s*(?:$|[,.;:?!)]|(?:in|is|has|for|with|and|near|flat|apt|but|when|what|which)\b))/giu, (m, a) => {
    if (/\b(?:way|per|the|of|a|km|mile|lane road|different|other|main|new|busy|people|years?)\b.*\s/i.test(m[1].replace(/\s\S+$/, " "))) return;
    if (!PUBLIC_ADDRESS.test(m[1])) putA(...grp(m, a, m[1])); });
  each(/(?<![\p{L}-])(\p{Lu}[\p{L}-]{0,30}(?:stra(?:ß|ss)e|str\.|weg|allee|platz|gasse|damm|ufer|straat|laan|plein|gracht|kade|dijk|singel|gatan|vägen|gade|vej|gata|veien|katu|tie))\s+(\d{1,4})\s?[a-zA-Z]?(?![\p{L}\d%])(?:[-/]\d+[a-z]?)?(?![.,]\d)/gu, (m, a) => { if (!isYear(m[2]) && !/^(?:Brigade|Renegade|Upgrade|Necktie)$/.test(m[1])) putA(a, a + m[0].length); });
  each(/\b(?:\p{Lu}[\p{L}.-]{1,24}\s{1,3}){1,3}(?:Straße|Strasse|Str\.|Allee|Platz|Weg|Damm|Straat|Laan)\s+(\d{1,4})\s?[a-z]?(?![\p{L}\d%])/gu, (m, a) => { if (!isYear(m[1])) putA(a, a + m[0].length); });
  each(/\b(?:Am|An der|An den|Im|In der|In den|Zum|Zur|Auf dem|Auf der|Unter den)\s+(?:\p{Lu}[\p{L}-]{1,24}\s{1,3}){1,2}\d{1,3}\s?[a-z]?(?=,?\s+\d{5}\b)/gu, (m, a) => putA(a, a + m[0].length));
  each(/\b\d{1,4}(?:\s?(?:bis|ter|quater))?,?\s+(?:rue|avenue|av\.|boulevard|bd|place|chemin|impasse|allée|quai|route|cours|square)\s+(?:(?:de la|de l'|du|des|de|d'|la|le|les)\s*)?\p{Lu}[\p{L}'-]{0,24}(?:[\s-](?:(?:de|du|des|la|et)\s{1,3})?\p{Lu}[\p{L}'-]{0,24}){0,3}/giu, (m, a) => { if (/\p{Lu}/u.test(m[0])) putA(a, a + m[0].length); });
  each(/(?<![\p{L}])(?:Calle|C\/|Avenida|Avda\.?|Av\.|Plaza|Paseo|Carrer|Camino|Via|Viale|Piazza|Corso|Vicolo|Rua|Travessa|Alameda|Largo|Praça|ul\.|al\.|os\.|pl\.)\s*(?:(?:de|del|della|dei|da|das|do|dos|la|las|los|di)\s{1,3}){0,2}\p{Lu}[\p{L}'.-]{0,24}(?:\s{1,3}(?:(?:de|del|da|das|do|dos|la|e|y)\s{1,3}){0,2}\p{Lu}[\p{L}'.-]{0,24}){0,3},?\s*(?:n[º°.]\s*)?(\d{1,5})[a-zA-Z]?(?:[/-]\d+[a-z]?)?(?:,\s*\d{1,2}\s?[ºª°o](?:\s*[A-Z]\b)?)?/gu, (m, a) => { if (!isYear(m[1])) putA(a, a + m[0].length); });
  each(/\b(?:P\.?\s?O\.?\s*Box|Postfach|Postbus|Apartado(?: de correos)?|Casella postale|Boîte postale)\s*#?\d[\d ]{0,9}/giu, (m, a) => putA(a, a + m[0].length));
  for (const p of got) if (p.kind === "address") {
    const m = FLAT_AFTER.exec(s.slice(p.end, p.end + 32));
    if (m?.[0]) { const old = p.end; p.end += m[0].length; for (const x of addr) if (x[1] === old) x[1] = p.end; blocked.push([old, p.end]); }
  }
  // number-first blocks (Japan), only with the district word that marks them
  each(/(?<![\d-])\d{1,2}-\d{1,2}(?:-\d{1,3})?\s{1,3}\p{Lu}\p{L}{1,24}(?:-(?:cho|machi|dori|ku|shi))?(?=,?\s[^.?!]{0,30}-(?:ku|shi|cho|machi)\b)|(?<![\d-])\d{1,2}-\d{1,2}-\d{1,3}\s{1,3}\p{Lu}\p{L}{1,24}-(?:cho|machi|dori)/gu, (m, a) => putA(a, a + m[0].length));
  // a street without a number, only when the writer says it is a home
  each(HOME_STREET, (m, a) => putA(...grp(m, a, m[1])));

  // 6. postcodes: the exact forms alone, the plain numbers only beside an address or a label
  each(/\b[A-Z]{1,2}\d[A-Z\d]?\s\d[ABD-HJLNP-UW-Z]{2}\b/g, (m, a) => { if (!/\s\d(?:GB|TB)$/.test(m[0])) put(a, a + m[0].length, "postcode"); });
  each(/\b[ABCEGHJ-NPRSTVXY]\d[A-Z] ?\d[A-Z]\d\b/g, (m, a) => put(a, a + m[0].length, "postcode"));
  each(/\b[AC-FHKNPRTV-Y]\d[\dW] (?=[\dA-Z]{0,3}[A-Z])[\dAC-FHKNPRTV-Y]{4}\b/g, (m, a) => put(a, a + m[0].length, "postcode"));
  each(/\b\d{4} ?(?!AD|BC|CE|UK|US|EU|AM|PM|KG|KM|MB|GB)[A-Z]{2}(?=,?\s+\p{Lu}\p{Ll}{2,})/gu, (m, a) => { if (!isYear(m[0].slice(0, 4))) put(a, a + m[0].length, "postcode"); });
  each(/(?<=\p{Lu}\p{Ll}{2,24},? )\d{4} (?!AD|BC|CE|UK|US|EU|AM|PM|KG|KM|MB|GB)[A-Z]{2}\b/gu, (m, a) => { if (!isYear(m[0].slice(0, 4))) put(a, a + m[0].length, "postcode"); });
  each(/\b(?:zip(?: code)?|post ?code|postal code|plz|postleitzahl|cep|eircode|kod pocztowy|code postal|c[oó]digo postal|cap|postnummer|pin ?code)\s*(?:is|:)?\s*([A-Z]?\d[\dA-Z]{2,4}(?:[ -]?[\dA-Z]{2,4})?)\b/giu, (m, a) => put(...grp(m, a, m[1]), "postcode"));
  for (const [, e] of addr) {
    const m = /^((?:,?\s{0,3}(?!\d)[\p{L}.'-]{1,24}(?![\p{L}])){0,5},?\s*)(\d{5}-\d{3,4}|\d{5}|\d{6}|\d{3} \d{2}|\d{3}-\d{4}|\d{2}-\d{3}|\d{4}\s?[A-Z]{2}\b|\d{4}|[A-Z]{1,2}\d[A-Z\d]?\d[A-Z]{2})(?![\d%]|[.,]\d)/u.exec(s.slice(e, e + 60));
    if (m && !(/^\d{4}$/.test(m[2]) && isYear(m[2]) && /(?:^|\b(?:in|since|from|by|of|until))\s*$/.test(m[1]))) put(e + m[1].length, e + m[0].length, "postcode");
  }

  // 7. phone numbers
  const notDate = (v: string) => !/^\d{1,4}[-/.]\d{1,2}[-/.](?:19|20)?\d\d\b/.test(v) || /^0\d\.\d\d\.\d\d\.\d\d/.test(v);
  each(/(?<![\w.])(?:\+|00(?=[1-9]))\d{1,3}(?:[ ().-]{0,3}\d){6,13}(?!\d)/g, (m, a) => put(a, a + m[0].length, "phone"));
  each(/(?<![\w-])(?:\(\d{3}\)\s?|\d{3}[-.])\d{3}[-.]\d{4}(?![\d-])/g, (m, a) => put(a, a + m[0].length, "phone"));
  each(/(?<![\w-])\(\d{2}\)\s?9?\d{4}[- ]\d{4}(?!\d)/g, (m, a) => put(a, a + m[0].length, "phone"));
  each(/(?<![\w.,/-])\(?0\d{1,4}\)?(?:[ ./-]{1,2}\d{2,8}){1,5}(?![\d,.]\d|\d|%)/g, (m, a) => { const n = digits(m[0]).length; if (n >= 9 && n <= 12 && notDate(m[0])) put(a, a + m[0].length, "phone"); });
  each(/\b(?:phone|telephone|tel|mobile|mob|cell|móvil|movil|handy|whatsapp|call(?: me)?|ring|text(?: me)?|reach (?:me|us|him|her)|(?:my|his|her|their|our) number|number is|fax|telefono?|tel[ée]fono|telefoon|t[ée]l[ée]phone|telefone|portable|appelez)\b[^\d+\n]{0,20}(\(?\d(?:[ ().-]{0,2}\d){6,12})(?!\d|[,.]\d)/giu, (m, a) => { if (notDate(m[1]) && !/^(?:19|20)\d\d[ -]/.test(m[1])) put(...grp(m, a, m[1]), "phone"); });

  // 8. names of people: only with a sign that the person is somebody the writer knows, or beside another private detail
  let ends: number[] | null = null;
  const sentence = (a: number) => {
    ends ??= [0, ...[...s.matchAll(/(?<!\b(?:Mr|Mrs|Ms|Dr|Prof))[.?!]\s|\n/g)].map((m) => m.index! + m[0].length), s.length];
    let lo = 0, hi = ends.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (ends[mid] <= a) lo = mid; else hi = mid; }
    return s.slice(ends[lo], ends[hi]);
  };
  const known = (w: string) => WORDS().has(w.toLowerCase());
  const taken: string[] = [];
  const nameAt = (a: number, run: string, plain = false) => {
    let v = run;
    for (let m; (m = /^(\p{L}+)\s+(?=\S)/u.exec(v)) && NOT_NAME.has(m[1].toLowerCase()) && !HONOR_RX.test(v);) { a += m[0].length; v = v.slice(m[0].length); }
    const bare = () => v.replace(HONOR_RX, "").split(/\s+/);
    while (bare().length > 1 && NOT_NAME.has(bare().at(-1)!.toLowerCase())) v = v.replace(/\s+\S+$/, "");
    const ws = bare();
    if (NOT_NAME.has(ws[0].toLowerCase()) || ORG.test(v) || PLACE2.test(v)) return;
    if (plain && ws.every(known)) return;
    const n = got.length; put(a, a + v.length, "name");
    if (got.length > n) taken.push(...ws.filter((w) => /^\p{Lu}/u.test(w) && w.length >= 3));
  };
  const nm = (rx: RegExp, plain = false) => each(rx, (m, a) => { const [i] = grp(m, a, m[1]); nameAt(i, m[1], plain); });
  nm(MY_RELATION);
  nm(TENANT_NAME, true);
  nm(NAME_LABEL);
  nm(I_TOLD);
  nm(MET_WITH);
  nm(WROTE_TO_ME);
  nm(DEAR);
  nm(REGARDS);
  nm(ASK_NAME);
  nm(MY_NAME_IS);
  nm(I_AM, true);
  nm(FOREIGN_RELATION);
  nm(IS_MY_RELATION);
  nm(NAME_IS, true);
  each(THE_JOB_NAME, (m, a) => { if (FIRST.test(sentence(a))) nameAt(grp(m, a, m[1])[0], m[1]); });
  each(THEIR_RELATION, (m, a) => { if (FIRST.test(sentence(a))) nameAt(grp(m, a, m[1])[0], m[1]); });
  // two or more name words in the same sentence as another private detail (not the town that follows an address)
  const near = got.filter((p) => p.kind !== "name" && p.kind !== "url");
  if (near.length) each(FULL_NAME, (m, a) => {
    const b = a + m[0].length;
    for (const p of near) {
      if (p.start > b + 60 || a > p.end + 60) continue;
      const gap = p.start >= b ? s.slice(b, p.start) : a >= p.end ? s.slice(p.end, a) : null;
      if (gap === null || /[.?!]\s|\n/.test(gap)) continue;
      if (a >= p.end && (p.kind === "address" || p.kind === "postcode") && /^[\s,]*$/.test(gap)) return;
      nameAt(a, m[0], true); return;
    }
  });
  if (o.ownName && o.ownName.trim().split(/\s+/).length > 1) each(new RegExp(`(?<![\\p{L}])${o.ownName.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")}(?![\\p{L}])`, "giu"), (m, a) => nameAt(a, m[0]));
  // the same name again, by any of its words (o.also: the names found in the other gaps of the same question)
  const again = new Set([...taken, ...(o.also ?? [])]);
  if (again.size) each(/(?<![\p{L}\p{M}])\p{Lu}[\p{L}\p{M}'-]{2,49}/gu, (m, a) => { for (const w of [m[0], m[0].replace(/'s$/, "")]) if (again.has(w)) { put(a, a + w.length, "name"); return; } });
  o.found?.push(...taken);

  return got.map((p) => ({ start: at[p.start], end: at[p.end - 1] + (text.codePointAt(at[p.end - 1])! > 0xffff ? 2 : 1), kind: p.kind })).sort((x, y) => x.start - y.start);
}

const SHARE_HOST = /(?:^|\.)(?:docs|drive|calendar|photos|forms|sites|meet)\.google\.com$|(?:^|\.)(?:forms\.gle|photos\.app\.goo\.gl|1drv\.ms|onedrive\.live\.com|sharepoint\.com|we\.tl|wetransfer\.com|icloud\.com|calendly\.com|docsend\.com|teams\.live\.com|whereby\.com)$/i;
const SHARE_PATH: Array<[RegExp, RegExp]> = [[/(?:^|\.)zoom\.us$/i, /^\/(?:j|my|w|s|rec)\//i], [/(?:^|\.)teams\.microsoft\.com$/i, /^\/(?:l|meet)\//i], [/(?:^|\.)dropbox\.com$/i, /^\/(?:s|scl|sh|t|l|request)\//i],
  [/(?:^|\.)box\.com$/i, /^\/(?:s|file|folder)\//i], [/(?:^|\.)linkedin\.com$/i, /^\/in\//i], [/(?:^|\.)facebook\.com$/i, /^\/(?:profile\.php|people\/)/i], [/(?:^|\.)discord\.(?:gg|com)$/i, /^\/(?:invite\/|\w+$)/i]];
export function personalUrl(u: URL): boolean {
  if (u.username || u.password) return true;
  if (SHARE_HOST.test(u.hostname)) return true;
  if (SHARE_PATH.some(([h, p]) => h.test(u.hostname) && p.test(u.pathname))) return true;
  const rest = u.pathname + u.search + u.hash;
  let dec = rest; try { dec = decodeURIComponent(rest); } catch { /* */ }
  if (/[^\s/@=&?]+@[\w-]+\.\w{2,}/.test(dec)) return true;
  if (/\/(?:invite|invitation|unsubscribe|reset|verify|magic-link|s|share|shared)\/[\w-]{5,}/i.test(u.pathname)) return true;
  if (/\/users?\/[^/]+\/(?:settings|account|orders|profile|messages)\b/i.test(u.pathname)) return true;
  return /[?&#](?:e-?mail|token|access_token|key|api_?key|auth|surname|customer|(?:first|last|full)_?name|postcode|address|dob|sig|signature|password|pwd|session|sid|code|invite|user|uid|phone)=[^&#]+/i.test(rest);
}
