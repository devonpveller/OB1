// rw-claim-read: GET /workbench/contract/claims/{id} - one claim, for a page that opens a claim by its address. Its own file:
// other items add routes to the same contract at the same time.
// Not an MCP tool (no x-mcp-tool): it can return the owner's private claim.
// Every "you have no such claim" is one answer - a missing id, a malformed one, another person's private claim, a claim of a
// hidden report - and a malformed or filtered request runs the same statements as a missing id, so it takes the same time.
import { createRoute, z } from "../deps.ts";
import { claimRead } from "../repo/claim_read.ts";
import { pathParam, UUID_RE } from "../schemas/common.ts";
import { ClaimRead, CLAIM_READ_EXAMPLE } from "../schemas/claim_read.ts";
import { FX } from "../schemas/fixtures.ts";
import { identityOf } from "../../middleware/identity.ts";
import { seesHiddenSources } from "../logic/hidden.ts";
import { claimOwnerOf } from "./claim_owner.ts";
import { type ContractApp, type ContractDeps, errors, fail, json, op, PREFIX, send } from "./http.ts";

export const CLAIM_NOT_FOUND = { error: "no claim with this id" };
const NO_ID = "00000000-0000-0000-0000-000000000000";

export function registerClaimRead(app: ContractApp, deps: ContractDeps) {
  const claimOwner = claimOwnerOf(deps);
  app.use(`${PREFIX}/claims/:id`, async (c, next) => {
    await next();
    c.res.headers.set("Cache-Control", "private, no-store");
  });
  op(app, createRoute({
    method: "get", path: `${PREFIX}/claims/{id}`, operationId: "claimRead", tags: ["claim read"],
    summary: "claimRead(id) - one claim as the claims list gives it, with each source's own words, the claims it rests on or " +
      "that contradict it, and its topic page; a claim the caller may not see answers like a missing one",
    request: { params: z.object({ id: pathParam("id", FX.claim, "a claim id") }) },
    responses: { 200: json(ClaimRead, CLAIM_READ_EXAMPLE, "the claim"), ...errors },
  }), async (c) => {
    try {
      const given = c.req.valid("param").id;
      // this read takes no scope parameters: a caller that sends the cloud door's filter gets nothing, never an unscoped claim.
      // The parameter being THERE is enough, empty or repeated or with its name percent-encoded (the list reads empty as none).
      const usable = UUID_RE.test(given) && !new URL(c.req.url).searchParams.has("metadata_filter");
      const r = await claimRead(deps.db, usable ? given.toLowerCase() : NO_ID, {
        owner: claimOwner(c), seeHidden: seesHiddenSources(await identityOf(c)),
      });
      if (!r || !usable) return c.json(CLAIM_NOT_FOUND, 404);
      return send(c, ClaimRead, r);
    } catch (e) {
      return fail(c, e, { quiet: true });
    }
  });
}
