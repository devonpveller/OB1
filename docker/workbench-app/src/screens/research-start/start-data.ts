// The Start research dialog's data (rwr-start-research): the request it builds, and its two calls. Nothing here
// reaches anything but the workbench's own routes (lib/api.ts: same-origin /workbench/* only), and nothing here is
// kept: no storage, no URL, no module-level cache (the question and the document are private text).
//
// ONE body: the preview and the start are built from the same StartBody; the start adds only approved_question (the
// exact text the preview showed), so what the person read is what the start sends, or the server refuses (409).
import { api, ApiError } from "../../lib/api";
import { subjectOpts } from "../../lib/page-subject";
import { readDocuments } from "../home/home-data";

export type Depth = "quick" | "standard" | "deep";
// The admin's limit on one run's wall time is a setting with these bounds (init-settings-defaults.sql: research.max_wall_ms
// {"min":60000,"max":1800000}); a run never takes longer than what the admin set inside them. Said in human units, as the artboard does.
export const ADMIN_LIMIT = "(1 to 30 minutes)";
// Each depth's wall in minutes: the server's presets stop a run there (integrations/research-service/depth.ts DEPTHS wall_ms
// 300000 / 600000 / 900000). The ONE home of the cap in this app: the usual-time words below never go past it, and a test pins
// these to depth.ts. The Start dialog's "stops after N minutes" line comes from the server's preview, not from here.
export const WALL_MINUTES: Record<Depth, number> = { quick: 5, standard: 10, deep: 15 };
export const DEPTHS: { id: Depth; label: string; blurb: string; estimate: string }[] = [
  { id: "quick", label: "Quick", blurb: "one pass, a short answer", estimate: `Quick: usually about ${WALL_MINUTES.quick} minutes. A run never takes longer than the admin limit ${ADMIN_LIMIT}.` },
  { id: "standard", label: "Standard", blurb: "sources, claims and a report", estimate: `Standard: usually ${WALL_MINUTES.standard / 2} to ${WALL_MINUTES.standard} minutes. It never runs past the admin limit ${ADMIN_LIMIT}. You can steer it while it runs.` },
  { id: "deep", label: "Deep, with gaps", blurb: "follows up what is missing", estimate: `Deep: usually ${WALL_MINUTES.deep * 2 / 3} to ${WALL_MINUTES.deep} minutes, at most the admin limit ${ADMIN_LIMIT}. It follows up what is missing.` },
];

// What the run is about. There is no idea here, on purpose (operator decision 2026-11-22): an idea is researched from
// the idea itself (its own research-now), and the back end refuses an idea attach.
export type Attach = { kind: "none" } | { kind: "document"; path: string };
// rwr-research-sources: which sources the run reads (the server presets it from the person's own default)
export type Sources = "credible" | "community";
export const SOURCES: { id: Sources; label: string; blurb: string }[] = [
  { id: "credible", label: "Credible only", blurb: "papers, vendors, standards, reference sites" },
  { id: "community", label: "Also community", blurb: "forums and posts, marked as community" },
];
export const COMMUNITY_LABEL = "Community only - not a credible rating";
export const COMMUNITY_CONSENSUS_LABEL = "Community consensus";
export function sourcesText(s: Sources | null): string {
  return s === "community" ? "It reads credible sources and community posts (forums, Q&A, social), which are labelled." : s === "credible" ? "It reads credible sources only: no forums, Q&A sites or social posts." : "";
}
export type SourcesOptions = { sources_default: Sources; community_allowed: boolean; reason: string | null };
/** The dialog's Sources choice, read per mount: the person's default and whether community may be chosen. A failed read
 *  answers credible and community disabled (the server decides again on Start). */
export async function readSourcesOptions(): Promise<SourcesOptions> {
  try {
    const { data } = await api("GET", "/workbench/research/options");
    const d = data as any;
    const allowed = d?.community_allowed === true;
    return {
      sources_default: allowed && d?.sources_default === "community" ? "community" : "credible",
      community_allowed: allowed,
      reason: allowed ? null : (typeof d?.reason === "string" ? d.reason : "Community sources could not be checked, so research reads credible sources only."),
    };
  } catch {
    return { sources_default: "credible", community_allowed: false, reason: "Community sources could not be checked, so research reads credible sources only." };
  }
}
export type StartBody = { attach: Attach; question: string; depth: Depth; sources: Sources };
export type Shown = {
  question: string | null;
  topic: string | null;
  links: string[];
  depth: { name: string; rounds: number; max_fetch: number; wall_ms: number } | null;
  refusal: string | null;
  sources: Sources | null;
};
export type PreviewOut = Shown & { ok: boolean };

export const MAX_QUESTION = 2000;

// the one place the request body is made (trimmed question; the shape the route's strict schema takes)
export function bodyOf(attach: Attach, question: string, depth: Depth, sources: Sources = "credible"): StartBody {
  return { attach: attach.kind === "document" ? { kind: "document", path: attach.path } : { kind: "none" }, question: question.trim(), depth, sources };
}
export const sameBody = (a: StartBody, b: StartBody) => JSON.stringify(a) === JSON.stringify(b);
export const startBodyOf = (b: StartBody, approved: string) => ({ ...b, approved_question: approved });

const strOrNull = (v: unknown) => (typeof v === "string" ? v : null);
function shownOf(d: any): Shown {
  const dep = d?.depth;
  return {
    question: strOrNull(d?.question),
    topic: strOrNull(d?.topic),
    links: Array.isArray(d?.links) ? d.links.filter((x: unknown): x is string => typeof x === "string") : [],
    depth: dep && typeof dep === "object" && typeof dep.rounds === "number" && typeof dep.max_fetch === "number" && typeof dep.wall_ms === "number"
      ? { name: String(dep.name ?? ""), rounds: dep.rounds, max_fetch: dep.max_fetch, wall_ms: dep.wall_ms } : null,
    refusal: strOrNull(d?.refusal),
    sources: d?.sources === "community" || d?.sources === "credible" ? d.sources : null,
  };
}

// What would leave. A 200 that is not the route's answer is a FAILED preview, never an empty one.
export async function previewResearch(body: StartBody): Promise<PreviewOut> {
  const { data } = await api("POST", "/workbench/research/preview", body);
  if (!data || typeof data !== "object" || typeof (data as any).ok !== "boolean") throw new Error("unexpected answer");
  const s = shownOf(data);
  const ok = (data as any).ok === true && s.question !== null && s.question !== "";
  return { ...s, ok };
}

export type StartOutcome =
  | { kind: "started"; jobId: string }
  | { kind: "refused"; shown: Shown } // the boundary refused: nothing was created
  | { kind: "changed" } // what would leave changed since the preview: nothing was created
  | { kind: "gone" } // the document is not available (a 404: missing, trashed or not yours: one answer)
  | { kind: "unavailable" }
  | { kind: "community_off"; reason: string } // an admin switched community sources off: nothing was created
  | { kind: "failed" };

export async function startResearch(body: StartBody, approved: string): Promise<StartOutcome> {
  try {
    const { status, data } = await api("POST", "/workbench/research", startBodyOf(body, approved));
    const d = data as any;
    if (status === 202 && d?.started === true && typeof d.job_id === "string" && d.job_id !== "") return { kind: "started", jobId: d.job_id };
    if (d?.started === false) return { kind: "refused", shown: shownOf(d) };
    return { kind: "failed" };
  } catch (e) {
    if (e instanceof ApiError) {
      if (e.status === 409) return { kind: "changed" };
      if (e.status === 404) return { kind: "gone" };
      if (e.status === 503) return { kind: "unavailable" };
      if (e.status === 403) return { kind: "community_off", reason: "An admin has switched community sources off. Choose Credible only." };
    }
    return { kind: "failed" };
  }
}

// ---- the document the dialog is for ----
export type DocChoice = { path: string; title: string; ref: string }; // ref: the opaque id (the only thing an address carries)
const baseTitle = (path: string) => (path.split("/").pop() ?? path).replace(/\.md$/i, "").replace(/[-_]+/g, " ").trim() || path;

// A document the person could research: their own, live (not in the trash or the archive). The listing is the
// caller's own (the server scopes it); a path that is not in it is never offered.
const HIDDEN = /(^|\/)\.(trash|archive)\//;
export async function readMyDocuments(): Promise<DocChoice[]> {
  const rows = await readDocuments();
  return rows.filter((r) => r.path && !HIDDEN.test(r.path)).map((r) => ({ path: r.path, title: r.title.trim() || baseTitle(r.path), ref: r.ref }));
}

// The document named in the address (?document=<opaque id>), if it looks like an id at all. Nothing is read from the
// address but this one identifier; anything else (a path, a title) is "no document": the address never carries one.
const REF_SHAPE = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
export function documentFromSearch(search: string): string | null {
  const v = new URLSearchParams(search).get("document");
  return v !== null && REF_SHAPE.test(v) ? v : null;
}

// "Find a second source" (rwr-source) opens the dialog with ?source=<id>: only a source's id is read from the address (never a title).
const SRC_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function sourceFromSearch(search: string): string | null {
  const v = new URLSearchParams(search).get("source");
  return v !== null && SRC_SHAPE.test(v) ? v.toLowerCase() : null;
}
// The title of an ACTIVE source in the shared library, or null: a hidden, cut-loose, erased, held or private source, and one this
// person cannot read, give nothing (one answer), so nothing of them is prefilled or shown.
export async function readSourceForQuestion(id: string): Promise<string | null> {
  try {
    const { data } = await api<any>("GET", `/workbench/contract/references/${encodeURIComponent(id)}`);
    const t = data?.source?.title;
    return (data?.state === "active" || data?.state === "updated") && data?.source && typeof t === "string" && t.trim() ? t.trim() : null;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}
export const questionFromSource = (title: string) => `A second source for: ${title}`.slice(0, MAX_QUESTION);

// "Research this" from a document: the address that opens the dialog for it. It takes the document's opaque id (the
// listing's), never its path.
export const startResearchHref = (documentRef?: string | null) =>
  documentRef && REF_SHAPE.test(documentRef) ? `/research/start?document=${encodeURIComponent(documentRef)}` : "/research/start";

// plain words for the boundary's refusal codes: what happened and how the person can fix it; an unknown code gets the general words
const REFUSALS: Record<string, { what: string; fix: string }> = {
  no_public_evidence: { what: "There is no public page it could use to back this question.", fix: "Add a link to a public page that covers it, then try again." },
  no_candidate_passed: { what: "It could not make a question from this that is safe to send.", fix: "Try saying it more generally, or add a link to a public page." },
  // rw-link-lookup-repair: the link was not judged (the service that checks where a link leads did not answer); it is not "not public"
  link_lookup_failed: { what: "A link in this could not be checked just now, so it was not used and nothing was sent.", fix: "That can be the checking service or the link's own site. Try again in a few minutes; if it keeps failing, take the link out or use another." },
  community_link_in_credible_run: { what: "A link in this is a forum, Q&A or social page, and this run reads credible sources only.", fix: "Remove the link, or choose Also community." },
};
export function refusalWords(code: string | null): { what: string; fix: string } {
  return REFUSALS[(code ?? "").slice(0, 80)] ?? { what: "Nothing can leave the workbench from this as written.", fix: "Try saying it more generally, or add a link to a public page." };
}

// The person's own defaults for this dialog (rwr-settings-defaults): the depth to offer first, and the number of pages above which a
// run asks first. Both come from the account (GET /workbench/settings), and a value the page does not recognise is no default at all,
// so a bad or missing value changes nothing. Never kept in the browser.
export type StartDefaults = { depth: Depth | null; askOver: number | null };
export async function readStartDefaults(): Promise<StartDefaults> {
  const { data } = await api<{ settings?: { key: string; value: unknown; is_default?: boolean }[] }>("GET", "/workbench/settings", undefined, subjectOpts());
  const list = Array.isArray(data.settings) ? data.settings : [];
  const val = (k: string) => list.find((s) => s.key === k && s.is_default !== true)?.value;
  const d = val("research.default_depth");
  const n = val("research.ask_over_fetch");
  return {
    depth: d === "quick" || d === "standard" || d === "deep" ? d : null,
    askOver: typeof n === "number" && Number.isInteger(n) && n > 0 ? n : null,
  };
}
// The dialog asks before a run whose depth may read more pages than the person's limit (the depth's own page budget, as the
// preview shows it): true = ask.
export const needsAsk = (askOver: number | null, shown: Shown["depth"]) => askOver !== null && shown !== null && shown.max_fetch > askOver;

export const minutes = (ms: number) => Math.max(1, Math.round(ms / 60000));
export function limitsText(d: NonNullable<Shown["depth"]>): string {
  return `Up to ${d.rounds} ${d.rounds === 1 ? "round" : "rounds"} of searching, up to ${d.max_fetch} pages read, and it stops after ${minutes(d.wall_ms)} minutes.`;
}
