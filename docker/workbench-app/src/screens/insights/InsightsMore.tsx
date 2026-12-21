// Library > Insights, part B (rwr-ins-ui-b): the cards beside the interests.
//   middle column  Next to your interests (suggestions), Drifting away ("Pick it back up")
//   right column   What shifted in your interests, Your inlets vs your interests, Edges warming up (suggestions)
// Drawn only while tracking is on (the parent), so nothing here is read before the person said yes. "Suggestions off" (Settings > Library) removes
// Next to your interests and Edges warming up completely: no heading, no empty block, and no read of either. Every link carries an opaque reference
// (a topic, an id), never a title; a title is only ever drawn from the person's own lists in memory. Every read has its own R4 card.
import { useEffect, useRef, useState } from "react";
import { Link } from "../../shell/Link";
import { FailureCard, settingsHref, words } from "../../components/failure";
import type { Range } from "../../lib/timeline";
import { failureLines, nameSources, points } from "./insights-data";
import {
  SUGGESTIONS_KEY, discoverHref, pairKey, readAdjacent, readDrifting, readInlets, readShifted, readSuggestionsOn, readWarming, researchHref, resumeHref, saveForReading, startIdea, PersonChanged, CheckFailed, whoNow, type Who,
  type Drift, type NewSinceView, type Pair,
} from "./insights-b-data";
import { Failed, useSlot } from "./slot";
import { isSubjectChanged } from "../../lib/api";

type Name = (topic: string) => string;
const SETTINGS_LIBRARY = settingsHref({ pane: "library", row: SUGGESTIONS_KEY, from: "library" });
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// ── the switch: Settings > Library "Show suggestions" ──
export function useSuggestions(enabled: boolean, version: number) {
  // rwr-callers-subject: the server says the session is someone else's (412 subject_changed): "other", not a failure. Nothing was read, so nothing is
  // suggested (null = not known, as while it loads) and no card says the server is not answering; the shell hands the page to the new person.
  return useSlot<boolean | null>(() => readSuggestionsOn().catch((e) => { if (isSubjectChanged(e)) return null; throw e; }), [version], enabled);
}

const LAST: Record<string, string> = { open: "opened it", minutes: "read it", cite: "cited it", search: "searched for it", research: "researched it", discuss: "discussed it", save: "saved it" };
const daysAgoText = (n: number) => (n <= 0 ? "today" : n === 1 ? "yesterday" : `${n} days ago`);
const SINCE_NA: Record<string, string> = {
  no_library_mapping: "Nothing in the library can be compared for this kind of topic.",
  not_openable: "This is not something you can open from here, so nothing is compared.",
  no_last_action: "There is no last action to compare with.",
};
export function sinceText(s: NewSinceView): string {
  if (!s.available) return SINCE_NA[s.reason ?? ""] ?? "Nothing can be compared for this topic.";
  const parts: string[] = [];
  if (s.newSources) parts.push(plural(s.newSources, "new source", "new sources"));
  if (s.newClaims) parts.push(plural(s.newClaims, "new claim", "new claims"));
  if (s.contested) parts.push(plural(s.contested, "claim contested", "claims contested"));
  if (s.merged) parts.push(plural(s.merged, "claim grown", "claims grown"));
  if (s.updated) parts.push(plural(s.updated, "source updated", "sources updated"));
  return parts.length ? parts.join(" · ") : "Nothing new in the library since.";
}

// ── middle column ──
export function MiddleColumn({ range, version, suggestions, name, refreshNames }: { range: Range | null; version: number; suggestions: boolean | null; name: Name; refreshNames: () => void }) {
  return (
    <div className="ins-mid" data-testid="ins-mid">
      {suggestions === true && <NextToCard version={version} name={name} refreshNames={refreshNames} />}
      <DriftingCard range={range} version={version} name={name} />
    </div>
  );
}

function NextToCard({ version, name, refreshNames }: { version: number; name: Name; refreshNames: () => void }) {
  const [slot, retry] = useSlot(readAdjacent, [version]);
  const ids = slot.state === "ready" ? slot.data.suggestions.map((s) => s.sourceId).join(",") : "";
  useEffect(() => { if (ids) void nameSources(ids.split(",")).then(refreshNames); }, [ids]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <section className="card ins-card" aria-labelledby="ins-next-h" data-testid="ins-next">
      <h2 id="ins-next-h" className="lab">Next to your interests, not explored yet</h2>
      <p className="meta">Sources in the library beside your top interests that you have not touched yet.</p>
      {slot.state === "loading" ? <p className="meta" role="status">Looking next to your interests.</p>
        : slot.state === "failed" ? <Failed id="ins-next-failed" which="adjacent" lines={slot.lines} onRetry={retry} />
          : slot.data.suggestions.length === 0 ? <p className="meta" data-testid="ins-next-empty">Nothing next to your interests that you have not touched yet.</p>
            : slot.data.suggestions.map((s) => (
              <div key={s.topic} className="ins-sug" data-testid="ins-next-row">
                <strong>{name(s.topic)}</strong>
                <span className="meta">Next to {s.interests.map(name).join(" and ")}{s.shared ? `; it grounds ${plural(s.shared, "claim", "claims")} of theirs` : ""}.</span>
                <div className="ins-btns">
                  <Link to={discoverHref(s.topic)} className="btn sm" data-testid="ins-next-discover">Explore in Discover</Link>
                  <Link to={researchHref(s.topic)} className="btn sm" data-testid="ins-next-research">Research it</Link>
                </div>
              </div>
            ))}
    </section>
  );
}

function DriftingCard({ range, version, name }: { range: Range | null; version: number; name: Name }) {
  const rkey = range ? `${range.from}-${range.to}` : "all";
  const [slot, retry] = useSlot(() => readDrifting(range), [rkey, version]);
  return (
    <section className="card ins-card" aria-labelledby="ins-drift-h" data-testid="ins-drift">
      <h2 id="ins-drift-h" className="lab">Drifting away</h2>
      <p className="meta">Your own topics whose attention is falling. Pick one back up where you left off.</p>
      {slot.state === "loading" ? <p className="meta" role="status">Looking at what you have drifted from.</p>
        : slot.state === "failed" ? <Failed id="ins-drift-failed" which="drifting" lines={slot.lines} onRetry={retry} />
          : slot.data.length === 0 ? <p className="meta" data-testid="ins-drift-empty">Nothing is drifting away in this range.</p>
            : slot.data.map((d) => <DriftRow key={d.topic} d={d} name={name} />)}
    </section>
  );
}

function DriftRow({ d, name }: { d: Drift; name: Name }) {
  const resume = resumeHref(d.place);
  return (
    <div className="ins-drow" data-testid="ins-drift-row" data-topic-kind={d.kind}>
      <div className="ins-dhead"><strong>{name(d.topic)}</strong><span className="pill weak" data-testid="ins-drift-trend">down</span></div>
      <span className="meta"><b>Where you left off:</b> {d.last ? `${LAST[d.last.action] ?? "did something with it"} ${daysAgoText(d.last.daysAgo)}` : "not known"}</span>
      <span className="meta" data-testid="ins-drift-since"><b>New since:</b> {sinceText(d.since)}</span>
      <span className="meta"><b>Compared with before:</b> {points(d.points)} in this range, {points(d.priorPoints)} in the span before.</span>
      <div className="ins-btns">
        {resume
          ? <Link to={resume} className="btn sm pri" data-testid="ins-resume-link">Resume where I left off</Link>
          : <span className="meta" data-testid="ins-resume-none">There is nothing to reopen: it is not yours to open from here, or it is gone.</span>}
        <Link to={discoverHref(d.topic)} className="btn sm" data-testid="ins-drift-discover">See what's new</Link>
        <Link to={researchHref(d.topic)} className="btn sm" data-testid="ins-drift-research">Research what changed</Link>
      </div>
    </div>
  );
}

// ── right column ──
export function RightColumn({ subject, version, suggestions, suggestionsFailed, retrySuggestions, name, refreshNames }: {
  subject: string; version: number; suggestions: boolean | null; suggestionsFailed: string[] | null; retrySuggestions: () => Promise<void>; name: Name; refreshNames: () => void;
}) {
  return (
    <div className="ins-right" data-testid="ins-right">
      <ShiftedCard version={version} name={name} />
      <InletsCard version={version} name={name} />
      {suggestions === true && <WarmingCard version={version} name={name} refreshNames={refreshNames} subject={subject} />}
      {suggestionsFailed && (
        <FailureCard testid="ins-suggestions-failed" what={words("Your suggestions setting could not be read, so suggestions are hidden.")} fixable={false}
          next={words("Nothing was changed. Try again; if it keeps failing the server is not answering and an admin can see why.")} onRetry={retrySuggestions} details={suggestionsFailed} />
      )}
      <p className="meta" data-testid="ins-suggest-line">
        {suggestions === false ? <>Suggestions are off. Turn them on in <Link to={SETTINGS_LIBRARY}>Settings &gt; Library</Link>.</>
          : <>Suggested from your top interests and what is new around them. Turn suggestions off in <Link to={SETTINGS_LIBRARY}>Settings &gt; Library</Link>.</>}
      </p>
    </div>
  );
}

function ShiftedCard({ version, name }: { version: number; name: Name }) {
  const [slot, retry] = useSlot(readShifted, [version]);
  return (
    <section className="card ins-box ins-amber" aria-labelledby="ins-shift-h" data-testid="ins-shifted">
      <h2 id="ins-shift-h">What shifted in your interests</h2>
      {slot.state === "loading" ? <p className="meta" role="status">Looking at what shifted.</p>
        : slot.state === "failed" ? <Failed id="ins-shifted-failed" which="shifted" lines={slot.lines} onRetry={retry} />
          : slot.data.topics.length === 0 ? <p className="meta" data-testid="ins-shifted-none">Nothing in your interests has shifted in the last {slot.data.days} days.</p>
            : (
              <ul className="ins-lines" data-testid="ins-shifted-list">
                {slot.data.topics.map((t) => {
                  const parts: string[] = [];
                  if (t.overturned) parts.push(plural(t.overturned, "claim overturned", "claims overturned"));
                  if (t.updated) parts.push(plural(t.updated, "source has a newer version", "sources have a newer version"));
                  if (t.removed) parts.push(plural(t.removed, "source removed", "sources removed"));
                  if (t.flagged) parts.push(plural(t.flagged, "flag of yours open", "flags of yours open"));
                  if (t.belowBar) parts.push(plural(t.belowBar, "source below the bar", "sources below the bar"));
                  return <li key={t.topic} className="meta"><strong>{name(t.topic)}:</strong> {parts.join(", ")}.</li>;
                })}
              </ul>
            )}
      <Link to="/removals" className="btn sm ins-self" data-testid="ins-shifted-link">See what's shifting</Link>
    </section>
  );
}

const INLET_LABEL: Record<string, string> = { gmail: "Your mailbox", vault: "Your vault" };
function InletsCard({ version, name }: { version: number; name: Name }) {
  const [slot, retry] = useSlot(readInlets, [version]);
  return (
    <section className="card ins-box" aria-labelledby="ins-inlets-h" data-testid="ins-inlets">
      <h2 id="ins-inlets-h">Your inlets vs your interests</h2>
      {slot.state === "loading" ? <p className="meta" role="status">Comparing your inlets.</p>
        : slot.state === "failed" ? <Failed id="ins-inlets-failed" which="inlets" lines={slot.lines} onRetry={retry} />
          : (() => {
            const d = slot.data;
            const unfed = d.interests.filter((i) => i.fedBy !== null && i.fedBy.length === 0);
            const lines: string[] = [];
            if (unfed.length) lines.push(`${plural(unfed.length, "of your top interests has", "of your top interests have")} no inlet feeding ${unfed.length === 1 ? "it" : "them"} (${unfed.map((i) => name(i.topic)).join(", ")}).`);
            for (const i of d.inlets) {
              const label = INLET_LABEL[i.kind] ?? i.kind;
              lines.push(i.items === null || i.opened === null ? `${label}: its items cannot be counted yet.` : `${label}: ${i.opened} of ${i.items} items opened in ${d.weeks} weeks${i.rarely ? ", so its items are rarely opened" : ""}.`);
            }
            return lines.length === 0 ? <p className="meta" data-testid="ins-inlets-none">Nothing to compare yet: no inlet is connected.</p>
              : <ul className="ins-lines" data-testid="ins-inlets-list">{lines.map((l, n) => <li key={n} className="meta">{l}</li>)}</ul>;
          })()}
      <Link to="/imports" className="btn sm ins-self" data-testid="ins-inlets-link">See inlet suggestions in Imports</Link>
    </section>
  );
}

type Act = { busy: boolean; note?: string; to?: { to: string; label: string }; fail?: string[]; who?: boolean; run?: () => Promise<unknown> };
function WarmingCard({ version, name, refreshNames, subject }: { version: number; name: Name; refreshNames: () => void; subject: string }) {
  const [slot, retry] = useSlot(readWarming, [version]);
  const ids = slot.state === "ready" ? [...new Set(slot.data.pairs.flatMap((p) => [p.a, p.b]).filter((s) => s.kind === "source").map((s) => s.topic.slice(7)))].join(",") : "";
  useEffect(() => { if (ids) void nameSources(ids.split(",")).then(refreshNames); }, [ids]); // eslint-disable-line react-hooks/exhaustive-deps
  const [acts, setActs] = useState<Record<string, Act>>({});
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  // one action per pair at a time; each pair keeps its own note and failure (a confirmation never reaches another pair)
  // `who` (epoch + signed-in subject) is the person's at the FIRST click: a Retry (or a chain of writes) after another person arrived writes nothing
  const act = async (key: string, run: (w: Who) => Promise<{ note: string; to?: { to: string; label: string } }>, who: Who = whoNow(subject)): Promise<void> => {
    setActs((s) => ({ ...s, [key]: { busy: true } }));
    try {
      const r = await run(who);
      if (alive.current) setActs((s) => ({ ...s, [key]: { busy: false, note: r.note, to: r.to } }));
    } catch (e) {
      if (e instanceof PersonChanged) return;
      if (alive.current) setActs((s) => ({ ...s, [key]: { busy: false, fail: failureLines(e instanceof CheckFailed ? e.cause : e), who: e instanceof CheckFailed, run: () => act(key, run, who) } }));
    }
  };
  return (
    <section className="card ins-box ins-teal" aria-labelledby="ins-warm-h" data-testid="ins-warming">
      <h2 id="ins-warm-h">Edges warming up</h2>
      {slot.state === "loading" ? <p className="meta" role="status">Looking for edges warming up.</p>
        : slot.state === "failed" ? <Failed id="ins-warming-failed" which="warming" lines={slot.lines} onRetry={retry} />
          : slot.data.pairs.length === 0 ? <p className="meta" data-testid="ins-warming-none">No two of your interests are starting to link in the last {slot.data.days} days.</p>
            : slot.data.pairs.map((p) => <PairView key={pairKey(p)} p={p} days={slot.data.days} name={name} a={acts[pairKey(p)]} act={(run) => act(pairKey(p), run)} />)}
    </section>
  );
}

function PairView({ p, days, name, a, act }: { p: Pair; days: number; name: Name; a: Act | undefined; act: (run: (w: Who) => Promise<{ note: string; to?: { to: string; label: string } }>) => Promise<void> }) {
  const A = name(p.a.topic), B = name(p.b.topic);
  const busy = a?.busy === true;
  const research = researchHref(["doc", "source"].includes(p.a.kind) ? p.a.topic : ["doc", "source"].includes(p.b.kind) ? p.b.topic : p.a.topic);
  return (
    <div className="ins-pair" data-testid="ins-pair">
      <span className="meta"><strong>{A}</strong> and <strong>{B}</strong> are starting to link on their own: {plural(p.newSources, "new source", "new sources")} in the last {days} days connect {p.newSources === 1 ? "them" : "them"}, against {p.priorSources} before.</span>
      <span className="meta" data-testid="ins-pair-why"><b>Why:</b> each connecting source touches a claim of both. You have opened {p.opened} of the {p.newSources} so far{p.saved ? ` and saved ${p.saved}` : ""}.</span>
      <div className="ins-btns">
        <button type="button" className="btn sm pri" disabled={busy} data-testid="ins-pair-idea"
          onClick={() => void act(async (w) => { await startIdea(A, B, w); return { note: "An idea was started from these two.", to: { to: "/ideas", label: "Open Ideas" } }; })}>Start an idea</button>
        <Link to={research} className="btn sm" data-testid="ins-pair-research">Research it</Link>
        {p.sourceIds.length > 0 && (
          <button type="button" className="btn sm" disabled={busy} data-testid="ins-pair-save"
            onClick={() => void act(async (w) => { const n = await saveForReading(p.sourceIds, w); return { note: n === 0 ? "None of them could be saved (they are no longer available)." : `${plural(n, "source", "sources")} saved for reading.`, to: { to: "/library/saved", label: "Open Saved" } }; })}>Save for reading</button>
        )}
      </div>
      {a?.note && <p className="note" role="status" data-testid="ins-pair-note">{a.note} {a.to && <Link to={a.to.to}>{a.to.label}</Link>}</p>}
      {a?.fail && <Failed id="ins-pair-failed" which={a.who ? "who" : "act"} lines={a.fail} onRetry={async () => { await a.run?.(); }} />}
    </div>
  );
}
