// The edit model of every form on the Cast and voices screen (presenter, team, format): one PURE module (rwr-voices-pickers-r2, round 6).
//
// A form is the newest server row it knows plus a map of the person's acts. Nothing is ever compared with an older value to decide what the
// person did: an act on a field is an edit, also when its value equals what the server row holds.
//   server   the newest server row this form knows
//   at       the stamp of that row. Every read and every write answer takes a stamp from one counter when it STARTS (a read) or is CONFIRMED (a
//            write); a row whose stamp is lower than `at` is older than what the form already knows and is dropped (a request counter, never a
//            comparison of values)
//   edits    field -> { value, rev }: the person's latest act on it. rev counts the acts, so a later act on the field has a higher rev
//   out      the fields of the save that is out now -> the rev and the value that were sent
//   unknown  field -> the stamp of its write that got no answer in time; a read that STARTED after that stamp shows what landed and clears it
// Rules: what is shown is the edit if there is one, otherwise the server row (so a field the person has not touched always follows the server).
// A save sends exactly the edited fields that differ from the shown server row. An answered write removes only the edits whose rev is the one sent
// (an act made while the save was out stays, and Save stays on); a failed write removes nothing. For a field the person has edited, their Save wins:
// there is no message about another device changing it, and no choice to make.
// The sentence about what is still open and Save's state are functions of this one state (status/note), so they cannot disagree.
export type Vals = Record<string, unknown>;
export type Form = {
  server: Vals;
  at: number;
  rev: number;
  edits: Record<string, { value: unknown; rev: number }>;
  out: Record<string, { rev: number; value: unknown }> | null;
  unknown: Record<string, number>;
};

export const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const keys = (o: object) => Object.keys(o);
const clone = (f: Form): Form => ({ server: { ...f.server }, at: f.at, rev: f.rev, edits: { ...f.edits }, out: f.out ? { ...f.out } : null, unknown: { ...f.unknown } });

/** a form on `server` (read at stamp `at`); `acts` are edits it starts with (text typed while a new presenter was being made follows it to its own editor) */
export const make = (server: Vals, at = 0, acts: Vals = {}): Form => edit({ server: { ...server }, at, rev: 0, edits: {}, out: null, unknown: {} }, acts);
export const shown = (f: Form): Vals => { const o: Vals = { ...f.server }; for (const k of keys(f.edits)) o[k] = f.edits[k].value; return o; };
/** the person's edits and their values (what is carried to the editor of a row that has just been made) */
export const editsOf = (f: Form): Vals => { const o: Vals = {}; for (const k of keys(f.edits)) o[k] = f.edits[k].value; return o; };

/** the edits made after the act counter stood at `rev` (what the person did after a press of Create: it follows the row that the create made) */
export const editsAfter = (f: Form, rev: number): Vals => { const o: Vals = {}; for (const k of keys(f.edits)) if (f.edits[k].rev > rev) o[k] = f.edits[k].value; return o; };

/** the person acts on fields */
export function edit(f: Form, patch: Vals): Form {
  const o = clone(f);
  for (const [k, value] of Object.entries(patch)) o.edits[k] = { value, rev: ++o.rev };
  return o;
}

const differs = (f: Form, k: string): boolean => k in f.edits && !same(f.edits[k].value, f.server[k]);
/** what a save would send: the edited fields that differ from the server row */
export function sendable(f: Form): Vals {
  const out: Vals = {};
  for (const k of keys(f.edits)) if (differs(f, k)) out[k] = f.edits[k].value;
  return out;
}
/** Save was pressed: those fields go out (null = nothing to send, or a save is already out) */
export function begin(f: Form): { form: Form; send: Vals } | null {
  if (f.out) return null;
  const send = sendable(f);
  if (keys(send).length === 0) return null;
  const o = clone(f);
  o.out = {};
  for (const k of keys(send)) o.out[k] = { rev: f.edits[k].rev, value: send[k] };
  return { form: o, send };
}

/** the server confirmed the write of `fields` and answered with (part of) its row, taken at `stamp`. Without a row the sent values are the
 *  server's until a read that started after `stamp` says otherwise. Only an edit whose rev is the one sent goes away. */
export function confirm(f: Form, fields: string[], row: Vals | null, stamp: number): Form {
  const o = clone(f);
  for (const k of fields) {
    const sent = o.out?.[k];
    if (!sent) continue;
    if (!row) o.server[k] = sent.value;
    if (o.edits[k]?.rev === sent.rev) delete o.edits[k];
    delete o.out![k];
    delete o.unknown[k];
  }
  if (o.out && keys(o.out).length === 0) o.out = null;
  if (row) o.server = { ...o.server, ...row };
  o.at = Math.max(o.at, stamp);
  return o;
}
/** the save is over without having landed what was still out (a refusal): every edit stays */
export function failed(f: Form): Form { const o = clone(f); o.out = null; return o; }
/** no answer in time at `stamp`: what was still out may have landed. The edits stay; a read that started after `stamp` shows what did */
export function unknownOutcome(f: Form, stamp: number): Form {
  const o = clone(f);
  if (o.out) for (const k of keys(o.out)) if (k in o.edits) o.unknown[k] = stamp;
  o.out = null;
  return o;
}

/** a read of the row that STARTED at `readAt`: older than what the form knows, it is dropped; otherwise it is the server row */
export function read(f: Form, row: Vals, readAt: number): Form {
  if (readAt < f.at) return f;
  const o = clone(f);
  o.server = { ...o.server, ...row };
  o.at = readAt;
  for (const k of keys(o.unknown)) if (readAt > o.unknown[k]) delete o.unknown[k];
  return o;
}

export type Status = { canSave: boolean; saving: boolean; unsaved: string[]; unknown: string[] };
export function status(f: Form): Status {
  const unsaved = keys(f.edits).filter((k) => differs(f, k) || (f.out !== null && k in f.out));
  return { canSave: f.out === null && keys(sendable(f)).length > 0, saving: f.out !== null, unsaved, unknown: keys(f.unknown).filter((k) => k in f.edits) };
}
/** the sentence about what is still open, from the same state Save uses (empty = nothing to say) */
export function note(f: Form, name: (k: string) => string = (k) => k, verb = "Save"): string {
  const s = status(f);
  if (s.unknown.length) return `No answer came in time, so ${s.unknown.map(name).join(", ")} may or may not have been saved. The lists are read again; anything that did not land stays here, and ${verb} sends it again.`;
  if (s.unsaved.length && !s.saving) return `${s.unsaved.length === 1 ? "One change" : s.unsaved.length + " changes"} not saved yet (${s.unsaved.map(name).join(", ")}).`;
  return "";
}
