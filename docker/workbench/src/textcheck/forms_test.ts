// deno test --allow-read src/textcheck/forms_test.ts - rw-research-text-check: the FORMS a private detail is written in, as a small
// grammar per kind. Every form is filled with invented names, streets and numbers and with the words of vocab.ts, put into carrier
// sentences, and the detail must be taken out whole. So a form is tested, not an example of it: a word added to vocab.ts is tested
// the day it is added. The other half matters as much: texts of the SAME shapes that are ordinary must stay as they are.
import { assertEquals } from "jsr:@std/assert@1";
import { find } from "./find.ts";
import * as V from "./vocab.ts";

type Case = [kind: string, before: string, detail: string, after: string];
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
let turn = 0;
const next = <T>(xs: readonly T[]): T => xs[turn++ % xs.length];

const FIRST = ["Maren", "Tobias", "Oluwaseun", "Zofia", "Lucía", "Jürgen", "Aoife", "Priya", "Noor", "Søren"];
const LAST = ["Featherstone", "Adeyemi", "Zieliński", "Marchetti", "O'Rourke", "van der Berg", "Halvorsen", "Okonkwo", "Lindqvist", "Müller-Lang"];
const full = () => `${next(FIRST)} ${next(LAST)}`;

/** Runs the cases; `whole`: every letter and digit of the detail is inside a part. Reports every form that fails, not the first. */
function taken(cases: Case[]) {
  const bad: string[] = [];
  for (const [kind, before, detail, after] of cases) {
    const text = before + detail + after, parts = find(text), a = before.length, b = a + detail.length;
    let rest = "";
    for (let i = a; i < b; i++) if (!parts.some((p) => i >= p.start && i < p.end)) rest += text[i];
    const outside = parts.filter((p) => p.end <= a || p.start >= b).map((p) => text.slice(p.start, p.end));
    if (/[\p{L}\p{N}]/u.test(rest) || outside.length) bad.push(`${kind}: ${JSON.stringify(text)} left ${JSON.stringify(rest)}${outside.length ? " also took " + JSON.stringify(outside) : ""}`);
  }
  assertEquals(bad, [], `${bad.length} of ${cases.length}`);
}
const left = (texts: string[]) => assertEquals(texts.filter((t) => find(t).length).map((t) => `${t} -> ${JSON.stringify(find(t).map((p) => [p.kind, t.slice(p.start, p.end)]))}`), []);

// ── names ──
Deno.test("names: every relation of every language, with one name and with a full one", () => {
  const cases: Case[] = [];
  for (const [lang, r] of Object.entries(V.RELATIONS)) {
    for (const p of r.people) for (const own of [next(r.own), cap(next(r.own))]) {
      const n = next([full(), next(FIRST)]);
      cases.push([lang, `${own} ${p}${next([" ", ", ", " "])}`, n, next([".", " 2 km.", ", 47.", "\n"])]);
    }
  }
  taken(cases);
});
Deno.test("names: two people after one relation", () => {
  const cases: Case[] = [];
  for (const [own, who, and] of [["my", "kids", "and"], ["our", "neighbours", "and"], ["my", "parents-in-law", ""], ["unsere", "Nachbarn", "und"], ["onze", "buren", "en"], ["nos", "voisins", "et"], ["mis", "hijos", "y"], ["i nostri", "vicini", "e"]]) {
    if (!and) continue;
    const [a, b] = [next(FIRST), full()];
    for (const n of [a, b]) cases.push([`${who} ${n === a ? "first" : "second"}`, "", n, ""]);
    const text = `Can ${own} ${who} ${a} ${and} ${b} object?`;
    assertEquals(find(text).map((p) => text.slice(p.start, p.end)), [a, b], text);
  }
});
Deno.test("names: a signature, on its own line and on the closing's line, after every closing", () => {
  const cases: Case[] = [];
  for (const c of [...V.CLOSINGS, ...V.SHORT_CLOSINGS]) {
    for (const [gap, n] of [["\n", next(FIRST)], [",\n", full()], [",\n\n", full()], [", ", full()]] as const) cases.push([c, `How loud may it be?\n${cap(c)}${gap}`, n, next(["", "\n"])]);
  }
  // as people write them: a capital on the first word, on every noun, on every word, on all letters
  for (const c of ["Mit freundlichen Grüßen", "Viele Grüße", "Herzliche Grüße", "Liebe Grüße", "Mit Freundlichen Grüßen", "MIT FREUNDLICHEN GRÜSSEN", "Mit freundlichem Gruß", "Freundliche Grüsse", "MfG", "LG", "Lg", "VG", "Kind Regards", "KIND REGARDS", "Med Venlig Hilsen", "Un Saludo", "Vielen Dank", "Bien Cordialement"]) {
    for (const n of [next(FIRST), full()]) cases.push([c, `Wie laut darf es sein?\n${c}${next(["\n", ",\n", "\n\n"])}`, n, ""]);
  }
  taken(cases);
});
Deno.test("names: a greeting in every language", () => {
  const cases: Case[] = [];
  for (const g of V.GREETINGS) for (const a of [",\nhow loud may it be?", "!\nHow loud?", "\nhow loud may it be?"]) cases.push([g, `${cap(g)} `, next(FIRST), a]);
  taken(cases);
  left(["Hello World!", "Hallo Welt!", "Hi there,\nhow loud?", "Hey Siri, how loud?", "Good morning everyone,\nhow loud?", "Ciao a tutti,\nquanto costa?", "Good Morning Vietnam!", "Liebe Grüße", "Sehr geehrte Damen und Herren,\nwie laut?", "Morning coffee, how much?"]);
});
Deno.test("names: a public person's surname after a title is private when the writer speaks of themselves", () => {
  const cases: Case[] = [];
  for (const n of ["Collins", "Watson", "King", "Burns", "Bennet", "Fox", "Snow", "Johnson", "Kennedy", "Clinton"]) {
    for (const t of ["Mr", "Mrs", "Ms", "Dr"]) cases.push([n, next(["Our neighbour's lawyer ", "Can ", "I had a call from "]), `${t} ${n}`, next([" told me to wait.", " refuse to pay our deposit?", " about my roof."])]);
    cases.push([n + " small", "can ", `mr ${n.toLowerCase()}`, " enter my flat"]);
  }
  taken(cases);
  left(["Mr Collins proposes to Elizabeth.", "Is Dr Watson a surgeon?", "Dr King led the march.", "How did Mrs Thatcher win in 1979?", "Is Mr Bond a spy?", "I watched Mr Robot twice.", "my dr pepper is flat"]);
});
Deno.test("names: a title and a surname anywhere in a sentence, large or small, also in capitals", () => {
  const cases: Case[] = [];
  for (const t of ["Mr", "Mrs", "Ms", "Miss", "Mr.", "Mrs.", "Ms.", "mr", "mrs", "ms", "MR", "MRS"]) for (const n of ["Halvorsen", "Okonkwo", "Aoife Lindqvist", "ADEYEMI"]) {
    cases.push([t, next(["Can ", "The dispute with ", "According to "]), `${t} ${n}`, next([" stop the work?", " began in May.", ", the meter is wrong."])]);
  }
  for (const n of ["featherstone", "adeyemi", "halvorsen"]) for (const t of ["mr", "mrs", "ms", "miss", "dr"]) cases.push([`${t} small`, "can ", `${t} ${n}`, " stop the work"]);
  for (const [before, after] of [["", " put me on tablets"], ["My appointment with ", " is on Monday"], ["", " referred the patient"], ["I saw ", " last week"]]) for (const t of ["Dr", "Dr.", "dr", "DR"]) cases.push(["doctor", before, `${t} Okonkwo`, after]);
  for (const t of V.TITLES_ELSEWHERE) cases.push([t, next(["Can ", "The dispute with "]), `${t} ${next(["Halvorsen", "Okonkwo", "Marchetti"])}`, " stop the work?"]);
  taken(cases);
});
Deno.test("names: known from where, or from what they did", () => {
  const cases: Case[] = [];
  for (const p of ["from HR", "next door", "at number 14", "from upstairs", "from payroll"]) cases.push([p, "Can ", full(), ` ${p.startsWith("next") ? "from next door" : p} do that?`]);
  for (const v of ["told", "asked", "emailed", "called", "texted", "met", "owe", "paid", "spoke to"]) cases.push([v, `I ${v} `, full(), " about it"]);
  for (const v of ["emailed", "called", "texted", "owes", "told"]) cases.push([v, "", full(), ` ${v} me about it`]);
  for (const l of ["Name", "NAME", "Patient", "Tenant", "Client", "Customer", "Attn", "Recipient", "c/o"]) cases.push([l, `${l}: `, full(), "\nHow long does it take?"], [l + " capitals", `${l}: `, "INGRID HALVORSEN", "\nHow long?"]);
  for (const d of ["Dear", "Hi", "Hello", "Liebe", "Lieber", "Beste", "Cher", "Hola", "Caro", "Kære"]) cases.push([d, `${d} `, next(FIRST), ",\nhow loud may it be?"]);
  for (const r of ["neighbour", "colleague", "tenant", "friend"]) cases.push([`a ${r} called`, `We have a ${r} called `, full(), " who objects"], [`X, my ${r},`, "Can ", next([full(), next(FIRST)]), `, my ${r}, object?`], [`X (my ${r})`, "", next(FIRST), ` (my ${r}) objects`],
    [`my ${r} is called`, `My ${r} is called `, full(), "."], [`my ${r}'s name is`, `My ${r}'s name is `, next(FIRST), "."]);
  for (const i of ["I am", "I'm", "i am", "i'm", "Ich bin", "ich bin", "Ik ben", "je suis", "Soy", "sono", "Jag är"]) cases.push([i, `${i} `, full(), next([".", ", how loud may it be?", " and I have a question"])]);
  for (const l of ["First name", "Surname", "Last name", "Full name", "Vorname", "Nachname", "Voornaam", "Achternaam", "Nom", "Prénom", "Nombre", "Cognome"]) cases.push([l, `${l}: `, next(FIRST), "\n"]);
  for (const r of ["plumber", "tenant", "landlord"]) cases.push([`X, the ${r}`, "I want to complain about ", full(), `, the ${r}, who overcharged`], [`${r} of mine`, `A ${r} of mine, `, full(), ", objects"]);
  for (const s of ["Birchstraat 7", "14 Elm Street", "Lindenweg 3"]) { const n = full(), t = `Send it to\n${n}\n${s}`; assertEquals(find(t).map((p) => t.slice(p.start, p.end)), [n, s]); }
  cases.push(["two titles", "The letter goes to ", "Frau Dr. Halvorsen", " today"], ["initial", "booked under ", "Mr R. Halvorsen", ""]);
  for (const m of ["My name is", "Ich heiße", "Mein Name ist", "Ik heet", "Mijn naam is", "Je m'appelle", "Me llamo", "Mi chiamo", "Me chamo", "Jeg hedder", "Jag heter"]) cases.push([m, `${m} `, full(), "."]);
  taken(cases);
});
Deno.test("names: the same shapes that are nobody's private person stay", () => {
  left([
    "Mr Darcy proposes twice in the novel.", "Why does Mrs Dalloway buy the flowers herself?", "Is Miss Universe still broadcast?", "Dr. Martens boots last how long?", "Dr Strange earned how much?", "How did Dr. Seuss draw?",
    "The mean score of Ms patients rose.", "Our planet Earth has one moon.", "My Python script fails.", "My German is weak.", "our children learn English at school", "my doctor says ADHD is common", "Best regards in German are Viele Grüße.",
    "Many thanks for the study.", "Thanks to Germany the rules changed.", "Cheers, a sitcom, ran for eleven years.", "Love in the Time of Cholera", "Best Western hotels in Lyon", "Dear Sir or Madam,\nhow loud?", "Hi all,\nwhich pump?", "Kind regards", "Regards,\nThe Support Team",
    "In 500 ms the server answers.", "12 mr of space", "Her friend Horatio is in the play.", "Angela Merkel from Germany studied physics.", "Marie Curie met Pierre in Paris.", "Dr King led the march.", "Is Mr Robot accurate?", "Madame Bovary is a novel.", "Pan American flights", "a language called Python is what we use", "a city called Leeds", "In Berlin, my friend told me, rents fell.", "Meine Nummer ist falsch, was tun?", "my boss is on leave", "my son is ill", "ms office crashes", "dr pepper contains caffeine",
  ]);
});

// ── addresses ──
const NAMES = ["Elm", "Birchwood", "Old Mill", "St Mary's", "Harbour View"];
const CARRY: [string, string][] = [["Is ", " in a flood zone?"], ["I live at ", " and the noise is bad"], ["", ""], ["Send it to ", ", please."], ["The flat at ", " has damp walls"]];
Deno.test("addresses: number and street, as written, in capitals and in small letters, for every word for a street", () => {
  const cases: Case[] = [];
  for (const w of [...V.STREETS, ...V.STREETS_SHORT, ...V.STREETS_WEAK]) {
    const s = `${next([14, 3, 221, "12a", "7/2"])} ${next(NAMES)} ${w}`, [b, a] = next(CARRY);
    cases.push([w, b, s, a], [w + " capitals", b, s.toUpperCase(), a]);
    if (!b || !V.STREETS_WEAK.includes(w)) cases.push([w + " small", b.replace(/^Is $/, "i live at "), s.toLowerCase(), a]);
    else cases.push([w + " small", "i live at ", s.toLowerCase(), " and it is loud"]);
  }
  // typed in a hurry: no word that fits before the number, no comma after the street
  for (const [b, a] of [["does ", " flood"], ["", " damp in basement"], ["planning permission ", " extension"], ["who owns ", " now"], ["neighbour at no ", " keeps bees"]]) for (const w of ["street", "road", "avenue", "lane", "st", "rd", "ave", "terrace"]) cases.push([w + " in a hurry", b, `14 ${next(["elm", "old mill", "church"])} ${w}`, a]);
  for (const w of ["close", "drive", "court", "way", "gardens"]) cases.push([w + " in a hurry", "does ", `9 thornbury ${w}`, " in winter flood"]);
  for (const w of ["Court", "House Road", "Street"]) for (const f of ["Flat 3, 9", "Flat 3", "Apt 4B, 221", "flat 2, 14"]) cases.push(["flat", next(["I live at ", "my flat at "]), `${f} Orchard ${w}`, " wont dry out"]);
  for (const s of ["Unit 4, Mill Yard", "Flat 12, Orchard House Road", "18 Orchard End", "55 Maple Grove"]) for (const a of [", please", " says no", ""]) cases.push(["unit", "deliveries go to ", s, a]);
  for (const n of [", 14", " no. 14", " number 14"]) cases.push(["street, number", "I live at ", `Elm Street${n}`, "."]);
  for (const w of V.STREETS) for (const [b, a] of [["I live at ", ", near the school"], ["Address: ", ""], ["", "\nHow loud?"]]) cases.push([w + " number after", b, `${next(NAMES)} ${w} ${next([14, "3b", 221])}`, a]);
  taken(cases);
});
Deno.test("addresses: the other languages, as written, in capitals where people do, and in small letters", () => {
  const cases: Case[] = [];
  const forms = {
    de: ["Lindenstraße 12a", "Lindenstrasse 12", "Lindenstr. 12", "Berliner Straße 40", "Rosenweg 7", "Marktplatz 3", "Am Alten Markt 5, 50667", "LINDENSTRASSE 12", "HAUPTSTRASSE 4", "lindenstraße 12", "berliner straße 40", "hauptstrasse 4b"],
    nl: ["Kerkstraat 14", "Prinsengracht 263", "Van Eeghenlaan 8", "Stationsplein 1", "Eerste Dorpsstraat 22", "KERKSTRAAT 14", "kerkstraat 14", "prinsengracht 263"],
    fr: ["12 rue des Lilas", "12 bis rue Victor Hugo", "4 avenue Jean Jaurès", "7, place de la République", "12 RUE DES LILAS", "12 rue des lilas", "3 impasse du moulin"],
    es: ["Calle Mayor 14", "Calle de Alcalá, 42", "C/ Goya 7", "Avenida de América 12", "CALLE MAYOR 14", "calle mayor 14", "calle de alcalá 42"],
    it: ["Via Garibaldi 9", "Via Giuseppe Verdi, 22", "Piazza Dante 3", "VIA GARIBALDI 9", "viale monza 12"],
    pt: ["Rua Augusta 110", "Rua das Flores, 12", "RUA AUGUSTA 110", "rua das flores 12"],
    nordic: ["Vestergade 12", "Kungsgatan 44", "Storgata 5", "Björkvägen 3", "kungsgatan 44"],
    pl: ["ul. Długa 5", "ul. Marii Konopnickiej 12/4", "al. Jana Pawła II 7", "ul. długa 5"], it2: ["via dei Gelsi 5", "Via dei Gelsi 5"], small: ["rosenweg 7", "bahnhofstr. 12", "schillerplatz 3", "dorpsplein 3", "zandvoortseweg 14b", "vestergade 12", "12 rue victor hugo", "4 avenue jean jaurès", "3 impasse moulin", "8 boulevard voltaire"],
  };
  for (const [l, xs] of Object.entries(forms)) for (const x of xs) for (const [b, a] of [["", ""], ["Is ", " in a flood zone?"], ["near ", ", what are the rules?"]]) cases.push([l, b, x, a]);
  taken(cases);
});
Deno.test("addresses: the same shapes that are no address stay", () => {
  left([
    "3 busy city streets were measured", "The 5 way street layout", "A 20 mph road costs less", "10 Downing Street", "The 14 Supreme Court cases", "there are 3 tennis court types", "in 2019 high street shops closed", "It is 5 miles down the road", "The Wall Street Journal", "9 out of 10 drive to work",
    "4 ways to drive safely", "we walked 3 km on the main road", "Main Street 2.0", "A Nightmare on Elm Street 3", "Route 66 road trip", "the 3 road signs", "2 lane road capacity", "a 12 step way out", "5 star court ruling", "Arbeitsplatz 4.0", "Bundesstraße im Winter", "the top 10 place names",
    "Is 5 park rangers enough?", "In 1999 Oxford Street closed.", "60 percent drive", "2 close friends", "3 square metres", "12 square feet of garden", "7 hill climbs", "the 12 place settings", "5 cool street food ideas", "12 oxford street shops", "the 14 longest street names", "ein arbeitsplatz 4 tage die woche", "der radweg 12 km lang", "brigade 12 arrived", "about 3 mile road closures", "20 rue names in paris",
  ]);
});

// ── birth dates ──
Deno.test("birth dates: the word before the date, in every language's words and dates", () => {
  const cases: Case[] = [];
  const dates = ["3 May 1987", "3rd of May 1987", "May 3, 1987", "03/05/1987", "3.5.1987", "1987-05-03", "3-5-87", "03 05 1987".replace(/ /g, ".")];
  const own: Record<string, string[]> = { de: ["3. Mai 1987", "03.05.1987"], es: ["3 de mayo de 1987", "3/5/1987"], fr: ["3 mai 1987", "1er mai 1987"], it: ["3 maggio 1987"], nl: ["3 mei 1987", "3-5-1987"], pt: ["3 de maio de 1987"], sv: ["3 maj 1987"], da: ["3. maj 1987"], pl: ["3 maja 1987"] };
  const lang = (w: string) => /geb|dato|datum$/.test(w) && !/geboorte|geboren op/.test(w) ? "de" : /geboorte|geboren op/.test(w) ? "nl" : /nac|naci/.test(w) && !/nasc/.test(w) ? "es" : /nasc/.test(w) ? (/nascita/.test(w) ? "it" : "pt") : /né|ne le|naissance/.test(w) ? "fr" : /nat[oa]/.test(w) ? "it" : /född|födel/.test(w) ? "sv" : /fød/.test(w) ? "da" : /urodz/.test(w) ? "pl" : "";
  for (const w of V.BORN_BEFORE) for (const d of lang(w) ? own[lang(w)] : dates) cases.push([w, `${cap(w)}${next([" ", ": ", " "])}`, d, next([".", ", 4 mm lesion", ""])]);
  for (const w of V.BIRTHDAYS) cases.push([w, `${w}: `, next(dates), ""]);
  taken(cases);
});
Deno.test("birth dates: the date before the word (German and Nordic order), and a birthday without its year", () => {
  taken([
    ["de", "Ich bin am ", "3. Mai 1987", " geboren"], ["de", "Er wurde am ", "03.05.1987", " in Köln geboren."], ["nl", "Ik ben op ", "3 mei 1987", " geboren"], ["da", "Jeg er ", "3. maj 1987", " født"], ["sv", "Jag är ", "3 maj 1987", " född"],
    ["en", "my birthday is ", "3 May", " and I want a cake"], ["en", "My daughter's birthday is on ", "May 3rd", "."], ["en", "born on the ", "3rd of May 1987", ""], ["en", "I was born ", "May 3, 1987", " in Leeds"], ["en", "dob ", "03/05/87", ""], ["en", "born in Leeds on ", "3 May 1987", ""], ["de", "geboren in Köln am ", "3.5.1987", "."], ["en", "", "3 May 1987", " (DOB)"], ["en", "", "03/05/1987", " is my date of birth"], ["en", "", "3 May 1987", " is my son's birthday"],
  ]);
  left(["My birthday is on a Monday.", "Mozart was born on 27 January 1756.", "The rule changed on 3 May 1987.", "Independence day is 4 July.", "Born in 1987, the band split in 1999.", "He was born in Ulm."]);
});

// ── phone numbers ──
Deno.test("phones: with separators, without them, with a country code, with and without a word for phone", () => {
  const cases: Case[] = [];
  const nums = ["+44 7700 900123", "+447700900123", "0044 7700 900123", "07700 900123", "07700900123", "0612345678", "06 12 34 56 78", "06-12345678", "01511 2345678", "015112345678", "0412 345 678", "0412345678", "0861234567",
    "555-010-4477", "(555) 010-4477", "555.010.4477", "212 555 0147", "1-212-555-0147", "1 212 555 0147", "+1 212 555 0147", "+48 601 234 567", "+34 612 34 56 78"];
  for (const n of nums) for (const [b, a] of [["Is ", " a scam?"], ["", ""], ["my number is ", "."], ["Tel: ", "\n"], ["Ring me on ", ", please"]]) cases.push([n, b, n, a]);
  for (const w of ["phone", "mobile", "cell", "call me", "WhatsApp", "Handy", "Telefon", "Telefoonnummer", "móvil", "portable", "Komórka", "Teléfono", "Téléphone"]) cases.push([w, `${w}: `, "5550104477", ""]);
  taken(cases);
  left(["0800 is the prefix", "In 2019 2020 and 2021", "population 212 555 000", "0.6123456", "the 1990-1995 period", "ISBN 978-3-16-148410-0", "It costs 1 250 000 euros", "RFC 2119 and 8174", "06.03.2020", "00:07:30", "error 0x80070057", "a sum of 100 200 3000 units"]);
});

// ── numbers with a label ──
Deno.test("private numbers: after every label, with a word or a sign or a bracket in between", () => {
  const cases: Case[] = [];
  for (const l of V.ID_LABELS) for (const [mid, n] of [[" ", "9912345678"], [": ", "AB 123456"], [" (", "X1234567"], [" number ", "12 34 56 78"], [" is ", "123-456-789"]] as const) {
    if (/ is /.test(mid) || !/nummer|nr$|número|numero|numéro|numer|n°/.test(l) || mid !== " number ") cases.push([l, `${next(["My ", "", "the "])}${l}${mid}`, n, mid === " (" ? ") was refused" : next([" was refused", ".", ""])]);
  }
  for (const l of V.NUMBERED) for (const mid of [" number ", " no. ", " number: ", ": ", " no "]) cases.push([l, `${l}${mid}`, next(["20391144", "HX-20391144", "20 39 11 44"]), " was refused"]);
  for (const l of V.NUMBERED) for (const c of ["ACC-559021", "HR-004417", "CLM-2231-77", "REF/2024/00931"]) cases.push([l + " code", `${l} `, c, " is still open"]);
  for (const l of V.ACCOUNTS) cases.push([l, `${l} `, next(["55779911", "12345678"]), " was closed"]);
  taken(cases);
  const t = "sort code 20-45-45 account 55779911";
  assertEquals(find(t).map((p) => t.slice(p.start, p.end)), ["20-45-45", "55779911"]);
  left(["the account 2019 report", "a card with 24000 points", "case 12 of 40", "policy 2030 goals", "customer 360 view", "account for 55779911 people", "insurance costs 20391 a year", "claim 4 of the patent", "passport to 2030", "student loans of 45000 dollars", "membership 120000 strong", "order UTF-8 files by name", "the case COVID-19 made", "reference ISO-27001-2022", "ticket CVE-2024-12345", "ticket prices in EUR-27", "order of ISO/IEC 27001"]);
});

// ── web addresses ──
Deno.test("web addresses: personal ones with https, with www and with neither", () => {
  const cases: Case[] = [];
  const own = ["docs.google.com/document/d/1aBcD3fGhIjKlMn/edit", "drive.google.com/file/d/1aBcD3/view", "photos.app.goo.gl/AbC123", "1drv.ms/w/s!AbC", "dropbox.com/s/abc123/plan.pdf", "linkedin.com/in/jonas-weber-9", "facebook.com/profile.php?id=100012345", "facebook.com/jonas.weber.9",
    "instagram.com/jonas_weber", "x.com/jonas_weber", "github.com/jonas-weber", "tiktok.com/@jonas.weber", "shop.example.com/reset?token=8f3a9c", "example.com/a?email=jonas@example.com", "maps.google.com/?q=14+Elm+Street", "google.com/maps/place/14+Elm+Street,+Springfield", "calendly.com/jonas-weber/30min", "zoom.us/j/5551234567"];
  for (const u of own) for (const p of ["https://", "http://www.", "www.", ""]) cases.push([u, "What does ", p + u, next([" show?", " say, and why?", ""])]);
  for (const [b, u] of [["my blog is ", "http://kasper.example.com/blog"], ["My website ", "www.example.com/jakub"], ["here is my cv: ", "https://example.net/files/7/cv.pdf"], ["is this legit? ", "https://example.com/users/kasper-lund"], ["see ", "https://example.com/~jsmith/notes.html"], ["see ", "example.com/profile/petra.sandvik"], ["my facebook.com page: ", "facebook.com/jweber9"], ["her profile ", "instagram.com/jweber"]] as const) cases.push([u, b, u, ""]);
  taken(cases);
  left(["Is facebook.com/nasa official?", "github.com/denoland/deno has it", "See https://github.com/denoland.", "x.com/bbcnews", "en.wikipedia.org/wiki/Heat_pump says so", "https://www.google.com/maps/place/Berlin", "read example.org/reports/2024/heat.pdf", "and/or", "km/h", "node.js/express", "maps.google.com/?q=museums+in+Lyon", "docs.python.org/3/library/re.html", "my question is about https://example.org/reports", "https://example.org/users/guide", "https://example.org/people/history"]);
});
Deno.test("a year after a street is no postcode", () => {
  const t = "Is 14 Elm Street, built 1910, listed?";
  assertEquals(find(t).map((p) => t.slice(p.start, p.end)), ["14 Elm Street"]);
  const n = "Storgata 5, 1912 Enebakk";
  assertEquals(find(n).map((p) => p.kind), ["address", "postcode"]);
});

// ── contact lines: what an everyday text holds is several details side by side ──
const LINE: Record<string, readonly string[]> = {
  name: ["Maren Halvorsen", "Oluwaseun Adeyemi", "Tomasz Zieliński", "Aoife O'Rourke"],
  address: ["14 Elm Street", "Flat 3, 9 Orchard Court", "Lindenstraße 12a", "12 rue des Lilas", "221 Old Mill Road", "Kerkstraat 14", "Calle Mayor 14", "14 elm street"],
  postcode: ["BS6 5TX", "SW1A 2AA", "M4W 1L5"],
  phone: ["0117 496 0123", "01174 960123", "07700 900123", "(0117) 496 0123", "+44 7700 900123", "0221 4567890", "030 12345678", "06 12 34 56 78", "212 555 0147", "07700900123", "020 7946 0958", "0221/4567890", "+49 221 4567890", "(555) 010-4477", "555-010-4477", "1-212-555-0147", "0612345678"],
  email: ["maren@example.com", "o.adeyemi+1@mail.example.org"],
  id: ["account 55779911", "IBAN DE89 3704 0044 0532 0130 00", "policy number HX-20391144"],
  birthdate: ["born 3 May 1987", "DOB 03/05/1987", "geb. 3.5.1987"],
  url: ["https://docs.google.com/document/d/1aBcD3fGh/edit", "linkedin.com/in/maren-halvorsen"],
};
const LABEL: Record<string, readonly string[]> = { name: ["Name: "], address: ["Address: ", "Addr. "], postcode: ["Postcode: "], phone: ["Tel: ", "tel ", "phone ", "Mobile: "], email: ["E-mail: ", "mail "], id: [""], birthdate: [""], url: ["Web: "] };
// titles before the name and "St" in it, and streets that end in a word that is a title or a name too: Dr, St, Ct, Hill
const TITLED_LINE: Record<string, readonly string[]> = {
  ...LINE,
  name: ["Dr. Maren Halvorsen", "Dr Maren Halvorsen", "Dr. Adeyemi", "Dr Halvorsen", "Prof. Tomasz Zieliński", "Prof Halvorsen", "Mr Halvorsen", "Mr. Tomasz Zieliński", "Mrs. Adeyemi", "Mrs St. John", "Ms Aoife O'Rourke", "Maren St. John", "Maren St John", "Dr. Maren St John", "Dr. St. John",
    "Aoife Hill O'Rourke", "Maren Hill-Jones", "Mme Halvorsen", "Herr Dr. Halvorsen"],
  address: ["14 Elm Street", "14 Elm Dr", "12 Mill Dr.", "12 Mill St.", "9 Harbour Ct", "9 Harbour Ct.", "12 St Mary's Road", "12 St. Mary's Road", "3 Old Mill Way", "221 Station Road", "12 rue des Lilas", "4 avenue Jean Jaurès", "12 bis rue Victor Hugo", "Dr. Mill Str. 12", "Lindenstraße 12a", "14 elm street", "14 elm dr"],
};
// the private part of a detail: the word that says what it is may stay, and so may a title
const bare = (kind: string, d: string) => (kind === "name" ? d.replace(/^(?:(?:Dr|Prof|Mrs?|Ms|Mme|Herr)\.? )+/, "") : kind === "id" || kind === "birthdate" ? d.replace(/^[^\d]*?(?=(?:DE|HX)?-?\d)/, "") : d);
for (const [what, LINES, more] of [["names as they are", LINE, []], ["titles and street words that are titles too", TITLED_LINE, [". ", ".\n"]]] as [string, Record<string, readonly string[]>, string[]][]) Deno.test(`contact lines, ${what}: two to five details in every order, with commas, line breaks, blanks and labels, each whole`, () => {
  let seed = Number(Deno.env.get("CONTACT_SEED") ?? 11);
  const rnd = (n: number) => { // mulberry32
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
  const pick = <T>(xs: readonly T[]) => xs[rnd(xs.length)];
  const kinds = Object.keys(LINES), orders: string[][] = [];
  for (const a of kinds) for (const b of kinds) if (a !== b) for (let i = 0; i < 40; i++) orders.push([a, b]); // every pair both ways, 40 fillings each
  for (let i = 0; i < 4000; i++) { const left = [...kinds], n = 3 + rnd(3), o: string[] = []; while (o.length < n) o.push(left.splice(rnd(left.length), 1)[0]); orders.push(o); }
  const bad = new Map<string, string>();
  let failed = 0;
  for (const o of orders) {
    const sep = pick([", ", "\n", " ", " | ", "; ", ",\n", " - ", " / ", "\n\n", ...more]), labels = rnd(3) === 0;
    let text = pick(["", "", "Write to ", "Contact: "]);
    const want: [string, number, number][] = [];
    o.forEach((k, i) => {
      const d = pick(LINES[k]), b = bare(k, d);
      text += (i ? sep : "") + (labels ? pick(LABEL[k]) : "") + d;
      want.push([k, text.length - b.length, text.length]);
    });
    const parts = find(text);
    for (const [k, a, b] of want) {
      let rest = "";
      for (let i = a; i < b; i++) if (!parts.some((p) => i >= p.start && i < p.end)) rest += text[i];
      if (/[\p{L}\p{N}]/u.test(rest)) { failed++; const key = `${k} in ${o.join(" ")}`; if (bad.size < 40 && !bad.has(key)) bad.set(key, `${JSON.stringify(text)} left ${JSON.stringify(rest)}`); }
    }
    for (let i = 1; i < parts.length; i++) assertEquals(parts[i - 1].end <= parts[i].start, true, `overlapping parts in ${text}`);
  }
  assertEquals([...bad].map((x) => x.join(": ")), [], `${failed} details in ${orders.length} lines`);
});
Deno.test("contact lines: a phone number after a street keeps its kind, and the town stays", () => {
  for (const [t, want] of [["14 Elm Street, 0117 496 0123", ["address 14 Elm Street", "phone 0117 496 0123"]], ["14 Elm Street, Bristol, tel 01174 960123", ["address 14 Elm Street", "phone 01174 960123"]],
    ["14 Elm Street, Newton Abbot, TQ12 1AA", ["address 14 Elm Street", "postcode TQ12 1AA"]], ["14 Elm Street, Springfield 62704", ["address 14 Elm Street", "postcode 62704"]], ["Unsere Adresse: Lindenstraße 12", ["address Lindenstraße 12"]], ["Is postcode 0117 496 0123 right?", ["phone 0117 496 0123"]],
    ["01174 96012 14 Elm Street", ["phone 01174 96012", "address 14 Elm Street"]], ["My neighbour Maren Lindenweg 3 complains", ["name Maren", "address Lindenweg 3"]], ["Lindenstraße 12, 0221 4567890", ["address Lindenstraße 12", "phone 0221 4567890"]]] as const) {
    assertEquals(find(t).map((p) => `${p.kind} ${t.slice(p.start, p.end)}`), [...want], t);
  }
});
Deno.test("a street ends where it is complete: a title or a name after it is not a part of it", () => {
  for (const [t, want] of [
    ["14 Elm Street\nDr. Maren Halvorsen", ["address 14 Elm Street", "name Dr. Maren Halvorsen"]], ["14 Elm Street. Dr. Maren Halvorsen", ["address 14 Elm Street", "name Dr. Maren Halvorsen"]], ["14 Elm Street Dr Maren Halvorsen", ["address 14 Elm Street", "name Dr Maren Halvorsen"]],
    ["14 Elm Street\nDr Halvorsen\n0117 496 0123", ["address 14 Elm Street", "name Dr Halvorsen", "phone 0117 496 0123"]], ["14 Elm Street, Dr Halvorsen", ["address 14 Elm Street", "name Dr Halvorsen"]], ["12 Mill St. Dr. Maren Halvorsen", ["address 12 Mill St", "name Dr. Maren Halvorsen"]],
    ["14 Elm Street\nMaren St. John", ["address 14 Elm Street", "name Maren St. John"]], ["14 Elm Street Maren Hill-Jones", ["address 14 Elm Street", "name Maren Hill-Jones"]], ["12 rue des Lilas\nDr. Maren Halvorsen", ["address 12 rue des Lilas", "name Dr. Maren Halvorsen"]],
    ["12 rue des Lilas Dr Halvorsen", ["address 12 rue des Lilas", "name Dr Halvorsen"]],
    ["14 Elm Street\nChurch Road is loud", ["address 14 Elm Street"]], ["It is at 14 Elm Street. Station Road is loud.", ["address 14 Elm Street"]], ["12 Old St. Mary's Road", ["address 12 Old St. Mary's Road"]],
    // is "4477 Aoife Hill" a house? Nobody can tell, so no half of the name stays
    ["Call 555-010-4477 Aoife Hill O'Rourke", ["address 555-010-4477 Aoife Hill O'Rourke"]],
    // and the streets that have such a word stay whole
    ["Is 12 Mill Dr damp?", ["address 12 Mill Dr"]], ["Is it at 12 Mill Dr.", ["address 12 Mill Dr"]], ["12 Mill Dr.\nBristol", ["address 12 Mill Dr"]], ["12 Mill Dr, Bristol", ["address 12 Mill Dr"]], ["Dr. Mill Str. 12", ["address Dr. Mill Str. 12"]], ["12 St. Mary's Road", ["address 12 St. Mary's Road"]],
    ["14 Old St Mary's Court", ["address 14 Old St Mary's Court"]], ["14 Court Road", ["address 14 Court Road"]], ["9 Hill Drive NW", ["address 9 Hill Drive NW"]], ["14 Elm St Apt 4B", ["address 14 Elm St Apt 4B"]], ["14 Park Avenue Gardens", ["address 14 Park Avenue Gardens"]],
  ] as const) assertEquals(find(t).map((p) => `${p.kind} ${t.slice(p.start, p.end)}`), [...want], t);
  left(["Dr. Halvorsen et al. studied noise.", "Prof Halvorsen wrote the standard work.", "Drive 14 miles. Dr. Pepper is a drink.", "In 1987 St. John's Wood was quiet.", "St. Louis is hot in July."]);
});
