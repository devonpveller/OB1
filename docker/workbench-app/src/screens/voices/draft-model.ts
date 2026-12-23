// The edit model of every form on the Cast and voices screen (presenter, team, format), one PURE module (rwr-voices-pickers-r2, round 5).
//
// Why per field: a draft that is a whole copy of a row writes values nobody chose (the old row's values put back when the person types before a
// re-read lands) and overwrites other devices' changes (a re-read that keeps the whole draft). Here:
//   base      the newest server row this form knows (a confirmed write moves it at once, without waiting for a read)
//   mine      ONLY the fields the person changed, with their value. What is shown is base with mine on top.
//   seen      for each field in mine, the value of base when the person began changing it (what they changed it FROM)
//   sent      the fields a save has out right now (nothing else is sent; Save is off while it is out)
//   unknown   fields of a save that got no answer in time: they stay in mine until a read shows what landed
//   conflicts a field in mine whose server value changed (elsewhere) since the person began: never overwritten silently, the person chooses
//   echo      a confirmed write: a row older than it that arrives later (a read started before it, a slow answer) does not put any older value back. It ends at the
//           next confirmed write of the field, at a value that is none of the older ones (someone else changed it), or when the form is left
// Rules: a save sends only mine (minus conflicts); a confirmed field leaves mine unless it was changed again meanwhile; a re-read replaces every
// field the person has not touched; a field is never dropped from mine without a log entry saying why (landed, theirs, discarded).
// The message and Save's state are functions of this one state (status/note), so they cannot disagree.
export type Vals = Record<string, unknown>;
export type LogKind = "landed" | "theirs" | "notlanded";
export type Form = {
  base: Vals;
  mine: Vals;
  seen: Vals;
  sent: Vals | null;
  unknown: Vals;
  conflicts: Vals;
  echo: Record<string, { old: unknown[]; neu: unknown }>;
  log: { k: string; kind: LogKind; value?: unknown }[];
};

export const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const keys = (o: Vals) => Object.keys(o);
const clone = (f: Form): Form => ({ base: { ...f.base }, mine: { ...f.mine }, seen: { ...f.seen }, sent: f.sent ? { ...f.sent } : null, unknown: { ...f.unknown }, conflicts: { ...f.conflicts }, echo: { ...f.echo }, log: f.log.slice() });

export const make = (base: Vals): Form => ({ base: { ...base }, mine: {}, seen: {}, sent: null, unknown: {}, conflicts: {}, echo: {}, log: [] });
/** a form that starts with edits already made (text typed while a new presenter was being created follows it to its own editor) */
export const makeWith = (base: Vals, mine: Vals): Form => { let f = make(base); f = edit(f, mine); return f; };
export const shown = (f: Form): Vals => ({ ...f.base, ...f.mine });

/** the person sets fields: a value equal to the server's is no change at all; otherwise it goes in mine, remembering what it was changed from */
export function edit(f: Form, patch: Vals): Form {
  const o = clone(f);
  for (const [k, v] of Object.entries(patch)) {
    if (same(v, o.base[k])) {
      const wasConflict = k in o.conflicts;
      delete o.mine[k]; delete o.seen[k]; delete o.conflicts[k]; delete o.unknown[k];
      if (wasConflict) o.log.push({ k, kind: "theirs" });
    } else {
      if (!(k in o.mine)) o.seen[k] = o.base[k];
      o.mine[k] = v;
    }
  }
  return o;
}

/** what a save would send: mine, without a field whose server value changed elsewhere (until the person chooses) and without what is out already */
export function sendable(f: Form): Vals {
  const out: Vals = {};
  for (const k of keys(f.mine)) if (!(k in f.conflicts) && !(f.sent && k in f.sent)) out[k] = f.mine[k];
  return out;
}
/** Save was pressed: the fields go out (null = nothing to send, or a save is already out) */
export function begin(f: Form): { form: Form; send: Vals } | null {
  if (f.sent) return null;
  const send = sendable(f);
  if (keys(send).length === 0) return null;
  const o = clone(f); o.sent = { ...send };
  return { form: o, send };
}
const dropSame = (o: Form) => { for (const k of keys(o.mine)) if (same(o.mine[k], o.base[k])) { o.log.push({ k, kind: "landed", value: o.base[k] }); delete o.mine[k]; delete o.seen[k]; delete o.conflicts[k]; } };

/** the server confirmed the write of `fields` (a subset of what is out) and answered with its row: base moves at once */
export function confirm(f: Form, fields: string[], row: Vals): Form {
  let o = clone(f);
  const confirmed: string[] = [];
  for (const k of fields) {
    if (!f.sent || !(k in f.sent)) continue;
    const v = f.sent[k];
    confirmed.push(k);
    const prev = o.echo[k], olds: unknown[] = prev ? [...prev.old, prev.neu] : [];
    if (!olds.some((x) => same(x, o.base[k]))) olds.push(o.base[k]);
    o.echo[k] = { old: olds.filter((x) => !same(x, v)), neu: v };
    o.base[k] = v; // the write is confirmed: this is the server's value, whatever the row says for it
    if (same(o.mine[k], v)) { delete o.mine[k]; delete o.seen[k]; o.log.push({ k, kind: "landed", value: v }); }
    delete o.unknown[k]; delete o.conflicts[k];
    delete (o.sent as Vals)[k];
  }
  if (o.sent && keys(o.sent).length === 0) o.sent = null;
  const rest: Vals = {};
  for (const k of keys(row)) if (!confirmed.includes(k)) rest[k] = row[k];
  o = reread(o, rest); // the rest of the answered row is the newest server state for everything else
  dropSame(o);
  return o;
}
/** the save is over without having landed anything more (a refusal): the rest of what was out is still mine */
export function failed(f: Form): Form { const o = clone(f); o.sent = null; return o; }
/** no answer in time: what was out may have landed. It stays in mine until a read shows what did */
export function unknownOutcome(f: Form): Form {
  const o = clone(f);
  if (o.sent) { for (const k of keys(o.sent)) if (k in o.mine && same(o.mine[k], o.sent[k])) o.unknown[k] = o.sent[k]; } // only what is still the person's open edit
  o.sent = null;
  return o;
}

/** a read of the row: everything the person has not touched follows it; a field in mine is compared with what the person saw */
export function reread(f: Form, row: Vals): Form {
  const o = clone(f);
  for (const k of keys(row)) {
    const v = row[k];
    const e = o.echo[k];
    if (e) {
      if (same(v, e.neu)) { /* the read-back showed it; the echo stays, because an older read may still arrive after this one */ }
      else if (e.old.some((x) => same(x, v))) continue; // an older row arriving after a confirmed write: it does not put an old value back
      else delete o.echo[k]; // a third value: someone else changed it since
    }
    if (k in o.unknown) {
      if (same(v, o.unknown[k])) { // it landed
        if (same(o.mine[k], v)) { delete o.mine[k]; delete o.seen[k]; o.log.push({ k, kind: "landed", value: v }); }
        else if (k in o.mine) o.seen[k] = v; // the person's own earlier write landed, and they have changed the field again since: that is not someone else's change
        delete o.unknown[k];
      } else if (same(v, o.seen[k] ?? o.base[k])) { // it did not land (yet): still mine
        delete o.unknown[k]; o.log.push({ k, kind: "notlanded" });
      } else delete o.unknown[k];
    }
    if (o.sent && k in o.sent && same(v, o.sent[k])) { // a read shows this field of the save that is out already holds the value: nothing of it is waiting any more
      if (!same(o.base[k], v)) o.echo[k] = { old: [o.base[k]], neu: v };
      delete o.sent[k];
    }
    o.base[k] = v;
    if (k in o.mine) {
      if (same(o.mine[k], v)) { delete o.mine[k]; delete o.seen[k]; delete o.conflicts[k]; o.log.push({ k, kind: "landed", value: v }); } // the server already holds the person's value
      else if (same(v, o.seen[k])) delete o.conflicts[k];
      else o.conflicts[k] = v;
    }
  }
  if (o.sent && keys(o.sent).length === 0) o.sent = null;
  return o;
}
/** the person's choice for a field that was changed elsewhere meanwhile */
export function resolve(f: Form, k: string, choice: "mine" | "theirs"): Form {
  const o = clone(f);
  if (!(k in o.conflicts)) return o;
  if (choice === "mine") { o.seen[k] = o.base[k]; delete o.conflicts[k]; }
  else { delete o.mine[k]; delete o.seen[k]; delete o.conflicts[k]; delete o.unknown[k]; o.log.push({ k, kind: "theirs" }); }
  return o;
}

export type Status = { canSave: boolean; saving: boolean; unsaved: string[]; unknown: string[]; conflicts: string[] };
export function status(f: Form): Status {
  return { canSave: keys(sendable(f)).length > 0 && f.sent === null, saving: f.sent !== null, unsaved: keys(f.mine), unknown: keys(f.unknown), conflicts: keys(f.conflicts) };
}
/** the sentence about what is still open, from the same state Save uses (empty = nothing to say) */
export function note(f: Form, name: (k: string) => string = (k) => k): string {
  const s = status(f);
  if (s.unknown.length) return `No answer came in time, so ${s.unknown.map(name).join(", ")} may or may not have been saved. The lists are read again; anything that did not land stays here, and Save sends it again.`;
  if (s.unsaved.length && !s.saving) return `${s.unsaved.length === 1 ? "One change" : s.unsaved.length + " changes"} not saved yet (${s.unsaved.map(name).join(", ")}).`;
  return "";
}
