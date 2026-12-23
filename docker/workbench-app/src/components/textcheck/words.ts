// EVERY word a person reads about the text check (rw-research-text-check), in one place: the window as the operator approved it
// on 2026-12-22 (plan store research-text-check/mock.html), the quiet lines, and what is said when something goes wrong.
// test/text-check-words.test.ts holds the approved sentences and the states in which each one is true.
import type { Row } from "./edit";

export type Place = "document" | "gaps" | "chat";

export const QUIET = {
  document: "Research turns the selected text into internet searches.",
  gaps: "Research turns the ticked gaps into internet searches.",
  chat: "Steering turns this answer into internet searches.",
  typed: "Steering turns this text into internet searches.",
};
export const NOTE = "This text becomes searches on the internet, and others may see it there. A model on this server writes the searches. If that fails, the text itself is searched. Leave out anything you want to keep private.";
export const heading = (place: Place, n: number, failed: boolean) =>
  failed ? (n > 1 ? "These gaps could not be checked" : "This text could not be checked")
    : place === "chat" ? "Check this answer before it goes to the internet"
    : place === "document" ? "Check this text before it goes to the internet"
    : n > 1 ? "Check these gaps before they go to the internet" : "Check this gap before it goes to the internet";
export const FAILED = "The check for private details did not work. Nothing has started, and nothing has been taken out. Read the text yourself, or try the check again.";
// after a Start without a clear answer "nothing has started" is no longer known
export const FAILED_TRIED = "The check for private details did not work, and nothing has been taken out. Read the text yourself, or try the check again.";
export const KEEPS: Record<Place, string> = {
  document: "You can edit it. Your document doesn't change.",
  gaps: "You can edit it. Your list keeps the gaps as you wrote them.",
  chat: "You can edit it. The chat doesn't change.",
};
export const KIND: Record<string, string> = {
  name: "name", address: "street address", postcode: "postcode", email: "e-mail address", phone: "phone number", id: "private number", url: "web address", birthdate: "birth date",
};
export const rowText = (r: Row) => `${KIND[r.kind] ?? "private detail"}, ${r.state === "out" ? `now "${r.word}"` : r.state === "in" ? "back in the text" : "you changed this part"}`;

const NUMBER = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const isAre = (n: number) => `${n} ${n === 1 ? "is" : "are"}`;
/** The line under the heading: what was found, what became of it, and that there may be more. `where`: how many gaps hold something. */
export function summary(rows: Row[], texts: number, where: number): string {
  const n = rows.length, out = rows.filter((r) => r.state === "out").length, back = rows.filter((r) => r.state === "in").length, changed = n - out - back;
  const found = `${n} private ${n === 1 ? "detail was" : "details were"} found`;
  const inGaps = texts > 1 ? `, in ${where} of the ${texts} gaps` : "";
  let what: string;
  if (out === n && !inGaps) what = " and taken out.";
  else if (out === n) what = n === 1 ? ". It is taken out." : n === 2 ? ". Both are taken out." : ". All are taken out.";
  else {
    const mine = changed ? `you changed ${changed}` : "";
    const rest = out && back ? `${isAre(out)} taken out${mine ? "," : " and"} ${isAre(back)} back in` : out ? `${isAre(out)} taken out` : back ? `${isAre(back)} back in` : "";
    what = `. ${rest && mine ? `${rest}, and ${mine}` : rest || `You changed ${changed}`}.`;
  }
  const read = texts === 2 ? "read both through" : texts > 1 ? `read all ${texts <= 10 ? NUMBER[texts] : texts} through` : "read the text through";
  return `${found}${inGaps}${what} There may be more, so ${read}.`;
}
export const gapLine = (i: number, of: number, found: number, out: number, failed: boolean) =>
  `Gap ${i + 1} of ${of}` + (failed ? "" : found === 0 ? ": nothing found" : `: ${found} ${found === 1 ? "detail" : "details"} ${out === found ? "taken out" : "found"}`);

// after Start, or after a click that needed no window. `once`: the server knows that the research service starts one text only once
export const maybe = (once: boolean, inWindow: boolean) =>
  once ? `No answer came back, so this may have started. Press ${inWindow ? "Start research" : "the button"} again: the same text starts only once.`
    : "No answer came back, so this may have started. Look at Research before you start it again.";
export const NOT_SURE_WHO = "Nothing was started: this page could not confirm that you are still signed in. Try again.";
