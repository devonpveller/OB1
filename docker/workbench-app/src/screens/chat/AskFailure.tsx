// rwr-r4-home-chat: every way an ask can end badly, as the shared R4 failure card. The first seven sentences are Chat's own wording from before (ASK_WHY),
// kept as they were; the rest are new for the cases the old table could not tell apart. WHICH sentence is picked comes from the route's own codes
// (chat-data.ts ask), and a lost answer says what the shared rule says (lib/lost-answer.ts LOST_UNSURE): it may or may not be in the chat, and it is
// read back before anything is sent again. "Not kept" is said only where the server itself refused the question.
import { FailureCard, words, type Words } from "../../components/failure";
import { LOST_UNSURE } from "../../lib/lost-answer";
import { clockOf } from "../../components/failure/read-failure";
import type { AskWhy } from "./chat-data";

// the button stays locked until the ask (cut at ASK_LIMIT_MS) and its read-back have answered
const ASK_LOCK_MS = 300000;

export type AskProblem = { why: AskWhy | "lost" | "blocked"; status: number; blocked?: "other" | "out" | "unknown" | "moved" };

type Say = { what: Words; fix: Words; next: Words; retry: "send" | "check" | null };
export const ASK_SAY: Record<AskWhy | "lost", Say> = {
  refused: {
    what: words("This chat is not available to you."),
    fix: words("No. You cannot open this chat; it is not something in your settings."),
    next: words("Nothing was asked and nothing was kept. Pick another chat on the left, or start a new one."), retry: null,
  },
  off: {
    what: words("Chat is not switched on on this server, so nothing was asked."),
    fix: words("No. An administrator switches chat on; it is not in your settings."),
    next: words("Your question was not kept; it is still in the box. Retry sends it again once chat is switched on."), retry: "send",
  },
  "not-local": {
    what: words("This chat reads private items and the chat model is not local, so it was refused and nothing was sent."),
    fix: words("No. An administrator chooses the chat model; it is not in your settings."),
    next: words("Your question was not kept; it is still in the box. Retry sends it again once the chat model is local."), retry: "send",
  },
  archived: {
    what: words("This idea is archived, so it takes no new questions. Reopen it from the Ideas screen first."),
    fix: words("Yes: reopen the idea on the Ideas screen."),
    next: words("Your question was not kept; it is still in the box. Ask again once the idea is open."), retry: null,
  },
  unavailable: {
    what: words("The chat model did not answer. Your question was not kept. Try again."),
    fix: words("No. The chat model on the server did not answer; it is not something in your settings."),
    next: words("Nothing is retried on its own. Your question is still in the box; Retry sends it again."), retry: "send",
  },
  context: {
    what: words("What this chat is about could not be read just now, so nothing was asked and your question was not kept."),
    fix: words("No. This is on the server, not in your settings."),
    next: words("Nothing is retried on its own. Your question is still in the box; Retry sends it again."), retry: "send",
  },
  bad: {
    what: words("That question could not be sent. Check it is not empty or too long."),
    fix: words("Yes: change the question in the box."),
    next: words("Your question was not kept. Send it again once it is changed."), retry: null,
  },
  rejected: {
    what: words("The server did not accept the question, so nothing was asked and it was not kept."),
    fix: words("No. The server did not accept it; it is not something in your settings."),
    next: words("Your question is still in the box. Retry sends it again."), retry: "send",
  },
  "signed-out": {
    what: words("You are signed out, so the question was not sent."),
    fix: words("Yes: sign in again. It is not something in your settings."),
    next: words("Your question is still in the box. After you sign in again, Retry sends it."), retry: "send",
  },
  // the shared words for an answer that did not come back (lib/lost-answer.ts); Retry never sends it again, it READS the chat again
  lost: {
    what: words(LOST_UNSURE),
    fix: words("No. The connection dropped or the server was busy; it is not something in your settings."),
    next: words("Nothing is sent again on its own, so it is not asked twice. Check again reads the chat now; if the question is in it, it is shown."), retry: "check",
  },
};

// a person who is not the one this screen was drawn for: nothing was sent (the write is never made)
const BLOCKED: Record<NonNullable<AskProblem["blocked"]>, { what: Words; fix: Words }> = {
  other: { what: words("A different person is signed in now, so nothing was sent."), fix: words("Yes: reload the page to see their screen.") },
  moved: { what: words("The page was reset while you waited (you signed out and in again), so nothing was sent."), fix: words("Yes: reload the page.") },
  out: { what: words("You are signed out, so nothing was sent."), fix: words("Yes: sign in again. It is not something in your settings.") },
  unknown: { what: words("The server could not say who is signed in just now, so nothing was sent."), fix: words("No. It is not something in your settings; try again in a moment.") },
};

const detailsOf = (p: AskProblem): string[] => {
  const t = clockOf();
  if (p.why === "blocked") return [];
  if (p.status >= 400 && p.status <= 599) return [`${t}  the server answered with status ${p.status}`];
  return p.why === "lost" ? [`${t}  the connection dropped`] : [];
};

export function AskFailure({ p, ideaId, retry }: { p: AskProblem; ideaId: string | null; retry: { send: () => Promise<unknown>; check: () => Promise<unknown> } }) {
  if (p.why === "blocked") {
    const b = BLOCKED[p.blocked ?? "unknown"];
    return <FailureCard {...{ testid: "ask-failure", what: b.what, noFixLine: b.fix, details: [] as string[], retryTimeoutMs: ASK_LOCK_MS }} fixable={false}
      next={words("Your question is still in the box and was sent to no one. Retry checks who is signed in and sends it.")} onRetry={retry.send} />;
  }
  const say = ASK_SAY[p.why];
  const onRetry = say.retry === "send" ? retry.send : say.retry === "check" ? retry.check : undefined;
  const common = { testid: "ask-failure", what: say.what, next: say.next, details: detailsOf(p), onRetry, retryTimeoutMs: ASK_LOCK_MS, ...(say.retry === "check" ? { retryLabel: words("Check again") } : {}) };
  if (p.why === "archived") {
    return <FailureCard {...common} {...{ fixableNote: say.fix }} fixable fixes={[{ label: words("Open the idea"), to: ideaId ? "/ideas?idea=" + encodeURIComponent(ideaId) : "/ideas" }]} />;
  }
  return <FailureCard {...common} fixable={false} noFixLine={say.fix} />;
}
