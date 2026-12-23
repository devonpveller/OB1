// EVERY word a person reads about the text check (rw-research-text-check), in one place: the window as the operator approved it
// on 2026-12-22 (plan store research-text-check/mock.html), the quiet lines, and what is said when something goes wrong.
// test/text-check-words.test.ts holds the approved sentences and the states in which each one is true.
// A sentence that says that nothing has started asks for what is known (known.ts), and says something else when that is not known.
import type { Row } from "./edit";
import { isNothing, type Past, type Repeated, type Started, type Unknown } from "./known";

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
export const failedCheck = (past: Past) => isNothing(past)
  ? "The check for private details did not work. It started nothing, and nothing has been taken out. Read the text yourself, or try the check again."
  : "The check for private details did not work, and nothing has been taken out. An earlier try may have started. Read the text yourself, or try the check again.";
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

// ── after a start was sent (or could not be) ──
/** While it takes longer than a moment. */
export const WORKING = { check: "Checking the text for private details...", start: "Starting the research..." };
/** "14:32" on the person's own clock. `up`: the next whole minute, for "after"; without it the one before, for "before". */
export const clock = (d: Date, up = false) => new Date(d.getTime() + (up ? 59_999 : 0)).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const again = (inWindow: boolean, until: Date) => `Press ${inWindow ? "Start research" : "the button"} again before ${clock(until)}`;
/** No answer. `until`: up to when the same research is not started twice (known.ts Starts.until); null = that cannot be promised. */
export const maybe = (_o: Unknown, until: Date | null, inWindow: boolean) =>
  until ? `No answer came back, so this may have started. ${again(inWindow, until)}: if it is running or has finished, it is not started a second time.`
    : "No answer came back, so this may have started. Look at Research before you start it again.";
/** It runs, and the workbench could not write down whose it is. */
export const notNoted = (_o: Started, until: Date | null, inWindow: boolean) =>
  until ? `The research has started, but the workbench could not note it, so it may be missing from your lists. ${again(inWindow, until)} to repair that: it is not started a second time.`
    : "The research has started, but the workbench could not note it, so it may be missing from your lists. Do not start it again.";
/** The server's answer that this research was there already. */
export const already = (r: Repeated, what: "text" | "gaps") => {
  const it = what === "gaps" ? "These gaps are" : "This text is", was = what === "gaps" ? "These gaps were" : "This text was";
  return r.state === "running" ? `${it} being researched already, so no second run was started. Look in Research.`
    : `${was} just researched, so no second run was started: look in Research, or start it again ${r.again ? `after ${clock(r.again, true)}` : "in 15 minutes"}.`;
};
const FIRST_SAID = /^Nothing was started\. /; // the server's refusals begin so: true of this try, and not what comes first then
/** A refusal, in the button's own words; with an earlier start that may be running, that comes first. */
export const refused = (past: Past, reason: string) => isNothing(past) ? reason : `This try did not start, but an earlier one may have. ${reason.replace(FIRST_SAID, "")}`;
export const notSureWho = (past: Past) => isNothing(past) ? "This was not started: this page could not confirm that you are still signed in. Try again."
  : refused(past, "This page could not confirm that you are still signed in. Try again.");
export const SENT_ALREADY = "The start had been sent already, so this may have started. Look in Research.";
export const OUT_OF_DATE = "This page is out of date: reload it, then try again.";
