// Screen: Settings (rwr-settings-shell, rwr-set-account-privacy). One frame for every setting, as the canvas draws it: a title row, the one-line
// "What the labels mean" strip, a list of sections in the canvas's order (Account and sign-in and Privacy defaults, then the registry's sections and
// Attention; Admin only when the SERVER says this person is an admin) and, for the chosen section, a pane head (title, tag chips, a Saved chip) with
// its blurb, and one row per setting - what it is, who can see it (its tag), and a control that saves as you go. The screen opens on Account.
// Nothing is kept in the browser: the account holds every value, so another browser shows the same.
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import "./settings.css";
import { Link } from "../../shell/Link";
import { TagChip } from "./TagChip";
import { Appearance } from "./Appearance";
import { Notifications } from "./Notifications";
import { Attention } from "./Attention";
import { Account } from "./Account";
import { Privacy } from "./Privacy";
import { FormatPicker } from "./FormatPicker";
import { headSays, SaveStateContext, useSaveState, type SaveStatus } from "./save-state";
import { CastCard } from "./CastCard";
import { syncAppearanceSubject } from "../../lib/appearance";
import { FailureCard, words } from "../../components/failure";
import { failureText } from "../../lib/failure-text";
import { isSubjectChanged } from "../../lib/api";
import { FROM_SCREENS, parseFixLink, useSearch } from "../../lib/fixlink";
import { replaceUrl } from "../../lib/router";
import {
  isOther, afterLost, LOST_UNSURE, settleLimit, divisorOf, fromUnit, inUnit, labelsOf, limitsText, optionsOf, valueWords, HIDDEN_SUGGESTIONS, APPEARANCE_ROWS, NOTIFY_SECTION, hasAppearance, notAppliedNote, applyPreset, checkSignedIn, guardedWrite, NOT_CONFIRMED, loadLimits, loadLog, loadSettings, numberProblem, resetGroup, resetSetting, sameWho, saveSetting, sectionsOf, show, ATTENTION_ID, blurbOf, LEGEND, paneTags, rankOf, yoursNav,
  type Who, type Loaded, type LimitGroup, type LogLine, type Section, type Setting,
} from "./settings-data";
import { readSourcesOptions } from "../research-start/start-data";
import { stateEpoch } from "../../lib/state";

// rwr-settings-subject: the read was refused because the session is no longer the person this page is for (the page's own words; nobody is named)
const SUBJECT_MOVED = "The signed-in person changed. Nothing was read.";
type Mode = { state: "loading" } | { state: "failed"; why: string } | { state: "ok"; data: Loaded };

// the highest a number field takes: the registry's max, or the admin's ceiling when that is lower
const maxOf = (r: Setting): number | undefined => {
  const hi = [r.validation?.max, r.ceiling].filter((x): x is number => typeof x === "number");
  return hi.length ? Math.min(...hi) : undefined;
};

type Status = { kind: "idle" } | { kind: "saving" } | { kind: "saved" } | { kind: "error"; message: string };
const statusOf = (s: Status): SaveStatus => (s.kind === "error" ? "refused" : s.kind);

// The control for one setting. A text or number field saves when you leave it or press Enter; a switch and a choice save
// at once. A value the server refuses is shown with the server's own words and the field goes back to what is stored.
// `epoch` reads which person this screen is for right now: a save answer that lands after the person changed is dropped
// (the earlier person's value is never shown to the next one).
// rwr-research-sources: `lock` is the plain reason a setting cannot be changed right now (research.sources_default while an
// admin has community sources switched off); the control is disabled and the reason is shown.
// rwr-suggest-key: `who` reads the person this screen is for right now (the turn, the state epoch and the subject). A save is judged for the person who
// clicked: before it is sent (against the server's own answer to "who is signed in") and before each thing its answer would change.
function Field({ row, onRow, onStale, who, lock = null }: { row: Setting; onRow: (r: Setting) => void; onStale: () => void; who: () => Who; lock?: string | null }) {
  const id = useId();
  const effective = row.is_default ? row.default : row.value;
  const isNum = row.type === "integer" || row.type === "number";
  const labels = labelsOf(row);
  const options = optionsOf(row);
  // what the box shows: a number in the unit the person reads (minutes, not milliseconds); a labelled special (0 = Never) is a choice of its own, so the box is empty
  const draftOf = (v: unknown) => (v === null || v === undefined ? "" : isNum && typeof v === "number" ? (labels[String(v)] ? "" : String(inUnit(row, v))) : String(v));
  const [draft, setDraft] = useState(draftOf(effective));
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const editable = row.editable && ["boolean", "integer", "number", "time", "enum", "string"].includes(row.type);
  useSaveState(statusOf(status));

  // the stored value changed under us (a reload, a save): the field shows it
  useEffect(() => {
    setDraft(draftOf(effective));
  }, [row.version, row.is_default]); // eslint-disable-line react-hooks/exhaustive-deps

  const apply = useCallback(async (run: () => Promise<Awaited<ReturnType<typeof saveSetting>>>, wanted: { reset: true } | { value: unknown }) => {
    setStatus({ kind: "saving" });
    const w = who();
    const c = await checkSignedIn(w, who);
    // another person is on the page than the one who clicked: nothing is sent, nothing is shown of it, and the page reads the settings of whoever is there
    if (c === "other") { setStatus({ kind: "idle" }); onStale(); return; }
    if (c === "unknown") { setStatus({ kind: "error", message: "Not saved: could not confirm who is signed in. Nothing was changed." }); return; }
    const r = await run();
    if (!sameWho(w, who())) { setStatus({ kind: "idle" }); onStale(); return; } // the person changed while this was in flight: nothing of it is shown, and the page reads again
    if (isOther(r)) { setStatus({ kind: "idle" }); onStale(); return; } // rwr-settings-subject: the server said the session is someone else's: nothing was written, the page reads again
    if (r.ok) {
      onRow(r.row);
      setStatus({ kind: "saved" });
    } else if (r.status === 409) {
      setStatus({ kind: "error", message: "Changed on another browser. Showing the latest value." });
      onStale();
    } else if (r.lost) {
      // the answer was lost: read the row again, then say what it shows (settings-data afterLost); the box still says "saving" meanwhile
      const t = await afterLost(row, wanted, w, who);
      if (t.kind === "other") { setStatus({ kind: "idle" }); onStale(); return; }
      if (t.kind === "saved") { onRow(t.row); setStatus({ kind: "saved" }); }
      else if (t.kind === "stale") { setStatus({ kind: "error", message: "Changed on another browser. Showing the latest value." }); onStale(); }
      else if (t.kind === "refused") { setStatus({ kind: "error", message: `Not saved: ${r.message}` }); setDraft(draftOf(effective)); }
      else setStatus({ kind: "error", message: LOST_UNSURE });
    } else {
      setStatus({ kind: "error", message: `Not saved: ${r.message}` });
      setDraft(draftOf(effective));
    }
  }, [effective, onRow, onStale, row, who]);

  const save = (value: unknown) => void apply(() => saveSetting(row, value, who().subject), { value });
  const reset = () => void apply(() => resetSetting(row, who().subject), { reset: true });
  const busy = status.kind === "saving";

  const commit = () => {
    if (busy) return;
    const t = draft.trim();
    if (t === draftOf(effective)) return;
    if (t === "") { if (!row.is_default) reset(); else setDraft(""); return; }
    if (isNum) {
      const typed = Number(t);
      if (!Number.isFinite(typed)) { setStatus({ kind: "error", message: "Not saved: enter a number." }); return; }
      // the box holds the unit the person reads; the account holds the stored number (minutes -> milliseconds)
      const n = fromUnit(row, typed);
      // the server's own rules, in its words, before anything is sent (it judges again, and its answer is the one that counts)
      const why = numberProblem(row, n);
      if (why) { setStatus({ kind: "error", message: `Not saved: ${row.key}: ${why}` }); setDraft(draftOf(effective)); return; }
      save(n);
    } else save(t);
  };
  const onKey = (e: React.KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); commit(); } };

  // a fixed set of choices is a radio group (segmented), never a native <select> (one-picker rule); `wide` rows put it under the label
  const seg = (choices: Array<{ v: string; text: string; on: boolean; pick: () => void; odd?: boolean }>) => (
    <div role="radiogroup" aria-labelledby={id + "-l"} className="seg" data-testid="control">
      {choices.map((c) => (
        <label key={c.v || "default"} className={"seg-o" + (c.on ? " on" : "")} data-testid={c.odd ? "not-in-list" : undefined}>
          <input type="radio" name={id} value={c.v} checked={c.on} disabled={busy || !!lock} onChange={c.pick} />
          <span>{c.text}</span>
        </label>
      ))}
    </div>
  );
  let wide = false;
  let notInList = false;
  let control: React.ReactNode;
  if (!editable) {
    control = <span className="ro" data-testid="readonly">{valueWords(row, effective)}{row.is_default ? " (default)" : ""}</span>;
  } else if (row.type === "boolean") {
    control = (
      <input id={id} type="checkbox" checked={effective === true} disabled={busy} data-testid="control"
        onChange={(e) => save(e.target.checked)} />
    );
  } else if (row.type === "enum") {
    const tokens = Array.isArray(row.validation?.enum) ? (row.validation.enum as string[]) : [];
    // the checked word is the one in force (the default when nothing is stored): the artboard draws no separate "Default" chip; "Back to default" and the line under the words say it
    const chosen = effective === null || effective === undefined ? "" : String(effective);
    notInList = chosen !== "" && !tokens.includes(chosen);
    wide = true;
    control = seg([
      // a stored value the labels do not know (an old token) still shows, as itself, and is the checked choice until another is picked
      ...(notInList ? [{ v: chosen, text: `${chosen} (not in the list)`, on: true, pick: () => save(chosen), odd: true }] : []),
      ...tokens.map((o) => ({ v: o, text: labels[o] ?? o, on: chosen === o, pick: () => save(o) })),
    ]);
  } else if (isNum && options.length > 0) {
    // the registry names the only numbers this one takes: they are the choices, in the unit the person reads, never a bare box
    const cur = typeof effective === "number" ? effective : null;
    notInList = cur !== null && !options.includes(cur);
    wide = true;
    control = seg([
      ...(notInList && cur !== null ? [{ v: String(cur), text: `${valueWords(row, cur)} (not in the list)`, on: true, pick: () => save(cur), odd: true }] : []),
      ...options.map((o) => ({ v: String(o), text: valueWords(row, o), on: cur === o, pick: () => save(o) })),
    ]);
  } else if (row.type === "string" && row.validation?.picker === "podcast_format") {
    wide = true;
    control = <FormatPicker value={row.is_default ? null : String(row.value)} labelledBy={id + "-l"} disabled={busy} who={who} onPick={(v) => save(v)} />;
  } else if (isNum) {
    // no choice list: a field in the unit the person reads, with its unit and limits beside it; a labelled special (0 = Never) is a choice of its own
    const specials = Object.keys(labels).filter((k) => Number.isFinite(Number(k)));
    const limits = limitsText(row);
    const lo = typeof row.validation?.min === "number" ? inUnit(row, row.validation.min) : undefined;
    const hiRaw = maxOf(row);
    control = (
      <div className="numctl">
        {specials.length > 0 && (
          <div role="radiogroup" aria-label={row.label + ": special values"} className="seg" data-testid="specials">
            {specials.map((k) => (
              <label key={k} className={"seg-o" + (effective === Number(k) ? " on" : "")}>
                <input type="radio" name={id} value={k} checked={effective === Number(k)} disabled={busy} onChange={() => save(Number(k))} />
                <span>{labels[k]}</span>
              </label>
            ))}
          </div>
        )}
        <span className="numrow">
          <input id={id} data-testid="control" disabled={busy} type="number" aria-describedby={id + "-u"}
            min={lo} max={hiRaw === undefined ? undefined : inUnit(row, hiRaw)} step={row.type === "number" || divisorOf(row) !== 1 ? "any" : undefined}
            value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={onKey} />
          <span className="unit" id={id + "-u"} data-testid={"unit-" + row.key}>{limits ?? row.unit ?? ""}</span>
        </span>
      </div>
    );
  } else {
    control = (
      <input id={id} data-testid="control" disabled={busy}
        type={row.type === "time" ? "time" : "text"}
        maxLength={row.type === "string" ? (row.validation?.max_len as number | undefined) ?? 200 : undefined}
        value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={onKey} />
    );
  }

  return (
    <div className={"srow" + (wide ? " wide" : "")} data-testid={"setting-" + row.key} data-key={row.key}>
      <div className="s-main">
        <span className="s-head"><label className="s-label" id={id + "-l"} htmlFor={editable && !wide ? id : undefined}>{row.label}</label>{wide && <TagChip tag={row.tag} />}</span>
        {row.help && <p className="meta">{row.help}</p>}
        {notAppliedNote(row) && <p className="meta not-applied" data-testid={"notapplied-" + row.key}>{notAppliedNote(row)}</p>}
        {lock && <p className="meta" data-testid={"locked-" + row.key}>{lock}</p>}
        {notInList && <p className="meta not-applied" data-testid={"notinlist-" + row.key}>The saved value, {valueWords(row, row.value)}, is not one of the choices. Pick one to change it.</p>}
        <p className="meta">{row.is_default ? `Using the default: ${valueWords(row, row.default)}` : (row.tier === "admin" ? "Set by an admin" : "Set by you")}</p>
        {typeof row.ceiling === "number" && (
          <p className="meta" data-testid={"ceiling-" + row.key}>
            Highest allowed: {valueWords(row, row.ceiling)}{row.ceiling_phrase ? ` (${row.ceiling_phrase})` : ""}.
            {!row.is_default && typeof row.value === "number" && row.value > row.ceiling ? ` Your saved value is above it, so you are asked above ${valueWords(row, row.ceiling)}.` : ""}
          </p>
        )}
      </div>
      <div className="s-side">
        {!wide && <TagChip tag={row.tag} />}
        <div className="s-ctl">{control}</div>
        <div className="s-state">
          <span role="status" aria-live="polite" className="saved" data-testid={"saved-" + row.key}>
            {status.kind === "saving" ? "Saving..." : status.kind === "saved" ? "Saved" : ""}
          </span>
          {status.kind === "error" && <span role="alert" className="err" data-testid={"error-" + row.key}>{status.message}</span>}
          {editable && !row.is_default && !busy && <button type="button" className="link" onClick={reset}>Back to default</button>}
        </div>
      </div>
    </div>
  );
}

// Hidden suggestions are app state (a list of identifiers the Library writes as you hide things); here a person sees how many are
// hidden and can show them all again. The count is the stored list's length, never its contents.
function HiddenSuggestions({ row, onRow, onStale, who }: { row: Setting; onRow: (r: Setting) => void; onStale: () => void; who: () => Who }) {
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  useSaveState(statusOf(status));
  const n = row.is_default || !Array.isArray(row.value) ? 0 : row.value.length;
  const showAgain = async () => {
    setStatus({ kind: "saving" });
    // judged for the person who clicked (rwr-settings-guards-r2): whoami before the write, the page again after it
    const w0 = who();
    const g = await guardedWrite(w0, who, () => resetSetting(row, w0.subject));
    if (g.kind === "other") { setStatus({ kind: "idle" }); onStale(); return; }
    if (g.kind === "unknown") { setStatus({ kind: "error", message: NOT_CONFIRMED }); return; }
    const r = g.value;
    if (r.ok) { onRow(r.row); setStatus({ kind: "saved" }); }
    else if (r.status === 409) { setStatus({ kind: "error", message: "Changed on another browser. Showing the latest value." }); onStale(); }
    else if (r.lost) {
      const t = await afterLost(row, { reset: true }, w0, who);
      if (t.kind === "other") { setStatus({ kind: "idle" }); onStale(); }
      else if (t.kind === "saved") { onRow(t.row); setStatus({ kind: "saved" }); }
      else if (t.kind === "stale") { setStatus({ kind: "error", message: "Changed on another browser. Showing the latest value." }); onStale(); }
      else if (t.kind === "refused") setStatus({ kind: "error", message: `Not saved: ${r.message}` });
      else setStatus({ kind: "error", message: LOST_UNSURE });
    }
    else setStatus({ kind: "error", message: `Not saved: ${r.message}` });
  };
  return (
    <div className="srow" data-testid={"setting-" + row.key} data-key={row.key}>
      <div className="s-main">
        <span className="s-label">{row.label}</span>
        {notAppliedNote(row) && <p className="meta not-applied" data-testid={"notapplied-" + row.key}>{notAppliedNote(row)}</p>}
        <p className="meta" data-testid="hidden-count">{n === 0 ? "None hidden." : `${n} hidden.`}</p>
      </div>
      <div className="s-side">
        <TagChip tag={row.tag} />
        <div className="s-ctl">
          <button type="button" disabled={n === 0 || status.kind === "saving"} onClick={() => void showAgain()} data-testid="hidden-show-again">Show them again</button>
        </div>
        <div className="s-state">
          <span role="status" aria-live="polite" className="saved" data-testid={"saved-" + row.key}>{status.kind === "saved" ? "Saved" : ""}</span>
          {status.kind === "error" && <span role="alert" className="err" data-testid={"error-" + row.key}>{status.message}</span>}
        </div>
      </div>
    </div>
  );
}

const when = (t: string) => t.replace("T", " ").replace(/(\.\d+)?(Z|[+-]\d{2}(:?\d{2})?)?$/, "");
const showValue = (v: unknown) => (v === null || v === undefined ? "nothing stored" : String(v));

// Admin only: the research limits as named presets, never a number typed in. Each group (how big a run is, how strict it is about
// evidence, how claims are filed) is a set of radio choices; the server writes the preset's values inside their fixed ranges and
// logs the change (who, what, old, new). A person change while a call is in flight drops its answer (epoch).
function LimitsPanel({ epoch, who, onStale }: { epoch: () => number; who: () => Who; onStale: () => void }) {
  const [groups, setGroups] = useState<LimitGroup[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [moved, setMoved] = useState(false); // rwr-callers-subject: a read answered subject_changed ("other"): a sentence that names nobody, not a failure
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<Record<string, string>>({});
  const said = Object.values(msg);
  useSaveState(busy ? "saving" : said.some((x) => x && x !== "Saved") ? "refused" : said.includes("Saved") ? "saved" : "idle");
  const [confirming, setConfirming] = useState<string | null>(null); // the group whose "back to the deployed defaults" awaits a yes (one at a time, keyed by group)
  const [log, setLog] = useState<LogLine[] | null>(null);
  const [logFailed, setLogFailed] = useState(false);
  const [logMoved, setLogMoved] = useState(false);

  const load = useCallback(() => {
    const mine = epoch();
    setFailed(false); setMoved(false);
    loadLimits(who().subject).then((g) => { if (mine === epoch()) setGroups(g); }, (e) => { if (mine !== epoch()) return; if (isSubjectChanged(e)) setMoved(true); else setFailed(true); });
  }, [epoch, who]);
  useEffect(() => { load(); }, [load]);

  const run = async (g: LimitGroup, preset: string | null) => {
    if (busy) return;
    setBusy(g.group);
    setMsg((m) => ({ ...m, [g.group]: "" }));
    // judged for the person who clicked (rwr-settings-guards-r2): whoami before the write, the page again after it
    const click = who(); // the person who clicked: the write carries THEIR subject (a later who() may already name someone else)
    const w = await guardedWrite(click, who, () => (preset === null ? resetGroup(g.group, click.subject) : applyPreset(g.group, preset, click.subject)));
    setBusy(null);
    if (w.kind === "other") { setMsg((m) => ({ ...m, [g.group]: "" })); onStale(); return; } // the person changed: nothing of this answer is shown, the page reads again
    if (w.kind === "unknown") { setMsg((m) => ({ ...m, [g.group]: NOT_CONFIRMED })); return; }
    const r = w.value;
    if (r.ok) {
      setGroups((all) => (all ?? []).map((x) => (x.group === g.group ? r.group : x)));
      setMsg((m) => ({ ...m, [g.group]: "Saved" }));
      if (log !== null) showLog();
    } else if (r.lost) {
      // the answer was lost: read the groups again, then say what they show (settings-data settleLimit); the group keeps its busy state meanwhile
      setBusy(g.group);
      const t = await settleLimit(g, preset, click.subject);
      setBusy(null);
      if (!sameWho(click, who())) { setMsg((m) => ({ ...m, [g.group]: "" })); onStale(); return; }
      if (t.kind === "landed") {
        setGroups((all) => (all ?? []).map((x) => (x.group === g.group ? t.group : x)));
        setMsg((m) => ({ ...m, [g.group]: "Saved" }));
        if (log !== null) showLog();
      } else if (t.kind === "changed") { setGroups((all) => (all ?? []).map((x) => (x.group === g.group ? t.group : x))); setMsg((m) => ({ ...m, [g.group]: "Changed on another browser. Showing the latest value." })); }
      else if (t.kind === "not-landed") setMsg((m) => ({ ...m, [g.group]: `Not saved: ${r.message}` }));
      else setMsg((m) => ({ ...m, [g.group]: LOST_UNSURE }));
    } else setMsg((m) => ({ ...m, [g.group]: `Not saved: ${r.message}` }));
  };
  const showLog = () => {
    const mine = epoch();
    setLogFailed(false); setLogMoved(false);
    loadLog(who().subject).then((l) => { if (mine === epoch()) setLog(l); }, (e) => { if (mine !== epoch()) return; if (isSubjectChanged(e)) setLogMoved(true); else setLogFailed(true); });
  };
  const label = (k: string) => (groups ?? []).flatMap((g) => g.values).find((v) => v.key === k)?.label ?? k;

  if (moved) return <p className="meta" role="status" data-testid="limits-moved">{SUBJECT_MOVED} <button type="button" onClick={load}>Try again</button></p>;
  if (failed) return <p className="meta" data-testid="limits-failed">Could not load the research limits. <button type="button" onClick={load}>Try again</button></p>;
  if (groups === null) return <p className="meta" role="status" data-testid="limits-loading">Loading the research limits...</p>;
  return (
    <div data-testid="limits">
      <p className="meta">These are the dials of every research run and of the curator, for everyone. Pick a preset; every change is written to the log below.</p>
      {groups.map((g) => (
        <div className="srow limits-group" key={g.group} data-testid={"limits-" + g.group} data-current={g.current}>
          <div className="s-main">
            <span className="s-label" id={"lg-" + g.group}>{g.label}</span>
            <p className="meta">{g.help}</p>
            <p className="meta" data-testid={"limits-now-" + g.group}>
              {g.current === "custom" ? "In force: values no preset names (a custom setting)." : `In force: ${g.presets.find((p) => p.preset === g.current)?.label ?? g.current}.`}
              {" "}{g.values.map((v) => `${v.label}: ${show(v.value)}${v.is_default ? " (deployed default)" : ""}`).join("; ")}
            </p>
          </div>
          <div className="s-side">
            <TagChip tag="admin_all" />
            <div className="s-ctl">
              <div role="radiogroup" aria-labelledby={"lg-" + g.group} className="seg" data-testid={"limits-choice-" + g.group}>
                {g.presets.map((p) => (
                  <label key={p.preset} className={"seg-o" + (g.current === p.preset ? " on" : "")} title={p.help}>
                    <input type="radio" name={"lg-" + g.group} value={p.preset} checked={g.current === p.preset} disabled={busy !== null}
                      onChange={() => void run(g, p.preset)} data-testid={`preset-${g.group}-${p.preset}`} />
                    <span>{p.label}</span>
                  </label>
                ))}
              </div>
            </div>
            <div className="s-state">
              <span role="status" aria-live="polite" className="saved" data-testid={"limits-saved-" + g.group}>{msg[g.group] === "Saved" ? "Saved" : ""}</span>
              {msg[g.group] && msg[g.group] !== "Saved" && <span role="alert" className="err" data-testid={"limits-error-" + g.group}>{msg[g.group]}</span>}
              <button type="button" className="link" disabled={busy !== null} onClick={() => setConfirming(g.group)} data-testid={"limits-reset-" + g.group}>Back to the deployed defaults</button>
              {confirming === g.group && (
                <span role="alertdialog" aria-label={"Put " + g.label + " back"} data-testid={"limits-confirm-" + g.group}>
                  <span className="meta">Put &ldquo;{g.label}&rdquo; back to the deployed defaults for everyone?</span>{" "}
                  <button type="button" disabled={busy !== null} onClick={() => { setConfirming(null); void run(g, null); }} data-testid={"limits-confirm-yes-" + g.group}>Yes, put back</button>{" "}
                  <button type="button" onClick={() => setConfirming(null)} data-testid={"limits-confirm-no-" + g.group}>Cancel</button>
                </span>
              )}
            </div>
          </div>
        </div>
      ))}
      <div className="srow" data-testid="limits-log">
        <div className="s-main">
          <span className="s-label">Who changed what</span>
          {logMoved && <p className="meta" role="status" data-testid="log-moved">{SUBJECT_MOVED} <button type="button" onClick={showLog}>Try again</button></p>}
          {log === null && !logFailed && !logMoved && <p className="meta"><button type="button" onClick={showLog} data-testid="log-show">Show the latest changes</button></p>}
          {logFailed && <p className="meta" role="alert" data-testid="log-failed">Could not read the log. <button type="button" onClick={showLog}>Try again</button></p>}
          {log !== null && log.length === 0 && <p className="meta" data-testid="log-empty">No change has been made yet.</p>}
          {log !== null && log.length > 0 && (
            <ul className="log" data-testid="log-list">
              {log.map((l) => (
                <li key={l.id} data-testid="log-line">
                  {when(l.at)}: {l.actor} {l.action === "clear" ? "went back to the deployed default for" : "set"} {label(l.key)}
                  {l.action === "clear" ? ` (was ${showValue(l.old_value)})` : `: ${showValue(l.old_value)} to ${showValue(l.new_value)}`}
                  {l.preset && l.group ? ` (preset ${l.preset})` : ""}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

// `subject` is who the shell says is on the page: the screen reads once that is known, and again for a different person
// (the earlier person's answer, if it lands late, is dropped, never shown to the next one).
export function Settings({ subject = null, whoAnswered = true }: { subject?: string | null; whoAnswered?: boolean }) {
  const [mode, setMode] = useState<Mode>({ state: "loading" });
  const [sel, setSel] = useState<string | null>(null);
  const turn = useRef(0);
  const person = useRef(0); // bumped when the signed-in person changes: an answer to a save made for the earlier one is dropped
  const epoch = useCallback(() => person.current, []);
  const subjectRef = useRef<string | null>(subject);
  subjectRef.current = subject;
  // who this screen is for at this moment: the turn (bumped when the shell hands the page to another person), the account-state epoch and the subject
  const who = useCallback((): Who => ({ turn: person.current, epoch: stateEpoch(), subject: subjectRef.current }), []);

  const load = useCallback(() => {
    const mine = ++turn.current;
    loadSettings(subjectRef.current).then(
      (data) => { if (mine === turn.current) setMode({ state: "ok", data }); },
      // rwr-settings-subject: the session is someone else's (subject_changed): nothing was read; the page's own sentence, naming nobody
      (e) => { if (mine === turn.current) setMode({ state: "failed", why: isSubjectChanged(e) ? SUBJECT_MOVED : failureText(e).message }); },
    );
  }, []);
  // the person's look is kept in lib/appearance (the shell tells it the same thing; it is idempotent)
  useEffect(() => { if (whoAnswered) syncAppearanceSubject(subject); }, [subject, whoAnswered]);
  useEffect(() => {
    if (!whoAnswered) return;
    setMode({ state: "loading" });
    setSel(null);
    load();
    return () => { turn.current++; person.current++; };
  }, [subject, whoAnswered, load]);

  const onRow = useCallback((r: Setting) => {
    setMode((m) => m.state !== "ok" ? m : {
      state: "ok",
      data: {
        ...m.data,
        user: m.data.user.map((s) => (s.key === r.key ? r : s)),
        shared: m.data.shared.map((s) => (s.key === r.key ? r : s)),
      },
    });
  }, []);

  // rwr-research-sources: whether community sources may be chosen (the admin switch), read with the page
  const [srcLock, setSrcLock] = useState<string | null>(null);
  useEffect(() => {
    let on = true;
    if (mode.state !== "ok" || !mode.data.user.some((r) => r.key === "research.sources_default")) return;
    readSourcesOptions().then((o) => { if (on) setSrcLock(o.community_allowed ? null : o.reason); });
    return () => { on = false; };
  }, [mode.state]); // eslint-disable-line react-hooks/exhaustive-deps

  const search = useSearch();
  const arrival = useMemo(() => parseFixLink(search), [search]);
  const spanelRef = useRef<HTMLDivElement>(null);
  const landed = useRef("");
  const data = mode.state === "ok" ? mode.data : null;
  const yours: Section[] = data ? sectionsOf("user", data.user) : [];
  const admins: Section[] = data && data.admin ? sectionsOf("admin", data.shared).map((s, i) => ({ s, i })).sort((a, b) => rankOf(a.s.id) - rankOf(b.s.id) || a.i - b.i).map((x) => x.s) : [];
  const all = [...yours, ...admins];
  // rwr-set-account-privacy: the "Yours" list in the canvas's order: Account, Privacy, then the registry's sections and Attention
  const nav = data ? yoursNav(yours) : [];
  const paneIds = useMemo(() => new Set([...nav.map((e) => e.id), ...admins.map((s) => s.id)]), [nav.map((e) => e.id).join("|"), admins.map((s) => s.id).join("|")]); // eslint-disable-line react-hooks/exhaustive-deps
  // rwr-fix-link: until the arrival has been acted on, the pane it names is the one shown (no flash of the first pane)
  const wantPane = arrival && data !== null && landed.current !== search && paneIds.has(arrival.pane) ? arrival.pane : null;
  const shown = wantPane ?? sel;
  // the pane in view: the one chosen, else the first of the list (Account)
  const curId: string | null = data === null ? null : shown !== null && paneIds.has(shown) ? shown : nav[0]?.id ?? admins[0]?.id ?? null;
  const entry = nav.find((e) => e.id === curId) ?? null;
  const current = entry && entry.kind !== "registry" ? null : all.find((s) => s.id === curId) ?? null;
  const onAttention = entry?.kind === "attention";
  // the "Saved" chip in the pane head (the canvas's head chip): what the writers on the pane say right now (save-state.ts); nothing is kept about what happened
  const [writers, setWriters] = useState<Record<string, SaveStatus>>({});
  const reportWriter = useCallback((id: string, s: SaveStatus | null) => setWriters((m) => {
    if (s === null) { if (!(id in m)) return m; const { [id]: _gone, ...rest } = m; return rest; }
    return m[id] === s ? m : { ...m, [id]: s };
  }), []);

  // rwr-fix-link: arriving from a failure card's fix link (/settings?pane=..&row=..&from=..). The pane opens, the row is scrolled to and
  // marked (data-arrive), and the banner says where you came from. A pane or row that is not there lands on the pane (or the first one)
  // with a plain note; the key asked for is never echoed. `landed` holds the address already acted on, so a later click on another
  // pane is the person's own.
  type Landing = { state: "hit"; label: string } | { state: "note"; note: string };
  const [landing, setLanding] = useState<Landing | null>(null);
  const fromScreen = arrival?.from && Object.prototype.hasOwnProperty.call(FROM_SCREENS, arrival.from) ? FROM_SCREENS[arrival.from] : null;

  useEffect(() => {
    if (!arrival) { landed.current = ""; setLanding(null); return; }
    if (!data || landed.current === search) return;
    const paneOk = paneIds.has(arrival.pane);
    landed.current = search;
    if (paneOk) setSel(arrival.pane);
    if (!paneOk) { setLanding({ state: "note", note: "That part of Settings is not available to you, so the first one is open." }); return; }
    const key = arrival.row;
    const row = key ? all.flatMap((s) => (s.id === arrival.pane ? s.keys : [])).find((k) => k.key === key) : undefined; // Account, Privacy and Attention hold no registry row
    if (!key) setLanding({ state: "note", note: "This is the page that has the setting." });
    else if (!row) setLanding({ state: "note", note: "That setting is not on this page (it may have moved or been removed), so nothing is highlighted." });
    else setLanding({ state: "hit", label: row.label });
  }, [arrival, data, search, curId]); // eslint-disable-line react-hooks/exhaustive-deps

  // mark the row (a plain attribute: React does not own it) and scroll to it; re-marked after a save re-reads the rows
  const hitKey = landing?.state === "hit" && arrival?.row && curId === arrival.pane ? arrival.row : null;
  useEffect(() => {
    const root = spanelRef.current;
    if (!root) return;
    root.querySelectorAll("[data-arrive]").forEach((n) => n.removeAttribute("data-arrive"));
    if (!hitKey) return;
    const el = Array.from(root.querySelectorAll<HTMLElement>("[data-key]")).find((n) => n.getAttribute("data-key") === hitKey);
    if (!el) return;
    el.setAttribute("data-arrive", "true");
    if (landed.current === search) el.scrollIntoView?.({ block: "center", behavior: "auto" });
    return () => { el.removeAttribute("data-arrive"); };
  }, [hitKey, mode, curId]); // eslint-disable-line react-hooks/exhaustive-deps
  const clearArrival = () => { setLanding(null); replaceUrl("/settings"); };

  const tier = current?.tier ?? "user";
  const tags = data ? paneTags(entry, current?.keys ?? [], tier) : [];
  const blurb = curId === null ? null : blurbOf(curId) ?? (tier === "admin" && current ? "These settings are one value for everybody." : null);
  const pickId = (id: string) => setSel(id);
  const navBtn = (id: string, title: string) => (
    <li key={id}>
      <button type="button" data-testid={"sec-" + (id === ATTENTION_ID ? "attention" : id)} aria-current={curId === id ? "page" : undefined} onClick={() => pickId(id)}>{title}</button>
    </li>
  );

  return (
    <section className="screen settings" data-testid="settings" aria-labelledby="h-settings">
      <div className="set-col">
      <div className="set-title">
        <h1 id="h-settings">Settings</h1>
        <span className="meta">Your settings belong to your account. Changes save as you make them.</span>
      </div>

      <div className="card legend-strip" data-testid="stance" role="group" aria-label="What the labels mean">
        <span className="meta lg-h">What the labels mean</span>
        {LEGEND.map((l) => (
          <span className="lg" key={l.tag} data-testid={"legend-" + l.tag} title={l.means}><span className={"tag tag-" + l.tag}>{l.label}</span>{l.short}</span>
        ))}
      </div>

      {arrival && landing && (
        <div className="arrival" role="status" data-testid="arrival-banner">
          <span className="arrival-text">
            Opened from {fromScreen ? fromScreen.label : "a link"}.{" "}
            {landing.state === "hit" ? <><b>{landing.label}</b> is highlighted below. Change it, then go back and try again.</> : landing.note}
          </span>
          {fromScreen && <Link to={fromScreen.path}>Back to {fromScreen.label}</Link>}
          <button type="button" onClick={clearArrival}>{landing.state === "hit" ? "Clear highlight" : "Dismiss"}</button>
        </div>
      )}
      {mode.state === "loading" && <p className="meta" role="status" data-testid="settings-loading">Loading your settings...</p>}
      {mode.state === "failed" && (
        <div data-testid="settings-failed">
          <FailureCard what={words("Your settings could not be read.")} fixable={false} next={words("Nothing was changed. Try again; if it keeps failing, the server is not answering and an admin can see why.")}
            retryLabel={words("Try again")} details={mode.why} onRetry={async () => { setMode({ state: "loading" }); load(); }} />
        </div>
      )}

      {data && (
        <div className="frame-s">
          <nav className="snav card" aria-label="Settings sections" data-testid="snav">
            <h2 className="gh">Yours</h2>
            <ul>
              {nav.map((e) => navBtn(e.id, e.title))}
              {/* the canvas keeps these under Settings (operator 2026-12-08): their screens keep their own routes */}
              <li><Link to="/your-data" data-testid="sec-your-data">Your data</Link></li>
              <li><Link to="/cast" data-testid="sec-cast">Cast and voices</Link></li>
            </ul>
            {admins.length > 0 && (
              <>
                <h2 className="gh" data-testid="admin-heading">Admin only</h2>
                <p className="meta gh-note">Affects the whole system and every user.</p>
                <ul>{admins.map((s) => navBtn(s.id, s.title))}</ul>
              </>
            )}
          </nav>
          <SaveStateContext.Provider value={reportWriter}>
          <div className="card spanel" data-testid="spanel" aria-labelledby="h-section" ref={spanelRef}>
            <div className="pane-head">
              <h2 id="h-section" data-testid="section-title">{entry?.title ?? current?.title ?? ""}</h2>
              <span className="pane-tags" data-testid="pane-tags">{tags.map((t) => <span key={t} className={"tag tag-" + t} data-tag={t}>{LEGEND.find((l) => l.tag === t)?.label}</span>)}</span>
              <span role="status" aria-live="polite" className="saved pane-saved" data-testid="pane-saved">{headSays(Object.values(writers))}</span>
            </div>
            <div className="pane-body">
              {blurb && <p className="meta pane-blurb" data-testid="pane-blurb">{blurb}</p>}
              {entry?.kind === "account" ? (
                <Account key={subject ?? "none"} subject={subject} epoch={epoch} />
              ) : entry?.kind === "privacy" ? (
                <Privacy key={subject ?? "none"} subject={subject} epoch={epoch} />
              ) : onAttention ? (
                <Attention epoch={epoch} who={who} onStale={load} />
              ) : current ? (
                current.tier === "user" && current.section === "ui" && hasAppearance(current.keys) ? (
                  <Appearance rows={current.keys} onRow={onRow} who={who} onStale={load}>
                    {current.keys.filter((k) => !APPEARANCE_ROWS.includes(k.key)).map((k) => (
                      <Field key={k.key} row={k} onRow={onRow} onStale={load} who={who} />
                    ))}
                  </Appearance>
                ) : current.tier === "user" && current.section === NOTIFY_SECTION ? (
                  <Notifications rows={current.keys} onRow={onRow} onStale={load} who={who} />
                ) : (
                  <>
                    {/* rwr-set-pickers-r2: the artboard's "Your cast" card heads the pane that holds the starting format */}
                    {current.tier === "user" && current.keys.some((k) => k.key === "podcast.default_format") && (
                      <CastCard chosen={(() => { const r = current.keys.find((k) => k.key === "podcast.default_format"); return r && !r.is_default && typeof r.value === "string" ? r.value : null; })()} who={who} />
                    )}
                    {current.tier === "admin" && current.section === "research" && <LimitsPanel key={current.id} epoch={epoch} who={who} onStale={load} />}
                    {/* rwr-research-sources: research.community_allowed is a plain admin switch, shown beside the limits panel */}
                    {current.keys.filter((k) => !(current.tier === "admin" && current.section === "research" && k.key !== "research.community_allowed")).map((k) => (
                      k.key === HIDDEN_SUGGESTIONS
                        ? <HiddenSuggestions key={k.key} row={k} onRow={onRow} onStale={load} who={who} />
                        : <Field key={k.key} row={k} onRow={onRow} onStale={load} who={who}
                            lock={k.key === "research.sources_default" && current.tier === "user" ? srcLock : null} />
                    ))}
                  </>
                )
              ) : <p className="empty" data-testid="settings-empty">There are no settings to show yet. <Link to="/">Back to Home</Link></p>}
            </div>
          </div>
          </SaveStateContext.Provider>
        </div>
      )}
      </div>
    </section>
  );
}
