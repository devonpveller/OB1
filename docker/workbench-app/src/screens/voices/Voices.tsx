// Cast and voices (rwr-voices), "Mine": the signed-in person's own presenters, teams and formats, with an editor for each, the
// voice picker (Kokoro voices) and speed, a sample play, a "pitch is not available" note, notes that can be moved into the
// profile, and the Untested marker. Everything is for ONE known subject: the screen lives under a key made of the last known
// subject, so a different person on the page drops the lists, the open editor, an unsaved draft, a delete in progress and a
// sample that is playing. A presenter's, team's or format's text is shown here and nowhere else: not in the page title, the URL,
// a toast or the browser storage.
//
// Stored or not shown: every field here is one the server stores (schemas/cast.ts). There is no model route (phase J) and no
// pitch control (the voice engine has none: a plain note says so). Not shown because not built: sharing (rwr-cast-share),
// generating a presenter (rwr-cast-generate) and the audition that clears Untested (rwr-cast-audition).
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { TypedConfirm } from "../../shell/TypedConfirm";
import { Link } from "../../shell/Link";
import { FROM_SCREENS, parseFixLink, useSearch } from "../../lib/fixlink";
import { replaceUrl } from "../../lib/router";
import { stateEpoch } from "../../lib/state";
import { signedState } from "../document-editor/editor-data";
import { ChoiceMenu } from "../../components/ChoiceMenu";
import { Segmented } from "../../components/Segmented";
import {
  clearLastEpisodeNotes, createFormat, createPresenter, createTeam, createVoice, DEFAULT_ROUTE, deleteFormat, deletePresenter, deleteTeam, deleteVoice, fetchSample, FORMAT_KINDS,
  FORMAT_USES, FOCUS_CHOICES, KINDS_SHOWN, FOCUS_MAX, focusAdd, focusChips, focusKey, focusLeft, focusProblem, focusRemove, focusStore, usedFocuses, LANGUAGES, MAX_SEATS, modelChoices, readFormats, readPresenters, readTeams, readVoices, LATE_WORDS, ROLES, SEGMENT_CHOICES, SEGMENTS_HINT,
  segmentsWord, SPEAKING_STYLES, SPEEDS, speedKey, speedWord, SPEED_MAX, SPEED_MIN, STANCES, TONES, updateFormat, updatePresenter, updateTeam, updateVoice, voiceChoices, voiceWords,
  type Format, type Listed, type Presenter, type PresenterFields, type Result, type Team, type Voice,
} from "./voices-data";
import { begin, confirm, edit as editForm, editsAfter, editsOf, failed, make, note as formNote, same, read as readForm, shown, status as formStatus, unknownOutcome, type Form, type Vals } from "./draft-model";
import "./voices.css";

type Tab = "presenters" | "teams" | "formats";
const TABS: { key: Tab; label: string; one: string }[] = [
  { key: "presenters", label: "Presenters", one: "presenter" }, { key: "teams", label: "Teams", one: "team" }, { key: "formats", label: "Formats", one: "format" },
];
type Load<T> = { state: "loading" } | { state: "failed" } | { state: "ok"; data: Listed<T>; at: number; failed?: number }; // failed: the stamp of the newest RE-read that failed
// One counter for the whole screen. A read takes its stamp when it STARTS, a confirmed write when it is CONFIRMED: a row whose stamp is lower than
// what a form already knows is older than that and is dropped (draft-model.ts).
let stampN = 0;
const stamp = () => ++stampN;
let lateAt = 0; // the stamp of the newest write that was given up on, taken BEFORE the lists are read again: a read that started after it shows what landed

export function Voices({ subject, whoAnswered, onRetry = () => window.location.reload() }: { subject: string | null; whoAnswered: boolean; onRetry?: () => void }) {
  const last = useRef<string | null>(null);
  if (subject) last.current = subject;
  const known = subject ?? last.current;
  if (!known) {
    return (
      <div className="screen voices" data-testid="voices">
        <h1 className="sr-only">Cast and voices</h1>
        {whoAnswered
          ? <p className="meta" data-testid="voices-failed-who">Could not tell who you are, so nothing is shown. <button type="button" onClick={onRetry}>Try again</button></p>
          : <p className="meta" role="status" data-testid="voices-waiting">Checking who you are...</p>}
      </div>
    );
  }
  return <VoicesScreen key={known} subject={known} />;
}

// One list: loads on mount, and again on reload(); a failed RE-read keeps what is on screen (never an empty list).
function useList<T>(read: () => Promise<Listed<T>>): [Load<T>, () => void] {
  const [s, setS] = useState<Load<T>>({ state: "loading" });
  const live = useRef(true);
  const newest = useRef(0); // the stamp of the newest read taken in: an older one that arrives later is dropped
  const go = useCallback(() => {
    const at = stamp();
    read().then(
      (data) => { if (live.current && at > newest.current) { newest.current = at; setS({ state: "ok", data, at }); } },
      () => { if (live.current) setS((x) => (x.state === "ok" ? { ...x, failed: Math.max(x.failed ?? 0, at) } : { state: "failed" })); },
    );
  }, [read]);
  useEffect(() => { live.current = true; go(); return () => { live.current = false; }; }, [go]);
  return [s, go];
}

type Ctx = { voices: Voice[]; presenters: Presenter[]; teams: Team[]; formats: Format[]; at: { presenters: number; teams: number; formats: number }; reload: () => void; subject: string; guard: <T>(run: () => Promise<Result<T>>) => Promise<Result<T>> };

// THE person guard of every awaited write on this screen (rwr-voices-pickers-r2). BEFORE each write: the server's own answer to "who is
// signed in" must be the person this screen is for ("same") AND the page's state epoch must not have moved; otherwise nothing is sent, and
// the sentence says which of the four it was (another person, nobody, could not be read). AFTER it: an answer that lands once the epoch
// moved is dropped (never shown as that person's). A chain of writes calls this once per write, so the check is made again before EACH one.
export const WHO_WORDS = {
  other: "The person signed in changed, so nothing was saved.",
  out: "You are signed out, so nothing was saved. Sign in again, then try again.",
  unknown: "Could not check who is signed in, so nothing was saved. Try again.",
  moved: "The person signed in changed while this was saving, so its answer was dropped.",
  late: LATE_WORDS,
};
// Nothing waits for ever: the "who is signed in" read counts as unreadable after WHO_MS, and a write that has not answered after WRITE_MS says
// so (its late answer, if one comes, is dropped: it is never shown as Saved). A test shortens both.
// The voice link is made BEFORE the presenter is sent: when only that request got no answer, the presenter was never sent.
export const VOICE_LATE = "The server did not answer in time when the voice was made, so nothing was sent and nothing was saved. Try again.";
// the guard's refusals as the part of a sentence that follows "the voice was not changed: " (their own words end in "so nothing was saved")
const WHO_SHORT = { other: "the person signed in changed.", out: "you are signed out.", unknown: "who is signed in could not be checked.", moved: "the person signed in changed while this was saving." };
export const GUARD_MS = { who: 10000, write: 30000 };
const NEVER = Symbol("no answer in time");
function within<T>(p: Promise<T>, ms: number): Promise<T | typeof NEVER> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => resolve(NEVER), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}
export async function guarded<T>(subject: string, run: () => Promise<Result<T>>, onLate?: () => void): Promise<Result<T>> {
  const epoch = stateEpoch();
  const st = await within(signedState(subject), GUARD_MS.who);
  if (st === NEVER) return { ok: false, message: WHO_WORDS.unknown };
  if (st !== "same") return { ok: false, message: WHO_WORDS[st] };
  if (stateEpoch() !== epoch) return { ok: false, message: WHO_WORDS.other };
  const r = await within(run(), GUARD_MS.write);
  if (r === NEVER || (!r.ok && r.unknown)) { try { onLate?.(); } catch { /* reading again is best effort */ } return { ok: false, message: WHO_WORDS.late, unknown: true }; } // no answer in time, a dropped connection, a 5xx: the outcome is not known
  if (stateEpoch() !== epoch) return { ok: false, message: WHO_WORDS.moved };
  return r;
}

function VoicesScreen({ subject }: { subject: string }) {
  const [tab, setTab] = useState<Tab>("presenters");
  const [vs, reloadV] = useList(readVoices);
  const [ps, reloadP] = useList(readPresenters);
  const [ts, reloadT] = useList(readTeams);
  const [fs, reloadF] = useList(readFormats);
  const [sel, setSel] = useState<string | null>(null); // a row id, "new", or null = the first row
  const [nonce, setNonce] = useState(0);
  const [confirming, setConfirming] = useState<string | null>(null);
  const reload = useCallback(() => { reloadV(); reloadP(); reloadT(); reloadF(); }, [reloadV, reloadP, reloadT, reloadF]);

  // rwr-pod-failed: arriving from a failed episode's fix link (/cast?pane=<tab>&from=<slug>), the rwr-fix-link pattern: the tab opens, its
  // control is marked (data-arrive), a banner says where you came from. A pane that is not a tab opens the first one with a plain note; the
  // pane asked for is never echoed. `landed` holds the address already acted on, so a later click on another tab is the person's own.
  const search = useSearch();
  const arrival = useMemo(() => parseFixLink(search), [search]);
  const landed = useRef("");
  const [landing, setLanding] = useState<{ state: "hit"; label: string } | { state: "note"; note: string } | null>(null);
  useEffect(() => {
    if (!arrival) { landed.current = ""; setLanding(null); return; }
    if (landed.current === search) return;
    landed.current = search;
    const t = TABS.find((x) => x.key === arrival.pane);
    if (t) { setTab(t.key); setSel(null); setLanding({ state: "hit", label: t.label }); }
    else setLanding({ state: "note", note: "That part of Cast and voices is not there, so the first one is open." });
  }, [arrival, search]);
  // &row=<team id>: the team the failed request was made with, found in THIS person's own list (never the address's word for it). Found = its
  // row is marked and opened (and the tab is not); not in the list = the tab mark and a plain note; the id asked for is never echoed.
  const wantRow = landing?.state === "hit" && arrival?.pane === "teams" && arrival.row ? arrival.row : null;
  const teamRow = wantRow && ts.state === "ok" ? ts.data.rows.find((t) => t.id === wantRow) ?? null : null;
  const rowMissing = wantRow !== null && ts.state === "ok" && !teamRow;
  const openedRow = useRef("");
  useEffect(() => {
    if (!teamRow || openedRow.current === search) return;
    openedRow.current = search;
    setSel(teamRow.id);
  }, [teamRow, search]);
  const fromScreen = arrival?.from && Object.prototype.hasOwnProperty.call(FROM_SCREENS, arrival.from) ? FROM_SCREENS[arrival.from] : null;
  const clearArrival = () => { setLanding(null); replaceUrl("/cast"); };

  const all = [vs, ps, ts, fs];
  const loading = ps.state === "loading" && !all.some((x) => x.state === "failed");
  const failed = all.some((x) => x.state === "failed");
  const ok = (l: Load<any>) => (l.state === "ok" ? l.data.rows : []);
  const at = (l: Load<any>) => (l.state === "ok" ? l.at : 0);
  const ctx: Ctx = { voices: ok(vs), presenters: ok(ps), teams: ok(ts), formats: ok(fs), at: { presenters: at(ps), teams: at(ts), formats: at(fs) }, reload, subject, guard: (run) => guarded(subject, run, () => { lateAt = stamp(); reload(); }) };
  const cur = tab === "presenters" ? ps : tab === "teams" ? ts : fs;
  const rows: { id: string; name: string; meta: string[] }[] = tab === "presenters"
    ? ctx.presenters.map((p) => ({ id: p.id, name: p.name, meta: [p.role || "no role", "Untested", p.teams.length ? `in ${p.teams.length} team${p.teams.length === 1 ? "" : "s"}` : "in no team"] }))
    : tab === "teams"
      ? ctx.teams.map((t) => ({ id: t.id, name: t.name, meta: [`${t.members.length} presenter${t.members.length === 1 ? "" : "s"} and you`, t.formats.length ? `${t.formats.length} format${t.formats.length === 1 ? "" : "s"}` : "no formats"] }))
      : ctx.formats.map((f) => ({ id: f.id, name: f.name, meta: [FORMAT_KINDS.find((k) => k.key === f.kind)?.label ?? f.kind, f.isDefault ? "your default" : "", f.teamName].filter(Boolean) }));
  const [opening, setOpening] = useState<{ id: string; at: number } | null>(null); // the row a create just made, until the lists have been read again
  const openId = sel === "new" ? "new" : sel && (rows.some((r) => r.id === sel) || (opening?.id === sel && ctx.at[tab] <= opening.at)) ? sel : rows[0]?.id ?? null;
  const one = TABS.find((t) => t.key === tab)!.one;

  const [flash, setFlash] = useState<string | null>(null); // the row just saved: its editor opens with the "Saved" line
  // the words carried to a row that was just made are kept while that row is not in the list yet (or when it is the row chosen), so a failed read does not lose them
  const choose = (id: string | null) => { setConfirming(null); setFlash(null); const c = carryRef.current; if (c && id !== c.id && rows.some((r) => r.id === c.id)) carryRef.current = null; setSel(id); };
  const carryRef = useRef<{ id: string; mine: Vals } | null>(null); // what was typed while a NEW row was being created follows it to its own editor
  const onSaved = (id: string, carry?: Vals) => { setConfirming(null); setFlash(id); if (carry) carryRef.current = Object.keys(carry).length ? { id, mine: carry } : null; /* a save of another row leaves the words that wait for a row not yet in the list */ setSel(id); setOpening({ id, at: stamp() }); reload(); };
  const onGone = () => { setConfirming(null); setFlash(null); setSel(null); reload(); };
  const pRow = ctx.presenters.find((p) => p.id === openId), tRow = ctx.teams.find((t) => t.id === openId), fRow = ctx.formats.find((f) => f.id === openId);
  // a row just made is opened once the lists have been read again (until then there is nothing to open)
  const waiting = openId !== null && openId !== "new" && !(tab === "presenters" ? pRow : tab === "teams" ? tRow : fRow);

  return (
    <div className="screen voices" data-testid="voices">
      <div className="voices-head">
        <h1>Cast and voices</h1>
        <span className="meta">Mine: only you see your presenters, teams and formats. What you save here is what the next episode uses.</span>
      </div>
      {arrival && landing && (
        <div className="arrival" role="status" data-testid="arrival-banner">
          <span className="arrival-text">
            Opened from {fromScreen ? fromScreen.label : "a link"}.{" "}
            {landing.state !== "hit" ? landing.note
              : teamRow ? <><b>{teamRow.name}</b> is highlighted below. Check that it has the presenters the script names, then go back and try again.</>
              : rowMissing ? <><b>{landing.label}</b> is highlighted below. The team this episode was made with is not in your list, so pick or make one, then go back and try again.</>
              : <><b>{landing.label}</b> is highlighted below. Pick or make one that has the presenters, then go back and try again.</>}
          </span>
          {fromScreen && <Link to={fromScreen.path}>Back to {fromScreen.label}</Link>}
          <button type="button" onClick={clearArrival}>{landing.state === "hit" ? "Clear highlight" : "Dismiss"}</button>
        </div>
      )}
      {loading && <p className="meta" role="status" data-testid="voices-loading">Loading your cast...</p>}
      {failed && (
        <p className="meta" data-testid="voices-failed">Could not load all of your cast. <button type="button" onClick={() => { setConfirming(null); reload(); }}>Try again</button></p>
      )}
      {!loading && (
        <>
          <div role="tablist" aria-label="What to edit" className="vtabs">
            {TABS.map((t) => {
              const l = t.key === "presenters" ? ps : t.key === "teams" ? ts : fs;
              return (
                <button key={t.key} type="button" role="tab" id={"tab-" + t.key} aria-selected={tab === t.key} aria-controls="vpanel" data-testid={"tab-" + t.key}
                  className={"vtab" + (tab === t.key ? " on" : "")} data-arrive={landing?.state === "hit" && arrival?.pane === t.key && !teamRow ? "true" : undefined} onClick={() => { setTab(t.key); choose(null); }}>
                  {t.label}{l.state === "ok" ? ` ${l.data.total}` : ""}
                </button>
              );
            })}
          </div>
          <div id="vpanel" role="tabpanel" aria-labelledby={"tab-" + tab} className="vgrid">
            <nav className="card vlist" aria-label={`Your ${tab}`} data-testid={"list-" + tab}>
              <button type="button" className="btn pri" data-testid="new" disabled={confirming !== null && confirming === openId}
                onClick={() => { choose("new"); setNonce((n) => n + 1); }}>New {one}</button>
              {cur.state === "ok" && rows.length === 0 && <p className="empty" data-testid={"voices-empty-" + tab}>You have no {tab} yet. Make one with New {one}.</p>}
              {cur.state === "ok" && cur.data.total > rows.length && <p className="meta">Showing {rows.length} of {cur.data.total}.</p>}
              <ul className="plain">
                {rows.map((r) => (
                  <li key={r.id}>
                    <button type="button" className={"vrow" + (r.id === openId ? " isel" : "")} data-arrive={teamRow && tab === "teams" && r.id === teamRow.id ? "true" : undefined} aria-current={r.id === openId ? "true" : undefined}
                      data-testid="row" data-id={r.id} onClick={() => choose(r.id)}>
                      <span className="row-name">{r.name}</span>
                      <span className="meta">{r.meta.map((m, i) => (m === "Untested" ? <span key={i}>{i ? " · " : ""}<span className="pill untested-pill">Untested</span></span> : <span key={i}>{(i ? " · " : "") + m}</span>))}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </nav>
            <div className="vedit">
              {cur.state === "ok" && openId === null && <p className="meta">Pick one from the list, or make a new {one}.</p>}
              {cur.state === "ok" && waiting && (opening && (cur.failed ?? 0) > opening.at
                ? <p className="meta" role="status" data-testid="opening-failed">It was saved, but the lists could not be read afterwards, so it is not shown yet. <button type="button" onClick={() => reload()}>Try again</button></p>
                : <p className="meta" role="status">Opening...</p>)}
              {cur.state === "ok" && openId !== null && !waiting && tab === "presenters" && (
                <PresenterEditor carry={carryRef.current?.id === openId ? carryRef.current.mine : undefined} key={"p:" + openId + ":" + (openId === "new" ? nonce : "")} row={pRow ?? null} ctx={ctx} flash={flash === openId}
                  confirming={confirming} setConfirming={setConfirming} onSaved={onSaved} onGone={onGone} />
              )}
              {cur.state === "ok" && openId !== null && !waiting && tab === "teams" && (
                <TeamEditor carry={carryRef.current?.id === openId ? carryRef.current.mine : undefined} key={"t:" + openId + ":" + (openId === "new" ? nonce : "")} row={tRow ?? null} ctx={ctx} flash={flash === openId}
                  confirming={confirming} setConfirming={setConfirming} onSaved={onSaved} onGone={onGone} />
              )}
              {cur.state === "ok" && openId !== null && !waiting && tab === "formats" && (
                <FormatEditor carry={carryRef.current?.id === openId ? carryRef.current.mine : undefined} key={"f:" + openId + ":" + (openId === "new" ? nonce : "")} row={fRow ?? null} ctx={ctx} flash={flash === openId}
                  confirming={confirming} setConfirming={setConfirming} onSaved={onSaved} onGone={onGone} />
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------------
// What the row's origin says in words. "Made by you" is said only for origin "operator" (a row the person made here); a row kept from an Open Notebook
// capture says so; any other origin (a copy of a shared row, which this screen does not make yet) is not claimed to be anything.
const originWords = (o: string): string => (o === "operator" ? "Made by you" : o === "on-capture" ? "From an Open Notebook capture" : "");
type EditorProps<T> = { carry?: Vals; row: T | null; ctx: Ctx; flash: boolean; confirming: string | null; setConfirming: (t: string | null) => void; onSaved: (id: string, carry?: Vals) => void; onGone: () => void };

// the footer every editor shares: Save (off until something changed), the saved line, the error line, and a typed Delete
function Footer({ target, canSave, saving, saved, error, onSave, onDelete, isNew, confirming, setConfirming, word, what, hint, extra, draft }:
  { draft?: string; extra?: ReactNode; target: string; canSave: boolean; saving: boolean; saved: boolean; error: string; onSave: () => void; onDelete: () => void; isNew: boolean; confirming: string | null; setConfirming: (t: string | null) => void; word: string; what: string; hint?: string }) {
  return (
    <div className="vfoot">
      <div className="vfoot-row">
        <button type="button" className="btn pri" data-testid="save" disabled={!canSave || saving || confirming === target} onClick={onSave}>{saving ? "Saving..." : isNew ? "Create" : "Save"}</button>
        {extra}
        {!isNew && <button type="button" className="btn danger-line" data-testid="delete" disabled={confirming === target || saving} onClick={() => setConfirming(target)}>Delete {what}&hellip;</button>}
        {saved && <span className="saved" role="status" data-testid="saved">Saved</span>}
      </div>
      {draft && <p className="meta" role="status" data-testid="draft-note">{draft}</p>}
      {hint && <p className="meta" data-testid="save-hint">{hint}</p>}
      {error && <p className="note-err" role="alert" data-testid="form-error">{error}</p>}
      {confirming === target && (
        <TypedConfirm key={target} target={target} word={word} prompt={`Delete this ${what} for good? This cannot be undone.`} confirmLabel={`Delete ${what}`}
          onCancel={() => setConfirming(null)} onConfirm={onDelete} />
      )}
    </div>
  );
}

// The form of one editor: the model of draft-model.ts held in a ref (so a save that is awaiting always sees the newest state). What the screen shows is
// shown(form); what it sends is only what the person edited. The list's row comes in with the stamp of the read it came from.
function useForm(serverVals: Vals, at: number, acts?: Vals, fresh = false) {
  const ref = useRef<Form>(make(serverVals, at, acts));
  const [, bump] = useState(0);
  const set = (f: Form) => { ref.current = f; bump((n) => n + 1); };
  const rowKey = JSON.stringify(serverVals) + "@" + at;
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } if (!fresh) set(readForm(ref.current, serverVals, at)); }, [rowKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const form = ref.current;
  return { form, ref, set, apply: (fn: (f: Form) => Form) => set(fn(ref.current)), edit: (p: Vals) => set(editForm(ref.current, p)), d: shown(form), st: formStatus(form) };
}
// A create that got no answer in time may or may not have made the row. A new row cannot be judged against its empty form, so the LISTS decide: a row
// with exactly the name that was sent, which was not in the list when Create was pressed and which holds what was sent, is the one this create made (exactly one such row: if a second one was made elsewhere meanwhile, nothing is chosen); the editor then becomes that row
// (with its server values, and only what the person did after the press of Create). Until then the sentence says it is not known, and Create stays on.
// Names are unique per person for teams (OB1/docker/init-podcasts.sql:61) and formats (:85), NOT for presenters (:38-50), so for a presenter the list is
// the only way to tell a second try from the first one.
export type Pending = { name: string; before: string[]; rev: number; lateAt: number; sent: Vals };
export function usePending<T extends { id: string; name: string }>(rows: T[], at: number, fm: { ref: { current: Form } }, valsOf: (r: T) => Vals, alive: () => boolean, onFound: (id: string, carry: Vals) => void) {
  const ref = useRef<Pending | null>(null);
  const resolve = (list: T[]): boolean => {
    const p = ref.current;
    if (!p || !alive()) return false; // the editor no longer shows this create (the person opened another row): the answer of a read must not move the screen
    // a row is the one this create made only if it has the name, was not there before, AND holds what was sent (a row of the same name made elsewhere, with other words, is not taken)
    const found = list.filter((r) => r.name === p.name && !p.before.includes(r.id) && Object.keys(p.sent).every((k) => same(valsOf(r)[k], p.sent[k])));
    if (found.length !== 1) return false; // none, or more than one: it is not chosen for the person, the line stays and they look at the list
    ref.current = null;
    onFound(found[0].id, editsAfter(fm.ref.current, p.rev));
    return true;
  };
  useEffect(() => { const p = ref.current; if (p && at > p.lateAt) resolve(rows); }, [at]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ref, resolve };
}
const KEY_WORDS: Record<string, string> = { name: "the name", role: "the role", personality: "the personality", backstory: "the backstory", language: "the language", focus: "the focus", stance: "the stance", tone: "the tone",
  speakingStyle: "the speaking style", notes: "the notes", promptMode: "the system prompt choice", systemPrompt: "the system prompt", voice: "the voice", speed: "the speed", description: "the description", order: "the speaking order",
  teamId: "the team", briefing: "the briefing", segments: "the segments", scriptRoute: "the script model", kind: "the kind", useFor: "what it is used for", isDefault: "the default" };
const wordsOf = (k: string) => KEY_WORDS[k] ?? k;

function Field({ label, value, onChange, area, rows = 1, max, type = "text", hint, step, min, mx, minH, children }:
  { children?: ReactNode; minH?: number; label: string; value: string; onChange: (v: string) => void; area?: boolean; rows?: number; max?: number; type?: string; hint?: string; step?: string; min?: number; mx?: number }) {
  const hid = useId();
  const cid = useId();
  return (
    <div className="f">
      <div className="fl"><label className="f-label" htmlFor={cid}>{label}</label>{hint && <span className="fh" id={hid}>{hint}</span>}</div>
      <div className="f-ctl">
        {area
          ? <textarea id={cid} value={value} rows={rows} style={minH ? { minHeight: minH } : undefined} maxLength={max} onChange={(e) => onChange(e.target.value)} aria-describedby={hint ? hid : undefined} />
          : <input id={cid} type={type} value={value} maxLength={max} step={step} min={min} max={mx} onChange={(e) => onChange(e.target.value)} aria-describedby={hint ? hid : undefined} />}
        {children}
      </div>
    </div>
  );
}

// ---- presenters ---------------------------------------------------------------------------------------------------------------
type PD = {
  name: string; role: string; personality: string; backstory: string; language: string; focus: string; stance: string; tone: string; speakingStyle: string;
  notes: string; promptMode: string; systemPrompt: string; voice: string; speed: string;
};
const pdOf = (p: Presenter | null): PD => ({
  name: p?.name ?? "", role: p?.role ?? "", personality: p?.personality ?? "", backstory: p?.backstory ?? "", language: p?.language ?? "en-US", focus: p?.focus ?? "",
  stance: p?.stance ?? "", tone: p?.tone ?? "", speakingStyle: p?.speakingStyle ?? "", notes: p?.notes ?? "", promptMode: p?.promptMode ?? "built",
  systemPrompt: p?.systemPrompt ?? "", voice: p?.voice.voice ?? "af_heart", speed: String(p?.voice.speed ?? 1),
});
const speedValid = (s: string) => { const n = Number(s); return s.trim() !== "" && Number.isFinite(n) && n >= SPEED_MIN && n <= SPEED_MAX; };
const FIELD_OF: Record<string, keyof PD> = {
  name: "name", role: "role", personality: "personality", backstory: "backstory", language: "language", focus: "focus", stance: "stance", tone: "tone",
  speaking_style: "speakingStyle", notes: "notes", system_prompt_mode: "promptMode", system_prompt: "systemPrompt",
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayOf = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };

function PresenterEditor({ row, ctx, flash, confirming, setConfirming, onSaved, onGone, carry }: EditorProps<Presenter>) {
  const isNew = row === null;
  const base = pdOf(row);
  const fm = useForm(base as unknown as Vals, ctx.at.presenters, carry, isNew);
  const d = fm.d as unknown as PD;
  const dirty = fm.st.unsaved.length > 0;
  const [saving, setSaving] = useState(false);
  const [savedOnce, setSaved] = useState(flash);
  const saved = savedOnce && fm.st.unsaved.length === 0; // "Saved" is said only while nothing is left unsaved
  const [error, setError] = useState("");
  // The "no answer in time" line is true until the lists have been read again. It goes when the state settles: a read that started after the
  // timeout shows what landed (the model clears them), a newer save replaces the line, or the next act clears it.
  const [late, setLate] = useState<number | null>(null);
  // a presenter's name need not be unique (the server has no such rule), so after a create without an answer the sentence says that creating it again can make a second one
  const raise = (msg: string) => { setError(isNew && msg === WHO_WORDS.late ? msg + " Creating it again can make a second presenter: a presenter's name need not be unique." : msg); setLate(msg === WHO_WORDS.late ? lateAt : null); };
  const errorShown = late !== null && !isNew && ctx.at.presenters > late && fm.st.unknown.length === 0 ? "" : error; // the line goes when a read that started after the time-out has come in
  const pend = usePending(ctx.presenters, ctx.at.presenters, fm, (r) => pdOf(r) as unknown as Vals, () => live.current, (id, c) => onSaved(id, c));
  // pressing Create again after a create that got no answer: the lists are read first (with a time limit, and the button says it is working), because the row may be there
  async function createdAlready(): Promise<boolean> {
    if (!pend.ref.current) return false;
    setSaving(true);
    const lst = await within(readPresenters(), GUARD_MS.write).then((x) => (x === NEVER ? null : x.rows), () => null);
    if (live.current) setSaving(false);
    if (!live.current) return true; // the person opened another row meanwhile: nothing is sent and nothing moves
    if (!lst) { raise("The list could not be read, so nothing was sent. The create may or may not have been made: look at the list, then press Create again."); return true; }
    return pend.resolve(lst);
  }
  const [lastGone, setLastGone] = useState(false); // the notes from last episode were cleared here (the list is read again meanwhile)
  const [lastBusy, setLastBusy] = useState(false);
  const [lastError, setLastError] = useState("");
  const [lastLate, setLastLate] = useState<number | null>(null); // the stamp of a clear whose outcome is not known: its line goes when a read that started after it has come in
  const busy = useRef(false);
  const madeVoice = useRef<{ id: string; voice: string; speed: number } | null>(null);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const edit = (p: Partial<PD>) => { fm.edit(p as Vals); setSaved(false); setError(""); };
  async function clearLast() {
    if (!row || lastBusy) return;
    setLastBusy(true); setLastError(""); setLastLate(null);
    const r = await ctx.guard(() => clearLastEpisodeNotes(row.id));
    if (!live.current) return;
    setLastBusy(false);
    if (!r.ok) { setLastError(r.message); setLastLate(r.message === WHO_WORDS.late ? lateAt : null); return; }
    setLastGone(true);
    ctx.reload();
  }

  const own = d.promptMode === "own";
  const speedOk = speedValid(d.speed);
  const voiceChanged = isNew || fm.st.unsaved.includes("voice") || fm.st.unsaved.includes("speed");
  const canSave = fm.st.canSave && d.name.trim() !== "" && speedOk;
  const link = row ? ctx.voices.find((v) => v.id === row.voice.id) : undefined;
  const sharedLink = !!row && !!link && link.usedBy.some((u) => u.id !== row.id);

  async function save() {
    // an existing presenter's voice link is found in the voices list: without it a shared link cannot be told from its own, and nothing
    // would be written, so refuse the voice or speed change instead of showing "Saved"
    if (!isNew && voiceChanged && !link) { setSaved(false); setError("The voices could not be loaded, so the voice and speed cannot be changed now. Press Try again at the top, then save again."); return; }
    if (busy.current) return;
    busy.current = true; // locked from the first click to the last answer, on every path
    try { if (pend.ref.current && (await createdAlready())) return; await saveNow(); } finally { busy.current = false; }
  }
  // the outcome of one write goes into the model: confirmed (base moves at once), refused (the fields stay mine), or no answer in time (they stay
  // mine and are marked unknown until a read shows what landed)
  const outcome = (r: Result<unknown>) => fm.apply((f) => (r.message === WHO_WORDS.late ? unknownOutcome(f, lateAt) : failed(f)));
  async function saveNow() {
    const r = begin(fm.ref.current);
    if (!r) return;
    fm.set(r.form);
    setSaving(true); setError(""); setSaved(false);
    const send = r.send as Partial<PD>;
    const cur = shown(r.form) as unknown as PD;
    pend.ref.current = null;
    const mark = (x: Result<unknown>) => { if (isNew && x.message === WHO_WORDS.late) pend.ref.current = { name: cur.name, before: ctx.presenters.map((y) => y.id), rev: r.form.rev, lateAt, sent: send as Vals }; };
    const speed = Number(cur.speed);
    const voiceKeys = (["voice", "speed"] as const).filter((k) => k in send);
    const route = row?.voice.route ?? ctx.voices[0]?.route ?? DEFAULT_ROUTE;
    let res: Result<Presenter>;
    let wrote = true; // false when nothing but the voice on a link of its own was edited: there is no presenter write then
    let note = "";
    const bodyFor = (): PresenterFields => {
      const b: Record<string, string> = {};
      for (const [k, f] of Object.entries(FIELD_OF)) {
        if (isNew ? cur[f] !== "" && !(k === "language" && cur[f] === "en-US") && !(k === "system_prompt_mode" && cur[f] === "built") : f in send) b[k] = (isNew ? cur[f] : send[f]) as string;
      }
      return b as PresenterFields;
    };
    if (isNew) {
      // a first try that timed out may still have landed: a second try reuses the voice link the first one made (never a second link). Nothing refuses a
      // second presenter of the same name (the server has no such rule), so pressing Create again first reads the list (createdAlready) and opens the row when it is there
      let vid = madeVoice.current && madeVoice.current.voice === cur.voice && madeVoice.current.speed === speed ? madeVoice.current.id : "";
      if (!vid) {
        const v = await ctx.guard(() => createVoice({ route, voice: cur.voice, speed }));
        if (!v.ok || !v.row) { fm.apply(failed); done(v.ok ? "Could not set up the voice. Try again." : v.message === WHO_WORDS.late ? VOICE_LATE : v.message); return; }
        vid = v.row.id; madeVoice.current = { id: vid, voice: cur.voice, speed };
      }
      res = await ctx.guard(() => createPresenter({ ...bodyFor(), name: cur.name, voice_id: vid }));
      if (res.ok) madeVoice.current = null;
      else if (res.message !== WHO_WORDS.late) { madeVoice.current = null; await ctx.guard(() => deleteVoice(vid)); } // nothing is left behind (unless it may have landed)
    } else {
      let voiceId: string | undefined;
      let newLink: string | undefined;
      if (voiceKeys.length && sharedLink) {
        // like a new presenter: a link a timed-out try made is reused by the retry (never a second one), and is deleted only when the failure
        // proves the presenter write did not land (a timed-out write may still be about to name this link: deleting it would make that write 404)
        const reuse = madeVoice.current && madeVoice.current.voice === cur.voice && madeVoice.current.speed === speed ? madeVoice.current.id : "";
        if (reuse) voiceId = newLink = reuse;
        else {
          const v = await ctx.guard(() => createVoice({ route, voice: cur.voice, speed }));
          if (!v.ok || !v.row) { fm.apply(failed); done(v.ok ? "Could not set up the voice. Try again." : v.message === WHO_WORDS.late ? VOICE_LATE : v.message); return; }
          voiceId = newLink = v.row.id; madeVoice.current = { id: newLink, voice: cur.voice, speed };
        }
      }
      const body: PresenterFields = { ...bodyFor(), ...(voiceId ? { voice_id: voiceId } : {}) };
      wrote = Object.keys(body).length > 0;
      res = wrote ? await ctx.guard(() => updatePresenter(row!.id, body)) : { ok: true, message: "Saved.", row: row! };
      if (res.ok) madeVoice.current = null;
      else if (newLink && res.message !== WHO_WORDS.late) { madeVoice.current = null; await ctx.guard(() => deleteVoice(newLink!)); }
    }
    if (!res.ok) { outcome(res); mark(res); done(res.message); return; }
    // the presenter write is confirmed: its answered row is the server row, and only the edits it sent go away (the voice ones too when the write
    // named a new link). A voice change on a link of its own is a second write: it names only what was edited, and confirms only that.
    if (wrote) {
      const confirmedKeys = Object.keys(send).filter((k) => isNew || sharedLink || !voiceKeys.includes(k as "voice" | "speed"));
      fm.apply((f) => confirm(f, confirmedKeys, pdOf(res.row as Presenter) as unknown as Vals, stamp()));
    }
    if (!isNew && !sharedLink && voiceKeys.length && link) {
      const u = await ctx.guard(() => updateVoice(link.id, { ...("voice" in send ? { voice: cur.voice } : {}), ...("speed" in send ? { speed } : {}) }));
      if (u.ok && u.row) fm.apply((f) => confirm(f, [...voiceKeys], { voice: u.row!.voice, speed: String(u.row!.speed) }, stamp()));
      else {
        outcome(u);
        // only what is true: "the other changes are saved" only when there were other changes (the presenter was written), and the guard's own words say "nothing was saved"
        const why = Object.entries(WHO_SHORT).find(([k]) => WHO_WORDS[k as keyof typeof WHO_SHORT] === u.message)?.[1] ?? u.message;
        note = u.message === WHO_WORDS.late ? u.message : (wrote ? "The other changes are saved, but the voice was not changed: " : "The voice was not changed: ") + why;
      }
    }
    if (!live.current) { ctx.reload(); return; } // the person left this row while the save was out: the lists are read again so the new value shows
    setSaving(false);
    if (note) raise(note); else setSaved(true);
    onSaved(res.row!.id, isNew ? editsOf(fm.ref.current) : undefined);
  }
  function done(message: string) { if (live.current) { setSaving(false); raise(message); } }

  async function remove() {
    setConfirming(null);
    setSaving(true); setError("");
    const r = await ctx.guard(() => deletePresenter(row!.id));
    if (!r.ok) { if (live.current) done(r.message); else ctx.reload(); return; }
    // its own voice link goes with it, unless another presenter uses it (best effort: the presenter is already gone)
    if (link && link.usedBy.length === 1) await ctx.guard(() => deleteVoice(link.id));
    if (!live.current) { ctx.reload(); return; } // the person has moved on: the lists are read again and nothing moves
    setSaving(false);
    onGone();
  }

  return (
    <section className="card vform" data-testid="editor" aria-label={isNew ? "New presenter" : "Presenter"}>
      <div className="vform-top">
        <h2 data-testid="editor-name">{isNew ? "New presenter" : row!.name}</h2>
        {!isNew && d.role !== "" && <span className="tag" data-testid="head-role">{d.role}</span>}
        {!isNew && <span className="tag t-on" data-testid="untested">Untested</span>}
        {!isNew && originWords(row!.origin) !== "" && <span className="meta" data-testid="origin">{originWords(row!.origin)}</span>}
      </div>
      {!isNew && <p className="meta vin" data-testid="used-in">In: {row!.teams.length > 0 ? row!.teams.map((t) => t.name).join(", ") : "no team yet"}</p>}
      {!isNew && <p className="meta">Untested: no practice run has been done with this presenter yet. The audition arrives in a later step.</p>}
      <Field label="Name" value={d.name} onChange={(v) => edit({ name: v })} max={120} />

      <>
          <Pick label="Role in a discussion" hint="What they do when the team talks.">{(lid) => <Segmented labelledBy={lid} value={d.role} choices={ROLES.map((r) => ({ v: r, text: r }))} onPick={(v) => edit({ role: v })} testId="pick-role" />}</Pick>
          <Field label="Personality" hint="How they come across." value={d.personality} onChange={(v) => edit({ personality: v })} area max={4000} />
          <Field label="Backstory" hint="Where their knowledge comes from." value={d.backstory} onChange={(v) => edit({ backstory: v })} area max={8000} />
      </>

      {!isNew && (
        <div className="f" data-testid="grounded">
          <div className="fl"><span className="f-label" id="grounded-l">Grounded in</span><span className="fh">These links are kept with the presenter. They are not used by the show yet.</span></div>
          <div className="f-ctl">
            {row!.grounded.length === 0 ? <span className="meta">No links.</span> : (
              <ul className="plain" aria-labelledby="grounded-l">
                {row!.grounded.map((g, i) => (
                  <li key={i} className="gr"><span className="tag">{g.kind}</span><span className="gr-t">{g.label}</span>{g.private && <span className="tag t-priv">private to you</span>}</li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
      <>
          <Pick label="Focus and field" hint="What they pay attention to.">{() => <FocusPick value={d.focus} used={usedFocuses(ctx.presenters)} onChange={(v) => edit({ focus: v })} />}</Pick>
          <Pick label="Stance">{(lid) => <Segmented labelledBy={lid} value={d.stance} choices={STANCES.map((r) => ({ v: r, text: r }))} onPick={(v) => edit({ stance: v })} testId="pick-stance" />}</Pick>
          <Pick label="Tone">{(lid) => <Segmented labelledBy={lid} value={d.tone} choices={TONES.map((r) => ({ v: r, text: r }))} onPick={(v) => edit({ tone: v })} testId="pick-tone" />}</Pick>
          <Pick label="Speaking style">{() => (
            <ChoiceMenu label="Speaking style" value={d.speakingStyle} testId="pick-style" choices={SPEAKING_STYLES.map((o) => ({ v: o.v, text: o.v, note: o.note }))}
              onPick={(v) => edit({ speakingStyle: v })} />
          )}</Pick>
      </>
      <Pick label="Language">{() => <ChoiceMenu label="Language" value={d.language} testId="pick-language" choices={LANGUAGES.map((l) => ({ v: l, text: l }))} onPick={(v) => edit({ language: v })} />}</Pick>
      <VoiceSection d={d} edit={edit} voiceId={row?.voice.id ?? null} unsaved={voiceChanged} speedOk={speedOk} />
      <Pick label="System prompt" hint="What the model is told before writing their lines.">{() => (
        <div className="vprompt">
          <div className="vprompt-top">
            <span className="meta" data-testid="prompt-source">{own ? "Your own prompt. Changes above no longer change it." : "Built from the fields above; it updates as you change them."}</span>
            <button type="button" className="btn sm" data-testid="prompt-toggle" onClick={() => edit({ promptMode: own ? "built" : "own" })}>{own ? "Go back to the built prompt" : "Edit it directly"}</button>
          </div>
          {own && (
            <>
              <p className="meta" data-testid="own-note">With your own prompt the show uses only this text to describe the presenter (and their name and voice). The profile fields are kept but not used.</p>
              <textarea aria-label="System prompt, your own" value={d.systemPrompt} rows={1} maxLength={8000} onChange={(e) => edit({ systemPrompt: e.target.value })} />
            </>
          )}
        </div>
      )}</Pick>

      <Field label="Notes (only you see these)" value={d.notes} onChange={(v) => edit({ notes: v })} area max={4000}
        hint="Your own notes, for example what to change after the last episode. The show does not read them.">
        <button type="button" className="btn sm" data-testid="notes-to-profile" disabled={d.notes.trim() === ""}
          onClick={() => edit({ backstory: (d.backstory.trim() ? d.backstory.trimEnd() + "\n\n" : "") + d.notes.trim(), notes: "" })}>Add notes to the profile</button>
      </Field>

      {!isNew && (
        <div className="fgroup last-ep" data-testid="last-episode">
          <span className="f-label">Notes from last episode</span>
          {(row!.lastNotes !== "" || row!.lastDigest !== "") && !lastGone ? (
            <>
              {row!.lastNotes !== "" && (
                <>
                  <p className="last-ep-text" data-testid="last-episode-text">{row!.lastNotes}</p>
                  <span className="meta">
                    Written automatically from this presenter's part in their last episode{row!.lastNotesAt ? ", " + dayOf(row!.lastNotesAt) : ""}. Only you see this.
                    The next episode's script reads it; the next episode replaces it.
                  </span>
                </>
              )}
              {row!.lastDigest !== "" && (
                <>
                  <span className="f-label" data-testid="last-digest-label">From the last daily digest</span>
                  <p className="last-ep-text" data-testid="last-digest-text">{row!.lastDigest}</p>
                  <span className="meta" data-testid="last-digest-meta">
                    Written automatically from this presenter's part in their last daily digest{row!.lastDigestAt ? ", " + dayOf(row!.lastDigestAt) : ""}. Only you see this.
                    Only the next daily digest reads it (no other episode does), after which it is replaced by the next digest's notes.
                  </span>
                </>
              )}
              <div><button type="button" data-testid="last-episode-clear" disabled={lastBusy} onClick={clearLast}>{lastBusy ? "Clearing..." : "Clear notes from last episode"}</button></div>
            </>
          ) : (
            <span className="meta" data-testid="last-episode-empty">None yet. They are written after an episode this presenter takes part in.</span>
          )}
          {lastError && !(lastLate !== null && ctx.at.presenters > lastLate) && <span className="note-err" role="alert" data-testid="last-episode-error">{lastError}</span>}
        </div>
      )}


      <Footer target={row?.id ?? "new"} draft={formNote(fm.form, wordsOf, isNew ? "Create" : "Save")} canSave={canSave} saving={saving} saved={saved} error={errorShown} onSave={save} onDelete={remove} isNew={isNew}
        confirming={confirming} setConfirming={setConfirming} word="delete" what="presenter"
        hint={!speedOk ? undefined : d.name.trim() === "" && dirty ? "A presenter needs a name." : undefined} />
    </section>
  );
}

// One row of the form for a picker: the label (its id names the control for a screen reader), the control, and a line under it.
function Pick({ label, hint, children }: { label: string; hint?: string; children: (labelId: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="f">
      <div className="fl"><span className="f-label" id={id}>{label}</span>{hint && <span className="fh" id={id + "-h"}>{hint}</span>}</div>
      <div className="f-ctl">{children(id)}</div>
    </div>
  );
}

// Focus: the saved text shown as chips (split on ", ": see focusParts) and ONE field that both searches and adds (ChoiceMenu with `custom`): typing
// filters the canvas's eight focuses and every focus already used on this person's own presenters (never anyone else's: the screen reads only
// scope=mine), and the last line adds what was typed. A focus holding a comma and a space is stored with a no-break space so it stays ONE chip
// (voices-data.ts). A saved focus that is not on the list is a chip like any other and is kept as it is; nothing is written until a chip is
// added or removed. The characters left are said before the limit is reached.
function FocusPick({ value, used, onChange }: { value: string; used: string[]; onChange: (v: string) => void }) {
  const chips = focusChips(value);
  const have = new Set(chips.map((c) => focusKey(c.text)));
  const choices = [
    ...FOCUS_CHOICES.filter((f) => !have.has(focusKey(f))).map((f) => ({ v: f, text: f, group: "Suggested" })),
    ...used.filter((f) => !have.has(focusKey(f))).map((f) => ({ v: f, text: f, group: "Already on your presenters" })),
  ].filter((c) => focusAdd(value, focusStore(c.v)).length <= FOCUS_MAX);
  const left = focusLeft(value);
  return (
    <div className="chips" data-testid="pick-focus">
      {chips.map((c) => (
        <span key={c.at} className="chip" data-testid="focus-chip">
          <span className="chip-t">{c.text}</span>
          <button type="button" aria-label={`Remove ${c.text.length > 60 ? c.text.slice(0, 60) + "..." : c.text}`} onClick={() => onChange(focusRemove(value, c.at))}>{"×"}</button>
        </span>
      ))}
      <ChoiceMenu label="Add a focus" triggerText="+ Add a focus" value="" testId="pick-focus-add" menuWidth={240} filterHint="Search or type your own focus" noMatch="Nothing matches."
        choices={choices} custom={{ validate: (t) => focusProblem(value, t), addText: (t) => `Add “${t.length > 80 ? t.slice(0, 80) + "..." : t}”` }}
        onPick={(v) => onChange(focusAdd(value, focusStore(v)))} />
      <span className="meta" data-testid="focus-left">{left === 0 ? `Focus is full (${FOCUS_MAX} characters).` : `${left} of ${FOCUS_MAX} characters left.`}</span>
    </div>
  );
}

function VoiceSection({ d, edit, voiceId, unsaved, speedOk }: { d: PD; edit: (p: Partial<PD>) => void; voiceId: string | null; unsaved: boolean; speedOk: boolean }) {
  return (
    <div data-testid="voice-picker" className="vsec">
      <Pick label="Voice" hint="Made on this server (Kokoro).">{() => (
        <div className="vvoice">
          <ChoiceMenu label="Voice" value={d.voice} testId="pick-voice" choices={voiceChoices()} oddText={voiceWords} groupOdd="Saved voice" onPick={(v) => edit({ voice: v })} />
          <Sample voiceId={voiceId} blocked={unsaved || voiceId === null || !speedOk} />
        </div>
      )}</Pick>
      <Pick label="Speed">{(lid) => (
        <>
          <Segmented labelledBy={lid} value={speedKey(d.speed)} choices={SPEEDS.map((o) => ({ v: String(o.v), text: o.text }))} onPick={(v) => edit({ speed: v })} testId="pick-speed"
            oddText={speedWord} oddNote="The saved speed is not one of these. It stays as it is until you pick another." />
          {!speedOk && <span className="note-err" role="alert" data-testid="speed-error">Speed is between {SPEED_MIN}× and {SPEED_MAX}×.</span>}
        </>
      )}</Pick>
      <p className="meta vpitch" data-testid="pitch-note">Pitch is not available on this voice engine.</p>
    </div>
  );
}

// Play sample: asks the workbench's sample route for the SAVED voice (the sample is of a stored voice link, so an unsaved choice
// has to be saved first) and plays what comes back. Every outcome is said in a sentence; nothing looks like it played unless it did.
function Sample({ voiceId, blocked }: { voiceId: string | null; blocked: boolean }) {
  const [state, setState] = useState<"idle" | "loading" | "playing">("idle");
  const [msg, setMsg] = useState("");
  const audio = useRef<{ a: HTMLAudioElement; url: string } | null>(null);
  const live = useRef(true);
  const stop = useCallback(() => {
    const cur = audio.current;
    audio.current = null;
    if (cur) { try { cur.a.pause(); } catch { /* already stopped */ } URL.revokeObjectURL(cur.url); }
  }, []);
  useEffect(() => { live.current = true; return () => { live.current = false; stop(); }; }, [stop]);

  async function play() {
    if (blocked || voiceId === null || state === "loading") return;
    stop(); setMsg(""); setState("loading");
    const r = await fetchSample(voiceId);
    if (!live.current) return;
    if (!r.ok) { setState("idle"); setMsg(r.message); return; }
    const url = URL.createObjectURL(r.blob);
    const a = new Audio(url);
    audio.current = { a, url };
    a.onended = () => { if (audio.current?.a === a) { stop(); if (live.current) setState("idle"); } };
    a.onerror = () => { if (audio.current?.a === a) { stop(); if (live.current) { setState("idle"); setMsg("The sample could not be played in this browser."); } } };
    try { await a.play(); if (live.current) setState("playing"); } catch { stop(); if (live.current) { setState("idle"); setMsg("The browser did not allow the sample to play."); } }
  }
  return (
    <div className="sample">
      <button type="button" className="btn sm" data-testid="sample-play" disabled={blocked || state === "loading"} onClick={play}>
        {state === "loading" ? "Getting the sample..." : state === "playing" ? "Play again" : "\u25B6 Preview"}
      </button>
      {blocked && voiceId !== null && <span className="meta" data-testid="sample-hint">Save to hear the new voice.</span>}
      {blocked && voiceId === null && <span className="meta" data-testid="sample-hint">Save to hear this voice.</span>}
      {msg && <span className="note-err" role="status" data-testid="sample-msg">{msg}</span>}
    </div>
  );
}

// ---- teams -------------------------------------------------------------------------------------------------------------------
type TD = { name: string; description: string; order: string[] }; // order: presenter ids, with "you" for the user's seat
const YOU = "you";
const tdOf = (t: Team | null): TD => {
  const order = (t?.members ?? []).map((m) => m.presenterId);
  const seat = t ? Math.min(t.userSeat, order.length) : order.length;
  order.splice(seat, 0, YOU);
  return { name: t?.name ?? "", description: t?.description ?? "", order };
};

function TeamEditor({ row, ctx, flash, confirming, setConfirming, onSaved, onGone, carry }: EditorProps<Team>) {
  const isNew = row === null;
  const fm = useForm(tdOf(row) as unknown as Vals, ctx.at.teams, carry, isNew);
  const d = fm.d as unknown as TD;
  const dirty = fm.st.unsaved.length > 0;
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  const [savedOnce, setSaved] = useState(flash);
  const saved = savedOnce && fm.st.unsaved.length === 0; // "Saved" is said only while nothing is left unsaved
  const [error, setError] = useState("");
  // The "no answer in time" line is true until the lists have been read again. It goes when the state settles: a read that started after the
  // timeout shows what landed (the model clears them), a newer save replaces the line, or the next act clears it.
  const [late, setLate] = useState<number | null>(null);
  const raise = (msg: string) => { setError(msg); setLate(msg === WHO_WORDS.late ? lateAt : null); };
  const errorShown = late !== null && !isNew && ctx.at.teams > late && fm.st.unknown.length === 0 ? "" : error; // the line goes when a read that started after the time-out has come in
  const pend = usePending(ctx.teams, ctx.at.teams, fm, (r) => tdOf(r) as unknown as Vals, () => live.current, (id, c) => onSaved(id, c));
  // pressing Create again after a create that got no answer: the lists are read first (with a time limit, and the button says it is working), because the row may be there
  async function createdAlready(): Promise<boolean> {
    if (!pend.ref.current) return false;
    setSaving(true);
    const lst = await within(readTeams(), GUARD_MS.write).then((x) => (x === NEVER ? null : x.rows), () => null);
    if (live.current) setSaving(false);
    if (!live.current) return true; // the person opened another row meanwhile: nothing is sent and nothing moves
    if (!lst) { raise("The list could not be read, so nothing was sent. The create may or may not have been made: look at the list, then press Create again."); return true; }
    return pend.resolve(lst);
  }
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const edit = (p: Partial<TD>) => { fm.edit(p as Vals); setSaved(false); setError(""); };
  const nameOf = (id: string) => ctx.presenters.find((p) => p.id === id)?.name ?? "(a presenter)";
  const move = (i: number, by: number) => {
    const o = d.order.slice(); const j = i + by;
    if (j < 0 || j >= o.length) return;
    [o[i], o[j]] = [o[j], o[i]];
    edit({ order: o });
  };
  const add = (id: string) => {
    const o = d.order.slice();
    if (o[o.length - 1] === YOU) o.splice(o.length - 1, 0, id); else o.push(id);
    edit({ order: o });
  };
  const members = d.order.filter((x) => x !== YOU);
  const full = d.order.length >= MAX_SEATS;
  const free = ctx.presenters.filter((p) => !d.order.includes(p.id));
  const canSave = fm.st.canSave && d.name.trim() !== "" && members.length >= 1;

  async function save() {
    if (busy.current) return;
    busy.current = true; // locked from the first click to the last answer
    try { if (pend.ref.current && (await createdAlready())) return; await saveNow(); } finally { busy.current = false; }
  }
  async function saveNow() {
    const r = begin(fm.ref.current);
    if (!r) return;
    fm.set(r.form);
    setSaving(true); setError(""); setSaved(false);
    const send = r.send as Partial<TD>;
    const cur = shown(r.form) as unknown as TD;
    pend.ref.current = null;
    const membersNow = cur.order.filter((x) => x !== YOU), seat = cur.order.indexOf(YOU);
    const res = isNew
      ? await ctx.guard(() => createTeam({ name: cur.name, description: cur.description, members: membersNow, user_seat: seat }))
      : await ctx.guard(() => updateTeam(row!.id, { ...("name" in send ? { name: cur.name } : {}), ...("description" in send ? { description: cur.description } : {}), ...("order" in send ? { members: membersNow, user_seat: seat } : {}) }));
    if (!live.current) { if (res.ok) ctx.reload(); return; }
    setSaving(false);
    if (!res.ok) { fm.apply((f) => (res.message === WHO_WORDS.late ? unknownOutcome(f, lateAt) : failed(f))); if (isNew && res.message === WHO_WORDS.late) pend.ref.current = { name: cur.name, before: ctx.teams.map((y) => y.id), rev: r.form.rev, lateAt, sent: send as Vals }; raise(res.message); return; }
    fm.apply((f) => confirm(f, Object.keys(send), tdOf(res.row as Team) as unknown as Vals, stamp()));
    setSaved(true);
    onSaved(res.row!.id, isNew ? editsOf(fm.ref.current) : undefined);
  }
  async function remove() {
    setConfirming(null); setSaving(true); setError("");
    const r = await ctx.guard(() => deleteTeam(row!.id));
    if (!live.current) { ctx.reload(); return; } // the person has moved on: the lists are read again and nothing moves
    setSaving(false);
    if (!r.ok) { raise(r.message); return; }
    onGone();
  }

  return (
    <section className="card vform" data-testid="editor" aria-label={isNew ? "New team" : "Team"}>
      <div className="vform-top"><h2 data-testid="editor-name">{isNew ? "New team" : row!.name}</h2>{!isNew && originWords(row!.origin) !== "" && <span className="meta" data-testid="origin">{originWords(row!.origin)}</span>}</div>
      {!isNew && <p className="meta vin" data-testid="used-by">Used by: {row!.formats.length > 0 ? row!.formats.map((f) => f.name).join(", ") : "no format yet"}</p>}
      <Field label="Name" value={d.name} onChange={(v) => edit({ name: v })} max={120} />
      <Field label="Description" value={d.description} onChange={(v) => edit({ description: v })} area max={2000} />
      <div className="f">
        <div className="fl"><span className="f-label" id="order-label">Who&apos;s in it, in speaking order</span><span className="fh">Up to 25 presenters, and a seat for you (26 seats in all).</span></div>
        <div className="f-ctl">
          <ol className="order" data-testid="team-order" aria-labelledby="order-label">
            {d.order.map((id, i) => {
              const nm = id === YOU ? "You" : nameOf(id);
              const pr = id === YOU ? undefined : ctx.presenters.find((x) => x.id === id);
              return (
                <li key={id} className={"mem" + (id === YOU ? " you" : "")}>
                  <span className="seat-no">{i + 1}</span>
                  <span className="seat-name">{nm}</span>
                  {pr && pr.role !== "" && <span className="tag" data-testid="member-role">{pr.role}</span>}
                  {pr && <span className="tag t-on" data-testid="member-untested">Untested</span>}
                  {pr && pr.voice.voice !== "" && <span className="meta" data-testid="member-voice">{voiceWords(pr.voice.voice)}</span>}
                  {id === YOU && <span className="meta">your seat</span>}
                  <span className="seat-btns">
                    <button type="button" className="btn sm" aria-label={`Move ${nm} up`} disabled={i === 0} onClick={() => move(i, -1)}>{"\u2191"}</button>
                    <button type="button" className="btn sm" aria-label={`Move ${nm} down`} disabled={i === d.order.length - 1} onClick={() => move(i, 1)}>{"\u2193"}</button>
                    {id !== YOU && <button type="button" className="btn sm" aria-label={`Take out ${nm}`} onClick={() => edit({ order: d.order.filter((x) => x !== id) })}>Take out</button>}
                  </span>
                </li>
              );
            })}
          </ol>
          <span className="meta" data-testid="seat-count">{d.order.length} of {MAX_SEATS} seats, yours included.</span>
          {full && <span className="meta" data-testid="seat-full">A team has at most {MAX_SEATS} seats, yours included.</span>}
        </div>
      </div>
      <div className="f">
        <div className="fl"><span className="f-label">Add a presenter</span></div>
        <div className="f-ctl">
          {free.length === 0 ? <span className="meta">{ctx.presenters.length === 0 ? "There are no presenters to add: you have none yet, or they could not be loaded." : "All of your presenters are in this team."}</span> : (
            <ul className="plain addlist">
              {free.map((p) => <li key={p.id}><button type="button" className="btn sm add" aria-label={`Add ${p.name}`} disabled={full} onClick={() => add(p.id)}>Add {p.name}</button></li>)}
            </ul>
          )}
        </div>
      </div>
      <Footer target={row?.id ?? "new"} draft={formNote(fm.form, wordsOf, isNew ? "Create" : "Save")} canSave={canSave} saving={saving} saved={saved} error={errorShown} onSave={save} onDelete={remove} isNew={isNew}
        confirming={confirming} setConfirming={setConfirming} word="delete" what="team" hint={dirty && members.length < 1 ? "A team needs at least one presenter." : undefined} />
    </section>
  );
}

// ---- formats -----------------------------------------------------------------------------------------------------------------
type FD = { name: string; description: string; teamId: string; briefing: string; segments: string; language: string; scriptRoute: string; kind: string; useFor: string[]; isDefault: boolean };
const fdOf = (f: Format | null): FD => ({
  name: f?.name ?? "", description: f?.description ?? "", teamId: f?.teamId ?? "", briefing: f?.briefing ?? "", segments: String(f?.segments ?? 3), language: f?.language ?? "en-US",
  scriptRoute: f?.scriptRoute ?? "", kind: f?.kind ?? "conversation", useFor: FORMAT_USES.map((u) => u.key).filter((k) => f?.useFor.includes(k)), isDefault: f?.isDefault ?? false,
});

function FormatEditor({ row, ctx, flash, confirming, setConfirming, onSaved, onGone, carry }: EditorProps<Format>) {
  const isNew = row === null;
  const base = fdOf(row);
  const fm = useForm(base as unknown as Vals, ctx.at.formats, carry, isNew);
  const d = fm.d as unknown as FD;
  const dirty = fm.st.unsaved.length > 0;
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  const [savedOnce, setSaved] = useState(flash);
  const saved = savedOnce && fm.st.unsaved.length === 0; // "Saved" is said only while nothing is left unsaved
  const [error, setError] = useState("");
  // The "no answer in time" line is true until the lists have been read again. It goes when the state settles: a read that started after the
  // timeout shows what landed (the model clears them), a newer save replaces the line, or the next act clears it.
  const [late, setLate] = useState<number | null>(null);
  const raise = (msg: string) => { setError(msg); setLate(msg === WHO_WORDS.late ? lateAt : null); };
  const errorShown = late !== null && !isNew && ctx.at.formats > late && fm.st.unknown.length === 0 ? "" : error; // the line goes when a read that started after the time-out has come in
  const pend = usePending(ctx.formats, ctx.at.formats, fm, (r) => fdOf(r) as unknown as Vals, () => live.current, (id, c) => onSaved(id, c));
  // pressing Create again after a create that got no answer: the lists are read first (with a time limit, and the button says it is working), because the row may be there
  async function createdAlready(): Promise<boolean> {
    if (!pend.ref.current) return false;
    setSaving(true);
    const lst = await within(readFormats(), GUARD_MS.write).then((x) => (x === NEVER ? null : x.rows), () => null);
    if (live.current) setSaving(false);
    if (!live.current) return true; // the person opened another row meanwhile: nothing is sent and nothing moves
    if (!lst) { raise("The list could not be read, so nothing was sent. The create may or may not have been made: look at the list, then press Create again."); return true; }
    return pend.resolve(lst);
  }
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const edit = (p: Partial<FD>) => { fm.edit(p as Vals); setSaved(false); setError(""); };
  const seg = Number(d.segments);
  const segOk = Number.isInteger(seg) && seg >= 1 && seg <= 50;
  const canSave = fm.st.canSave && d.name.trim() !== "" && d.teamId !== "" && segOk;
  const models = modelChoices(ctx.formats);

  async function save() {
    if (busy.current) return;
    busy.current = true; // locked from the first click to the last answer
    try { if (pend.ref.current && (await createdAlready())) return; await saveNow(); } finally { busy.current = false; }
  }
  async function saveNow() {
    const r = begin(fm.ref.current);
    if (!r) return;
    fm.set(r.form);
    setSaving(true); setError(""); setSaved(false);
    const send = r.send as Partial<FD>;
    const cur = shown(r.form) as unknown as FD;
    pend.ref.current = null;
    const b: Record<string, unknown> = {};
    const map: [keyof FD, string, (v: any) => unknown][] = [
      ["name", "name", (v) => v], ["description", "description", (v) => v], ["teamId", "team_id", (v) => v], ["briefing", "briefing", (v) => v], ["segments", "segments", (v) => Number(v)],
      ["language", "language", (v) => v], ["scriptRoute", "script_route", (v) => v], ["kind", "kind", (v) => v], ["useFor", "use_for", (v) => v], ["isDefault", "is_default", (v) => v],
    ];
    for (const [k, wire, f] of map) {
      if (isNew ? (cur[k] !== "" && !(Array.isArray(cur[k]) && (cur[k] as string[]).length === 0) && !(k === "isDefault" && !cur[k]) && !(k === "scriptRoute" && cur[k] === "")) : k in send) b[wire] = f(cur[k]);
    }
    const res = isNew ? await ctx.guard(() => createFormat(b as any)) : await ctx.guard(() => updateFormat(row!.id, b as any));
    if (!live.current) { if (res.ok) ctx.reload(); return; }
    setSaving(false);
    if (!res.ok) { fm.apply((f) => (res.message === WHO_WORDS.late ? unknownOutcome(f, lateAt) : failed(f))); if (isNew && res.message === WHO_WORDS.late) pend.ref.current = { name: cur.name, before: ctx.formats.map((y) => y.id), rev: r.form.rev, lateAt, sent: send as Vals }; raise(res.message); return; }
    fm.apply((f) => confirm(f, Object.keys(send), fdOf(res.row as Format) as unknown as Vals, stamp()));
    setSaved(true);
    onSaved(res.row!.id, isNew ? editsOf(fm.ref.current) : undefined);
  }
  async function remove() {
    setConfirming(null); setSaving(true); setError("");
    const r = await ctx.guard(() => deleteFormat(row!.id));
    if (!live.current) { ctx.reload(); return; } // the person has moved on: the lists are read again and nothing moves
    setSaving(false);
    if (!r.ok) { raise(r.message); return; }
    onGone();
  }

  return (
    <section className="card vform" data-testid="editor" aria-label={isNew ? "New format" : "Format"}>
      <div className="vform-top"><h2 data-testid="editor-name">{isNew ? "New format" : row!.name}</h2>{!isNew && originWords(row!.origin) !== "" && <span className="meta" data-testid="origin">{originWords(row!.origin)}</span>}{!isNew && row!.isDefault && <span className="tag t-on" data-testid="your-default">your default</span>}</div>
      <Field label="Name" value={d.name} onChange={(v) => edit({ name: v })} max={120} />
      <Field label="Description" value={d.description} onChange={(v) => edit({ description: v })} area max={2000} />
      <Pick label="Kind">{(lid) => (
        <Segmented labelledBy={lid} value={d.kind} choices={[...FORMAT_KINDS].sort((x, y) => KINDS_SHOWN.indexOf(x.key) - KINDS_SHOWN.indexOf(y.key)).map((k) => ({ v: k.key, text: k.label, title: k.meaning }))} onPick={(v) => edit({ kind: v })} testId="pick-kind"
          oddNote="The saved kind is not one of these. It stays as it is until you pick another." />
      )}</Pick>
      <Pick label="Team" hint={ctx.teams.length === 0 ? "You have no teams yet: make a team first." : undefined}>{() => (
        <ChoiceMenu label="Team" value={d.teamId} testId="pick-team" disabled={ctx.teams.length === 0} placeholder="Choose a team" oddText={() => "A team that is not in your list"}
          choices={ctx.teams.map((t) => ({ v: t.id, text: t.name, note: `${t.members.length} ${t.members.length === 1 ? "voice" : "voices"}` }))} onPick={(v) => edit({ teamId: v })} />
      )}</Pick>
      <Field label="Briefing" hint="The instructions every episode in this format starts from." value={d.briefing} onChange={(v) => edit({ briefing: v })} area minH={90} max={8000} />
      <Pick label="Segments" hint={SEGMENTS_HINT}>{() => (
        <ChoiceMenu label="Segments" value={d.segments} testId="pick-segments" oddText={segmentsWord}
          choices={SEGMENT_CHOICES.map((o) => ({ v: String(o.v), text: segmentsWord(String(o.v)) }))} onPick={(v) => edit({ segments: v })} />
      )}</Pick>
      <Pick label="Language">{() => <ChoiceMenu label="Language" value={d.language} testId="pick-flanguage" choices={LANGUAGES.map((l) => ({ v: l, text: l }))} onPick={(v) => edit({ language: v })} />}</Pick>
      <Pick label="Model that writes the script" hint={models.length === 0 && !isNew ? "No models are known to this screen." : undefined}>{() => (
        <ChoiceMenu label="Model that writes the script" value={d.scriptRoute} testId="pick-model" placeholder="The server's default" groupOdd="Saved model"
          choices={[...(isNew ? [{ v: "", text: "The server's default", note: "used when you choose nothing", group: "Server" }] : []), ...models.map((m) => ({ v: m, text: m, group: "Gateway models you use" }))]}
          onPick={(v) => edit({ scriptRoute: v })} />
      )}</Pick>
      <Pick label="Use it for">{(lid) => (
        <div className="uses" role="group" aria-labelledby={lid} title="Leave all off to use it for anything.">
          {FORMAT_USES.map((u) => (
            <label key={u.key} className="use"><input type="checkbox" className="cb" checked={d.useFor.includes(u.key)}
              onChange={(e) => edit({ useFor: FORMAT_USES.map((x) => x.key).filter((k) => (k === u.key ? e.target.checked : d.useFor.includes(k))) })} /><span>{u.label}</span></label>
          ))}
        </div>
      )}</Pick>
      <Footer target={row?.id ?? "new"} draft={formNote(fm.form, wordsOf, isNew ? "Create" : "Save")} canSave={canSave} saving={saving} saved={saved} error={errorShown} onSave={save} onDelete={remove} isNew={isNew}
        confirming={confirming} setConfirming={setConfirming} word="delete" what="format" hint={dirty && d.teamId === "" ? "Choose the team this format uses." : d.isDefault && fm.form.server.isDefault === true ? "This is your default format. The button turns that off." : undefined}
        extra={<button type="button" className="btn" data-testid="make-default" aria-pressed={d.isDefault} disabled={saving} onClick={() => edit({ isDefault: !d.isDefault })}>Make it my default</button>} />
    </section>
  );
}
