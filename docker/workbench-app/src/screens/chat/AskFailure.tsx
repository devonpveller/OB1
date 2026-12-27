// rwr-r4-home-chat: every way an ask can end badly, as the shared R4 failure card, drawn from the ONE value that says what happened to the question that was
// sent (ask-state.ts). The first sentences are Chat's own wording from before (ASK_WHY), kept as they were. WHICH sentence is picked comes from the route's own
// codes (chat-data.ts ask) and from the state: "not kept" / "sent to no one" only where no write happened; a MAYBE card (the answer was lost) says what the shared
// (ASK_UNSURE below) with its own true line for HOW it was lost, and has NO send action: its one button reads the chat.
// A blocked card speaks of THIS PRESS only ("this press sent nothing"): an earlier send of the same words may be in the chat.
// Every sentence about "the box" is derived from comparing the box with the sent words (`boxVs`).
import { FailureCard, words, type Words } from "../../components/failure";
import { clockOf } from "../../components/failure/read-failure";
import type { AskWhy } from "./chat-data";
import { boxVs, offersSend, type AskState, type LostHow, type Note, type Why } from "./ask-state";

// the button stays locked until the ask (cut at ASK_LIMIT_MS) and its read-back have answered
const ASK_LOCK_MS = 300000;
const CHANGED = words("Your question was not kept. The box holds something else now, so Retry is not offered; send it from the box when you want.");

type Say = { what: Words; fix: Words; next: Words; nextOther?: Words; retry: "send" | null };
export const ASK_SAY: Record<AskWhy, Say> = {
  refused: {
    what: words("This chat is not available to you."),
    fix: words("No. You cannot open this chat; it is not something in your settings."),
    next: words("Nothing was asked and nothing was kept. Pick another chat on the left, or start a new one."), retry: null,
  },
  off: {
    what: words("Chat is not switched on on this server, so nothing was asked."),
    fix: words("No. An administrator switches chat on; it is not in your settings."),
    next: words("Your question was not kept; it is still in the box. Retry sends it again once chat is switched on."), nextOther: CHANGED, retry: "send",
  },
  "not-local": {
    what: words("This chat reads private items and the chat model is not local, so it was refused and nothing was sent."),
    fix: words("No. An administrator chooses the chat model; it is not in your settings."),
    next: words("Your question was not kept; it is still in the box. Retry sends it again once the chat model is local."), nextOther: CHANGED, retry: "send",
  },
  archived: {
    what: words("This idea is archived, so it takes no new questions. Reopen it from the Ideas screen first."),
    fix: words("Yes: reopen the idea on the Ideas screen."),
    next: words("Your question was not kept; it is still in the box. Ask again once the idea is open."),
    nextOther: words("Your question was not kept. Ask again once the idea is open."), retry: null,
  },
  unavailable: {
    what: words("The chat model did not answer. Your question was not kept. Try again."),
    fix: words("No. The chat model on the server did not answer; it is not something in your settings."),
    next: words("Nothing is retried on its own. Your question is still in the box; Retry sends it again."), nextOther: CHANGED, retry: "send",
  },
  context: {
    what: words("What this chat is about could not be read just now, so nothing was asked and your question was not kept."),
    fix: words("No. This is on the server, not in your settings."),
    next: words("Nothing is retried on its own. Your question is still in the box; Retry sends it again."), nextOther: CHANGED, retry: "send",
  },
  bad: {
    what: words("That question could not be sent. Check it is not empty or too long."),
    fix: words("Yes: change the question in the box."),
    next: words("Your question was not kept. Send it again once it is changed."), retry: null,
  },
  rejected: {
    what: words("The server did not accept the question, so nothing was asked and it was not kept."),
    fix: words("No. The server did not accept it; it is not something in your settings."),
    next: words("Your question is still in the box. Retry sends it again."), nextOther: CHANGED, retry: "send",
  },
  "signed-out": {
    what: words("You are signed out, so the question was not sent."),
    fix: words("Yes: sign in again. It is not something in your settings."),
    next: words("Your question is still in the box. After you sign in again, Retry sends it."), nextOther: CHANGED, retry: "send",
  },
};

// NOT the shared LOST_UNSURE: that says the answer "did not come back" (untrue for a sign-in page or a 500) and "Reload the page" (a reload drops the typed question)
export const ASK_UNSURE: Words = words("No usable answer came back, so your question may or may not have been saved.");

// HOW the answer was lost, each with its own true line (the card's "Can you fix it?")
export const LOST_FIX: Record<LostHow, Words> = {
  dropped: words("No. The connection dropped after the question was sent; it is not something in your settings."),
  limit: words("No. The server did not answer within the time this page waits; it is not something in your settings."),
  "not-chat": words("No. What came back was not the chat server's answer (for example a sign-in page); it is not something in your settings."),
  status: words("No. The server answered with an error after the question was sent; it is not something in your settings."),
};
const LOST_NEXT = words("Nothing is sent again on its own, so it is not asked twice. Check again reads the chat now; if the question is in it, it is shown.");

// why THIS check did not work (the card stays a maybe card)
export const NOTE_WORDS: Record<Note["kind"], Words> = {
  "not-seen": words("The chat was read just now and the question is not in it yet. A write can still arrive later: check again in a moment."),
  unread: words("The chat could not be read just now, so it is still not known whether the question is in it."),
  who: words("Who is signed in could not be confirmed."),
};
const WHO_READ: Record<Why, Words> = {
  other: words("A different person is signed in now, so the chat was not read. Reload the page to see their screen."),
  moved: words("The page was reset while you waited (you signed out and in again), so the chat was not read. Reload the page."),
  out: words("You are signed out, so the chat was not read. Sign in again, then Check again."),
  unknown: words("The server could not say who is signed in just now, so the chat was not read. Check again in a moment."),
};
const WHO_SEND: Record<Why, Words> = {
  other: words("A different person is signed in now, so nothing new was sent. The first question is still not known to be in the chat."),
  moved: words("The page was reset while you waited, so nothing new was sent. The first question is still not known to be in the chat."),
  out: words("You are signed out, so nothing new was sent. The first question is still not known to be in the chat."),
  unknown: words("The server could not say who is signed in just now, so nothing new was sent. The first question is still not known to be in the chat."),
};
export const noteWords = (n: Note): Words => (n.kind === "who" ? (n.act === "read" ? WHO_READ[n.why] : WHO_SEND[n.why]) : NOTE_WORDS[n.kind]);

// a person who is not the one this screen was drawn for: BEFORE the write, so nothing was sent
const BLOCKED: Record<Why, { what: Words; fix: Words }> = {
  other: { what: words("A different person is signed in now, so this press sent nothing."), fix: words("Yes: reload the page to see their screen.") },
  moved: { what: words("The page was reset while you waited (you signed out and in again), so this press sent nothing."), fix: words("Yes: reload the page.") },
  out: { what: words("You are signed out, so this press sent nothing."), fix: words("Yes: sign in again. It is not something in your settings.") },
  unknown: { what: words("The server could not say who is signed in just now, so this press sent nothing."), fix: words("No. It is not something in your settings; try again in a moment.") },
};
const BLOCKED_SAME = words("This press sent nothing and your question is in the box. Retry checks who is signed in and sends it.");
const BLOCKED_OTHER = words("This press sent nothing. The box holds something else now, so Retry is not offered; send it from the box when you want.");

const detailsOf = (s: AskState): string[] => {
  const t = clockOf();
  if (s.k === "refused") return s.status >= 400 && s.status <= 599 ? [`${t}  the server answered with status ${s.status}`] : [];
  if (s.k !== "maybe") return [];
  if (s.how === "dropped") return [`${t}  the connection dropped`];
  if (s.how === "limit") return [`${t}  no answer after 150 s`];
  if (s.how === "status" && s.status >= 400 && s.status <= 599) return [`${t}  the server answered with status ${s.status}`];
  return [];
};

/** The card for a state that is not none / sending / landed. `send` re-sends WHAT THE BOX HOLDS only when the box still holds the sent words; the maybe card
 *  is given only `check`: a send action does not exist on it. */
export function AskFailure({ s, box, ideaId, send, check }: { s: AskState; box: string; ideaId: string | null; send: () => Promise<unknown>; check: () => Promise<unknown> }) {
  const base = { testid: "ask-failure", details: detailsOf(s), retryTimeoutMs: ASK_LOCK_MS };
  if (s.k === "maybe") {
    return (
      <>
        <FailureCard {...{ ...base, what: ASK_UNSURE, noFixLine: LOST_FIX[s.how], next: LOST_NEXT, retryLabel: words("Check again") }} fixable={false} onRetry={check} />
        {s.note && <p className="meta" role="status" data-testid="ask-check-note">{noteWords(s.note)}</p>}
      </>
    );
  }
  if (s.k === "blocked") {
    const b = BLOCKED[s.why], same = boxVs(box, s.words) === "same";
    return <FailureCard {...{ ...base, what: b.what, noFixLine: b.fix, next: same ? BLOCKED_SAME : BLOCKED_OTHER }} fixable={false} {...(offersSend(s, box) ? { onRetry: send } : {})} />;
  }
  if (s.k !== "refused") return null;
  const say = ASK_SAY[s.why], same = boxVs(box, s.words) === "same";
  const next = same ? say.next : say.nextOther ?? say.next;
  const onRetry = say.retry === "send" && offersSend(s, box) ? send : undefined;
  const common = { ...base, what: say.what, next, onRetry };
  if (s.why === "archived") {
    return <FailureCard {...common} {...{ fixableNote: say.fix }} fixable fixes={[{ label: words("Open the idea"), to: ideaId ? "/ideas?idea=" + encodeURIComponent(ideaId) : "/ideas" }]} />;
  }
  return <FailureCard {...common} {...{ noFixLine: say.fix }} fixable={false} />;
}
