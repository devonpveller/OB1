// Settings > Account and sign-in (rwr-set-account-privacy): what the page reads about the person, and nothing else.
// Sign-in is Authentik's, at the edge (routes/auth.ts: "there is no login, callback, logout or session here"): the workbench owns no account,
// password or session, so this pane READS who the request is (GET /workbench/auth/me) and sends the person to Authentik for the rest. No token,
// header value or internal address is read, kept or shown: only the fields named in AccountMe below are looked at, each checked for its type.
import { api, ApiError } from "../../lib/api";
import { UnreadableAnswer } from "../../lib/failure-text";

export type AccountState =
  | { state: "on"; name: string; role: "admin" | "user"; actingAs: boolean } // sign-in is on and this request is a signed-in person
  | { state: "out" }                                                         // sign-in is on and this request carries none
  | { state: "off"; mode: "default" | "header" };                            // sign-in is not switched on (the identity seam's default or a header)

export type AccountRead =
  | { kind: "ok"; account: AccountState }
  | { kind: "other" }                                  // the server's person is not the person this page is for: nothing is shown
  | { kind: "unknown" }                                // no person is known on this page: no name is shown
  | { kind: "failed"; code: "signed-out" | "refused" | "server" | "unreachable" | "unreadable" | "timeout" };

// How long the read may take before the pane says it did not answer (a spinner never lasts for ever). A test may shorten it.
const tuning = { timeoutMs: 15000 };
export const setAccountTimeout = (ms: number) => { tuning.timeoutMs = ms; };

const NAME_MAX = 80;
// a display name for the page: control characters out, cut short; a blank one is no name
const cleanName = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const t = v.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim().slice(0, NAME_MAX);
  return t === "" ? null : t;
};

/** What the server's answer says, as the state of this pane. Strict: a shape it does not know is unreadable, never a guess. */
export function parseMe(m: unknown, subject: string | null): AccountRead {
  if (!m || typeof m !== "object" || Array.isArray(m)) return { kind: "failed", code: "unreadable" };
  const o = m as Record<string, unknown>;
  const mode = o.mode;
  if (mode !== "forward-auth" && mode !== "header" && mode !== "default") return { kind: "failed", code: "unreadable" };
  if (typeof o.signed_in !== "boolean") return { kind: "failed", code: "unreadable" };
  const sub = typeof o.subject_sub === "string" && o.subject_sub !== "" ? o.subject_sub : null;
  if (mode === "forward-auth" && !o.signed_in) return { kind: "ok", account: { state: "out" } };
  // a signed-in answer without a subject is not a shape the server sends: unreadable, not "someone else"
  if (sub === null) return { kind: "failed", code: "unreadable" };
  if (subject === null) return { kind: "unknown" };
  // the page is for `subject`; an answer about anyone else is never shown (no name, no role)
  if (sub !== subject) return { kind: "other" };
  if (mode !== "forward-auth") return { kind: "ok", account: { state: "off", mode } };
  const name = cleanName(o.name);
  if (name === null || typeof o.admin !== "boolean") return { kind: "failed", code: "unreadable" };
  return { kind: "ok", account: { state: "on", name, role: o.admin ? "admin" : "user", actingAs: !!o.impersonating } };
}

const codeOf = (e: unknown): AccountRead => {
  if (e instanceof UnreadableAnswer) return { kind: "failed", code: "unreadable" };
  if (e instanceof ApiError) {
    if (e.status === 401) return { kind: "failed", code: "signed-out" };
    if (e.status === 403) return { kind: "failed", code: "refused" };
    return { kind: "failed", code: e.status >= 500 ? "server" : "refused" };
  }
  return { kind: "failed", code: "unreachable" };
};

/** Read who this request is. `subject` = the person the page is for (the shell's whoami). Resolves; never rejects; never waits longer than the timeout. */
export async function readAccount(subject: string | null): Promise<AccountRead> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<AccountRead>((res) => { timer = setTimeout(() => res({ kind: "failed", code: "timeout" }), tuning.timeoutMs); });
  const got = (async (): Promise<AccountRead> => {
    try {
      const { data } = await api<unknown>("GET", "/workbench/auth/me");
      if (data && typeof data === "object" && typeof (data as { text?: unknown }).text === "string" && !("mode" in (data as object))) return { kind: "failed", code: "unreadable" };
      return parseMe(data, subject);
    } catch (e) { return codeOf(e); }
  })();
  try { return await Promise.race([got, late]); } finally { clearTimeout(timer); }
}
