// rwr-doc-gaps-api: "research these" queues ONE gap-kind run through the existing research path (refinery.ts queueResearch: the
// workspace caller key, the local model, the prompt kept owner-scoped in research_prompts). Whatever goes wrong is answered without
// the service's own words. rw-research-text-check: what is known of a start that WAS sent (textcheck/start.ts) goes on as it is;
// every other error comes before anything was sent, so it may be told as "not started".
import { Conflict, NotFound } from "../contracts/repo/lifecycle.ts";
import { type QueueResearch, ResearchUnavailable } from "../contracts/repo/gaps.ts";
import { isStartAnswer } from "../textcheck/start.ts";
import { DocError } from "./repo.ts";
import { queueResearch, type RefineryDeps } from "./refinery.ts";

export const gapQueue = (deps: () => RefineryDeps): QueueResearch => async (path, query, who) => {
  try {
    return await queueResearch(deps(), path, { query, kind: "gap" }, who);
  } catch (e) {
    if (isStartAnswer(e)) throw e;
    if (e instanceof DocError && e.status === 404) throw new NotFound("no such document");
    if (e instanceof DocError && e.status === 409) throw new Conflict(e.message); // not listed yet: save the document first
    throw new ResearchUnavailable("the research run could not be queued");
  }
};
