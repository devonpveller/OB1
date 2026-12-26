// What the Ideas screen reads and writes (rwr-ideas). Every call goes through lib/api.ts (the one door) for the subject
// the server resolves: this code never names a user, and an idea's text or title is never written to storage, the page
// title, a URL or the console. A 404 for any idea id is ONE answer here ("not available"), whether the idea is missing,
// someone else's or not an id at all.
import { api, ApiError } from "../../lib/api";
import { UnreadableAnswer } from "../../lib/failure-text";

export const LIST_LIMIT = 200;
// the capture's limit: ideas/repo.ts MAX_SUMMARY (pinned by test/ideas-capture-drift.test.ts)
export const MAX_CAPTURE = 20000;
const enc = encodeURIComponent;

export type IdeaRow = { id: string; title: string; status: string; summary: string; revision: number; updated: string; lastSession: string; resurfaced: boolean };
export type Revision = { revision: number; summary: string; runId: string; at: string };
export type Run = { id: string; query: string; status: string; at: string };
export type IdeaDetail = {
  id: string; title: string; status: string; summary: string; revision: number; created: string; updated: string;
  revisions: Revision[]; runs: Run[]; from: string;
  document: { path: string; title: string } | null; podcasts: number; chat: { entries: number } | null; sources: { id: string; title: string }[];
};
// rw-idea-topics-first: the idea's research - the hand-back's state and its jobs (one derived question per topic, or the
// idea's private run). A derived job's question is public; the private run's is never sent here.
export type ResearchJob = { id: string; run: "derived" | "private"; status: string; question: string };
export type ResearchState = { state: string; review: { candidate: string; failing: string[] } | null; jobs: ResearchJob[] };

// the groups of the list, in order; a status the screen does not know sits in Refining (never hidden)
export const GROUPS: { key: string; name: string; statuses: string[] }[] = [
  { key: "new", name: "New", statuses: ["new", "queued"] },
  { key: "refining", name: "Refining", statuses: ["engaged", "dirty", "researched"] },
  { key: "document", name: "Has a document", statuses: ["promoted"] },
  { key: "parked", name: "Parked", statuses: ["dormant"] },
  { key: "archived", name: "Archived", statuses: ["archived"] },
];
export const groupOf = (status: string) => (GROUPS.find((g) => g.statuses.includes(status)) ?? GROUPS[1]).key;
export const STATE_LABEL: Record<string, string> = {
  new: "new", queued: "queued", researched: "researched", engaged: "refining", dirty: "revised", dormant: "parked", promoted: "has a document", archived: "archived",
};
export const isArchived = (status: string) => status === "archived";

const str = (x: unknown) => (typeof x === "string" ? x : "");
const arr = (x: unknown): any[] => (Array.isArray(x) ? x : []);
const obj = (x: unknown): Record<string, any> => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, any>) : {});

// A 200 that is not the expected JSON (a login page, a wrong shape) is a FAILED read, never an empty list.
export async function readIdeas(signal?: AbortSignal): Promise<IdeaRow[]> {
  const { data } = await api("GET", "/workbench/contract/ideas?limit=" + LIST_LIMIT, undefined, signal ? { signal } : {});
  if (!data || typeof data !== "object" || !Array.isArray((data as any).ideas)) throw new UnreadableAnswer("no ideas");
  return (data as any).ideas.map((i: any) => ({
    id: str(i?.id), title: str(i?.title), status: str(i?.status), summary: str(i?.summary), revision: Number(i?.current_revision) || 1,
    updated: str(i?.updated_at), lastSession: str(i?.last_session_at), resurfaced: !!i?.resurfaced_at,
  })).filter((i: IdeaRow) => i.id);
}

export class NotAvailable extends Error {}

export async function readIdea(id: string, signal?: AbortSignal): Promise<IdeaDetail> {
  let data: any;
  try {
    data = (await api("GET", "/workbench/contract/ideas/" + enc(id), undefined, signal ? { signal } : {})).data;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) throw new NotAvailable();
    throw e;
  }
  if (!data || typeof data !== "object" || typeof data.id !== "string" || !Array.isArray(data.revisions)) throw new Error("unexpected answer: no idea");
  const rf = obj(data.refinery), mem = obj(rf.members), room = obj(data.room);
  const doc = obj(mem.document);
  const from = obj(rf.origin).kind === "document" ? "a document of yours" : room.thread_root ? "a Mattermost message" : "a thought you captured";
  return {
    id: data.id, title: str(data.title), status: str(data.status), summary: str(data.summary), revision: Number(data.current_revision) || 1,
    created: str(data.created_at), updated: str(data.updated_at),
    revisions: data.revisions.map((r: any) => ({ revision: Number(r?.revision) || 0, summary: str(r?.summary), runId: str(r?.research_job_id), at: str(r?.created_at) }))
      .sort((a: Revision, b: Revision) => b.revision - a.revision),
    runs: arr(data.sessions).map((s: any) => ({ id: str(s?.id), query: str(s?.query), status: str(s?.status), at: str(s?.created_at) })),
    from,
    document: typeof doc.path === "string" ? { path: doc.path, title: str(doc.title) } : null,
    podcasts: arr(mem.podcasts).length,
    chat: room.state === "current" ? { entries: Number(room.entries) || 0 } : null,
    sources: arr(rf.user_sources).map((u: any) => ({ id: str(u?.source_id), title: str(u?.title) })),
  };
}

export async function readResearch(id: string): Promise<ResearchState> {
  let data: any;
  try {
    data = (await api("GET", "/workbench/ideas/" + enc(id) + "/research")).data;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) throw new NotAvailable();
    throw e;
  }
  const rv = obj(data?.review);
  return {
    state: str(data?.state) || "none",
    review: data?.state === "awaiting_owner" ? { candidate: str(rv.candidate), failing: arr(rv.failing).map(String) } : null,
    jobs: arr(data?.jobs).map((j: any) => ({ id: str(j?.job_id), run: j?.run === "private" ? "private" as const : "derived" as const, status: str(j?.status) || "queued", question: str(j?.question) }))
      .filter((j: ResearchJob) => j.id),
  };
}

// ---- the research line (rw-idea-topics-first; canvas Ideas artboard, research line states amended 2026-12-20). It never asks
// the person to write, edit or re-word a question: it says what the automatic pipeline is doing.
export type TopicRow = { key: string; question: string; state: string; line: string; href: string | null };
export type ResearchView =
  | { phase: "queued" | "researching" | "private" | "done" | "failed"; pill: string; title: string; line: string; topics: TopicRow[]; note: string; privacy: boolean;
      failed: { what: "derived" | "private"; notAnswered: number; total: number } | null }
  | { phase: "plain"; text: string; seeResearch: boolean };
const plural = (n: number, w: string) => n + " " + w + (n === 1 ? "" : "s");
const ACTIVE = new Set(["queued", "running"]);
const BAD = new Set(["error", "cancelled", "failed"]);
const rowState = (s: string) => (s === "done" ? "finished" : s === "running" ? "running" : BAD.has(s) ? "not answered" : "waiting");
const rowLine = (s: string) => (s === "done" ? "finished" : s === "running" ? "running now" : BAD.has(s) ? "this question was not answered" : "generic question; your wording stays here");
export const runHref = (id: string) => "/research?run=" + encodeURIComponent(id);
export const PRIVATE_LINE = "Nothing shareable could be taken from the idea, so it is researched on this server only.";
export const PRIVATE_NOTE = "No web search. The report is yours alone.";

export function researchView(rs: ResearchState): ResearchView | null {
  if (rs.state === "none") return null;
  const base = { topics: [] as TopicRow[], note: "", privacy: false, failed: null };
  if (rs.state === "pending") return { ...base, phase: "queued", pill: "queued", title: "Research queued", line: "Finding the topics in your idea." };
  // an older hand-back that waited for its owner (before topics first): the idea is researched privately, never by a typed question
  if (rs.state === "awaiting_owner") {
    return { ...base, phase: "private", pill: "private", title: "Research runs privately", line: PRIVATE_LINE, privacy: true,
      note: PRIVATE_NOTE + " It starts the next time this idea is researched." };
  }
  if (rs.state === "refused") return { phase: "plain", text: "The last research request for this idea was stopped. Research this idea to ask again.", seeResearch: false };
  const jobs = rs.jobs;
  if (!jobs.length) {
    if (rs.state === "failed") return { ...base, phase: "failed", pill: "needs attention", title: "Research did not finish", line: "The research request did not finish", failed: { what: "derived", notAnswered: 0, total: 0 } };
    if (rs.state === "delivered") return { phase: "plain", text: "Research on this idea finished.", seeResearch: true };
    if (rs.state === "queued") return { phase: "plain", text: "Research on this idea is queued or running.", seeResearch: true };
    return { phase: "plain", text: "Research on this idea is in a state this screen does not know yet.", seeResearch: false };
  }
  const n = jobs.length;
  const done = jobs.filter((j) => j.status === "done").length;
  const bad = jobs.filter((j) => BAD.has(j.status)).length;
  const active = jobs.filter((j) => ACTIVE.has(j.status)).length;
  const priv = jobs.some((j) => j.run === "private");
  if (priv) {
    const j = jobs.find((x) => x.run === "private")!;
    if (ACTIVE.has(j.status)) return { ...base, phase: "private", pill: "private", title: "Research started privately", line: PRIVATE_LINE, privacy: true, note: PRIVATE_NOTE };
    if (BAD.has(j.status)) return { ...base, phase: "failed", pill: "needs attention", title: "Research did not finish", line: "The private research was not finished", privacy: true, failed: { what: "private", notAnswered: 1, total: 1 } };
    return { ...base, phase: "done", pill: "finished", title: "Research finished", line: "1 report ready", privacy: true,
      topics: [{ key: j.id, question: "Private report", state: "finished", line: "yours alone", href: runHref(j.id) }] };
  }
  const topics = jobs.map((j, i) => ({ key: j.id, question: j.question || "Question " + (i + 1), state: rowState(j.status), line: rowLine(j.status), href: j.status === "done" ? runHref(j.id) : null }));
  if (active) {
    if (done === 0 && bad === 0 && jobs.every((j) => j.status === "queued")) {
      return { ...base, phase: "queued", pill: "queued", title: "Research queued", line: plural(n, "topic") + " found in your idea. Research starts on your schedule.", topics };
    }
    return { ...base, phase: "researching", pill: "researching", title: "Researching " + plural(n, "question"), line: done + " finished, " + (n - done) + " running", topics };
  }
  // the canvas draws the failed state with the header and the R4 card only: no topic list
  if (bad) return { ...base, phase: "failed", pill: "needs attention", title: "Research did not finish", line: bad + " of " + n + " questions were not answered", failed: { what: "derived", notAnswered: bad, total: n } };
  return { ...base, phase: "done", pill: "finished", title: "Research finished", line: plural(done, "report") + " ready", topics };
}

// ---- writes. Each says what happened in one plain sentence; a refusal never says why in terms of anyone else.
export type Result = { ok: boolean; message: string; revision?: number; path?: string };
const refusal = (e: unknown, fallback: string): Result => {
  if (e instanceof ApiError) {
    if (e.status === 404) return { ok: false, message: "This idea is not available." };
    if (e.status === 409) return { ok: false, message: String((e.body as any)?.error ?? "That is not possible right now.") };
    if (e.status === 400) return { ok: false, message: String((e.body as any)?.error ?? fallback) };
  }
  return { ok: false, message: fallback };
};

export async function researchNow(id: string): Promise<Result> {
  try {
    await api("POST", "/workbench/ideas/" + enc(id) + "/research-now", {});
    return { ok: true, message: "Research on this idea was requested." };
  } catch (e) { return refusal(e, "Could not ask for research. Try again."); }
}
export async function revise(id: string, summary: string): Promise<Result> {
  try {
    const { data } = await api("POST", "/workbench/ideas/" + enc(id) + "/edit", { summary });
    if ((data as any)?.outcome === "unchanged") return { ok: true, message: "That is already the idea's wording. Nothing changed." };
    const n = Number((data as any)?.revision) || undefined;
    return { ok: true, revision: n, message: "Saved as " + (n ? "revision " + n : "a new revision") + ". The next research uses it; earlier runs stay with their wording." };
  } catch (e) { return refusal(e, "Could not save the new wording. Try again."); }
}
export async function archive(id: string): Promise<Result> {
  try {
    await api("POST", "/workbench/ideas/" + enc(id) + "/archive", {});
    return { ok: true, message: "Idea archived. Scheduled research for it has stopped." };
  } catch (e) { return refusal(e, "Could not archive the idea. Try again."); }
}
export async function reopen(id: string): Promise<Result> {
  try {
    await api("POST", "/workbench/ideas/" + enc(id) + "/reopen", {});
    return { ok: true, message: "Idea reopened, as it was." };
  } catch (e) { return refusal(e, "Could not reopen the idea. Try again."); }
}
// create its document: the documents API's seed (it also promotes the idea). A 409 that names the path means the document
// already exists: open that one.
export async function createDocument(id: string): Promise<Result> {
  try {
    const { data } = await api("POST", "/workbench/documents/seed", { idea_id: id });
    return typeof (data as any)?.path === "string" ? { ok: true, message: "Document created.", path: (data as any).path } : { ok: false, message: "Could not create the document. Try again." };
  } catch (e) {
    if (e instanceof ApiError && e.status === 409 && typeof (e.body as any)?.path === "string") return { ok: true, message: "It already has a document.", path: (e.body as any).path };
    return refusal(e, "Could not create the document. Try again.");
  }
}
// ---- capture (rwr-idea-capture-ui): POST /workbench/ideas {summary}. The body is the typed text and nothing else: no owner, no title (the
// server takes the first line). Why it failed is a KIND, never the server's own words: the screen turns the kind into the app's sentences.
export type Captured = { ok: true; id: string } | { ok: false; kind: "out" | "refused" | "denied" | "server" | "network"; status: number };
export async function captureIdea(text: string): Promise<Captured> {
  try {
    const { data } = await api("POST", "/workbench/ideas", { summary: text });
    const id = (data as any)?.idea_id;
    return typeof id === "string" && id ? { ok: true, id } : { ok: false, kind: "server", status: 200 };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, kind: e.status === 401 ? "out" : e.status === 400 ? "refused" : e.status === 403 ? "denied" : "server", status: e.status };
    return { ok: false, kind: "network", status: 0 };
  }
}
