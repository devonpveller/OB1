// Screen 15, What's shifting (rwr-removals, rebuilt by rwr-shift-lanes to the canvas's Removals artboard).
//   header     the lead, and "Full log": the append-only log in a dialog with its When filter and entry count.
//   filter bar "Which changes" (My work / Whole library), Filters (a drawer: What changed, Who, Status, what each state means),
//              Group by, "N shown", "Filtered by" chips, Clear all, and the "When it shifted" strip (the Library's own component).
//   the list   three sticky lane radios (Needs you / Under way / Settled) over a scrolling list of cards.
//   the pane   "Its trail", BESIDE the list: the card in focus (Pinned / Follow scroll), About this card, its trail newest first,
//              What replaced it, Where it stands, and Erase for good. At phone width it sits under the lane radios, above the cards (R1).
// Everything the old Removed tab did is still a button on a card or in the pane: Show it again, Lift the marker, Erase for good (typed
// ERASE), Delete forever. Each write re-checks that the person and the page's state epoch are still the ones the screen opened for.
// Everything private (documents, ideas, the document trail, your own action log) comes from reads the server scopes to the signed-in
// person; nothing here names a person, and nothing is kept in the browser (the strip's span is kept by the account, not here).
import { useEffect, useMemo, useRef, useState } from "react";
import type { ScreenProps } from "../../routes";
import { TypedConfirm } from "../../shell/TypedConfirm";
import { Link } from "../../shell/Link";
import { useToast } from "../../shell/Toast";
import { FailureCard, words } from "../../components/failure";
import { TimeStrip } from "../../components/timeline/TimeStrip";
import { useRememberedSpan } from "../../lib/timeline-span";
import { feedOfInstants, loadingFeed, type FeedView } from "../../lib/timeline-feeds";
import { dayOfInstant, type Range } from "../../lib/timeline";
import { stateEpoch } from "../../lib/state";
import { isSamePerson } from "../document-editor/editor-data";
import { DELETE_DOCUMENT, DELETE_WORD, ERASE_SOURCE, ERASE_WORD, LIFT_MARKER, type LostStays } from "./lost-stays";
import {
  deleteForever, eraseSource, liftMarker, plainFailure, readDocs, readDocTrail, readIdeas, readMyActions, readSources, readTombstone, readTrail, authorGone, reopenIdea,
  restoreDocument, showSourceAgain, unarchiveDocument, useRead, when,
} from "./removals-data";
import {
  KINDS, LANES, LANE_HELP, NO_FILTERS, STATUS, passes as passesAll, WHOS, WHO_NAME, buildShifts, filterCount, laneCounts, logOf, rowsOf, statusOf, trailOf, visible,
  type Filters, type Group, type Lane, type LogLine, type Scope, type Shift,
} from "./shifts";

const SHIFTS: { one: string; many: string } = { one: "shift", many: "shifts" };

// ---- small parts
function Choice({ legend, name, value, options, onChange, testid }: {
  legend: string; name: string; value: string; options: [string, string][]; onChange: (v: string) => void; testid: string;
}) {
  return (
    <fieldset className="rm-choice" data-testid={testid}>
      <legend>{legend}</legend>
      <div className="rm-choice-opts">
        {options.map(([v, l]) => (
          <label key={v} className="rm-opt">
            <input type="radio" name={name} value={v} checked={value === v} onChange={() => onChange(v)} data-testid={testid + "-" + v} />
            <span>{l}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

// a segmented radio group of chips, as the artboard draws "Which changes", "Group the list", "Which stage" and "Pinned / Follow scroll"
function Chips({ label, value, options, onPick, testid, counts, big }: {
  big?: boolean; label: string; value: string; options: [string, string][]; onPick: (v: string) => void; testid: string; counts?: Record<string, number>;
}) {
  const move = (e: React.KeyboardEvent, i: number) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const n = (i + (e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length;
    onPick(options[n][0]);
    (e.currentTarget.parentElement?.children[n] as HTMLElement | undefined)?.focus();
  };
  return (
    <div role="radiogroup" aria-label={label} className={"sh-chips sh-seg" + (big ? " sh-big" : "")} data-testid={testid}>
      {options.map(([v, l], i) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} tabIndex={value === v ? 0 : -1} className={"chip" + (value === v ? " chipon" : "")}
          data-testid={testid + "-" + v} onClick={() => onPick(v)} onKeyDown={(e) => move(e, i)}>
          {l}{counts && <span className="count" data-testid={testid + "-" + v + "-n"}>{counts[v]}</span>}
        </button>
      ))}
    </div>
  );
}

function LostStaysBox({ ls }: { ls: LostStays }) {
  return (
    <div className="lost-stays" data-testid="lost-stays">
      <div><strong className="lost-h">What is lost</strong><ul>{ls.lost.map((t) => <li key={t}>{t}</li>)}</ul></div>
      <div><strong className="lost-h">What stays</strong><ul>{ls.stays.map((t) => <li key={t}>{t}</li>)}</ul></div>
    </div>
  );
}

const REASONS: [string, string][] = [
  ["deliberate", "On purpose: I do not want it"],
  ["credibility", "It was not credible enough"],
  ["debunked", "It was shown to be wrong"],
];

const ago = (at: string) => {
  const t = Date.parse(at);
  if (!Number.isFinite(t)) return "date unknown";
  const d = Math.floor((Date.now() - t) / 86_400_000);
  return d <= 0 ? "today" : d === 1 ? "1 day ago" : `${d} days ago`;
};

// ---- the writes: one at a time, each only while the screen's person and state epoch still hold (person guard)
type Ask = { open: string | null; set: (k: string | null) => void };
const CHANGED = "The person signed in changed, so nothing was done.";

function useActions(refresh: () => void, subject: string | null) {
  const toast = useToast();
  const opened = useRef(stateEpoch()); // the epoch this screen opened under (a person change resets it)
  const live = useRef(true);
  const busyRef = useRef<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [errs, setErrs] = useState<Record<string, string>>({});
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const run = async (key: string, what: string, call: () => Promise<unknown>, done: string): Promise<boolean> => {
    if (busyRef.current) return false;
    busyRef.current = key; setBusy(key); setErrs((e) => ({ ...e, [key]: "" }));
    const fail = (m: string) => { if (live.current) setErrs((e) => ({ ...e, [key]: m })); return false; };
    try {
      // before EACH write: the same page state, and the same person (a read of who is signed in NOW), and the state again once that answered
      if (stateEpoch() !== opened.current) return fail(CHANGED);
      if (subject !== null && !(await isSamePerson(subject))) return fail(CHANGED);
      if (stateEpoch() !== opened.current) return fail(CHANGED);
      await call();
      toast({ message: done });
      refresh();
      return true;
    } catch (e) { return fail(plainFailure(e, what)); }
    finally { busyRef.current = null; if (live.current) setBusy(null); }
  };
  return { busy, errs, run };
}
type Actions = ReturnType<typeof useActions>;

// ---- one card
function Card({ s, selected, onPick, act, ask, canLift }: {
  s: Shift; selected: boolean; onPick: () => void; act: Actions; ask: Ask; canLift: boolean | undefined;
}) {
  const st = statusOf(s.status);
  const off = ask.open !== null && ask.open !== s.id;
  const key = s.id;
  const stage = s.kind === "source" ? (s.stage === 0 ? "hidden" : "cut") : undefined;
  return (
    <div className={"card sh-card" + (selected ? " sel" : "")} data-cid={s.id} data-testid={"row-" + s.kind} data-stage={stage} data-lane={s.lane} data-status={s.status} data-selected={selected ? "true" : "false"}
      onClick={onPick}>
      <div className="sh-say">
        <span className="sh-glyph" aria-hidden="true">{st.glyph}</span>
        <span><b data-testid="state-word">{st.name}</b> {"-"} {s.say}</span>
      </div>
      <div className="sh-title">
        <button type="button" className="sh-name row-title" data-testid="card-title" onClick={onPick}>{s.title}</button>
        <span className="meta" data-testid="card-meta">{st.name} {"·"} {WHO_NAME[s.who]} {"·"} {ago(s.at)}</span>
      </div>
      <div className="sh-touch">
        <span className="sh-lab">What it touches</span>
        <ul data-testid="touches">{s.touches.map((t) => <li key={t}>{t}</li>)}</ul>
      </div>
      <div className="sh-acts" onClick={(e) => e.stopPropagation()}>
        {(s.kind === "source" || s.kind === "trashed" || s.kind === "archived" || s.kind === "idea") && ask.open !== s.id && (
          <button type="button" data-testid="show-again" disabled={act.busy !== null} onClick={() => void showAgain(s, act)}>Show it again</button>
        )}
        {s.kind === "source" && s.src?.eraseAllowed && (
          <button type="button" className="danger" data-testid="erase" disabled={act.busy !== null || off} onClick={() => { onPick(); ask.set(key); }}>Erase for good</button>
        )}
        {s.kind === "trashed" && (
          <button type="button" className="danger" data-testid="delete-forever" disabled={act.busy !== null || off} onClick={() => { onPick(); ask.set(key); }}>Delete forever</button>
        )}
        {s.kind === "erased" && canLift && (
          <button type="button" data-testid="lift" disabled={off} onClick={() => { onPick(); ask.set(key); }}>Lift the marker</button>
        )}
        <button type="button" className="sh-trail-btn" data-testid="see-trail" onClick={onPick}>See its trail</button>
      </div>
      {act.errs[key] && <p className="rm-err" role="alert" data-testid="row-error">{act.errs[key]}</p>}
    </div>
  );
}

function showAgain(s: Shift, act: Actions): Promise<boolean> {
  if (s.kind === "source") return act.run(s.id, "restore", () => showSourceAgain(s.sourceId!), "Shown again.");
  if (s.kind === "idea") return act.run(s.id, "reopen", () => reopenIdea(s.ideaId!), "Idea shown again.");
  return act.run(s.id, "restore", () => (s.kind === "trashed" ? restoreDocument(s.path!) : unarchiveDocument(s.path!)), "Shown again in your documents.");
}

// What is known of who erased a marker. mayLift is null after a failed re-read: the AUTHOR (byYou) is kept because it never changes, but the
// right to lift comes only from the latest successful answer (an administrator can lose it), so it is unknown until the next one.
type Fact = { byYou: boolean; mayLift: boolean | null } | "failed";

// ---- the pane: Its trail
const STAGES = ["Hidden", "Cut loose", "Unlinked", "Erased"];

function Pane({ s, pin, setPin, act, ask, facts, trail, mine, docTrail, subject }: {
  s: Shift | null; pin: boolean; setPin: (p: boolean) => void; act: Actions; ask: Ask; facts: Fact | undefined;
  trail: Parameters<typeof trailOf>[1]; mine: Parameters<typeof trailOf>[2]; docTrail: Parameters<typeof trailOf>[3]; subject: string | null;
}) {
  const [reason, setReason] = useState("deliberate");
  useEffect(() => { setReason("deliberate"); }, [s?.id]);
  // a confirm opened from a CARD sits far down the pane: bring it into view (the pane and, at phone width, the page) and put focus in it,
  // so the button the person pressed visibly did something
  const paneRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (ask.open === null) return;
    const panel = paneRef.current?.querySelector<HTMLElement>('[data-testid="erase-panel"], [data-testid="delete-panel"], [data-testid="lift-panel"]');
    if (!panel) return;
    // the typed confirm itself (the Lift panel has none) is what must be seen whole; the Lost / Stays text above it follows as far as the window allows
    (panel.querySelector<HTMLElement>('[data-testid="typed-confirm"]') ?? panel).scrollIntoView?.({ block: "center", inline: "nearest" });
    panel.querySelector<HTMLElement>('[data-testid="typed-input"], button')?.focus({ preventScroll: true });
  }, [ask.open]);
  if (!s) {
    return (
      <section className="card sh-pane" aria-label="Its trail" data-testid="pane">
        <p className="meta" data-testid="pane-empty">Choose a card to see its trail.</p>
      </section>
    );
  }
  const st = statusOf(s.status);
  const lines = trailOf(s, trail, mine, docTrail, subject);
  const asking = ask.open === s.id;
  const dep = s.src ? s.touches[0] : s.touches.join(" ");
  const mayLift = facts !== undefined && facts !== "failed" && facts.mayLift === true;
  const keyed = s.id;
  return (
    <section ref={paneRef} className="card sh-pane" aria-label="Its trail" data-testid="pane" data-cid={s.id} data-status={s.status}>
      <div className="sh-pane-head">
        <span className="sh-glyph sh-solid" aria-hidden="true">{st.glyph}</span>
        <span><b data-testid="pane-state">{st.name}</b> <span className="meta">{"·"} the card in focus</span></span>
        <Chips label="Pinned or follow scroll" value={pin ? "pin" : "follow"} options={[["pin", "Pinned"], ["follow", "Follow scroll"]]} onPick={(v) => setPin(v === "pin")} testid="pin" />
      </div>
      <span className="meta" data-testid="pin-help">{pin
        ? "Pinned: this panel stays on the card you clicked while you scroll. Choose Follow scroll to let it track the list again."
        : "Following: this panel shows the card nearest the top of the list as you scroll. Click a card to pin it."}</span>

      <div role="region" aria-label="About this card" className="sh-about" data-testid="about">
        <span className="sh-lab">About this card</span>
        <b>{s.title}</b>
        <span>{s.title}: {s.say}.</span>
        <dl className="rm-facts">
          <dt>By</dt><dd data-testid="by">{WHO_NAME[s.who]}</dd>
          <dt>Why</dt><dd data-testid="why">{s.why}</dd>
          <dt>When</dt><dd data-testid="when">{when(s.at)}</dd>
          {s.src && <><dt>Depended on it</dt><dd data-testid="depended">{dep.replace(/^Depended on it: /, "")}</dd></>}
          {s.kind === "erased" && <><dt>Getting it back</dt><dd>The text is gone. Lifting the marker only lets the address be added again.</dd></>}
        </dl>
        <span className="meta">The actions for this card are on the card and below. Nothing here changes anything until you confirm.</span>
      </div>

      <span className="sh-lab">Its trail, newest first</span>
      <span className="sh-pane-name" data-testid="pane-title">{s.title}</span>
      {(s.kind === "source" || s.kind === "erased") && (
        <div className="sh-replaced" data-testid="replaced"><span className="meta">What replaced it</span><span>Nothing is recorded as replacing it.</span></div>
      )}
      {lines.length === 0 ? <p className="meta" data-testid="pane-trail-empty">No line of the trail names this card yet.</p> : (
        <ol className="sh-lineage" data-testid="pane-trail">
          {lines.map((l) => (
            <li key={l.key} data-testid="pane-line" data-who={l.who}>
              <span className="sh-dot" aria-hidden="true" />
              <span className="meta">{when(l.at)} {"·"} {l.who}</span>
              <span>{l.what}{l.note ? ` (${l.note})` : ""} {l.href && <Link to={l.href}>{l.link}</Link>}</span>
            </li>
          ))}
        </ol>
      )}
      <span className="meta">Newest first. Every step is appended to the log and is never edited or redacted. Each link opens the page where it happened.</span>

      {(s.kind === "source" || s.kind === "erased") && (
        <div className="sh-stages" data-testid="stages">
          <span className="sh-lab">Where it stands</span>
          <div className="stages" role="list">{STAGES.map((n, i) => <span key={n} role="listitem" className={"stg" + (s.stage === i ? " stgon" : "")} data-on={s.stage === i ? "true" : "false"}>{n}</span>)}</div>
          <span className="meta">Hidden: out of search and suggestions, still readable where it is cited. Cut loose: no longer linked to its topics and claims. Unlinked: no longer cited by anything. Erased: the text is gone for good; a marker stays in the log. Undo works for 28 days.</span>
        </div>
      )}

      <div className="sh-pane-acts">
        {(s.kind === "source" || s.kind === "trashed" || s.kind === "archived" || s.kind === "idea") && !asking && (
          <button type="button" data-testid="pane-show-again" disabled={act.busy !== null} onClick={() => void showAgain(s, act)}>Show it again</button>
        )}
        {s.kind === "source" && s.src && !s.src.eraseAllowed && (
          <p className="note" data-testid="erase-blocked">
            <b>Erase for good is not offered.</b> Erasing is not possible yet{s.stage === 0 ? ": it is only hidden and still connected" : ""}
            {s.src.blocked ? ". What depends on it (above) has to be cleared first." : "."}
          </p>
        )}
        {s.kind === "source" && s.src?.eraseAllowed && !asking && (
          <button type="button" className="danger" data-testid="pane-erase" disabled={act.busy !== null || (ask.open !== null && !asking)} onClick={() => ask.set(keyed)}>Erase for good</button>
        )}
        {s.kind === "trashed" && !asking && (
          <button type="button" className="danger" data-testid="pane-delete-forever" disabled={act.busy !== null || (ask.open !== null && !asking)} onClick={() => ask.set(keyed)}>Delete forever</button>
        )}
        {s.kind === "erased" && facts !== undefined && facts !== "failed" && facts.mayLift === false && <p className="meta" data-testid="lift-not-yours">Only the person who erased it, or an administrator, can lift its marker.</p>}
        {s.kind === "erased" && mayLift && !asking && (
          <button type="button" data-testid="pane-lift" disabled={ask.open !== null && !asking} onClick={() => ask.set(keyed)}>Lift the marker</button>
        )}
      </div>

      {asking && s.kind === "source" && s.src && (
        <div className="rm-erase warn" data-testid="erase-panel">
          <LostStaysBox ls={ERASE_SOURCE} />
          <Choice legend="Why are you erasing it?" name={"erase-reason-" + s.id} value={reason} onChange={setReason} options={REASONS} testid="erase-reason" />
          <TypedConfirm key={s.id} word={ERASE_WORD} target={s.id} prompt={`This erases "${s.title}" for good.`} confirmLabel="Erase for good" onCancel={() => ask.set(null)}
            onConfirm={() => { void act.run(s.id, "erase", () => eraseSource(s.sourceId!, reason), "Erased. Its marker and trail line stay.").then((ok) => { if (ok) ask.set(null); }); }} />
        </div>
      )}
      {asking && s.kind === "trashed" && (
        <div className="rm-erase warn" data-testid="delete-panel">
          <LostStaysBox ls={DELETE_DOCUMENT} />
          <TypedConfirm key={s.id} word={DELETE_WORD} target={s.id} prompt={`This deletes "${s.title}" for good.`} confirmLabel="Delete forever" onCancel={() => ask.set(null)}
            onConfirm={() => { void act.run(s.id, "delete", () => deleteForever(s.path!), "Deleted forever.").then((ok) => { if (ok) ask.set(null); }); }} />
        </div>
      )}
      {asking && s.kind === "erased" && (
        <div className="rm-erase" data-testid="lift-panel">
          <LostStaysBox ls={LIFT_MARKER} />
          <div className="rm-actions">
            <button type="button" onClick={() => ask.set(null)}>Cancel</button>
            <button type="button" data-testid="lift-ok" disabled={act.busy !== null}
              onClick={() => void act.run(s.id, "lift", () => liftMarker(s.tombstoneId!), "Marker lifted.").then((ok) => { if (ok) ask.set(null); })}>Lift the marker</button>
          </div>
        </div>
      )}
      {act.errs[s.id] && <p className="rm-err" role="alert" data-testid="pane-error">{act.errs[s.id]}</p>}
    </section>
  );
}

// ---- the two dialogs
function Drawer({ label, onClose, children, returnTo, testid }: { label: string; onClose: () => void; children: React.ReactNode; returnTo: React.RefObject<HTMLElement | null>; testid: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const back = returnTo.current;
    ref.current?.focus();
    return () => { back?.focus(); };
  }, [returnTo]);
  return (
    <div className="sh-scrim" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-label={label} aria-modal="true" tabIndex={-1} ref={ref} className="sh-drawer" data-testid={testid}
        onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>
        {children}
      </div>
    </div>
  );
}

const WHENS: [string, string, number][] = [["any", "Any time", Infinity], ["w", "Last 7 days", 7], ["m", "Last 30 days", 30]];

function FullLog({ lines, onClose, returnTo }: { lines: LogLine[]; onClose: () => void; returnTo: React.RefObject<HTMLElement | null> }) {
  const [w, setW] = useState("any");
  const days = WHENS.find((x) => x[0] === w)![2];
  const shown = lines.filter((l) => { const t = Date.parse(l.at); return days === Infinity || (Number.isFinite(t) && Date.now() - t <= days * 86_400_000); });
  return (
    <Drawer label="Full log" onClose={onClose} returnTo={returnTo} testid="log-dialog">
      <div className="sh-dhead"><b>Full log</b><span className="meta">Every change on record. Append-only: entries are never edited or deleted.</span><button type="button" className="btn sm" data-testid="log-close" onClick={onClose}>Close</button></div>
      <div className="sh-dwhen">
        <Chips label="When" value={w} options={WHENS.map(([k, n]) => [k, n] as [string, string])} onPick={setW} testid="log-when" />
        <span className="meta" data-testid="log-count">{shown.length} {shown.length === 1 ? "entry" : "entries"}</span>
      </div>
      <div className="sh-dbody" data-testid="trail-tab">
        {shown.length === 0 ? <p className="empty" data-testid="trail-empty">Nothing on record for this time.</p> : (
          <ol className="rm-trail" data-testid="trail-list">
            {shown.map((l) => (
              <li key={l.key} data-testid="trail-line" data-kind={l.kind} data-who={l.who} className="ev">
                <span className="meta mono">{when(l.at)}</span>
                <span className="pill">{l.who}</span>
                <span className="row-title">{l.subject ? `${l.what}: ${l.subject}` : l.what}{l.note ? <span className="meta"> {"·"} Reason: {l.note}</span> : null}{l.href && <> <Link to={l.href}>Open</Link></>}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </Drawer>
  );
}

function FiltersDrawer({ all, view, draft, setDraft, onApply, onClose, returnTo }: {
  all: Shift[]; view: Parameters<typeof visible>[1]; draft: Filters; setDraft: (f: Filters) => void; onApply: () => void; onClose: () => void; returnTo: React.RefObject<HTMLElement | null>;
}) {
  // counts are of the cards in the chosen scope and time range, before any filter
  const base = visible(all, { ...view, filters: NO_FILTERS });
  const flip = (f: keyof Filters, k: string) => setDraft({ ...draft, [f]: { ...draft[f], [k]: !draft[f][k] } });
  const n = filterCount(draft);
  const Sec = ({ name, f, opts }: { name: string; f: keyof Filters; opts: { key: string; name: string; why: string; n: number }[] }) => (
    <>
      <span className="sh-lab" data-testid={"fsec-" + f}>{name}</span>
      {opts.map((o) => (
        <button key={o.key} type="button" role="checkbox" aria-checked={!!draft[f][o.key]} className="sh-opt" data-testid={`f-${f}-${o.key}`} onClick={() => flip(f, o.key)}>
          <span className={"cbx" + (draft[f][o.key] ? " on" : "")} aria-hidden="true">{draft[f][o.key] ? "✓" : ""}</span>
          <span><b>{o.name}</b><span className="meta sh-why">{o.why}</span></span>
          <span className="count">{o.n}</span>
        </button>
      ))}
    </>
  );
  return (
    <Drawer label="Filters" onClose={onClose} returnTo={returnTo} testid="filters-drawer">
      <div className="sh-dhead"><b>Filters</b><span className="meta" data-testid="drawer-summary">{filterCount(view.filters)} active</span><button type="button" className="btn sm" data-testid="filters-close" onClick={onClose}>Close</button></div>
      <div className="sh-dbody">
        <Sec name="What changed" f="kind" opts={KINDS.map((k) => ({ key: k.key, name: k.name, why: k.why, n: base.filter((s) => (s.kind === "source" || s.kind === "erased" ? "source" : s.kind === "cut" ? "connection" : s.kind === "idea" ? "idea" : "document") === k.key).length }))} />
        <Sec name="Who" f="who" opts={WHOS.map((w) => ({ key: w.key, name: w.name, why: w.why, n: base.filter((s) => s.who === w.key).length }))} />
        <Sec name="Status" f="status" opts={STATUS.map((s) => ({ key: s.key, name: s.name, why: s.why, n: base.filter((x) => x.status === s.key).length }))} />
        <span className="sh-lab">What each state means (they do not overlap)</span>
        <div className="sh-legend" data-testid="legend">
          {STATUS.map((s) => <div key={s.key} data-status={s.key}><span className="sh-glyph" aria-hidden="true">{s.glyph}</span><span><b>{s.name}</b> <span className="meta">{s.why}</span></span></div>)}
        </div>
      </div>
      <div className="sh-dfoot">
        <button type="button" className="btn" data-testid="draft-clear" onClick={() => setDraft(NO_FILTERS)}>Clear</button>
        <span className="meta" data-testid="draft-n">{n} chosen</span>
        <button type="button" className="btn pri" data-testid="draft-apply" onClick={onApply}>Apply</button>
      </div>
    </Drawer>
  );
}

// ---- the screen
function LoadFailure({ k, retry }: { k: string; retry: () => void }) {
  const common = { testid: "failed-" + k, fixable: false as const, retryLabel: words("Try again"), onRetry: async () => retry(), next: words("Nothing was changed. The screen shows what could be read; try again, or come back in a moment.") };
  if (k === "sources") return <FailureCard {...common} what={words("The sources taken out could not be read.")} />;
  if (k === "trail") return <FailureCard {...common} what={words("The trail could not be read.")} />;
  if (k === "mine") return <FailureCard {...common} what={words("Your own action log could not be read, so who did each thing is not known.")} />;
  if (k === "docs") return <FailureCard {...common} what={words("Your documents could not be read.")} />;
  if (k === "ideas") return <FailureCard {...common} what={words("Your ideas could not be read.")} />;
  return <FailureCard {...common} what={words("The document trail could not be read.")} />;
}

export function Removals({ subject, ready }: { subject: string | null; ready: boolean }) {
  const [tick, setTick] = useState(0);
  const refresh = () => setTick((n) => n + 1);
  const sources = useRead(readSources, tick);
  const trail = useRead(readTrail, tick);
  const mine = useRead(readMyActions, tick);
  const docs = useRead(readDocs, tick);
  const ideas = useRead(readIdeas, tick);
  const docTrail = useRead(readDocTrail, tick);
  const reads = { sources, trail, mine, docs, ideas, docTrail };
  const failed = (Object.keys(reads) as (keyof typeof reads)[]).filter((k) => reads[k].state === "failed");

  // who erased each marker (the tombstone read), for the erased cards
  const trailData = trail.state === "ok" ? trail.data : null;
  const erasedKey = trailData ? [...new Set(trailData.filter((e) => e.kind === "erased" && e.tombstoneId).map((e) => e.tombstoneId!))].join(",") : "";
  const [facts, setFacts] = useState<Map<string, Fact>>(new Map());
  // the first "who erased it" answer: until it is in, My work's counts are not final, so the screen is still loading. Later refreshes keep
  // the old facts on screen (no flicker, the open card and pane stay put) and swap in the new ones.
  const [factsIn, setFactsIn] = useState(false);
  const loading = !ready || Object.values(reads).some((r) => r.state === "loading") || (trailData !== null && !factsIn);
  const trailIn = trailData !== null;
  // RULE: a fact already known for a card still listed changes only when a NEW answer for that card arrives (a failed read is an answer, as on
  // base: the author turns "unknown"); the lack of an answer never changes it. Facts of cards no longer listed are dropped.
  // The bound below exists only to end the FIRST wait: how long it may last in all (not per batch of 8); then the unanswered cards say
  // "author unknown" and the list shows. A late answer still updates its card.
  const FIRST_FACTS_WAIT_MS = 4000;
  const factsInRef = useRef(false);
  useEffect(() => {
    if (!trailIn) return; // no marker list yet: nothing to ask, and "no facts" is not an answer
    let live = true;
    const ids = erasedKey === "" ? [] : erasedKey.split(",");
    const m = new Map<string, Fact | "keep">(); // the answers of THIS run ("keep": the read failed for a passing reason)
    const publish = () => { setFacts((prev) => { const next = new Map<string, Fact>(); for (const id of ids) { const v = m.get(id); const old = prev.get(id); const w: Fact | undefined = v === "keep" ? (old === undefined || old === "failed" ? "failed" : { byYou: old.byYou, mayLift: null }) : (v ?? old); if (w !== undefined) next.set(id, w); } return next; }); factsInRef.current = true; setFactsIn(true); };
    const giveUp = factsInRef.current ? null : setTimeout(() => { if (live) publish(); }, FIRST_FACTS_WAIT_MS);
    (async () => {
      for (let i = 0; i < ids.length; i += 8) {
        await Promise.all(ids.slice(i, i + 8).map((id) => readTombstone(id).then((f) => { m.set(id, f); }, (e) => { m.set(id, authorGone(e) ? "failed" : "keep"); })));
        if (!live) return;
      }
      if (giveUp) clearTimeout(giveUp);
      if (live) publish();
    })();
    return () => { live = false; if (giveUp) clearTimeout(giveUp); };
  }, [erasedKey, tick, trailIn]);

  const sourcesData = sources.state === "ok" ? sources.data : null, mineData = mine.state === "ok" ? mine.data : null;
  const docsData = docs.state === "ok" ? docs.data : null, ideasData = ideas.state === "ok" ? ideas.data : null, docTrailData = docTrail.state === "ok" ? docTrail.data : null;
  const all = useMemo(() => buildShifts({
    sources: sourcesData ?? [], trail: trailData ?? [], mine: mineData, docs: docsData ?? [], ideas: ideasData ?? [],
    tombFacts: new Map([...facts].map(([k, v]) => [k, v === "failed" ? v : { byYou: v.byYou }] as const)),
  }), [sourcesData, trailData, mineData, docsData, ideasData, facts]);

  const [scope, setScope] = useState<Scope>("mine");
  const [showOthers, setShowOthers] = useState(false);
  const [group, setGroup] = useState<Group>("state");
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [draft, setDraft] = useState<Filters>(NO_FILTERS);
  const [filtOpen, setFiltOpen] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [caption, setCaption] = useState(true);
  const [lane, setLane] = useState<Lane>("needs");
  const [selId, setSelId] = useState<string | null>(null);
  const [pin, setPin] = useState(false);
  const [range, setRange] = useState<Range | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const filtBtn = useRef<HTMLButtonElement>(null);
  const logBtn = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const spanStore = useRememberedSpan(subject !== null);
  const act = useActions(refresh, subject);
  const ask: Ask = { open: openKey, set: setOpenKey };

  const view = { scope, showOthers, filters, range, dayOf: (s: Shift) => dayOfInstant(s.at) };
  const inScope = visible(all, { ...view, filters: NO_FILTERS, range: null });
  const cards = visible(all, view);
  const counts = laneCounts(cards);
  const laneCards = cards.filter((c) => c.lane === lane);
  const rows = rowsOf(laneCards, group);
  const others = scope === "mine" ? all.filter((s) => !s.mine && passesAll(s, filters)).length : 0;
  const hiddenByTime = range === null ? 0 : visible(all, { ...view, range: null }).length - cards.length;
  const feed: FeedView = useMemo(() => (loading ? loadingFeed(SHIFTS) : feedOfInstants(inScope.map((s) => s.at), SHIFTS)), [loading, inScope.map((s) => s.at).join("|")]); // eslint-disable-line react-hooks/exhaustive-deps

  // the card in focus: the one asked for (a click pins it), else the top of the list; an open confirmation holds its own card
  const firstRow = rows.find((r) => !r.head);
  const focusId = openKey ?? (selId !== null && (pin ? cards : laneCards).some((c) => c.id === selId) ? selId : (firstRow && !firstRow.head ? firstRow.card.id : null));
  const focus = all.find((s) => s.id === focusId) ?? null;
  const pick = (id: string) => { setSelId(id); setPin(true); };
  const pickLane = (l: Lane) => { setLane(l); if (!pin) setSelId(null); };

  // an open confirm belongs to a card: when that card is gone (it was shown again elsewhere, another browser erased it) the confirm closes, so no destructive button stays off for nothing
  useEffect(() => {
    if (openKey !== null && !loading && !all.some((s) => s.id === openKey)) setOpenKey(null);
  }, [openKey, loading, all]);

  // Follow scroll: the card nearest the top of the list under the sticky lane radios. At phone width the list does not scroll (the page does),
  // so the listener sits on the document in the capture phase and hears the list, the pane and the page alike.
  const onScroll = () => {
    if (pin || openKey !== null) return;
    const box = listRef.current;
    if (!box) return;
    const cs = Array.from(box.querySelectorAll<HTMLElement>("[data-cid]"));
    if (cs.length === 0) return;
    const stk = box.querySelector("[data-sticky]");
    const top = (stk ? stk.getBoundingClientRect().bottom : box.getBoundingClientRect().top) + 24;
    let hit = cs[cs.length - 1];
    for (const c of cs) if (c.getBoundingClientRect().bottom > top) { hit = c; break; }
    const id = hit.getAttribute("data-cid");
    if (id && id !== selId) setSelId(id);
  };

  const scrollRef = useRef(onScroll);
  scrollRef.current = onScroll;
  useEffect(() => {
    const h = () => scrollRef.current();
    document.addEventListener("scroll", h, true);
    return () => document.removeEventListener("scroll", h, true);
  }, []);

  const chips: { key: string; name: string; rm: () => void }[] = [];
  for (const [f, list] of [["kind", KINDS], ["who", WHOS], ["status", STATUS]] as const) {
    for (const o of list as readonly { key: string; name: string }[]) if (filters[f][o.key]) chips.push({ key: f + o.key, name: o.name, rm: () => setFilters({ ...filters, [f]: { ...filters[f], [o.key]: false } }) });
  }
  const nMine = all.filter((s) => s.mine).length;
  const filtersOn = chips.length > 0 || range !== null;
  const logLines = useMemo(() => logOf(trailData, mineData, docTrailData, subject), [trailData, mineData, docTrailData, subject]);

  return (
    <section className="screen removals" data-testid="removals">
      <div className="sh-head">
        <h1>What's shifting</h1>
        <span className="meta" data-testid="lead">Sources and claims change underneath your work. Here's what moved, why, what it touches, and what you can do. The scan only proposes; people decide.</span>
        <button ref={logBtn} type="button" className="btn sm" data-testid="open-log" onClick={() => setLogOpen(true)}>Full log</button>
      </div>

      {failed.map((k) => <LoadFailure key={k} k={k} retry={reads[k].retry} />)}

      <div className="card sh-filters" aria-label="Filters" role="group" data-testid="filter-bar">
        <div className="sh-fbar">
          <Chips label="Which changes" value={scope} options={[["mine", "My work"], ["all", "Whole library"]]} onPick={(v) => setScope(v as Scope)} testid="scope"
            counts={{ mine: nMine, all: all.length }} />
          <button ref={filtBtn} type="button" className="chip sh-filt" aria-haspopup="dialog" data-testid="open-filters" onClick={() => { setDraft(filters); setFiltOpen(true); }}>Filters<span className="count" data-testid="filter-n">{filterCount(filters)}</span></button>
          <span className="meta">Group by</span>
          <Chips label="Group the list" value={group} options={[["state", "State"], ["flat", "Newest first"]]} onPick={(v) => setGroup(v as Group)} testid="group" />
          <span className="meta sh-shown" data-testid="shown">{laneCards.length} shown{group === "state" ? ", sorted by state, then newest first" : ", newest first"}</span>
        </div>
        {chips.length > 0 && (
          <div className="sh-active" data-testid="active-filters">
            <span className="meta">Filtered by</span>
            {chips.map((c) => <span key={c.key} className="chip chipon" data-testid="active-chip">{c.name}<button type="button" aria-label={`Remove filter ${c.name}`} onClick={c.rm}>{"×"}</button></span>)}
            <button type="button" className="chip" data-testid="clear-all" onClick={() => setFilters(NO_FILTERS)}>Clear all</button>
          </div>
        )}
        {!loading && (
          <TimeStrip pills meaning="When it shifted" verb="Shifted" feed={feed} store={spanStore} range={range} onRange={setRange} hiddenCount={hiddenByTime} />
        )}
        {caption && (
          <div className="note sh-caption" data-testid="scope-caption">
            <span><b>My work</b> = anything you took out yourself, and your own documents and ideas. <b>Whole library</b> shows every shift, including ones that do not touch your work.</span>
            <button type="button" className="btn sm" data-testid="caption-ok" onClick={() => setCaption(false)}>Got it</button>
          </div>
        )}
      </div>

      <div className="sh-body" data-testid="body">
        <div className="sh-list" ref={listRef} data-testid="list">
          <div className="sh-lanes" data-sticky="1">
            <Chips big label="Which stage" value={lane} options={LANES} onPick={(v) => pickLane(v as Lane)} testid="lane" counts={counts} />
            <span className="meta" data-testid="lane-help">{LANE_HELP[lane]}</span>
          </div>
          {loading && <p className="meta" role="status" data-testid="loading">Loading...</p>}
          {!loading && rows.map((r) => r.head ? (
            <div key={"h" + r.key} className="sh-grouphead" data-testid="group-head" data-status={r.key}><span className="sh-glyph sh-solid" aria-hidden="true">{r.glyph}</span><b>{r.name}</b><span className="meta">{r.n}</span><span className="meta">{r.why}</span></div>
          ) : (
            <Card key={r.card.id} s={r.card} selected={focusId === r.card.id} onPick={() => pick(r.card.id)} act={act} ask={ask}
              canLift={r.card.tombstoneId ? (() => { const f = facts.get(r.card.tombstoneId!); return f === undefined || f === "failed" || f.mayLift === null ? undefined : f.mayLift; })() : undefined} />
          ))}
          {!loading && laneCards.length === 0 && <span className="meta" data-testid="no-cards">{filtersOn ? "Nothing matches these filters." : "Nothing is in this lane."}</span>}
          {!loading && scope === "mine" && others > 0 && (
            <button type="button" className="sh-other" data-testid="other-toggle" onClick={() => setShowOthers((v) => !v)}>
              {others} other {others === 1 ? "change doesn't" : "changes don't"} touch your work. <span>{showOthers ? "hide" : "show"}</span>
            </button>
          )}
        </div>
        <Pane s={focus} pin={pin} setPin={setPin} act={act} ask={ask} facts={focus?.tombstoneId ? facts.get(focus.tombstoneId) : undefined}
          trail={trailData ?? []} mine={mineData} docTrail={docTrailData ?? []} subject={subject} />
      </div>

      {filtOpen && (
        <FiltersDrawer all={all} view={view} draft={draft} setDraft={setDraft} returnTo={filtBtn} onClose={() => setFiltOpen(false)}
          onApply={() => { setFilters(draft); setFiltOpen(false); }} />
      )}
      {logOpen && <FullLog lines={logLines} returnTo={logBtn} onClose={() => setLogOpen(false)} />}
    </section>
  );
}

// The route's screen (routes.ts `screen`): keyed by the signed-in person, so a change of person starts from nothing.
export function RemovalsScreen({ subject, whoAnswered }: ScreenProps) {
  return <Removals key={subject ?? ""} subject={subject} ready={whoAnswered} />;
}
