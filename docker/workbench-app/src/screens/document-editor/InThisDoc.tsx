// The tool area of the document screen (rwr-doc-editor, rebuilt by rwr-doc-tools-panel to canvas v95, project/Document.dc.html): a
// 440 px aside with a vertical "In this doc" list of seven tools - References (n queued), Find sources, Coverage (n open), Topics,
// History (n changes), Details, Export - beside a panel that opens with the tool's title, a "this document" tag and a blurb (the
// canvas words), then the tool's own body. A tool without a body of its own says so, never an error and never a blank.
// The list is the WAI-ARIA tabs pattern, vertical: one tab stop, Up / Down (and Left / Right) / Home / End move between tools.
// The chosen tool is kept in the address of THIS document (?tool=), per document: it survives a reload and is never stored in the
// browser (no title, no storage); an unknown value falls back to References.
import { createContext, useEffect, useRef, useState, type KeyboardEvent, type MutableRefObject, type ReactNode } from "react";

// The open tool's header has a slot under the blurb for the tool's own controls (the canvas draws Find sources' box and button there, inside the header block). A tool
// that has controls draws them into it with a portal: undefined = no tool list around (the tool draws them itself), null = the slot is not drawn yet, an element = draw there.
export const ToolHeadSlot = createContext<HTMLElement | null | undefined>(undefined);

export type TabId = "references" | "find" | "coverage" | "topics" | "history" | "details" | "export";
// `will` is the blurb under the title (the canvas's own words); `word` is what follows the number on the list ("3 queued")
export type TabDef = { id: TabId; label: string; will: string; word?: [string, string]; panel?: ReactNode };

export const DOC_TABS: TabDef[] = [
  { id: "references", label: "References", word: ["queued", "queued"], will: "Cites you gathered from anywhere wait here until you place each one where it belongs. Click a title to open the source at its section. Lock this document (top right) so cites from Search and the Library land here." },
  { id: "find", label: "Find sources", will: "Searches the topics this document touches, leaving out what it already cites. Results stay under the box." },
  { id: "coverage", label: "Coverage", word: ["open", "open"], will: "What this document still needs. Tick gaps, then research them together as one run, or press Research it on one. Covered gaps rotate out by themselves." },
  { id: "topics", label: "Topics", will: "Topics this document touches through its sources, and nearby topics those sources connect to. To check a sentence of yours, highlight it and choose Ground this: the library is searched first." },
  { id: "history", label: "History", word: ["change", "changes"], will: "Like git: every change is a commit, snapshots are named versions, and changes suggested by chat, research or Refine (the highlight toolbar) wait for you to review and merge. Nothing is ever overwritten: restoring or merging always makes a new version." },
  { id: "details", label: "Details", will: "Facts about this document, worked out from its text and what it cites. Click any line to go to the place it comes from." },
  { id: "export", label: "Export", will: "Every export records the version it came from, so you can re-export that version later without touching the current text." },
];

export const TOOL_KEY = "tool";
export const BADGE_MAX = 99;
// the number on the list (canvas: "0 queued" always shows): nothing only while the number is not known yet; the number up to 99, "99+" beyond
export function badgeText(n: number | null | undefined): string | null {
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return null;
  return n > BADGE_MAX ? `${BADGE_MAX}+` : String(Math.floor(n));
}

const fromAddress = (tabs: TabDef[]): TabId => {
  try {
    const v = new URLSearchParams(window.location.search).get(TOOL_KEY);
    return tabs.find((t) => t.id === v)?.id ?? tabs[0].id;
  } catch { return tabs[0].id; }
};
// the choice goes into the address of this document, without a history entry and without a route change (nothing remounts)
const toAddress = (id: TabId, first: TabId) => {
  try {
    const u = new URL(window.location.href);
    if (id === first) u.searchParams.delete(TOOL_KEY); else u.searchParams.set(TOOL_KEY, id);
    window.history.replaceState(window.history.state, "", u.pathname + u.search + u.hash);
  } catch { /* an address that cannot be changed: the choice just is not kept */ }
};

// `goto`: the screen's way to open a tool from outside the list (the Details rows link to the tool that holds the thing)
export function InThisDoc({ tabs = DOC_TABS, panels, badges, goto }: { tabs?: TabDef[]; panels?: Partial<Record<TabId, ReactNode>>; badges?: Partial<Record<TabId, number | null>>; goto?: MutableRefObject<((t: TabId) => void) | null> }) {
  const [on, setOnRaw] = useState<TabId>(() => fromAddress(tabs));
  const setOn = (t: TabId) => { setOnRaw(t); toAddress(t, tabs[0].id); };
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!goto) return;
    goto.current = (t) => { if (tabs.some((x) => x.id === t)) { setOn(t); setTimeout(() => refs.current[t]?.focus(), 0); } };
    return () => { goto.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goto, tabs]);
  const move = (e: KeyboardEvent, i: number) => {
    const n = tabs.length;
    const to = e.key === "ArrowDown" || e.key === "ArrowRight" ? (i + 1) % n : e.key === "ArrowUp" || e.key === "ArrowLeft" ? (i + n - 1) % n
      : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    setOn(tabs[to].id);
    refs.current[tabs[to].id]?.focus();
  };
  const cur = tabs.find((t) => t.id === on) ?? tabs[0];
  return (
    <aside className="doc-side" aria-label="Document tools" data-testid="in-this-doc">
      <div className="doc-tools-list-wrap">
        <span id="in-this-doc" className="doc-tools-lab">In this doc</span>
        <div role="tablist" aria-labelledby="in-this-doc" aria-orientation="vertical" className="doc-tools-list">
          {tabs.map((t, i) => {
            const b = badgeText(badges?.[t.id]);
            const n = badges?.[t.id] ?? 0;
            return (
              <button key={t.id} type="button" role="tab" id={`dt-${t.id}`} aria-selected={t.id === cur.id} aria-controls={`dp-${t.id}`}
                tabIndex={t.id === cur.id ? 0 : -1} className={"tool" + (t.id === cur.id ? " toolon" : "")} data-testid={`dtab-${t.id}`}
                ref={(el) => { refs.current[t.id] = el; }} onClick={() => setOn(t.id)} onKeyDown={(e) => move(e, i)}>
                {t.label}
                {b && t.word ? <>{" "}<span className="count"><span data-testid={`dbadge-${t.id}`}>{b}</span> {n === 1 ? t.word[0] : t.word[1]}</span></> : null}
              </button>
            );
          })}
        </div>
      </div>
      <div className="doc-tools-main">
        <header className="doc-tool-head" data-testid="dhead">
          <div className="doc-tool-title"><h2>{cur.label}</h2><span className="doc-tools-lab doc-tool-tag">this document</span></div>
          <p className="meta" data-testid="dhead-blurb">{cur.will}</p>
          <div className="doc-tool-head-slot" data-testid="dhead-slot" ref={setSlot} />
        </header>
        <div role="tabpanel" id={`dp-${cur.id}`} aria-labelledby={`dt-${cur.id}`} tabIndex={0} className="doc-panel" data-testid={`dpanel-${cur.id}`}>
          <ToolHeadSlot.Provider value={slot}>{panels?.[cur.id] ?? cur.panel ?? <p className="meta">Nothing to show here yet.</p>}</ToolHeadSlot.Provider>
        </div>
      </div>
    </aside>
  );
}
