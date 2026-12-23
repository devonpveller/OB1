// gap.ts - rw-boundary-brainstorm: a brainstorm's gap research starts ONLY from a de-personalised question, through the
// research service's request boundary (POST /research/derived, item kind 'brainstorm', purpose 'brainstorm-gap').
//
//   - the refinery's model phrases the gap; a gap it cannot phrase starts NO job (the old code filed the operator's own
//     reply as a research job under the shared key: that fallback is gone);
//   - the door gets the PERSONAL item (the phrased gap and the reply, as fields the boundary keeps only long enough to
//     deny their tokens) plus the thread's shared-source links; the boundary forms the public question itself;
//   - a refusal (or no owner for the thread) starts no job and the thread gets one private 'rephrase' message, which
//     quotes nothing of the reply;
//   - the finished result is posted back to the thread, and the delivery is recorded on the private hand-back through
//     POST /research/derived/delivered (the same record the digest writes).
// Pure of the service: index.ts passes its model, the door, the poll and the (channel-checked) post. No network here.
import type { JobResult } from "./deliver.ts";

export const GAP_REPHRASE =
  "🔎 I couldn't turn that into a research question I can look up from public sources without carrying your own words along. " +
  "Could you rephrase it as a general question about the topic? No research was started.";
export const GAP_STARTED =
  "🔎 No grounded claims cover that yet — I won't answer from guesswork. I've started research on the gap, from a public-sources question " +
  "(not your wording).\n\nI'll follow up in this thread when it lands, then we can hone it on solid ground.";
// rw-link-lookup-repair: the boundary could not look up a link's address (no name-lookup service answered): not a reason to
// rephrase, and no verdict on the link
export const GAP_LINKS_UNCHECKED =
  "⚠ I couldn't check the links in this thread just now, so research on that gap did not start. Nothing is wrong with them: try again in a little while.";
export const LINK_LOOKUP_REFUSAL = "link_lookup_failed";
export const LANDED_HEAD = "🔬 **Research landed on that gap** — now grounded, so we can keep honing:";
export const GAP_UNAVAILABLE =
  "⚠ I couldn't confirm that research on that gap started. If it did, its result will be posted in this thread when it lands; if nothing arrives, try again in a little while.";

export interface GapInput {
  channelId: string;
  threadRoot: string;
  /** the operator's reply post (private id: hand-back only) */
  postId: string;
  /** the idea's owner (ideas.owner_sub for this thread); null = nobody to hand the result back to */
  ownerSub: string | null;
  reply: string;
  /** the operator's Mattermost username: an identity string the boundary must keep out of the question */
  username: string;
  /** shared-source links found in the thread (threadSourceLinks) */
  links: string[];
}

export type DoorAnswer = { jobId: string } | { refused: string };

export interface GapDeps {
  /** the refinery's model phrases ONE focused gap question; empty / null = it could not */
  phrase(): Promise<string | null | undefined>;
  /** POST /research/derived */
  door(body: Record<string, unknown>): Promise<DoorAnswer>;
  /** poll a job to a terminal state */
  poll(jobId: string): Promise<{ ok: boolean; result?: JobResult; error?: string }>;
  /** a post into the thread - index.ts wires privatePost (the channel check before every post) */
  post(message: string): Promise<unknown>;
  /** POST /research/derived/delivered for the one job */
  delivered(d: { job_id: string; ok: boolean }): Promise<unknown>;
  /** the refinery marks a job it is delivering itself, so the resume sweep leaves it alone */
  onJob?(jobId: string, done: boolean): void;
}

/** The door's body. Never a query, options, seed content, callback or thread id (the door refuses those). */
export function doorRequest(i: GapInput, gap: string): Record<string, unknown> {
  return {
    purpose: "brainstorm-gap",
    item: {
      kind: "brainstorm",
      id: i.postId,
      owner_sub: i.ownerSub,
      fields: { gap, reply: i.reply },
      links: i.links,
      identity: i.username ? [i.username] : [],
    },
    deliver: { mm_channel: i.channelId, mm_root: i.threadRoot },
  };
}

/** The shared-source links in a thread: ONLY the URLs listed under the "**Sources**" heading of the dossier (the thread's
 *  root post) and of the refinery's own "Research landed" posts - the research's cited sources. Never a human's post (a
 *  person may paste a private link), and never any other bot post: an older "started research on" notice or a grounded
 *  reply's "Open (needs research)" tail QUOTES a human's words, so a link in it is a human's link. The door re-checks
 *  every one (public, anonymous fetch). */
export function threadSourceLinks(
  posts: Array<{ id?: string; user_id?: string; message?: string }>, botId: string, rootId: string, cap = 20,
): string[] {
  const out: string[] = [];
  for (const p of posts) {
    if (String(p.user_id ?? "") !== botId) continue;
    const msg = String(p.message ?? "");
    if (!(String(p.id ?? "") === rootId || msg.startsWith(LANDED_HEAD))) continue;
    // the heading is a line of its own, and the LAST one: the refinery appends its Sources block after the synthesis / the
    // idea's own text (which may hold the words), so an earlier match can sit inside text that is not the block
    const heads = [...msg.matchAll(/^\*\*Sources\*\*[ \t]*$/gm)];
    if (!heads.length) continue;
    const at = heads[heads.length - 1];
    const section = msg.slice((at.index ?? 0) + at[0].length).split(/\n\s*\n/)[0];
    for (const m of section.matchAll(/https?:\/\/[^\s<>\])"']+/g)) {
      const u = m[0].replace(/[.,;:!?)]+$/, "");
      if (u && !out.includes(u)) out.push(u);
      if (out.length >= cap) return out;
    }
  }
  return out;
}

function landed(result: JobResult | undefined): string {
  const r = result ?? {};
  const synthesis = String(r.synthesis ?? "").trim() || "_(the research returned no synthesis)_";
  const sources = Array.isArray(r.cited_sources) ? r.cited_sources as Array<Record<string, unknown>> : [];
  const srcLines = sources.slice(0, 6).map((s, i) => `${i + 1}. ${String(s.title ?? s.url ?? "source")}${s.url ? ` — ${s.url}` : ""}`);
  const parts = [LANDED_HEAD, synthesis];
  if (srcLines.length) parts.push(`**Sources**\n${srcLines.join("\n")}`);
  return parts.join("\n\n");
}

/** The whole gap flow. 'rephrase': no job was started (the thread got the one private rephrase message).
 *  'unavailable': the door could not be reached. 'started': a derived job ran and its outcome was posted. */
export async function runGapResearch(d: GapDeps, i: GapInput): Promise<"rephrase" | "unavailable" | "started"> {
  const gap = String((await d.phrase()) ?? "").trim();
  if (!gap || !i.ownerSub) { await d.post(GAP_REPHRASE); return "rephrase"; }
  let ans: DoorAnswer;
  try { ans = await d.door(doorRequest(i, gap)); }
  catch (e) { console.error(`gap door failed (${i.threadRoot.slice(0, 8)}): ${(e as Error).message}`); await d.post(GAP_UNAVAILABLE); return "unavailable"; }
  if ("refused" in ans && ans.refused === LINK_LOOKUP_REFUSAL) { await d.post(GAP_LINKS_UNCHECKED); return "unavailable"; }
  if ("refused" in ans) { await d.post(GAP_REPHRASE); return "rephrase"; }
  let ok = false;
  d.onJob?.(ans.jobId, false);
  try {
    await d.post(GAP_STARTED);
    const jr = await d.poll(ans.jobId);
    await d.post(jr.ok ? landed(jr.result) : `⚠ Research on that gap didn't complete (${jr.error ?? "unknown"}). Try again or rephrase.`);
    ok = jr.ok;
  } finally {
    await d.delivered({ job_id: ans.jobId, ok }).catch((e) => console.error(`gap delivery record failed: ${(e as Error).message}`));
    d.onJob?.(ans.jobId, true);
  }
  return "started";
}

/** One resume sweep: the queued hand-backs of finished brainstorm-gap jobs that nobody delivered - the refinery restarted
 *  between the door's 202 and the delivery, the door call timed out while the service went on, or the delivery record
 *  failed. Each one that is OURS (its deliver names this channel and a thread; only our own key reads its result) gets its
 *  outcome posted to its thread (through the channel check) and is closed delivered / failed. A job the live flow is
 *  delivering (inFlight) is left to it. A row that names another channel (or no thread) is never posted anywhere, but when
 *  our own key can read its result it is OURS and nobody can ever deliver it: it is closed failed, so it stops shadowing the
 *  list (the list is oldest-first and capped). Returns how many it closed. */
export interface ResumeDeps {
  /** handback_deliverables('brainstorm-gap'): finished jobs whose hand-back is still queued */
  list(): Promise<Array<{ job_id: string; deliver: Record<string, unknown> | null }>>;
  inFlight(jobId: string): boolean;
  /** the narrow read: null = not readable (not ours / not finished); else the outcome */
  read(jobId: string): Promise<{ ok: boolean; result?: JobResult; error?: string } | null>;
  /** a post into a thread of OUR channel - index.ts wires privatePost */
  post(rootId: string, message: string): Promise<unknown>;
  delivered(d: { job_id: string; ok: boolean }): Promise<unknown>;
  /** the channel this refinery posts in */
  channelId: string;
}
export async function resumeGapDeliveries(d: ResumeDeps): Promise<number> {
  let closed = 0;
  for (const row of await d.list()) {
    const jobId = String(row.job_id ?? "");
    const dv = row.deliver ?? {};
    const root = String(dv.mm_root ?? "");
    if (!jobId || d.inFlight(jobId)) continue;
    const postable = !!root && String(dv.mm_channel ?? "") === d.channelId;
    // a read that THROWS (the service answered 5xx, a network error: gapReader) leaves the row open and the sweep goes on; it is read again next tick
    let jr: Awaited<ReturnType<ResumeDeps["read"]>>;
    try { jr = await d.read(jobId); } catch (e) { console.error(`gap resume read failed (${jobId.slice(0, 8)}), retried next tick: ${(e as Error).message}`); continue; }
    if (!jr) continue;
    let ok = false;
    if (!postable) { /* ours but undeliverable here: close it failed, post nothing */ } else try {
      await d.post(root, jr.ok ? landed(jr.result) : `⚠ Research on that gap didn't complete (${jr.error ?? "unknown"}). Try again or rephrase.`);
      ok = jr.ok;
    } catch (e) {
      console.error(`gap resume post failed (${root.slice(0, 8)}): ${(e as Error).message}`);
    }
    await d.delivered({ job_id: jobId, ok }).then(() => { closed++; }).catch((e) => console.error(`gap resume delivery record failed: ${(e as Error).message}`));
  }
  return closed;
}

/** rw-brainstorm-gap-caller (brainstorm review v7 F2): one read of the research service's narrow result for a brainstorm-gap job
 *  (GET /research/derived/result/:id). `ok` is the HTTP verdict; `http` the status it answered, kept so the caller can tell
 *  "this key may not read it" (404) from "the service could not answer" (anything else). */
export interface DerivedAnswer { ok: boolean; http: number; status?: string; result?: JobResult; error?: string }
export async function fetchDerivedResult(f: typeof fetch, base: string, key: string, jobId: string): Promise<DerivedAnswer> {
  const r = await f(`${base}/research/derived/result/${jobId}`, { headers: { "x-brain-key": key } });
  if (!r.ok) { await r.body?.cancel(); return { ok: false, http: r.status }; }
  const j = await r.json();
  return { ok: true, http: r.status, status: j.status, result: j.result ?? undefined, error: j.error };
}

/** The resume sweep's read. ONLY a 404 means "not ours" (another key's row; slot 780 answers every non-owner the missing-id 404), and
 *  only that is remembered in `notOurs`. Any other non-ok answer (a 500 or 503 while the research service restarts) and a network
 *  error THROW, so the row is read again on the next tick - a finished job of ours is never given up on after one bad answer.
 *  A 2xx answer that is not finished yet is simply not read this tick. */
export function gapReader(fetchResult: (jobId: string) => Promise<DerivedAnswer>, notOurs: Set<string>): ResumeDeps["read"] {
  return async (id) => {
    if (notOurs.has(id)) return null;
    const jr = await fetchResult(id);
    if (jr.ok) {
      if (jr.status === "done") return { ok: true, result: jr.result ?? {} };
      if (jr.status === "error" || jr.status === "cancelled") return { ok: false, error: jr.error || jr.status };
      return null;
    }
    if (jr.http === 404) { notOurs.add(id); return null; }
    throw new Error(`research derived result ${jr.http}`);
  };
}
