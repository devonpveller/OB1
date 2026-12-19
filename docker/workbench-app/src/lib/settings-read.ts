// The one read of the person's settings list (GET /workbench/settings), shared by everything the shell starts at once (the
// account state in lib/state.ts and the look in lib/appearance.ts): while one read is in flight, a second caller gets the
// SAME answer instead of sending another request. A read that has finished is never reused.
// A different person on the page forgets the read in flight (forgetSettingsRead), so the next caller always asks again and
// the earlier person's answer can only reach the consumers that were already waiting for it (each drops it by its own epoch).
// rwr-settings-subject: a caller that knows who the page is for passes that subject; the read then carries it (x-ob-expect-subject) and the
// server refuses it (412 subject_changed) when the session is someone else's. Sharing:
//   - a bound caller shares only a read bound to the SAME subject: an unbound answer (whoever the session was) is never handed to it;
//   - an unbound caller (the account state, the other screens) shares the unbound read in flight, else a bound one. If a bound read it rode on is refused as
//     subject_changed, it asks again unbound, so it gets exactly what an unbound read answers (as before this item), and the refusal never
//     reaches it. (The shell starts the look's bound read first, so the boot still sends ONE read.)
import { api, isSubjectChanged } from "./api";
import { UnreadableAnswer } from "./failure-text";

export type SettingsList = { admin?: boolean; settings?: unknown[] };
// one unbound read and one bound read may be in flight at once (a bound read of a different subject replaces the bound slot)
let unbound: Promise<SettingsList> | null = null;
let bound: { expect: string; p: Promise<SettingsList> } | null = null;

export function readSettings(expect: string | null = null): Promise<SettingsList> {
  if (expect === null) {
    if (unbound) return unbound;
    if (bound) return bound.p.catch((e) => { if (isSubjectChanged(e)) return readSettings(null); throw e; });
  } else if (bound && bound.expect === expect) return bound.p;
  const p: Promise<SettingsList> = api<SettingsList>("GET", "/workbench/settings", undefined, { expectSubject: expect }).then((r) => {
    // a 200 that is not the list (api() turns unparsable text into {text}) is a FAILED read, not an empty list
    if (!r.data || typeof r.data !== "object" || typeof (r.data as { text?: unknown }).text === "string" && !Array.isArray(r.data.settings)) throw new UnreadableAnswer("no settings");
    return r.data;
  });
  let done: () => void;
  if (expect === null) { unbound = p; done = () => { if (unbound === p) unbound = null; }; }
  else { const mine = { expect, p }; bound = mine; done = () => { if (bound === mine) bound = null; }; }
  p.then(done, done);
  return p;
}
export function forgetSettingsRead() { unbound = null; bound = null; }
