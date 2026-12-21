// What's shifting, the model behind the lane-and-card screen (rwr-shift-lanes). Pure functions: the screen reads the same
// six lists the Removed and Trail tabs read (removals-data.ts) and this file turns them into CARDS, puts each card in a LANE,
// and answers every filter, count and grouping. Nothing here reads the server or the browser.
//
// A card is one shift the server records today: a source that is hidden or cut loose, an erased source (its marker kept), a
// run of connections cut, a trashed or archived document, an archived idea. The canvas also draws currency and credibility
// states, decisions that go to Review and replacement sources; the server records none of those yet (deferred, anchor
// rwr-shift-lanes "Named differences"), so none is offered here.
//
// Lanes, as far as today's data says:
//   Needs you  a hidden or cut-loose source that nothing depends on any more: erasing it for good is now possible, so the
//              last decision (keep it hidden, show it again, or erase it) waits for a person.
//   Under way  taken out and still undoable, nothing needed: a source that still has something depending on it, a document
//              in the trash, an archived document, an archived idea.
//   Settled    finished: an erased source (marker kept) and connections cut.
import { dependsOn, isMine, tombstoneOf, type DocItem, type DocTrailLine, type IdeaItem, type MyAction, type SourceRow, type TrailEntry } from "./removals-data";

export type Lane = "needs" | "under" | "settled";
export const LANES: [Lane, string][] = [["needs", "Needs you"], ["under", "Under way"], ["settled", "Settled"]];
export const LANE_HELP: Record<Lane, string> = {
  needs: "A decision is needed. Decide on the card or in the panel beside the list, which follows the card at the top of this list. Nothing here ever changes your own document text.",
  under: "Taken out and still undoable, or nothing is needed from you. Showing it again puts it back.",
  settled: "Finished. Where an undo window applies, it is shown on the card.",
};

export type ShiftKind = "source" | "erased" | "cut" | "trashed" | "archived" | "idea";
export type Who = "you" | "other" | "unknown";
export const WHO_NAME: Record<Who, string> = { you: "You", other: "Someone else", unknown: "Not known" };

// the six states a card can be in today (they do not overlap), in the order the legend and the groups list them
export type StatusKey = "hidden" | "cut" | "erased" | "connection" | "trashed" | "archived";
export const STATUS: { key: StatusKey; name: string; glyph: string; why: string }[] = [
  { key: "hidden", name: "Hidden", glyph: "−", why: "Out of search and suggestions, still readable where it is cited. Showing it again puts it back." },
  { key: "cut", name: "Cut loose", glyph: "/", why: "No longer linked to its topics and claims. Showing it again does not rebuild the links." },
  { key: "erased", name: "Erased", glyph: "×", why: "The text is gone for good; a marker stays in the log so the address is not added again by accident." },
  { key: "connection", name: "Connection cut", glyph: "÷", why: "A link between a source and a claim, topic or page was cut. A cut connection stays cut." },
  { key: "trashed", name: "In the trash", glyph: "□", why: "Your own document, in your trash. It is removed for good after 30 days unless you show it again." },
  { key: "archived", name: "Archived", glyph: "▣", why: "Your own document or idea, put away. Showing it again returns it." },
];
export const statusOf = (k: StatusKey) => STATUS.find((s) => s.key === k)!;

export const KINDS: { key: "source" | "connection" | "document" | "idea"; name: string; why: string }[] = [
  { key: "source", name: "Sources", why: "A shared library source was hidden, cut loose or erased." },
  { key: "connection", name: "Connections", why: "Links cut from a source." },
  { key: "document", name: "Documents", why: "Your own documents, in the trash or archived." },
  { key: "idea", name: "Ideas", why: "Your own ideas that were archived." },
];
export const kindGroup = (k: ShiftKind): "source" | "connection" | "document" | "idea" =>
  k === "source" || k === "erased" ? "source" : k === "cut" ? "connection" : k === "idea" ? "idea" : "document";

export const WHOS: { key: Who; name: string; why: string }[] = [
  { key: "you", name: "You", why: "Your own decisions, and your own documents and ideas." },
  { key: "other", name: "Someone else", why: "Someone else's decision on a shared source. Never named." },
  { key: "unknown", name: "Not known", why: "The log does not say who did it." },
];

export type Shift = {
  id: string; // the key of its target: src:<id>, tomb:<id>, cut:<key>, doc:<path>, idea:<id>
  kind: ShiftKind; lane: Lane; status: StatusKey; stage: 0 | 1 | 3 | null; // the source stage it is at (Hidden 0, Cut loose 1, Erased 3), null for the rest
  title: string; say: string; touches: string[]; why: string; at: string; who: Who; mine: boolean;
  sourceId: string | null; tombstoneId: string | null; path: string | null; ideaId: string | null;
  src?: SourceRow; erased?: { title: string; url: string; reason: string }; cut?: { n: number; kind: string };
};

const KIND_LABEL: Record<string, string> = {
  claim_edge: "a claim link", chunk: "a text piece", citing_page: "a citing page", entity_grounding: "a named-thing link", found_via_lead: "a lead",
  document_link: "a document link", reference_record: "a reference", report_session: "a report link", report_citation: "a report citation",
};
export const kindLabel = (k: string) => KIND_LABEL[k] ?? "a link";

export type ShiftInputs = {
  sources: SourceRow[]; trail: TrailEntry[]; mine: MyAction[] | null; docs: DocItem[]; ideas: IdeaItem[];
  tombFacts: ReadonlyMap<string, { byYou: boolean } | "failed">;
};

const whoOf = (m: boolean | null): Who => (m === null ? "unknown" : m ? "you" : "other");
const ms = (s: string) => { const t = Date.parse(s); return Number.isFinite(t) ? t : 0; };

export function buildShifts(inp: ShiftInputs): Shift[] {
  const out: Shift[] = [];
  const titles = new Map<string, string>();
  for (const e of inp.trail) { const t = e.context.title; if (typeof t === "string" && t) titles.set(e.sourceId, t); }
  for (const s of inp.sources) if (s.title) titles.set(s.id, s.title);

  for (const s of inp.sources) {
    const line = inp.trail.find((t) => t.kind === "suppressed" && t.sourceId === s.id && t.state !== "redaction");
    const who = !inp.mine || !line ? "unknown" : whoOf(isMine(line, inp.mine));
    const dep = dependsOn(s.counts);
    const title = s.title || "(untitled source)";
    const touches: string[] = [];
    if (dep.shared.length === 0 && !dep.private) touches.push("Nothing depends on it.");
    else touches.push(`Depended on it: ${dep.shared.join(", ")}${dep.shared.length > 0 && dep.private ? "; " : ""}${dep.private ? "something in private work still holds it" : ""}.`);
    out.push({
      id: "src:" + s.id, kind: "source", lane: s.eraseAllowed ? "needs" : "under", status: s.stage === "hidden" ? "hidden" : "cut", stage: s.stage === "hidden" ? 0 : 1,
      title, say: s.stage === "hidden" ? "out of search and suggestions, still readable where it is cited" : "no longer linked to its topics and claims",
      touches, why: s.reason || "No reason recorded", at: s.at, who, mine: who === "you", sourceId: s.id, tombstoneId: null, path: null, ideaId: null, src: s,
    });
  }

  const lifted = new Set(inp.trail.map((e) => (e.kind === "lifted" ? tombstoneOf(e) : null)).filter((x): x is string => x !== null));
  for (const e of inp.trail) {
    if (e.kind !== "erased" || !e.tombstoneId || lifted.has(e.tombstoneId)) continue;
    const f = inp.tombFacts.get(e.tombstoneId);
    const who = !f || f === "failed" ? "unknown" : f.byYou ? "you" : "other";
    const title = String(e.context.title ?? "") || "(untitled source)";
    out.push({
      id: "tomb:" + e.tombstoneId, kind: "erased", lane: "settled", status: "erased", stage: 3, title, say: "the text is gone for good and a marker stays in the log",
      touches: ["The text is gone. Lifting the marker only lets the address be added again."], why: e.reason || "No reason recorded", at: e.at, who, mine: who === "you",
      sourceId: e.sourceId, tombstoneId: e.tombstoneId, path: null, ideaId: null, erased: { title, url: String(e.context.url ?? ""), reason: e.reason },
    });
  }

  const g = new Map<string, { key: string; sourceId: string; kind: string; n: number; at: string; mine: boolean | null }>();
  for (const e of inp.trail.filter((t) => t.kind === "severed")) {
    const kind = String(e.context.kind ?? "");
    const key = e.sourceId + "|" + kind + "|" + e.at.slice(0, 16);
    const m = inp.mine ? isMine(e, inp.mine) : null;
    const cur = g.get(key);
    if (cur) { cur.n += 1; cur.mine = cur.mine === null || m === null ? null : cur.mine && m; } else g.set(key, { key, sourceId: e.sourceId, kind, n: 1, at: e.at, mine: m });
  }
  for (const c of g.values()) {
    const title = titles.get(c.sourceId) ?? "a source";
    out.push({
      id: "cut:" + c.key, kind: "cut", lane: "settled", status: "connection", stage: null, title: `${c.n > 1 ? `${c.n} connections` : "1 connection"} (${kindLabel(c.kind)}) cut from ${title}`,
      say: "a link between the source and its claims or pages was cut, and it stays cut", touches: ["Showing the source again does not rebuild its links."], why: "No reason recorded", at: c.at, who: whoOf(c.mine), mine: c.mine === true,
      sourceId: c.sourceId, tombstoneId: null, path: null, ideaId: null, cut: { n: c.n, kind: c.kind },
    });
  }

  for (const d of inp.docs) {
    if (d.where === "live") continue;
    const trashed = d.where === "trashed";
    out.push({
      id: "doc:" + d.path, kind: trashed ? "trashed" : "archived", lane: "under", status: trashed ? "trashed" : "archived", stage: null, title: d.title || "(untitled document)",
      say: trashed ? "in your trash; it goes for good after 30 days unless you show it again" : "put away; showing it again returns it", touches: [`Last changed ${stamp(d.updated)}.`], why: trashed ? "You moved it to the trash" : "You archived it",
      at: d.updated, who: "you", mine: true, sourceId: null, tombstoneId: null, path: d.path, ideaId: null,
    });
  }
  for (const i of inp.ideas) {
    if (i.status !== "archived") continue;
    out.push({
      id: "idea:" + i.id, kind: "idea", lane: "under", status: "archived", stage: null, title: i.title || "(untitled idea)", say: "put away; showing it again returns it", touches: [`Last changed ${stamp(i.updated)}.`],
      why: "You archived it", at: i.updated, who: "you", mine: true, sourceId: null, tombstoneId: null, path: null, ideaId: i.id,
    });
  }
  return out.sort((a, b) => ms(b.at) - ms(a.at) || (a.id < b.id ? -1 : 1));
}

const stamp = (s: string) => { const t = Date.parse(s); return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "unknown date"; };

// ---- filters
export type Picks = Record<string, boolean>;
export type Filters = { kind: Picks; who: Picks; status: Picks };
export const NO_FILTERS: Filters = { kind: {}, who: {}, status: {} };
const any = (m: Picks) => Object.values(m).some(Boolean);
export const filterCount = (f: Filters) => [f.kind, f.who, f.status].reduce((n, m) => n + Object.values(m).filter(Boolean).length, 0);

export function passes(s: Shift, f: Filters): boolean {
  return (!any(f.kind) || !!f.kind[kindGroup(s.kind)]) && (!any(f.who) || !!f.who[s.who]) && (!any(f.status) || !!f.status[s.status]);
}

export type Scope = "mine" | "all";
export type Group = "state" | "flat";

export type View = { scope: Scope; showOthers: boolean; filters: Filters; range: { from: number; to: number } | null; dayOf: (s: Shift) => number | null };

// cards that pass scope + filters + time range (before the lane is chosen)
export function visible(all: Shift[], v: View): Shift[] {
  return all.filter((s) => (v.scope === "all" || s.mine || v.showOthers) && passes(s, v.filters) && (v.range === null || (() => { const d = v.dayOf(s); return d !== null && d >= v.range!.from && d <= v.range!.to; })()));
}
export const laneCounts = (cards: Shift[]): Record<Lane, number> => {
  const n: Record<Lane, number> = { needs: 0, under: 0, settled: 0 };
  for (const c of cards) n[c.lane]++;
  return n;
};

export type Row = { head: true; key: string; glyph: string; name: string; n: number; why: string } | { head: false; card: Shift };
// the rows of the list: grouped by state (a head row per state, in the legend's order) or flat, newest first
export function rowsOf(cards: Shift[], group: Group): Row[] {
  if (group === "flat") return cards.map((card) => ({ head: false, card }));
  const rows: Row[] = [];
  for (const st of STATUS) {
    const mine = cards.filter((c) => c.status === st.key);
    if (mine.length === 0) continue;
    rows.push({ head: true, key: st.key, glyph: st.glyph, name: st.name, n: mine.length, why: st.why });
    for (const card of mine) rows.push({ head: false, card });
  }
  return rows;
}

// ---- the trail of one card, newest first
export type TrailLine = { key: string; at: string; who: string; what: string; note?: string; href: string | null; link: string };
const SOURCE_WHAT: Record<string, string> = {
  suppressed: "Hidden", unlinked: "Cut loose", severed: "Connection cut", erased: "Erased for good", lifted: "Marker lifted",
  restored: "Shown again", reopen_attempt: "Someone tried to add it again", readmitted: "Added again",
};
const DOC_WHAT: Record<string, string> = {
  delete_forever: "Deleted forever", empty_trash: "Trash emptied", nightly_expired: "Removed after 30 days in the trash",
  restored: "Shown again from the trash or archive", unarchived: "Taken out of the archive", reopened: "Reopened an idea",
};
export const sourceWhat = (k: string) => SOURCE_WHAT[k] ?? "Changed";
export const docWhat = (k: string) => DOC_WHAT[k] ?? "Changed";
const libraryHref = (id: string) => `/library?source=${encodeURIComponent(id)}`;

export function trailOf(s: Shift, trail: TrailEntry[], mine: MyAction[] | null, docTrail: DocTrailLine[], subject: string | null): TrailLine[] {
  const out: TrailLine[] = [];
  if (s.sourceId || s.tombstoneId) {
    trail.forEach((e, i) => {
      const hit = (s.sourceId && e.sourceId === s.sourceId) || (s.tombstoneId && tombstoneOf(e) === s.tombstoneId);
      if (!hit) return;
      if (s.kind === "cut" && e.kind === "severed" && (e.context.kind ?? "") !== (s.cut?.kind ?? "")) return;
      const m = mine ? isMine(e, mine) : null;
      out.push({
        key: "s" + i, at: e.at, who: m === null ? "Not known" : m ? "You" : "Someone else", what: sourceWhat(e.kind),
        note: e.kind === "suppressed" || e.kind === "erased" ? e.reason || undefined : undefined,
        href: e.sourceId ? libraryHref(e.sourceId) : null, link: "The source",
      });
    });
  }
  if (s.path) {
    docTrail.forEach((l, i) => {
      if (l.path !== s.path) return;
      out.push({ key: "d" + i, at: l.at, who: l.actor === "system:nightly" ? "The nightly clean-up" : subject !== null && l.actor === subject ? "You" : "An administrator", what: docWhat(l.kind), href: "/documents", link: "Your documents" });
    });
  }
  // an idea has no line of its own: the 'reopened' line names no idea (documents/trail.ts), so none is guessed to be about this one
  return out.sort((a, b) => ms(b.at) - ms(a.at));
}

// ---- the whole log (the dialog): every line the three trail reads hold, newest first, with who and where it happened
export type LogLine = { key: string; at: string; who: string; what: string; subject: string; note?: string; area: "Sources" | "Documents" | "Ideas"; kind: string; mine: boolean; href: string | null };
const ACTION_WORDS: Record<string, string> = {
  suppress: "You hid a source", retract: "You hid a source", sever: "You cut a connection", restore: "You showed a source again",
  lift: "You lifted a marker", erase: "You erased a source", unlink: "You cut a source loose",
};
const fileName = (p: string) => (p.split("/").pop() ?? p).replace(/\.md$/i, "");
const restoredWhat = (from: unknown) => from === "unlinked" ? "Shown again (it had been cut loose)" : from === "suppressed" ? "Shown again (it had been hidden)" : "Shown again";
const NIGHTLY = "system:nightly";

export function logOf(trail: TrailEntry[] | null, mine: MyAction[] | null, docTrail: DocTrailLine[] | null, subject: string | null): LogLine[] {
  const out: LogLine[] = [];
  const matched = new Set<string>();
  if (trail) {
    const titles = new Map<string, string>();
    for (const e of trail) { const t = e.context.title; if (typeof t === "string" && t) titles.set(e.sourceId, t); }
    trail.forEach((e, i) => {
      const m = mine ? isMine(e, mine) : false;
      const tid = tombstoneOf(e);
      if (mine && m) for (const a of mine) if (a.sourceId === e.sourceId || (tid && a.tombstoneId === tid)) matched.add(a.id);
      out.push({
        key: "s" + i, at: e.at, area: "Sources", kind: e.kind, mine: m, who: !mine ? "Not known" : m ? "You" : "Someone else",
        what: e.kind === "restored" ? restoredWhat(e.context.from) : sourceWhat(e.kind), subject: titles.get(e.sourceId) ?? "a source",
        note: e.kind === "suppressed" || e.kind === "erased" ? (e.reason || undefined)
          : e.kind === "restored" && typeof e.context.reason === "string" && e.context.reason ? "It had been taken out because: " + e.context.reason : undefined,
        href: e.sourceId ? libraryHref(e.sourceId) : null,
      });
    });
  }
  if (docTrail) {
    docTrail.forEach((l, i) => {
      const nightly = l.actor === NIGHTLY, you = subject !== null && l.actor === subject;
      out.push({
        key: "d" + i, at: l.at, area: l.kind === "reopened" ? "Ideas" : "Documents", kind: l.kind, what: docWhat(l.kind), mine: you,
        subject: l.path === null ? "" : fileName(l.path), who: nightly ? "The nightly clean-up" : you ? "You" : "An administrator", href: l.path === null ? null : "/documents",
      });
    });
  }
  if (mine && trail) {
    for (const a of mine) {
      if (matched.has(a.id) || a.kind === "process_all") continue;
      out.push({ key: "a" + a.id, at: a.at, area: "Sources", kind: a.kind, what: ACTION_WORDS[a.kind] ?? "An action of yours", mine: true, subject: "a source", who: "You", href: null });
    }
  }
  return out.sort((x, y) => ms(y.at) - ms(x.at));
}
