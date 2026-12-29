// What the Imports screen SAYS for every text the server can give about an import (rw-imports-any-place). The server's texts are fixed strings
// for its own code and log; none is ever printed. Each is matched WHOLE here (a RegExp only where the server puts a number or a site-free code
// in it) and becomes three sentences of the app's own: what happened, what the person can do (null = nothing they can fix), what comes next.
// test/imports-words.test.ts takes the texts from the server's source, so a new text fails there until it has a row.
// A text that is not here says GENERIC, which claims nothing about whose fault it was.
import { words, type Words } from "../../components/failure";

export type Said = { what: Words; fix: Words | null; next: Words };

const NOTHING = words("Nothing was kept or shared.");
const RETRY_SITE = words("Nothing was kept or shared. Retry asks the site once more, in case it was only busy.");
const LATER = words("Nothing was kept or shared. Retry in a few minutes. If it fails again, tell an administrator.");
const SAVE_PAGE = words("Yes. Open the page in your browser, save it as a file, and import that file.");
const PICK_AGAIN = words("Yes. Choose another place under Where it lands, or the library.");

export const GENERIC: Said = {
  what: words("This import did not finish, and no reason was recorded that can be shown here."), fix: null, next: words("Retry once. If it fails again, tell an administrator which item it was."),
};
const SITE_ERROR: Said = { what: words("The site answered with an error instead of the page. That is the site's doing, not a fault here."), fix: SAVE_PAGE, next: RETRY_SITE };
const SITE_SLOW: Said = { what: words("The site did not send the whole page in time."), fix: words("Often. Retry once. If the site stays slow, open the page in your browser, save it as a file, and import that file."), next: RETRY_SITE };
const SITE_AWAY: Said = { what: words("The site could not be reached."), fix: words("Often. Check that the link opens in your browser. If it does, save the page as a file and import that file."), next: RETRY_SITE };
const NOT_PUBLIC: Said = { what: words("This link does not lead to a public web page, so it is never opened from here."), fix: words("Yes. Use the page's public address, or save the page as a file and import that file."), next: NOTHING };
const REDIRECTS: Said = { what: words("The site sent this link on from address to address too many times."), fix: words("Yes. Open the link in your browser and copy the address it ends at, or save the page as a file and import that file."), next: NOTHING };
const WRONG_KIND: Said = { what: words("This link leads to something that cannot be read from its address."), fix: words("Yes. Download it, and import the file if it is a PDF or a saved web page."), next: NOTHING };
const PAGE_BIG: Said = { what: words("The page or file behind this link is too big to read from its address."), fix: words("Yes. Save it to your computer and import the file."), next: NOTHING };
const NO_TEXT: Said = { what: words("No text could be read from it."), fix: words("Yes. If you have a copy with real text in it, import that copy. Pages that are pictures, such as a scan, have no text to read."), next: NOTHING };
const BAD_FILE: Said = { what: words("The file could not be read."), fix: words("Often. Check that it opens on your computer, save it again, and import the new copy."), next: words("Nothing was kept or shared. Retry reads the same file once more.") };
const FILE_KIND: Said = { what: words("This file is not a PDF or a saved web page, and other kinds cannot be read yet."), fix: words("Yes. Save it as a PDF, and import that."), next: NOTHING };
const FILE_GONE: Said = { what: words("The file is no longer on the server, so it cannot be read again."), fix: words("Yes. Import the file again as a new item."), next: NOTHING };
const NO_LOOKUP: Said = { what: words("Where this link leads could not be looked up, so the link was not judged either way."), fix: null, next: LATER };
const UNSAFE: Said = { what: words("Its text did not pass the safety check: it may try to give instructions to whoever reads it."), fix: null, next: words("Nothing was kept or shared. Import another page or file that says the same.") };
const REMOVED: Said = { what: words("This address was removed from the library on purpose, so it is not added again."), fix: null, next: words("Nothing was kept or shared. What's shifting shows when it was removed and why.") };
const NOT_CHECKED: Said = { what: words("The check for Everyone could not be made just now, and nothing is shared on a guess."), fix: words("Yes. Import it again as Only me, or Retry later."), next: words("Nothing was kept or shared. Retry makes the check once more.") };
const PLACE_GONE: Said = { what: words("The document or idea it was going to is no longer there, or is archived."), fix: PICK_AGAIN, next: NOTHING };
const READER_FAULT: Said = { what: words("The part of this workbench that reads links did not work. That is a fault here, not of the site or your link."), fix: null, next: LATER };
const STORE_FAULT: Said = { what: words("It was read, but saving it here did not work. That is a fault here, not of your link or file."), fix: null, next: LATER };
const NO_FETCH: Said = { what: words("The page could not be fetched."), fix: words("Often. Check that the link opens in your browser. If it does, save the page as a file and import that file."), next: RETRY_SITE };
const MAYBE: Said = { what: words("The answer did not come back, so this may or may not have been saved."), fix: null, next: words("Look for it where it was going before you import it again.") };
const STOPPED: Said = { what: words("You cancelled it before it finished."), fix: null, next: NOTHING };

const NO_JOB: Said = { what: words("This item is no longer there."), fix: null, next: words("Nothing was changed. The list shows what is there now.") };
const MOVED_ON: Said = { what: words("This item had already moved on, so nothing was done."), fix: null, next: words("The list shows where it is now.") };
const TRIED_TWICE: Said = { what: words("It was already tried a second time, and there is no third try."), fix: words("Yes. Import the link or file again as a new item."), next: words("Nothing was changed.") };
const ONE_PLACE: Said = { what: words("Choose one place for it: a document or an idea, not both."), fix: PICK_AGAIN, next: words("Nothing was added.") };
const NO_LINK: Said = { what: words("That is not a web link."), fix: words("A link starts with http:// or https://. Copy it from your browser's address bar."), next: words("Nothing was added.") };
const NOTHING_CHOSEN: Said = { what: words("There was no link and no file to import."), fix: words("Paste a link or choose a file."), next: words("Nothing was added.") };
const FILE_BIG: Said = { what: words("This file is too big to send this way."), fix: words("Choose One link or file and import it on its own: a file of up to 500 MB goes up in pieces."), next: words("Nothing was added.") };
const TOO_MANY: Said = { what: words("That is more than can be imported at one time."), fix: words("Split them: at most 100 links or 20 files at a time."), next: words("Nothing was added.") };
const NO_NAME: Said = { what: words("This file has no name that can be used."), fix: words("Rename it on your computer and choose it again."), next: words("Nothing was added.") };
const OFF: Said = { what: words("Importing this way is not set up on this workbench."), fix: null, next: words("Nothing was added. An administrator can set it up.") };

// uploads in pieces
const UP_GONE: Said = { what: words("This upload is no longer there."), fix: words("Import the file again."), next: words("Nothing was added.") };
const UP_BIG: Said = { what: words("This file is bigger than can be uploaded here."), fix: words("Import its link instead, if it has one."), next: words("Nothing was added.") };
const UP_FULL: Said = { what: words("Your unfinished uploads already take all the space you have for them."), fix: words("Finish or remove one of them in the list, then import this file again."), next: words("Nothing was added.") };
const UP_BUSY: Said = { what: words("This upload is being finished already."), fix: null, next: words("Its status is in the list.") };
const UP_AGAIN: Said = { what: words("The upload did not arrive whole."), fix: words("Import the file again."), next: words("Nothing was added.") };
const UP_PIECE: Said = { what: words("Part of the upload did not arrive."), fix: words("Resume carries on where it stopped."), next: words("What already arrived is kept.") };
const UP_JOINED: Said = { what: words("The file arrived whole, but could not be added."), fix: words("Import the file again."), next: words("Nothing was added.") };
const UP_MADE: Said = { what: words("This upload is finished, and the file is being read."), fix: words("Cancel it from the list instead."), next: words("Its status is in the list.") };

const STAYS = words("It stays in the shared library.");
// batch/after_share.ts: the item of the job is in the shared library already. The first three say so; the last one says that it was.
export const IN_LIBRARY = [
  "it is in the shared library, but adding it to your document or idea did not finish",
  "it is in the shared library, but the document or idea it was also to land in is no longer there",
  "it is in the shared library; whether it was also added to your document or idea is not known",
] as const;
export const WITHDRAWN = "it was shared, and has been removed from the shared library since";
export const MAYBE_SAVED = "The answer did not come back, so this may or may not have been saved. Reload the page to see what is saved.";
export const SAID: readonly [string | RegExp, Said][] = [
  // intake/pipeline.ts FAILURE_TEXT
  ["the link was refused: not a public web address", NOT_PUBLIC],
  ["not a web page, PDF or YouTube video", WRONG_KIND],
  ["the link is not the content type chosen for it", WRONG_KIND],
  ["the page or file is too large", PAGE_BIG],
  ["the video has no transcript that can be read", { what: words("The video has no transcript that can be read."), fix: words("Yes. Use a video with a transcript, or a page about it."), next: NOTHING }],
  ["no readable text in it", NO_TEXT],
  ["the page answered with an error", SITE_ERROR],
  ["the page could not be reached", SITE_AWAY],
  ["the page did not answer in time", SITE_SLOW],
  ["the link redirects too many times", REDIRECTS],
  ["the page could not be fetched", NO_FETCH],
  ["the link could not be checked: the address lookup did not answer", NO_LOOKUP],
  ["the research service is not answering", READER_FAULT],
  ["the research service is not configured for the workspace (RESEARCH_URL, RESEARCH_WORKSPACE_KEY)", READER_FAULT],
  ["the research service could not fetch it", READER_FAULT],
  ["the file could not be read", BAD_FILE],
  ["the file is gone; add it again", FILE_GONE],
  ["it could not be held in the refinery", STORE_FAULT],
  [MAYBE_SAVED, MAYBE],
  // batch/runner.ts FAIL
  ["refused: this address was removed from the library and comes back only through its reopen rules", REMOVED],
  ["a file add is a PDF or a saved web page", FILE_KIND],
  ["the link could not be fetched", NO_FETCH],
  ["it could not be added to the Library", STORE_FAULT],
  ["it could not be scored just now, so nothing was added and nothing is shared on a guess (try it again, or add it as Only me)", NOT_CHECKED],
  ["its text tries to instruct a reader, so it was not added", UNSAFE],
  ["the job moved on", MOVED_ON],
  ["the document or idea it was to land in is no longer there, so nothing was added", PLACE_GONE],
  [IN_LIBRARY[0], { what: words("It is in the shared library, but it was not added to your document or idea."), fix: words("Yes. Retry adds it there; it is not read or checked again."), next: STAYS }],
  [IN_LIBRARY[1], { what: words("It is in the shared library, but the document or idea it was also going to is no longer there, or is archived."), fix: words("Yes. Import it again and choose another place. If it is only archived, open it again and Retry."), next: STAYS }],
  [IN_LIBRARY[2], { what: words("It is in the shared library. Whether it was also added to your document or idea is not known."), fix: words("Yes. Look for it there. Retry adds it if it is missing; it is not read or checked again."), next: STAYS }],
  [WITHDRAWN, { what: words("It was shared with everyone, and it has been removed from the shared library since."), fix: words("Often. Import it again as a new item, and it is checked again."), next: words("Nobody finds it in the shared library now.") }],
  [/^refused by the admission gate: [^]*$/, REMOVED], // only an address that was removed gets here; the rest is a server's reason, never shown
  // the page reader (../workbench/src/*-gate): the site's side
  ["refused: the URL is not an allowed target (scheme, credentials, port, internal name or non-public address)", NOT_PUBLIC],
  ["refused: a redirect led to a target that is not allowed", NOT_PUBLIC],
  ["refused: the name does not resolve to public addresses only", NOT_PUBLIC],
  ["refused: too many redirects", REDIRECTS],
  ["refused: the content type is not on the allow-list", WRONG_KIND],
  ["refused: the content encoding is not supported", { what: words("The site sent the page in a form that cannot be read here."), fix: SAVE_PAGE, next: NOTHING }],
  ["refused: the body is over the byte cap", PAGE_BIG],
  ["refused: the time cap passed before a complete answer", SITE_SLOW],
  ["error: the page could not be fetched (network)", SITE_AWAY],
  ["error: the name could not be looked up (try again later)", NO_LOOKUP],
  ["error: the site answered with an HTTP error status", SITE_ERROR],
  ["withheld: intake did not label this page clean", UNSAFE],
  // the page reader: our side
  ["fetch gate not configured: WORKBENCH_GATE_URL and WORKBENCH_GATE_KEY are both required; the workbench never fetches a URL itself", READER_FAULT],
  [/^fetch gate unavailable: the search gate did not answer \/v1\/fetch; nothing was fetched or stored( \(gate HTTP \d{3}\))?$/, READER_FAULT],
  [/^fetch gate refused the workbench's key: WORKBENCH_GATE_KEY is not a per-caller key in the gate's caller_keys \(the line workbench=<key>\); nothing was fetched or stored( \(gate HTTP \d{3}\))?$/, READER_FAULT],
  ["fetch gate unavailable: the search gate's answer was not a /v1/fetch answer; nothing was stored", READER_FAULT],
  // what the landing itself refuses (documents/refinery.ts, contracts/repo/ideas.ts), stored on a job or answered to an add
  ["no such document", PLACE_GONE],
  ["refinery not found (a user source needs a pre-existing refinery)", PLACE_GONE],
  [/^no such refinery( \((an add joins one of your existing refineries|the universal \+ adds to an existing refinery only)\))?$/, PLACE_GONE],
  ["no such idea", PLACE_GONE],
  ["the document is not listed yet; save it first", PLACE_GONE],
  ["this document has no refinery: open the document's refinery first (a user source lands only in an existing refinery)", PLACE_GONE],
  ["this URL is tombstoned; it reopens through the admission call", REMOVED],
  ["content is required", NO_TEXT],
  // intake/repo.ts and intake/routes.ts
  ["interrupted: the workbench restarted while this job ran; retry it", { what: words("The workbench restarted while this was being read."), fix: words("Yes. Retry starts it again."), next: NOTHING }],
  ["cancelled by the user", STOPPED],
  [/^a [a-z]+ (import|add|chunk|extract|entity) job cannot be (retried|cancelled)$/, MOVED_ON],
  ["the job moved on before it could be retried", MOVED_ON],
  ["the job moved on before it could be cancelled", MOVED_ON],
  ["this job was already retried once, so it cannot be retried again: add the link or file again as a new item", TRIED_TWICE],
  ["no such job", NO_JOB],
  ["a refinery or a document, not both", ONE_PLACE],
  ["choose the refinery it joins (a user add lands only in an existing idea refinery)", { what: words("No place was chosen for it."), fix: words("Choose where it lands: the library, a document or an idea."), next: words("Nothing was added.") }],
  ["a link or a file is required", NOTHING_CHOSEN],
  ["a link or a file, not both", { what: words("Choose a link or a file, not both."), fix: words("Import them one after the other."), next: words("Nothing was added.") }],
  ["the link must be an http or https address", NO_LINK],
  [/^not a declared content type: [^]*$/, FILE_KIND],
  ["a file add is a PDF or a saved web page (a YouTube transcript is added by its link)", FILE_KIND],
  [/^this file is a [^]*, not [^]*$/, FILE_KIND],
  [/^the file is larger than \d+ bytes$/, FILE_BIG],
  [/^not a queue the panel shows: [^]*$/, GENERIC],
  // batch/lines.ts, batch/plan.ts, batch/service.ts
  ["not a web link: a link starts with http:// or https://", NO_LINK],
  ["not a web link: it has no site name", NO_LINK],
  ["too long to be a link", { what: words("That is too long to be a link."), fix: words("Copy the link again from your browser's address bar."), next: words("Nothing was added.") }],
  ["one link to a line (this line has more than one thing in it)", { what: words("That line has more than a link in it."), fix: words("Put each link on a line of its own."), next: words("Nothing was added.") }],
  ["a link with a name or password in it is not taken", { what: words("That link has a name or password in it, so it was not used."), fix: words("Remove the part before the @ and import it again."), next: words("Nothing was added.") }],
  ["already earlier in this paste", { what: words("It was already earlier in what you pasted."), fix: null, next: words("It is imported once.") }],
  ["already in the shared library", { what: words("It is already in the shared library."), fix: null, next: words("The copy that is there stays as it is.") }],
  ["already in your Library (only you see it)", { what: words("You already have it, and only you see it."), fix: null, next: words("The copy that is there stays as it is.") }],
  ["already added to one of your ideas", { what: words("You already added it to one of your ideas."), fix: null, next: words("The copy that is there stays as it is.") }],
  ["already a source there", { what: words("It is already a source of that document or idea."), fix: null, next: words("The copy that is there stays as it is.") }],
  ["choose who sees what you add: who_sees is only_me or everyone", { what: words("Choose who sees it: Only me or Everyone."), fix: words("Pick one under Who sees it."), next: words("Nothing was added.") }],
  ["paste at least one link", { what: words("There was no link in what you pasted."), fix: words("Paste one link to a line."), next: words("Nothing was added.") }],
  [/^at most \d+ (links|files) to a batch: this (paste )?has \d+; split (it|them)$/, TOO_MANY],
  ["choose at least one file", { what: words("No file was chosen."), fix: words("Choose at least one file."), next: words("Nothing was added.") }],
  ["a file add is a PDF or a saved web page: this file is neither", FILE_KIND],
  ["the file has no usable name", NO_NAME],
  ["a batch cannot land in a document or an idea on this workbench", OFF],
  ["batches are not configured on this workbench", OFF],
  ["no such batch", NO_JOB],
  // middleware/body_limit.ts
  [/^the request is too large \(at most \d+ bytes\)$/, { what: words("Together these are too big to send at one time."), fix: words("Send fewer files at a time: at most 32 MB together. A bigger file goes up on its own under One link or file."), next: words("Nothing was added.") }],
  ["the request body could not be read", { what: words("What was sent did not arrive whole."), fix: words("Send it again."), next: words("Nothing was added.") }],
  // util/upload_store.ts
  [/^the upload store did not answer within \d+ s and was restarted: send the file again$/, { what: words("The part of this workbench that keeps files did not answer in time. That is a fault here, not of your file."), fix: words("Import the file again."), next: words("Nothing was added.") }],
  // uploads/sessions.ts
  ["no such upload", UP_GONE],
  ["an upload needs a signed-in person", { what: words("You are not signed in, so the upload was not started."), fix: words("Sign in, then import the file again."), next: words("Nothing was added.") }],
  ["the file name is required: one name of at most 255 characters, no folder and no control character", NO_NAME],
  ["size is the file's length in bytes (a whole number above 0)", { what: words("This file is empty."), fix: words("Choose a file with something in it."), next: words("Nothing was added.") }],
  ["sha256 is the file's SHA-256 as 64 hexadecimal characters", UP_AGAIN],
  [/^the file is \d+ bytes; one upload is at most \d+ bytes$/, UP_BIG],
  [/^your unfinished uploads already come to \d+ bytes; with this one they would pass your limit of \d+ bytes: finish or cancel one first$/, UP_FULL],
  [/^this upload is finishing: it takes no more pieces( \([^]*\))?$/, UP_BUSY],
  [/^this upload is (done|failed): it takes no more pieces( \([^]*\))?$/, UP_GONE],
  ["offset is the piece's first byte in the file (a whole number from 0)", UP_AGAIN],
  [/^offset \d+ is outside the file \(it is \d+ bytes\)$/, UP_AGAIN],
  [/^a piece is at most \d+ bytes$/, UP_AGAIN],
  [/^(a|the) piece (of \d+ bytes )?at offset \d+ (\(\d+ bytes\) )?runs past the end of the file \(it is \d+ bytes\)$/, UP_AGAIN],
  ["a piece is arriving already: wait for it to finish, then send this one again", UP_PIECE],
  ["a piece is arriving already: the pieces on their way would pass your limit; wait for them, then send this one again", UP_PIECE],
  [/^the piece did not arrive within \d+ s; send it again$/, UP_PIECE],
  ["the piece did not arrive in full; send it again", UP_PIECE],
  ["the piece is empty", UP_PIECE],
  [/^the piece at offset \d+ \(\d+ bytes\) overlaps the piece already received at offset \d+ \(\d+ bytes\)[^]*$/, UP_PIECE],
  ["this upload is being finished already", UP_BUSY],
  ["this upload is being finished; it can be cancelled once that ends", UP_BUSY],
  ["this upload is finished: it is an add job now (cancel that from the queue)", UP_MADE],
  [/^the file is not complete: \d+ of its \d+ bytes have not arrived [^]*$/, UP_PIECE],
  [/^the piece at offset \d+ is \d+ bytes in storage, not the \d+ received: the upload is damaged; start it again$/, UP_AGAIN],
  [/^the joined file is \d+ bytes, not the \d+ declared: start the upload again$/, UP_AGAIN],
  [/^the joined file's sha256 is [0-9a-f]+, not the [0-9a-f]+ declared: a piece was not the file's; start the upload again$/, UP_AGAIN],
  [/^the file was joined and verified but could not be added \([^]*\): start the upload again$/, UP_JOINED],
  ["the file is not a type the intake takes", FILE_KIND],
  ["the add refused it", GENERIC],
  // outcome/repo.ts
  ["no such import", NO_JOB],
];

// `this upload failed: <the reason it kept>` (a finish or a status read of an ended upload) says the reason's own sentence
const ENDED = /^this upload (?:is )?(?:open|failed|done)\b(?:: | \()([^]*?)\)?$/;
export function saidOf(text: string): Said | null {
  for (const [m, s] of SAID) if (typeof m === "string" ? m === text : m.test(text)) return s;
  const e = ENDED.exec(text);
  return e ? saidOf(e[1]) ?? UP_GONE : null;
}
export const saidFor = (text: string): Said => saidOf(text) ?? GENERIC;
// The one Retry has been used (or none is offered): the same words without the sentences that speak of it.
const strip = (t: string | null): string => {
  const out: string[] = [];
  let after = false;
  for (const x of (t ?? "").match(/[^.]+\.(?=\s|$)/g) ?? []) {
    if (/\bRetry\b/.test(x)) { after = true; continue; }
    if (after && /^\s*If it (fails|does)\b/.test(x)) continue;
    after = false; out.push(x.trim());
  }
  const left = out.join(" ");
  return /^(Yes|Often)?\.?$/.test(left) ? "" : left;
};
const AS_NEW = words("Yes. Import it again as a new item.");
const TELL = words("Tell an administrator which item it was."); // GENERIC knows nothing of what was kept, so it claims nothing
export function withoutRetry(s: Said): Said {
  const fix = strip(s.fix), next = strip(s.next);
  return { what: s.what, fix: s.fix === null ? null : (fix as Words) || AS_NEW, next: (next as Words) || TELL }; // both come from the literals above
}
// one line of it, for the form's own message and a transfer's row: what happened, and what to do. The card asks "Can you fix it?" and `fix` starts
// with the answer; on a line there is no question, so the answer goes.
export const lineOf = (s: Said): string => `${s.what} ${(s.fix ?? s.next).replace(/^(?:Yes|Often)\. /, "")}`;

// ── how a finished item turned out ───────────────────────────────────────────────────────────────────────────
// Sent for Everyone and kept for the person alone: why (the server's reason_code; a code that is not here says the first).
export const KEPT: Record<string, Words> = {
  kept_private: words("You sent this for Everyone. It did not reach the quality score that sharing needs, so only you see it."),
  kept_checks: words("You sent this for Everyone. It could not be shared after the checks, so only you see it."),
};
export const keptWords = (code: string): Words => (Object.prototype.hasOwnProperty.call(KEPT, code) ? KEPT[code] : KEPT.kept_private);

// Little text could be read of it (the server's own limit, intake/little_text.ts). The likely reason is by what it is; the picture items
// (rw-import-pictures-*) add theirs here.
export type LittleKind = "pdf" | "page" | "video";
export const LITTLE: Record<LittleKind, Words> = {
  pdf: words("The likely reason: its pages are pictures, such as a scan, and text in a picture is not read yet. A copy with real text in it would be read in full."),
  page: words("The likely reason: the page shows its text only in a browser, or behind a sign-in. Open it, save the page as a file, and import that file."),
  video: words("The likely reason: the transcript is very short."),
};

// The checks an item sent for Everyone went through, by the server's reason code (batch/file_score.ts DECISION_CODES; the drift test compares).
export const CHECKED: Record<string, { pill: Words; ok: boolean; note: Words }> = {
  cleared: { pill: words("Passed"), ok: true, note: words("so everyone here can see it") },
  kept_private: { pill: words("Not reached"), ok: false, note: words("so only you see it") },
  kept_checks: { pill: words("Not shared"), ok: false, note: words("after the checks, so only you see it") },
  override: { pill: words("Shared"), ok: true, note: words("you agreed to a request to share it") },
};
