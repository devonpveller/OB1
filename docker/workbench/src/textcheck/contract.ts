// THE TEXT CHECK'S CONTRACT (rw-research-text-check): what is looked for, with the neutral word it becomes, and what is not.
// contract_test.ts runs every example below, so this file cannot say more than the rules do.
import type { Kind } from "./find.ts";

export interface Covered { word: string; examples: string[] }
export const COVERED: Record<Kind, Covered> = {
  address: { word: "an address", examples: ["Is 14 Elm Street in a flood zone?", "Lindenstraße 12a, 10969 Berlin", "12 bis rue des Lilas, 69003 Lyon", "ul. Długa 5/7, Kraków", "Send it to PO Box 4471."] },
  postcode: { word: "a postcode", examples: ["a flat in BS6 5TX", "snow load, M4W 1L5", "a dentist near D02 X285", "1017 GC Amsterdam", "zip code 62704"] },
  email: { word: "an e-mail address", examples: ["Write to anna.kowalska@example.com.", "bob [at] example [dot] com"] },
  phone: { word: "a phone number", examples: ["+44 7700 900123", "(555) 010-4477", "06 39 98 12 34", "my number is 5550104477"] },
  id: { word: "a private number", examples: ["IBAN DE89 3704 0044 0532 0130 00", "Card 4111 1111 1111 1111 was declined.", "SSN 123-45-6789", "policy number HX-20391144", "passport no. X1234567"] },
  url: { word: "a web page", examples: ["https://docs.google.com/document/d/1aBcD3fGhIjKlMn/edit", "https://shop.example.com/reset?token=8f3a9c", "https://alice:hunter2@files.example.org/plans"] },
  birthdate: { word: "a date", examples: ["born on 3 May 1987", "DOB 1987-05-03", "geboren am 3. Mai 1987"] },
  name: { word: "a person", examples: ["My neighbour Marisol Featherstone objects.", "I told Oluwaseun Adeyemi about it.", "Kind regards, Tomasz Zieliński", "Patient: Ingrid Halvorsen, 4 mm lesion"] },
};

/** Not looked for, on purpose or because fixed rules cannot tell. Each is an example the check leaves alone. */
export const NOT_COVERED: { what: string; example: string }[] = [
  { what: "a full name with nothing that says who it is", example: "Notes on Hannah Berg's performance review" },
  { what: "a name typed in lower case", example: "my neighbour marisol says no" },
  { what: "a famous person, a cited author, a city, a company", example: "Marie Curie worked in Paris before Smith et al. (2021)." },
  { what: "a town with a postcode of digits only, and no street or label", example: "He lives in 10115 Berlin." },
  { what: "a street without a number, unless the writer says it is a home", example: "The works on Birchwood Close took a year." },
  { what: "a birth date of someone born before 1915, or a year alone", example: "Napoleon was born on 15 August 1769." },
  { what: "a number plate, or an @handle", example: "The van AB12 CDE belongs to @marisol_f." },
  { what: "health, money or family facts on their own", example: "My father had a stroke and owes 4,000 pounds." },
  { what: "a company's own registration number", example: "company reg SC123456" },
  { what: "a seven digit local number without a phone word just before it", example: "It is 555-0142." },
  { what: "most addresses in non-Latin scripts", example: "東京都渋谷区神南" },
];
