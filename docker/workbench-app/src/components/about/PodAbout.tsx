// The shared About dialog (rwr-pod-about): "Discuss it as a podcast", opened from an idea, a document, a research run or a report. It shows
// exactly what goes in (the server's preview, rwr-pod-about-api), lets the person tick or untick any claim or source, pick the scope, a focus
// line, the presenters and the length, and asks for the episode from exactly what the preview showed, nothing else.
//
// Rules this file keeps (each has a test that is red without it):
//  - ONE ordered reader (the use-list pattern): every read takes the next number, only the latest answer is kept, and leaving the dialog bumps the
//    number so an answer in flight lands nowhere. A read answered for another person (the state epoch moved) is dropped too.
//  - The request is built from the preview (`makeBody`): the scope, passage and ticked ids the preview was READ with. While a newer read is pending the
//    button is off, and while a request is going every control is off, so the choice cannot move between the preview and the send.
//  - A different person on the page (the epoch moves) closes the dialog and drops its draft; the write is preceded by the who-is-signed-in check, and
//    the epoch and the dialog being open are checked again after it, before the request is sent, and again before anything is shown.
//  - The only server meanings shown are 400, 404 and 409, as fixed sentences; any other answer, and any body, is "could not" with no words of the server's.
//  - Nothing is kept in the browser and no title goes to the page title, the address or a toast: the thing's name is shown in the dialog only.
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link } from "../../shell/Link";
import { useToast } from "../../shell/Toast";
import { stateEpoch, subscribeState } from "../../lib/state";
import { readRequests, readTeams, whoIsSignedIn, type Team } from "../../screens/podcasts/podcasts-data";
import { FailureCard, words } from "../failure";
import {
  aboutOf, AboutError, canChoose, chosenFrom, firstScope, includedKeys, isTickable, keyOf, KIND_WORDS, makeBody, makePodcast, meaningOf, minutesOf, needsPassage, oneLine, PREVIEW_SENTENCE, PREVIEW_UNSAVED,
  readPreview, SCOPES, SENTENCE, UNCHECKED, UNCONFIRMED, type AboutKind, type Asked, type Chosen, type Len, type Preview, type PreviewItem,
} from "./about-data";
import "./about.css";

export type PodAboutProps = {
  kind: AboutKind;
  id: string;
  /** the thing's name, shown in the dialog only */
  label: string;
  /** the signed-in person this dialog was opened for */
  subject: string;
  /** a document: the words the person highlighted, and the heading of the section they are in */
  highlight?: string | null;
  section?: string | null;
  /** a document: the heading name occurs more than once, so "This section" cannot say which one (the server takes the first of that name) */
  sectionRepeats?: boolean;
  /** a document: the editor holds text newer than the last save (a function is asked when each preview request is sent) (the server reads the saved file, so a highlight or section can be refused for that alone) */
  unsaved?: boolean | (() => boolean);
  onClose: () => void;
  /** after the request was accepted (the Podcasts screen reads its In progress list again) */
  onMade?: () => void;
};

type Load<T> = { state: "loading" } | { state: "failed"; status: 0 | 400 | 404 | 409; saveFirst: boolean } | { state: "ok"; data: T };

// The ordered reader: `key` says WHAT is asked; a new key, a retry and the unmount each bump the number, and only the answer that carries the
// latest number (and the epoch it was asked in) is kept. A re-read keeps the last good answer on screen while it runs.
function useOrdered<T>(read: () => Promise<T>, key: string): [Load<T>, () => void] {
  const [s, setS] = useState<Load<T>>({ state: "loading" });
  const [tries, setTries] = useState(0);
  const seq = useRef(0);
  const readRef = useRef(read);
  readRef.current = read;
  useEffect(() => {
    const my = ++seq.current;
    const epoch = stateEpoch();
    setS((x) => (x.state === "ok" ? x : { state: "loading" }));
    readRef.current().then(
      (data) => { if (my === seq.current && epoch === stateEpoch()) setS({ state: "ok", data }); },
      (e) => { if (my === seq.current && epoch === stateEpoch()) setS({ state: "failed", status: e instanceof AboutError ? meaningOf(e.status) : 0, saveFirst: e instanceof AboutError && e.saveFirst }); },
    );
    return () => { seq.current++; };
  }, [key, tries]);
  return [s, useCallback(() => setTries((n) => n + 1), [])];
}

const MARKER_WORDS: Record<string, string> = { private: "private", cloud: "cloud-readable", unreachable: "cannot be tagged" };
const nf = (n: number) => n.toLocaleString("en-US");
const askedKey = (a: Asked) => a.scope + "|" + (a.passage ?? "") + "|" + (a.scope === "chosen" ? a.chosen.map(keyOf).sort().join(",") : "");

export function PodAbout({ kind, id, label: given, subject, highlight = null, section = null, sectionRepeats = false, unsaved = false, onClose, onMade }: PodAboutProps) {
  const toast = useToast();
  const heading = useId();
  const root = useRef<HTMLDivElement>(null);
  const live = useRef(true);
  const epoch0 = useRef(stateEpoch());
  const opener = useRef<Element | null>(typeof document !== "undefined" ? document.activeElement : null);

  const scopes = SCOPES[kind];
  const passageMax = 4000;
  const usableHighlight = highlight && highlight.trim() && highlight.length <= passageMax ? highlight : null;
  const usableSection = section && section.trim() && section.length <= passageMax && !sectionRepeats ? section : null;
  const [scope, setScope] = useState(() => firstScope(kind, { highlight: usableHighlight, section: usableSection }));
  const [ticks, setTicks] = useState<Chosen[]>([]);
  const [focus, setFocus] = useState("");
  const [len, setLen] = useState<Len>({ kind: "preset", minutes: 10 });
  const [picked, setTeam] = useState(""); // the team the person chose; until they choose, the first of theirs (derived at render, never set by an effect, so the button is ready the moment the list shows)
  const [busy, setBusy] = useState(false);
  const [fail, setFail] = useState<null | { status: 0 | 400 | 404 | 409 } | { unconfirmed: true } | { unchecked: true }>(null);

  const passage = scope === "highlight" ? usableHighlight : scope === "section" ? usableSection : null;
  const asked: Asked = useMemo(() => ({ scope, passage: needsPassage(scope) ? passage : null, chosen: scope === "chosen" ? ticks : [] }), [scope, passage, ticks]);
  const key = askedKey(asked);

  // whether the editor held unsaved text is taken when each request is SENT and belongs to that request's answer: a later autosave does not change what an earlier refusal was caused by
  const [prev, reloadPrev] = useOrdered(() => {
    const unsavedNow = typeof unsaved === "function" ? unsaved() : unsaved;
    const reads = asked.scope === "highlight" || asked.scope === "section";
    return readPreview(kind, id, asked).catch((e) => { if (e instanceof AboutError) e.saveFirst = unsavedNow && reads; throw e; });
  }, key);
  const [teams] = useOrdered(readTeams, "teams");
  const pv: Preview | null = prev.state === "ok" ? prev.data : null;
  const pending = pv !== null && askedKey(pv.asked) !== key;
  const lim = pv?.limits ?? { focusChars: 300, passageChars: passageMax, chosenMax: 200, lengthMin: 3, lengthMax: 60, lengthPresets: [5, 10, 15, 25] };
  const minutes = minutesOf(len, lim);
  // the thing's name: the opener's, else the one the server's preview gave the thing (an address names a thing and no more)
  const label = given || pv?.items.find((i) => !isTickable(i))?.label || "";

  const team = teams.state === "ok" ? (teams.data.some((x) => x.id === picked) ? picked : teams.data[0]?.id ?? "") : "";

  // a different person on the page: this dialog, its draft and any answer in flight are theirs no longer
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    live.current = true;
    const off = subscribeState(() => { if (stateEpoch() !== epoch0.current) closeRef.current(); }); // (the epoch is re-checked on its own after each await below)
    return () => { live.current = false; off(); const o = opener.current as HTMLElement | null; if (o && typeof o.focus === "function" && document.contains(o)) o.focus(); };
  }, []);
  useEffect(() => { document.getElementById(heading)?.focus(); }, [heading]);

  // ---- choices
  const moved = () => setFail(null);
  const pickScope = (s: string) => {
    if (s === scope) return;
    moved();
    // from "everything" to a choice: start from what is in now, so unticking one leaves the rest
    const start = s === "chosen" && scope === "all" && pv && pv.asked.scope === "all" ? chosenFrom(pv.items, includedKeys(pv)) : [];
    if (s === "chosen") setTicks(start); // entering a choice starts it; leaving one leaves the ticks alone (nothing reads them outside Chosen, and the limit below binds Chosen only)
    setScope(s);
  };
  const tickedNow = (): Chosen[] => (scope === "chosen" ? ticks : pv && pv.asked.scope === scope ? chosenFrom(pv.items, includedKeys(pv)) : []);
  const isOn = (i: PreviewItem) => (scope === "chosen" ? ticks.some((c) => keyOf(c) === keyOf(i)) : !!pv && pv.asked.scope === scope && i.included);
  const toggle = (i: PreviewItem) => {
    if (!isTickable(i) || !canChoose(kind)) return;
    const base = tickedNow();
    const has = base.some((c) => keyOf(c) === keyOf(i));
    const keys = new Set(base.map(keyOf));
    if (has) keys.delete(keyOf(i)); else keys.add(keyOf(i));
    const next = chosenFrom(pv?.items ?? [], keys); // in the order the thing lists them, whatever order they were ticked in
    moved();
    setTicks(next);
    setScope("chosen");
  };

  // ---- the request
  // the last request we sent: its team and title, and the ids of the person's own requests that existed just BEFORE it was sent (null = that read failed).
  // A Retry takes a request as already made only when its id is not in that snapshot (and its team and title match): no clock is compared.
  const attempt = useRef<{ team: string; title: string; before: Set<string> | null } | null>(null);
  const going = useRef(false); // held, synchronously, from the first click until the answer: a second send cannot start however stale the click's closure is
  const makeRef = useRef<() => Promise<void>>(async () => {});
  const canMake = !!pv && !pending && !!team && minutes !== null && teams.state === "ok";
  const ready = canMake && !busy;
  async function make() {
    if (!canMake || !pv || going.current) return;
    going.current = true;
    try {
      const epoch = stateEpoch();
      const body = makeBody(pv, team, label, focus, minutes);
      setBusy(true); setFail(null);
      const who = await whoIsSignedIn(subject);
      if (!live.current || epoch !== stateEpoch()) return; // a different person is on the page: nothing is sent, nothing is said
      if (who === "other") { onClose(); return; }
      if (who === "unknown") { setBusy(false); setFail({ unconfirmed: true }); return; }
      let before: Set<string> | null = null;
      try { before = new Set((await readRequests()).map((r) => r.id)); } catch { before = null; }
      // the person is asked again just before the write: the page's person can change with no signal (another tab signs in), and the snapshot read took time
      const again = await whoIsSignedIn(subject);
      if (!live.current || epoch !== stateEpoch()) return;
      if (again === "other") { onClose(); return; }
      if (again === "unknown") { setBusy(false); setFail({ unconfirmed: true }); return; }
      attempt.current = { team: body.team_id, title: body.title, before };
      const out = await makePodcast(body);
      if (!live.current || epoch !== stateEpoch()) return;
      setBusy(false);
      if (!out.ok) { setFail({ status: out.status }); return; }
      toast({ message: "Podcast requested. It appears under Podcasts › In progress." });
      onMade?.();
      onClose();
    } finally { going.current = false; }
  }
  makeRef.current = make;

  // A failed request that is not a 4xx (a 5xx, a network failure) may have been made by the server. Retry first reads the person's own list: a request that was
  // not there before the attempt, of the same team and title, is taken as made (nothing is asked twice). With no snapshot, or a list that cannot be read, it asks
  // nothing and says so. The dialog stays busy (Make and Retry off) for the whole read.
  async function retryMake() {
    if (going.current) return;
    const a = attempt.current;
    if (!a) { await makeRef.current(); return; }
    const epoch = stateEpoch();
    going.current = true;
    setBusy(true);
    let made = false;
    try {
      if (!a.before) throw new Error("no snapshot");
      const before = a.before;
      const rs = await readRequests();
      made = rs.some((r) => !before.has(r.id) && r.teamId === a.team && r.title === a.title && r.state !== "failed");
    } catch {
      going.current = false;
      if (live.current && epoch === stateEpoch()) { setBusy(false); setFail({ unchecked: true }); }
      return;
    }
    going.current = false;
    if (!live.current || epoch !== stateEpoch()) return;
    if (!made) { setBusy(false); await makeRef.current(); return; }
    // taken as made: the toast and the list refresh belong to the person it was made for
    const whoNow = await whoIsSignedIn(subject);
    if (!live.current || epoch !== stateEpoch()) return;
    if (whoNow === "other") { onClose(); return; }
    if (whoNow === "unknown") { setBusy(false); setFail({ unchecked: true }); return; }
    toast({ message: "It looks like the podcast was already requested. It appears under Podcasts › In progress." });
    onMade?.();
    onClose();
  }

  // ---- keys: Escape closes (never while a request is going), Tab stays inside
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") { e.stopPropagation(); if (!busy) onClose(); return; }
    if (e.key !== "Tab" || !root.current) return;
    const f = [...root.current.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex='-1'])")].filter((x) => x.offsetParent !== null || x === document.activeElement);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && (document.activeElement === first || document.activeElement === root.current || document.activeElement?.id === heading)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };

  const groups = useMemo(() => {
    const items = pv?.items ?? [];
    return {
      head: items.filter((i) => !isTickable(i)),
      claim: items.filter((i) => i.type === "claim"),
      source: items.filter((i) => i.type === "source"),
    };
  }, [pv]);
  const total = pv ? Object.values(pv.counts).reduce((a, b) => a + b, 0) : 0;
  const def = scopes.find((s) => s.key === scope) ?? scopes[0];
  const about = aboutOf(kind, scope, label, passage);
  const scopeOk = (s: string) => !needsPassage(s) || (s === "highlight" ? !!usableHighlight : !!usableSection);
  const tickable = canChoose(kind);
  const sectionNote = (s: string) => (s === "highlight" && !usableHighlight ? (highlight && highlight.length > passageMax ? `A highlight can be at most ${nf(passageMax)} characters.` : "Highlight some text first.") : s === "section" && !usableSection ? (sectionRepeats ? "This heading cannot be told from another section's (it repeats, or it starts with #), so the one you are in cannot be picked out." : "No section heading is above where you are.") : "");

  return (
    <div className="about" data-testid="about" ref={root} onKeyDown={onKeyDown}>
      <div className="about-back" data-testid="about-back" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
        <section className="about-dlg" role="dialog" aria-modal="true" aria-labelledby={heading} data-testid="about-dialog">
          <div className="about-top">
            <h2 id={heading} tabIndex={-1} className="about-h">Discuss it as a podcast</h2>
            <button type="button" className="btn sm" data-testid="about-close" aria-label="Close" disabled={busy} onClick={onClose}>Close</button>
          </div>

          <div className="about-thing" data-testid="about-thing">
            <span className="about-kind" data-testid="about-kind">About: {about.kind}</span>
            <strong className="about-name" data-testid="about-name">{about.thing}</strong>
            <span className="meta" data-testid="about-scope-note">{def.note}</span>
          </div>

          <fieldset className="about-scopes" data-testid="about-scopes">
            <legend>Scope</legend>
            {scopes.map((s) => {
              const off = !scopeOk(s.key);
              return (
                <label key={s.key} className={"opt" + (off ? " off" : "")}>
                  <input type="radio" name="about-scope" value={s.key} checked={scope === s.key} disabled={off || busy} data-testid={"scope-" + s.key} onChange={() => pickScope(s.key)} />
                  <span>{s.label}{off && <span className="meta about-why"> ({sectionNote(s.key)})</span>}</span>
                </label>
              );
            })}
          </fieldset>

          <div className="about-goes" data-testid="about-goes" aria-busy={prev.state === "loading" || pending}>
            <div className="about-goes-head">
              <strong>Goes in</strong>
              {pv && !pending && <span className="meta" data-testid="goes-count">{nf(total)} {total === 1 ? "item" : "items"}{tickable ? " · untick anything to leave it out" : ""}</span>}
              {(prev.state === "loading" || pending) && <span className="meta" role="status" data-testid="goes-loading">Reading what goes in...</span>}
            </div>
            {prev.state === "failed" && <PreviewFailed status={prev.status} onRetry={reloadPrev} saveFirst={prev.saveFirst} />}
            {pv && (
              <div className={"about-groups" + (pending ? " stale" : "")}>
                {groups.head.length > 0 && (
                  <div className="about-group" data-testid="group-head">
                    <span className="lab">The {KIND_WORDS[kind]}</span>
                    <ul className="plain">
                      {groups.head.map((i) => (
                        <li key={keyOf(i)} className="about-item" data-testid="goes-item" data-type={i.type}>
                          <span className="about-main"><span className="about-label">{i.label || "(untitled)"}</span><span className="meta">always goes in · <Marker m={i.marker} /></span></span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {(["claim", "source"] as const).map((t) => {
                  const list = groups[t];
                  if (!list.length) return null;
                  const on = list.filter(isOn).length;
                  const all = pv.candidates[t] ?? list.length;
                  const cap = t === "claim" ? pv.limit : pv.sourcesLimit;
                  const atMax = scope === "chosen" && ticks.length >= lim.chosenMax; // the limit binds a choice, not the other scopes
                  return (
                    <div className="about-group" key={t} data-testid={"group-" + t}>
                      <span className="lab" data-testid={"group-" + t + "-count"}>{t === "claim" ? "Claims" : "Sources"} · {nf(on)} of {nf(all)}</span>
                      <ul className="plain">
                        {list.map((i) => {
                          const checked = isOn(i);
                          return (
                            <li key={keyOf(i)} className="about-item" data-testid="goes-item" data-type={i.type} data-on={checked ? "yes" : "no"}>
                              <label className="about-tick">
                                <input type="checkbox" className="tkb" checked={checked} disabled={!tickable || busy || (!checked && atMax)} data-testid={"tick-" + t} onChange={() => toggle(i)} />
                                <span className="about-main"><span className="about-label">{i.label || "(untitled)"}</span><span className="meta"><Marker m={i.marker} /></span></span>
                              </label>
                            </li>
                          );
                        })}
                      </ul>
                      {all > list.length && <p className="meta" data-testid={"cut-" + t}>Showing the first {nf(cap)} of {nf(all)} {t === "claim" ? "claims" : "sources"}: the rest cannot be chosen here.</p>}
                    </div>
                  );
                })}
                {groups.claim.length === 0 && groups.source.length === 0 && <p className="meta" data-testid="goes-only-thing">Nothing else goes in{tickable ? ": this has no claims or sources to add" : ""}.</p>}
                {tickable && ticks.length >= lim.chosenMax && scope === "chosen" && <p className="meta" data-testid="goes-max">You can choose at most {nf(lim.chosenMax)} items.</p>}
                <p className="meta" data-testid="goes-chars">{nf(pv.textChars)} characters of text go in.</p>
                {pv.textClipped && <p className="note-err" role="status" data-testid="goes-clipped">That is more than one episode can hold{pv.leftOut > 0 ? `: ${nf(pv.leftOut)} ${pv.leftOut === 1 ? "item" : "items"} you ticked ${pv.leftOut === 1 ? "does" : "do"} not fit and ${pv.leftOut === 1 ? "is" : "are"} left out` : ": the text is cut"}.</p>}
              </div>
            )}
          </div>

          <div className="f about-focus">
            <label htmlFor={heading + "-focus"} className="pc-label">Focus</label>
            <input id={heading + "-focus"} type="text" value={focus} placeholder="What do you want out of it?" maxLength={lim.focusChars} autoComplete="off" data-testid="about-focus" disabled={busy}
              onChange={(e) => { moved(); setFocus(oneLine(e.target.value, lim.focusChars)); }} />
            <span className="meta">One line, at most {nf(lim.focusChars)} characters ({nf(focus.length)} used). It steers the talk; it does not add or remove anything above.</span>
          </div>

          <div className="about-team" data-testid="about-teams" role="radiogroup" aria-labelledby={heading + "-team"}>
            <span className="meta" id={heading + "-team"}>Presenters (your teams, set up in Settings under Cast and voices)</span>
            {teams.state === "loading" && <p className="meta" role="status">Loading your teams...</p>}
            {teams.state === "failed" && <p className="meta" data-testid="about-teams-failed">Could not load your teams.</p>}
            {teams.state === "ok" && teams.data.length === 0 && (
              <p className="empty" data-testid="about-no-team">You have no team yet. <Link to="/cast">Set one up in Cast and voices</Link>, then come back.</p>
            )}
            {teams.state === "ok" && teams.data.map((t: Team) => (
              <label key={t.id} className={"about-card" + (team === t.id ? " on" : "")}>
                <input type="radio" name="about-team" checked={team === t.id} disabled={busy} data-testid="about-team" onChange={() => { moved(); setTeam(t.id); }} />
                <span className="about-main"><b>{t.name}</b>{t.who && <span className="meta" data-testid="about-team-who">{t.who}</span>}</span>
              </label>
            ))}
          </div>

          <fieldset className="about-len" data-testid="about-length">
            <legend className="meta">Length</legend>
            {lim.lengthPresets.map((m) => (
              <label key={m} className="opt"><input type="radio" name="about-len" checked={len.kind === "preset" && len.minutes === m} disabled={busy} data-testid={"len-" + m}
                onChange={() => { moved(); setLen({ kind: "preset", minutes: m }); }} />{m} min</label>
            ))}
            <label className="opt"><input type="radio" name="about-len" checked={len.kind === "custom"} disabled={busy} data-testid="len-custom"
              onChange={() => { moved(); setLen({ kind: "custom", text: "" }); }} />Custom</label>
            {len.kind === "custom" && (
              <span className="about-custom">
                <label htmlFor={heading + "-min"} className="meta">Minutes</label>
                <input id={heading + "-min"} type="text" inputMode="numeric" value={len.text} maxLength={3} autoComplete="off" data-testid="len-custom-text" aria-invalid={minutes === null} disabled={busy}
                  onChange={(e) => { moved(); setLen({ kind: "custom", text: e.target.value.replace(/\D/g, "").slice(0, 3) }); }} />
                <span className={"meta" + (minutes === null ? " bad" : "")} data-testid="len-custom-note">A whole number from {lim.lengthMin} to {lim.lengthMax}.</span>
              </span>
            )}
          </fieldset>
          <span className="meta" data-testid="about-private">Made on the local voice server. It stays private to you until you share it.</span>

          {fail && "unconfirmed" in fail && <p className="note-err" role="alert" data-testid="about-unconfirmed">{UNCONFIRMED}</p>}
          {fail && "unchecked" in fail && <p className="note-err" role="alert" data-testid="about-unchecked">{UNCHECKED}</p>}
          {fail && "status" in fail && fail.status !== 0 && <p className="note-err" role="alert" data-testid="about-fail">{SENTENCE[fail.status]}</p>}
          {fail && "status" in fail && fail.status === 0 && (
            <FailureCard testid="about-failure" what={words("The episode could not be asked for.")} fixable={false}
              next={words("The request may or may not have reached the server. Retry first looks in Podcasts › In progress, and asks again only if the episode is not there.")} onRetry={async () => { await retryMake(); }} />
          )}

          <div className="about-foot">
            <button type="button" className="btn pri" data-testid="about-make" disabled={!ready} onClick={() => void make()}>{busy ? "Asking..." : "Make podcast"}</button>
            <button type="button" className="btn" data-testid="about-cancel" disabled={busy} onClick={onClose}>Cancel</button>
            <span className="meta about-after" data-testid="about-after">It appears under <Link to="/podcasts" onClick={() => { if (!busy) onClose(); }}>Podcasts › In progress</Link>.</span>
          </div>
        </section>
      </div>
    </div>
  );
}

function Marker({ m }: { m: string }) {
  return <span className="about-mark" data-testid="goes-marker" data-marker={m}>{MARKER_WORDS[m] ?? "private"}</span>;
}

function PreviewFailed({ status, onRetry, saveFirst }: { status: 0 | 400 | 404 | 409; onRetry: () => void; saveFirst: boolean }) {
  if (status !== 0) {
    return <p className="note-err" role="alert" data-testid="goes-failed-said">{status === 400 && saveFirst ? PREVIEW_UNSAVED : PREVIEW_SENTENCE[status]}</p>;
  }
  return (
    <FailureCard testid="goes-failed" what={words("What goes in could not be read.")} fixable={false}
      next={words("Nothing was changed. Retry reads it again.")} onRetry={async () => { onRetry(); }} />
  );
}
