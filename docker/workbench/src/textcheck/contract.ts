// THE TEXT CHECK'S CONTRACT (rw-research-text-check): what is looked for, with the neutral word it becomes, and what is not.
// textcheck_test.ts runs every example below, so this file cannot say more than the rules do.
import type { Kind } from "./find.ts";

export interface Covered { word: string; examples: string[] }
export const COVERED: Record<Kind, Covered> = {
  address: { word: "an address", examples: ["Is 14 Elm Street in a flood zone?", "Lindenstraße 12a, 10969 Berlin", "12 bis rue des Lilas, 69003 Lyon", "ul. Długa 5/7, Kraków", "Send it to PO Box 4471.", "14 ELM STREET", "i live at 14 elm street and it is loud", "Kerkstraat 14"] },
  postcode: { word: "a postcode", examples: ["a flat in BS6 5TX", "snow load, M4W 1L5", "a dentist near D02 X285", "1017 GC Amsterdam", "zip code 62704"] },
  email: { word: "an e-mail address", examples: ["Write to anna.kowalska@example.com.", "bob [at] example [dot] com"] },
  phone: { word: "a phone number", examples: ["+44 7700 900123", "(555) 010-4477", "06 39 98 12 34", "my number is 5550104477", "07700900123", "1-212-555-0147"] },
  id: { word: "a private number", examples: ["IBAN DE89 3704 0044 0532 0130 00", "Card 4111 1111 1111 1111 was declined.", "SSN 123-45-6789", "policy number HX-20391144", "passport no. X1234567", "sort code 20-45-45 account 55779911", "Kundennummer 20391144", "Reisepassnummer C01X00T47", "medical record number 20391144"] },
  url: { word: "a web page", examples: ["https://docs.google.com/document/d/1aBcD3fGhIjKlMn/edit", "https://shop.example.com/reset?token=8f3a9c", "https://alice:hunter2@files.example.org/plans", "facebook.com/jonas.weber.9", "my blog: www.example.com/jakub"] },
  birthdate: { word: "a date", examples: ["born on 3 May 1987", "DOB 1987-05-03", "geboren am 3. Mai 1987", "am 3. Mai 1987 geboren", "nací el 3 de mayo de 1987"] },
  name: { word: "a person", examples: ["My neighbour Marisol Featherstone objects.", "I told Oluwaseun Adeyemi about it.", "Kind regards, Tomasz Zieliński", "Patient: Ingrid Halvorsen, 4 mm lesion", "Can Mrs Halvorsen stop the work?", "Regards,\nTomasz", "my kids Emma and Noah"] },
};

/** Not looked for, on purpose or because fixed rules cannot tell. Each is an example the check leaves alone. */
export const NOT_COVERED: { what: string; example: string }[] = [
  { what: "a full name with nothing that says who it is", example: "Notes on Hannah Berg's performance review" },
  { what: "a name typed in lower case", example: "my neighbour marisol says no" },
  { what: "a doctor's or professor's full name in a sentence that says nothing of the writer", example: "Dr. Elena Petrova said the scan looks fine." },
  { what: "a profile page whose address does not look like a person's name, unless the writer says my, his or her", example: "facebook.com/jweber9" },
  { what: "a phone number of digits only, without a leading zero or plus, a gap or a word for phone", example: "What is 5550104477?" },
  { what: "a name with nothing but a date beside it", example: "Vera Lindgren 11.08.1981" },
  { what: "a famous person, a cited author, a city, a company", example: "Marie Curie worked in Paris before Smith et al. (2021)." },
  { what: "a town with a postcode of digits only, and no street or label", example: "He lives in 10115 Berlin." },
  { what: "a street without a number, unless the writer says it is a home", example: "The works on Birchwood Close took a year." },
  { what: "a birth date of someone born before 1915, or a year alone", example: "Napoleon was born on 15 August 1769." },
  { what: "a number plate, a voucher or booking code of letters, or an @handle", example: "The van AB12 CDE belongs to @marisol_f." },
  { what: "health, money or family facts on their own", example: "My father had a stroke and owes 4,000 pounds." },
  { what: "a company's own registration number", example: "company reg SC123456" },
  { what: "a seven digit local number without a phone word just before it", example: "It is 555-0142." },
  { what: "most addresses in non-Latin scripts", example: "東京都渋谷区神南" },
  // forms the second test round still missed; none is common enough to hold the check up (findings, "Round 3")
  { what: "a relation of a relation, or other words between the relation and the name", example: "My neighbour's oldest son who plays drums, Tobias, practises late." },
  { what: "a family name in the plural", example: "The Featherstones moved out." },
  { what: "a full name that only says something, or is written to", example: "Write a letter to Maren Halvorsen about the roof." },
  { what: "a house name without a number", example: "I live in Rose Cottage near the church." },
  { what: "a number with a road that has no street word", example: "He lives at 14 Broadway." },
  { what: "a misspelt street word", example: "Is 14 Elm Steet damp?" },
  { what: "a birth month without a day, a date in brackets after a name, the day somebody turns an age", example: "She was born in May 1987 and turned 30 on 3 May 2017." },
  { what: "the last digits, expiry date or security code of a card", example: "The card ends in 4471, expires 04/29, code 123." },
  { what: "court case and vehicle numbers, a computer's internet address", example: "The router has 203.0.113.7." },
  { what: "an e-mail address with only the 'at' written out", example: "Write to anna at example.com." },
  { what: "a profile on a small site, or a personal page known only by the name in its path", example: "https://example.net/files/lena-schulte/cv.pdf" },
];
