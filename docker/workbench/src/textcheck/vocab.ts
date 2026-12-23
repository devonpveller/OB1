// The words the text check's rules are made of (rw-research-text-check), per kind and language. find.ts builds its patterns from
// them and forms_test.ts makes texts from them, so a word added here is both looked for and tested. Lower case unless the word is
// written with a capital; find.ts decides which letters may be large.
const list = (s: string) => s.trim().split(/\s*,\s*|\s*\n\s*/).filter(Boolean);

// ── people ──
/** Relations by language: who may be somebody's private person, said right before the name. */
export const RELATIONS: Record<string, { own: string[]; people: string[] }> = {
  en: {
    own: ["my", "our"],
    people: list(`neighbour, neighbor, neighbours, neighbors, friend, friends, wife, husband, partner, boss, colleague, colleagues, coworker, co-worker, son, sons, daughter, daughters, twins,
      mother, father, mom, mum, dad, stepmum, stepmom, stepdad, stepmother, stepfather, brother, brothers, sister, sisters, half-brother, half-sister, uncle, aunt, auntie, cousin, cousins, manager, supervisor,
      client, patient, tenant, tenants, landlord, landlady, lodger, flatmate, flatmates, roommate, roommates, housemate, housemates, cleaner, nanny, babysitter, childminder, builder, plumber, electrician, roofer, gardener,
      lawyer, solicitor, accountant, therapist, counsellor, psychologist, psychiatrist, doctor, GP, surgeon, nurse, midwife, dentist, physio, vet, carer, teacher, tutor, coach, trainer, professor, student, pupil, employee, assistant, intern,
      customer, grandma, grandpa, granny, gran, nan, grandmother, grandfather, grandson, granddaughter, niece, nephew, girlfriend, boyfriend, fiancé, fiance, fiancée, fiancee, ex, ex-wife, ex-husband, ex-partner,
      kid, kids, child, children, baby, toddler, stepson, stepdaughter, godson, goddaughter, mother-in-law, father-in-law, brother-in-law, sister-in-law, son-in-law, daughter-in-law, in-laws, mate, buddy`),
  },
  de: {
    own: ["mein", "meine", "meinem", "meinen", "meiner", "meines", "unser", "unsere", "unserem", "unseren", "unserer"],
    people: list(`Frau, Mann, Nachbar, Nachbarin, Nachbarn, Vermieter, Vermieterin, Mieter, Mieterin, Freund, Freundin, Freunde, Sohn, Tochter, Mutter, Vater, Mama, Papa, Oma, Opa, Chef, Chefin, Bruder, Schwester, Kollege, Kollegin, Kollegen,
      Onkel, Tante, Cousin, Cousine, Neffe, Nichte, Enkel, Enkelin, Kind, Kinder, Partner, Partnerin, Ex, Arzt, Ärztin, Hausarzt, Hausärztin, Zahnarzt, Lehrer, Lehrerin, Anwalt, Anwältin, Steuerberater, Schwiegermutter, Schwiegervater, Putzfrau, Mitbewohner, Mitbewohnerin`),
  },
  nl: {
    own: ["mijn", "m'n", "onze", "ons"],
    people: list(`man, vrouw, buurman, buurvrouw, buren, huisbaas, vriend, vriendin, zoon, dochter, moeder, vader, mama, papa, oma, opa, broer, zus, zusje, broertje, collega, baas, oom, tante, neef, nicht, kleinzoon, kleindochter, kind, kinderen, partner, ex, huisarts, dokter,
      tandarts, leraar, lerares, advocaat, schoonmoeder, schoonvader, huurder`),
  },
  fr: {
    own: ["mon", "ma", "mes", "notre", "nos"],
    people: list(`mari, femme, voisin, voisine, voisins, ami, amie, amis, collègue, collègues, fils, fille, filles, mère, père, maman, papa, frère, soeur, sœur, oncle, tante, cousin, cousine, neveu, nièce, grand-mère, grand-père, patron, patronne, chef, propriétaire,
      locataire, compagnon, compagne, copain, copine, enfant, enfants, bébé, médecin, dentiste, professeur, avocat, avocate, belle-mère, beau-père, ex`),
  },
  es: {
    own: ["mi", "mis", "nuestro", "nuestra", "nuestros", "nuestras"],
    people: list(`mujer, marido, esposo, esposa, vecino, vecina, vecinos, amigo, amiga, amigos, hijo, hija, hijos, hijas, madre, padre, mamá, papá, hermano, hermana, hermanos, tío, tía, primo, prima, sobrino, sobrina, abuelo, abuela, jefe, jefa, casero, casera,
      compañero, compañera, novio, novia, pareja, inquilino, inquilina, médico, médica, dentista, profesor, profesora, abogado, abogada, suegra, suegro, ex`),
  },
  it: {
    own: ["mio", "mia", "miei", "mie", "nostro", "nostra", "nostri", "nostre"],
    people: list(`marito, moglie, vicino, vicina, vicini, amico, amica, amici, figlio, figlia, figli, madre, padre, mamma, papà, fratello, sorella, zio, zia, cugino, cugina, nipote, nonno, nonna, capo, collega, colleghi, compagno, compagna, fidanzato, fidanzata,
      padrone, inquilino, inquilina, medico, dentista, professore, professoressa, avvocato, suocera, suocero, ex`),
  },
  pt: {
    own: ["meu", "minha", "meus", "minhas", "nosso", "nossa"],
    people: list(`marido, esposa, mulher, vizinho, vizinha, amigo, amiga, filho, filha, filhos, mãe, pai, irmão, irmã, tio, tia, primo, prima, avô, avó, chefe, colega, namorado, namorada, senhorio, inquilino, médico, médica, sogra, sogro`),
  },
  nordic: {
    own: ["min", "mit", "mine", "mina", "vores", "vår", "våra", "våre"],
    people: list(`nabo, granne, kone, fru, mand, man, mann, kæreste, ven, venn, vän, väninna, veninde, søn, sønn, son, datter, dotter, mor, far, mamma, pappa, bror, søster, syster, onkel, tante, kollega, chef, sjef, udlejer, læge, lege, läkare, sambo`),
  },
  pl: {
    own: ["mój", "moja", "moje", "nasz", "nasza"],
    people: list(`mąż, żona, sąsiad, sąsiadka, syn, córka, mama, tata, matka, ojciec, brat, siostra, kolega, koleżanka, przyjaciel, przyjaciółka, szef, szefowa, wujek, ciocia, babcia, dziadek, lekarz, dentysta`),
  },
};
/** "my son is Liam", "mein Sohn heißt Liam" */
export const NAMED = ["called", "named", "is", "heißt", "heisst", "ist", "heet", "is", "s'appelle", "est", "se llama", "es", "si chiama", "è", "se chama", "hedder", "heter", "ma na imię"];
export const AND = ["and", "&", "und", "en", "et", "y", "e", "og", "och", "i"];
/** Titles that stand before a private person's surname in ordinary life. */
export const TITLES = ["Mr", "Mrs", "Ms", "Miss", "Mx"];
export const TITLES_ELSEWHERE = ["Herr", "Frau", "Mme", "Mlle", "Monsieur", "Madame", "Señor", "Señora", "Sr", "Sra", "Signor", "Signora", "Sig", "Pan", "Pani", "Meneer", "Mevrouw", "Mevr", "Dhr", "Senhor", "Senhora"];
/** After a title: nobody's private name, whatever the sentence says. */
export const NO_PERSON = new Set(list(`Darcy, Bingley, Dalloway, Havisham, Micawber, Pickwick, Scrooge, Doubtfire, Bean, Spock, Robot, Men, Magoo, Potato, Miyagi, Freeze, Jekyll, Universe, World, America, Piggy, Saigon, Who, Strangelove, Frankenstein, Faustus, Zhivago, Dolittle, Seuss, Oz, Phil, Dre,
  Martens, Pepper, Evil, No, Freud, Mengele, Semmelweis, Churchill, Trump, Biden, Obama, Reagan, Putin, Zelensky, Netanyahu, Merkel, Musk, Zuckerberg, Gorbachev, Mandela, Gandhi, Tesla, Right, Wrong, Big, Justice, Speaker, President, Chairman, Secretary, Tussauds, Tussaud, Bovary, Butterfly, Pompadour, Web,
  Hulot, Quixote, Tadeusz, American, European, African, Asian, Am, Congeniality, Muffet, Kitty, Hercules, Nobody, Incredible, Wonka, Whippy, Clean, Peanut, Olympia, Earth, Livingstone`));
/** Surnames of public or invented people that ordinary people have too: private when the writer speaks of themselves near them ("our
 *  Mr Collins", "Mrs King told me"), public otherwise ("Mr Collins proposes to Elizabeth"). */
export const PUBLIC_SURNAMES = new Set(list(`Bennet, Collins, Ramsay, Rochester, Bond, Burns, Fox, Ripley, Hyde, Marple, Watson, House, Strange, King, Jung, Fauci, Birx, Mudd, Atkins, Snow, Salk, Sabin, Kellogg, Thatcher, Clinton, Bush, Nixon, Kennedy, Roosevelt, Johnson, Blair, Cameron, Sunak,
  Starmer, Modi, Macron, Scholz, Merz, Gates, Bezos, Altman, Powell, Keynes, Gladstone, Disraeli, Lincoln, Washington, Jefferson, Edison, Darwin, Curie, Holle, Twardowski, Germany, France, Wolf, Beeton, Kipling, Happy`));
/** The writer speaks of themselves, in the languages covered. */
export const MYSELF = list(`I, i, my, me, mine, our, ours, us, we, ich, mich, mir, mein, meine, meinem, meinen, meiner, wir, uns, unser, unsere, unserem, unseren, ik, mij, mijn, wij, ons, onze, je, moi, mon, ma, mes, nous, notre, nos, yo, mi, mis, nosotros, nuestro, nuestra, io, mio, mia, miei, noi, nostro, nostra, eu, meu, minha, nosso, nossa, jeg, jag, min, mit, mig, vi, vores, vår`);
/** Words that greet somebody by name. */
export const GREETINGS = list(`dear, hi, hey, hello, good morning, good afternoon, good evening, morning, liebe, lieber, liebes, hallo, hallöchen, moin, servus, guten morgen, guten tag, guten abend, sehr geehrte, sehr geehrter, beste, geachte, goedemorgen, goedemiddag, goedenavond, dag,
  cher, chère, bonjour, bonsoir, salut, coucou, estimado, estimada, querido, querida, hola, buenos días, buenas tardes, caro, cara, gentile, egregio, ciao, buongiorno, buonasera, olá, oi, bom dia, boa tarde, prezado, prezada, kære, hej, hei, god morgen, god dag, cześć, dzień dobry, witaj`);

/** Closing words of a letter, before a signature. */
export const CLOSINGS = list(`kind regards, best regards, warm regards, warmest regards, many regards, with regards, yours sincerely, yours faithfully, yours truly, sincerely yours, best wishes, all the best, many thanks,
  mit freundlichen grüßen, mit freundlichen grüssen, mit freundlichem gruß, viele grüße, viele grüsse, freundliche grüße, freundliche grüsse, freundlichen gruß, herzlichen gruß, lieben gruß, schönen gruß, besten gruß, mit besten grüßen, mit herzlichen grüßen, mit lieben grüßen, liebe grüße, liebe grüsse, beste grüße, schöne grüße, herzliche grüße, met vriendelijke groet, met vriendelijke groeten, hartelijke groet, cordialement, bien cordialement, bien à vous, salutations distinguées,
  un saludo, saludos cordiales, atentamente, cordiali saluti, distinti saluti, atenciosamente, com os melhores cumprimentos, med venlig hilsen, med vänlig hälsning, med vänliga hälsningar, vänliga hälsningar, med vennlig hilsen, z poważaniem, pozdrawiam, sent from my phone, sent from my iphone, von meinem iphone gesendet, verzonden vanaf mijn iphone, envoyé de mon iphone`);
/** Closing words that also start an ordinary sentence: only on a line of their own, or with a comma and a name that ends the text. */
export const SHORT_CLOSINGS = list(`regards, sincerely, cheers, thanks, thank you, thanks again, thanks so much, best, love, take care, danke, vielen dank, grüße, gruß, lg, mfg, vg, groet, groeten, groetjes, MfG, mvg, merci, bises, bisous, amitiés, saludos, gracias, abrazo, un abrazo, grazie, saluti, a presto, obrigado, obrigada, hilsen, hälsningar, mvh, dziękuję`);

// ── addresses ──
export const STREETS = list(`Street, Avenue, Road, Lane, Boulevard, Terrace, Crescent, Parkway, Highway, Mews, Esplanade`);
export const STREETS_SHORT = list(`St, Ave, Rd, Ln, Blvd, Pkwy, Hwy, Cres`);
/** Words that end a street's name and are ordinary words too: what follows must not be the noun they belong to ("3 court cases"). */
export const STREETS_WEAK = list(`Drive, Dr, Court, Ct, Place, Pl, Way, Close, Square, Sq, Gardens, Grove, Row, Walk, Quay, Hill, Rise, Yard, End, Circle, Trail, View, Parade, Vale, Meadow, Meadows, Wharf, Green, Park`);
/** What makes "street" the first half of another word: "5 cool street food ideas". */
export const STREET_THINGS = new Set(list(`food, art, view, light, lights, lighting, lamp, lamps, parking, vendor, vendors, sign, signs, works, safety, network, networks, maintenance, racing, race, trip, trips, users, user, crossing, crossings, closure, closures, name, names, performers, children, style, fashion, market, markets, map, maps,
  shops, shop, stores, photography, photos, scenes, traffic, noise, trees, tree, cleaning, design, layout, capacity, length, width, surface, surfaces, salt, tax, accident, accidents, cyclists, cycling, bike, bikes, level, corner, corners, party, parties, dance, performance, sales, prices, addresses, numbers, segments, projects`));
/** Endings of one-word street names. The first list ends nothing but a street, in any letters; the second needs its capital. */
export const STREET_ENDS = list(`straße, strasse, straat, gracht, laan, gatan, vägen, stræde, allee`);
/** Compounds that end like a street and are none. */
export const NO_STREET = new Set(list(`arbeitsplatz, stammplatz, parkplatz, spielplatz, bolzplatz, sportplatz, stellplatz, sitzplatz, speicherplatz, studienplatz, ausbildungsplatz, kitaplatz, steckplatz, marktplatz, umweg, radweg, gehweg, fußweg, rechtsweg, fahrradweg, feldweg, transportweg, bremsweg, schulweg, arbeitsweg, brigade, renegade, upgrade, downgrade, norweg, schaden, wereldkade, afgrade, snelweg, fietsweg, onderweg, halfweg, zandweg, straatweg, autoweg`));
export const STREET_ENDS_CAPITAL = list(`str., weg, platz, gasse, damm, ufer, plein, kade, dijk, singel, gade, vej, gata, veien, katu, tie`);
/** Words between a number and "street" that make it no address: "3 busy city streets". */
export const NOT_IN_STREET = new Set(list(`way, per, the, of, a, an, km, mile, miles, different, other, others, busy, people, year, years, minute, minutes, hour, hours, metre, metres, meter, meters, feet, lane, city, urban, rural, residential, quiet, narrow, wide, public, major, minor, local, separate, more, in, and, or, to, from,
  percent, million, thousand, hundred, times, x, by, for, on, at, is, are, was, small, large, long, short, open, closed, single, double, dual, day, days, week, weeks, month, months, supreme, federal, district, circuit, high, food, tennis, basketball, squash, criminal, first, second, third, top, best, worst, main-road`));
/** What may stand after a lower-case address: the sentence goes on, it does not name a thing "the street" belongs to. */
export const SENTENCE_WORDS = new Set(list(`in, is, has, was, for, with, and, near, but, when, what, which, where, who, why, how, at, on, or, are, were, the, my, our, your, his, her, their, every, all, any, next, opposite, behind, beside, before, after, because, can, could, do, does, did, had, have, to, from, by, as, if, so, that, this, it, its, he, she, they, we,
  i, not, no, please, since, needs, need, will, would, should, may, might, must, being, still, again, always, never, today, tonight, now, there, here, flat, apt, apartment, unit, during, until, about, over, under, between, also, only, just, then, than, while, gets, got, keeps, looks, costs, leaks, smells, says, said, claims, owns, owned, told, tells, asks, asked, sold, objects, wants, want, wont, won't, isn't, isnt, doesn't, doesnt`));

// ── numbers with a label ──
/** Labels that are followed by a personal number at once ("BSN 123456782", "passport (X1234567)"). */
export const ID_LABELS = list(`iban, ssn, social security, social insurance, national insurance, national id, id card, identity card, bsn, sin, nhs, nino, steuer-id, steuerid, steuernummer, identifikationsnummer, dni, nie, nif, nipc, contribuinte, pesel, cpf, cnp, cpr, aadhaar, personnummer, medicare, medicaid, passport, reisepass, personalausweis, ausweis, paspoort, identiteitskaart,
  rijbewijs, führerschein, passeport, carte d'identité, permis de conduire, pasaporte, passaporto, carta d'identità, patente, prawo jazdy, dowód osobisty, sort code, routing number, driver's licence, driver's license, drivers license, drivers licence, driving licence, driving license, tax id, tin, mrn, patient id, ifsc, curp, pps, ppsn, tfn, utr, tax reference, sozialversicherungsnummer,
  passnummer, reisepassnummer, ausweisnummer, personalausweisnummer, führerscheinnummer, paspoortnummer, identiteitskaartnummer, identiteitsnummer, rijbewijsnummer, medical record, health record,
  kundennummer, kunden-nr, kundennr, kontonummer, konto-nr, vertragsnummer, versicherungsnummer, versichertennummer, policennummer, mitgliedsnummer, patientennummer, aktenzeichen, klantnummer, klantnr, rekeningnummer, contractnummer, polisnummer, lidnummer, patiëntnummer, dossiernummer, burgerservicenummer,
  numéro client, numéro de client, numéro de compte, numéro de contrat, numéro de police, numéro de dossier, numéro d'adhérent, numéro de sécurité sociale, numéro fiscal, n° client, número de cliente, número de cuenta, número de contrato, número de póliza, número de socio, número de afiliado, número da conta, número de contribuinte,
  codice cliente, numero cliente, numero di conto, numero conto, numero di contratto, numero polizza, kundenummer, kundnummer, medlemsnummer, medlemsnummer, numer klienta, numer konta, numer umowy, numer polisy`);
/** Words that are ordinary without "number", "no." or a colon behind them. */
export const NUMBERED = list(`account, acct, acc, a/c, bank account, policy, member, membership, customer, cust, client, insurance, patient, case, claim, employee, staff, student, reference, ref, booking, order, ticket, invoice, contract, card, konto, licence, license, compte, conto, cuenta, rekening`);
/** Of those, the ones where a long number may follow directly: "account 55779911". */
export const ACCOUNTS = list(`account, acct, a/c, membership, policy, konto, compte, conto, cuenta, rekening`);

// ── birth dates ──
export const BORN_BEFORE = list(`date of birth, birth date, birthdate, dob, d.o.b., born, geboren, geb., geboren am, geboren op, geburtsdatum, geboortedatum, geboren den, data di nascita, sono nato il, sono nata il, è nato il, è nata il, nato il, nata il, fecha de nacimiento, nacido el, nacida el, nací el, naci el, nació el, date de naissance, né le, née le, né, née, ne le, nee le,
  data de nascimento, nascido em, nascida em, nasci em, nasci a, nasceu em, født, født den, fødselsdato, född, född den, födelsedatum, urodzony, urodzona, urodziłem się, urodziłam się, data urodzenia`);
export const BORN_AFTER = list(`geboren, født, född, geb., dob, d.o.b., date of birth, birth date, birthday`);
export const BIRTHDAYS = list(`birthday, bday, b-day, geburtstag, verjaardag, cumpleaños, anniversaire, compleanno, aniversário, fødselsdag, födelsedag, bursdag, urodziny`);
