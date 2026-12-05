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
export const LANDED_HEAD = "🔬 **Research landed on that gap** — now grounded, so we can keep honing:";
export const GAP_UNAVAILABLE = "⚠ I couldn't start research on that gap right now. Try again in a little while.";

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
    const at = msg.indexOf("**Sources**");
    if (at < 0) continue;
    const section = msg.slice(at + "**Sources**".length).split(/\n\s*\n/)[0];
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
  if ("refused" in ans) { await d.post(GAP_REPHRASE); return "rephrase"; }
  let ok = false;
  try {
    await d.post(GAP_STARTED);
    const jr = await d.poll(ans.jobId);
    await d.post(jr.ok ? landed(jr.result) : `⚠ Research on that gap didn't complete (${jr.error ?? "unknown"}). Try again or rephrase.`);
    ok = jr.ok;
  } finally {
    await d.delivered({ job_id: ans.jobId, ok }).catch((e) => console.error(`gap delivery record failed: ${(e as Error).message}`));
  }
  return "started";
}
