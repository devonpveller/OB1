// The Topics tab of the document screen (rwr-doc-topics): the topics this document touches (each naming the references it was
// reached through), the topics next to them that it does not touch, and what is unclear BETWEEN topics (pairs a research run on
// this document found thinly connected), each with "Add as a gap".
// Adding is the Coverage tab's own write (origin "topic"), de-duplicated against the Coverage list first: a text that is already
// a gap there says "already a gap: ..." (a covered one: "already covered": the server would take a second copy, but the person has
// answered it already, so it is not offered again; reopen it in Coverage) and sends nothing; the server's 409 is the backstop. Nothing is added by itself.
// Everything here belongs to the person who opened the document: the screen is keyed by the subject (a change of person unmounts
// it with every note), a read that comes back after the screen is gone is dropped, and every write first re-reads who is signed
// in. Nothing is kept in the browser. "See the gaps on the map" is not shown until Library > For my document exists.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { getLockedDocument, subscribeState } from "../../lib/state";
import { Link } from "../../shell/Link";
import { addGap, chars, cleanText, gapProblem, GAP_MAX, normalizeGapText } from "./coverage-data";
import type { CoverageCtx, CoverageState } from "./CoverageTab";
import { isSamePerson } from "./editor-data";
import { existingOf, GAPS_MAP_READY, hubTitle, nameLinks, readBetween, readHubs, readNearby, type Between, type Hub, type Nearby, type Via } from "./topics-data";
import "./topics.css";

type Got = { hubs: Hub[]; via: Map<string, Via>; nearby: Nearby[]; nearbyUnread: number; between: Between[]; betweenFailed: boolean };
type Read = { s: "loading" } | { s: "failed" } | { s: "ready"; got: Got };

const NOT_SAME = "Not sent: this page could not confirm that you are still the person who opened this document. Nothing was sent.";

export function TopicsTab({ cov, ctx }: { cov: CoverageState; ctx: CoverageCtx }) {
  const { path, subject } = ctx;
  // the map shows the LOCKED document: the link is offered only on that document (on any other it would open a different one)
  const lockedHere = useSyncExternalStore(subscribeState, getLockedDocument)?.id === path;
  const [read, setRead] = useState<Read>({ s: "loading" });
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [added, setAdded] = useState<Record<string, true>>({});
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  const gen = useRef(0);
  const working = useRef(false);

  const load = useCallback(async () => {
    const mine = ++gen.current;
    try {
      const { hubs, runs } = await readHubs(path);
      const via = await nameLinks(hubs);
      for (const h of hubs) h.title = hubTitle(h, via); // a lone cited source is its own topic, titled by an id: name it from its reference
      const [near, between] = await Promise.all([
        readNearby(hubs),
        readBetween(runs).then((b) => ({ b, failed: false }), () => ({ b: [] as Between[], failed: true })),
      ]);
      if (alive.current && mine === gen.current) setRead({ s: "ready", got: { hubs, via, nearby: near.nearby, nearbyUnread: near.unread, between: between.b, betweenFailed: between.failed } });
    } catch {
      if (alive.current && mine === gen.current) setRead({ s: "failed" });
    }
  }, [path]);

  useEffect(() => {
    alive.current = true;
    setRead({ s: "loading" }); setNotes({}); setAdded({});
    void load();
    return () => { alive.current = false; gen.current++; };
  }, [load, subject]);

  const list = cov.read.s === "ready" ? cov.read.list.gaps : [];
  const existing = (text: string) => list.find((g) => (g.state === "open" || g.state === "researching" || g.state === "covered") && normalizeGapText(g.text) === normalizeGapText(text));
  const say = (key: string, m: string) => setNotes((n) => ({ ...n, [key]: m }));

  const add = async (key: string, raw: string) => {
    if (working.current) return;
    const text = cleanText(raw);
    if (!text) return;
    if (chars(text) > GAP_MAX) { say(key, `That is longer than ${GAP_MAX} characters, so it cannot be a gap.`); return; }
    const there = existing(text);
    if (there) { say(key, there.state === "covered" ? `Already covered: ${there.text}` : `Already a gap: ${there.text}`); return; }
    working.current = true; setBusy(true); say(key, "");
    try {
      if (!(await isSamePerson(subject))) { if (alive.current) say(key, NOT_SAME); return; }
      await addGap(path, text, "topic");
      if (alive.current) { setAdded((a) => ({ ...a, [key]: true })); say(key, ""); }
    } catch (e) {
      const ex = existingOf(e);
      if (alive.current) say(key, ex ? (ex.dismissed ? `You dismissed this gap earlier, so it is not on your list: ${ex.text}` : `Already a gap: ${ex.text}`) : gapProblem(e, "add"));
    } finally {
      working.current = false;
      if (alive.current) setBusy(false);
    }
    if (alive.current) void cov.load();
  };

  return (
    <div className="tpc" data-testid="tpc-panel">
      {read.s === "loading" && <p className="meta" role="status">Reading your topics...</p>}
      {read.s === "failed" && (
        <p className="docs-err" role="alert" data-testid="tpc-err">Could not read your topics. Nothing was changed. <button type="button" onClick={() => { setRead({ s: "loading" }); void load(); }}>Try again</button></p>
      )}
      {read.s === "ready" && <Body mapLink={lockedHere} got={read.got} add={add} notes={notes} added={added} busy={busy || cov.busy} onList={(t) => existing(t)?.state ?? null} />}
    </div>
  );
}

function Body({ mapLink, got, add, notes, added, busy, onList }: { mapLink: boolean; got: Got; add: (key: string, text: string) => Promise<void>; notes: Record<string, string>; added: Record<string, true>; busy: boolean; onList: (t: string) => string | null }) {
  const { hubs, via, nearby, nearbyUnread, between, betweenFailed } = got;
  return (
    <>
      <section aria-labelledby="tpc-h-touch" className="tpc-sec">
        <h3 id="tpc-h-touch" className="tpc-h">Topics your document touches <span className="meta">{hubs.length}</span></h3>
        {hubs.length === 0 ? (
          <p className="meta" data-testid="tpc-none">Nothing in this document points at a source yet, so it touches no topics. Cite a source and its topic shows here.</p>
        ) : (
          <ul className="tpc-list" data-testid="tpc-hubs">
            {hubs.map((h) => (
              <li key={h.slug} className="tpc-row" data-testid="tpc-hub">
                <div className="tpc-title">{h.title}</div>
                <div className="tpc-sub">
                  {h.thin && <span className="pill" title={h.why[0]}>thin: few sources</span>}
                  {h.contested && <span className="pill">contested</span>}
                  <span className="meta">{h.sources} {h.sources === 1 ? "source page" : "source pages"} around it</span>
                </div>
                <div className="meta tpc-via" data-testid="tpc-via">
                  Reached through:{" "}
                  {h.links.length === 0 ? "a page you link to" : [...new Set(h.links.map((l) => via.get(l.kind + ":" + l.id)?.label ?? "a reference"))].join("; ")}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="tpc-h-near" className="tpc-sec">
        <h3 id="tpc-h-near" className="tpc-h">Nearby topics you have not read <span className="meta">{nearby.length}</span></h3>
        {nearbyUnread > 0 && <p className="meta" role="status" data-testid="tpc-near-partial">{nearbyUnread === 1 ? "One topic" : `${nearbyUnread} topics`} could not be checked for neighbours, so this list may be incomplete.</p>}
        {nearby.length === 0 ? <p className="meta" data-testid="tpc-near-none">No nearby topics that your document does not already touch.</p> : (
          <ul className="tpc-list" data-testid="tpc-nearby">
            {nearby.map((n) => (
              <li key={n.id} className="tpc-row" data-testid="tpc-near">
                <div className="tpc-title">{n.title}</div>
                <div className="meta">Next to {n.from}</div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="tpc-h-between" className="tpc-sec">
        <h3 id="tpc-h-between" className="tpc-h">Unclear between topics <span className="meta">{between.length}</span></h3>
        <p className="meta">Pairs of topics your research runs on this document found thinly connected. Nothing is on your list until you add it.</p>
        {betweenFailed && <p className="docs-err" role="alert" data-testid="tpc-between-err">Could not read what your research runs found between topics.</p>}
        {!betweenFailed && between.length === 0 && <p className="meta" data-testid="tpc-between-none">No unresolved gaps between topics from your research runs on this document.</p>}
        {between.length > 0 && (
          <ul className="tpc-list" data-testid="tpc-between">
            {between.map((b) => {
              const note = notes[b.key];
              const there = onList(b.text);
              return (
                <li key={b.key} className="tpc-row" data-testid="tpc-gap">
                  <div className="tpc-title">{b.text}</div>
                  <div className="tpc-sub">
                    {added[b.key] || there ? <span className="meta" data-testid="tpc-on-list">{added[b.key] ? "On your list" : there === "covered" ? "Already covered" : "Already on your list"}</span> : (
                      <button type="button" className="btn sm" data-testid="tpc-add" disabled={busy} onClick={() => void add(b.key, b.text)}>Add as a gap</button>
                    )}
                    {GAPS_MAP_READY && mapLink && <Link className="btn sm" to="/library/for-document">See the gaps on the map</Link>}
                  </div>
                  {note && <p className="meta" role="status" data-testid="tpc-note">{note}</p>}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
