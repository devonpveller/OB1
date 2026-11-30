// Saved items (research-workbench redesign, rwr-saved): list, save, mark read and take away the caller's own reading list and
// favourites. Every call acts as the identity seam's subject (identityOf); the bodies have no user field. A person reads only their
// own; another person's saved item by id is not found, exactly as a missing one is (the same 404 body). A save of a source or claim
// the caller may not see (another person's private one) is the same "no such item" as one that does not exist. No operation is an
// MCP tool: a saved list is one person's own context.
import { createRoute, z } from "../deps.ts";
import * as sv from "../repo/saved.ts";
import { SavedByTopic, SavedCreate, SavedItem, SavedList, SavedPatch, SavedRemoved, SVX } from "../schemas/saved.ts";
import { limit, pathParam, queryParam } from "../schemas/common.ts";
import { parseLimit as lim } from "../logic/scope.ts";
import { body, type ContractApp, type ContractDeps, errors, fail, json, op, PREFIX, send } from "./http.ts";
import { identityOf } from "../../middleware/identity.ts";
import { REGISTRY, requireRegistered } from "../registry.ts";
import { FX } from "../schemas/fixtures.ts";

const T = ["saved (reading list and favourites)"];
const P = `${PREFIX}/saved`;
const UUIDISH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const NO_SUCH_SAVED = { error: "no such saved item" };

export function registerSaved(app: ContractApp, deps: ContractDeps) {
  op(app, createRoute({
    method: "get", path: P, operationId: "savedList", tags: T,
    summary: "the caller's own saved items (reading list: unread first, then newest; favourites newest first), with the unread count",
    description: "`total` and `unread` are the caller's own, never a shared count. Each item's `view` is read from the item now: a source that was " +
      "hidden, cut loose or erased shows its state and reason and none of its words.",
    request: { query: z.object({ limit: limit(200, 500), kind: queryParam("kind", "reading", "only this kind: reading or favourite") }) },
    responses: { 200: json(SavedList, SVX.list, "the caller's saved items"), ...errors },
  }), async (c) => {
    try {
      const q = c.req.valid("query");
      if (q.kind) await requireRegistered(deps.registry, REGISTRY.savedKinds, q.kind);
      return send(c, SavedList, await sv.listSaved(deps.db, await identityOf(c), { limit: lim(q.limit, 200, 500), kind: q.kind }));
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "get", path: `${P}/favourites-by-topic`, operationId: "savedFavouritesByTopic", tags: T,
    summary: "the caller's favourites grouped by topic (a source's tags, a claim's thread); an item sits under each of its topics, those with none last",
    request: { query: z.object({ limit: limit(500, 500) }) },
    responses: { 200: json(SavedByTopic, SVX.byTopic, "the caller's favourites, grouped"), ...errors },
  }), async (c) => {
    try {
      return send(c, SavedByTopic, await sv.favouritesByTopic(deps.db, await identityOf(c), { limit: lim(c.req.valid("query").limit, 500, 500) }));
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "get", path: `${P}/of-item`, operationId: "savedOfItem", tags: T,
    summary: "how the caller has saved ONE item (its saved ids and kinds), so a star can show on or off; reads nothing of the item",
    request: {
      query: z.object({
        item_kind: queryParam("item_kind", "source", "source, claim or reference"),
        item_id: queryParam("item_id", FX.sourceActive, "the item's id"),
      }),
    },
    responses: {
      200: json(
        z.object({ saved: z.array(z.object({ id: z.string(), kind: z.string(), read: z.boolean() })) }).openapi("SavedOfItem"),
        { saved: [{ id: SVX.item.id, kind: "reading", read: false }] },
        "the caller's own saved rows for the item (empty when none)",
      ),
      ...errors,
    },
  }), async (c) => {
    try {
      const q = c.req.valid("query");
      if (!q.item_kind || !q.item_id) return c.json({ error: "item_kind and item_id are required" }, 400);
      await requireRegistered(deps.registry, REGISTRY.savedItemKinds, q.item_kind);
      if (!UUIDISH.test(q.item_id)) return c.json({ error: "item_id must be an id" }, 400);
      return c.json(await sv.savedOfItem(deps.db, await identityOf(c), q.item_kind, q.item_id.toLowerCase()) as never);
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "post", path: P, operationId: "savedCreate", tags: T,
    summary: "save a source, claim or reference to the caller's reading list or favourites (for the caller only)",
    description: "Both kinds are keys of registries; anything else is refused (422). Saving the same thing the same way twice is the same saved item. " +
      "An item the caller may not see (another person's private source or private-report claim) is the same 404 as one that does not exist. " +
      "Only a reference to the item is stored, never any of its words. Nothing about the item, and nobody else's view, changes.",
    request: { body: body(SavedCreate, SVX.create) },
    responses: { 201: json(SavedItem, SVX.item, "the saved item, recorded as the caller's"), ...errors },
  }), async (c) => {
    try {
      return send(c, SavedItem, await sv.saveItem(deps.db, deps.registry, await identityOf(c), c.req.valid("json")), 201);
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "patch", path: `${P}/{id}`, operationId: "savedMarkRead", tags: T,
    summary: "mark one of the caller's reading-list items read, or unread again; another person's is not found",
    request: { params: z.object({ id: pathParam("id", SVX.item.id, "saved item id") }), body: body(SavedPatch, SVX.patch) },
    responses: { 200: json(SavedItem, { ...SVX.item, read: true, read_at: "2026-11-30T12:05:00.000Z" }, "the saved item, updated"), ...errors },
  }), async (c) => {
    try {
      const id = c.req.valid("param").id;
      if (!UUIDISH.test(id)) return c.json(NO_SUCH_SAVED, 404);
      const r = await sv.markRead(deps.db, await identityOf(c), id, c.req.valid("json").read);
      if (r === "favourite") return c.json({ error: "only a reading-list item can be marked read" }, 400);
      return r ? send(c, SavedItem, r) : c.json(NO_SUCH_SAVED, 404);
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "delete", path: `${P}/{id}`, operationId: "savedRemove", tags: T,
    summary: "take one of the caller's own saved items away; another person's is not found",
    request: { params: z.object({ id: pathParam("id", SVX.item.id, "saved item id") }) },
    responses: { 200: json(SavedRemoved, SVX.removed, "the saved item is gone; the item itself is untouched"), ...errors },
  }), async (c) => {
    try {
      const id = c.req.valid("param").id;
      const gone = UUIDISH.test(id) && await sv.unsave(deps.db, await identityOf(c), id);
      return gone ? send(c, SavedRemoved, { id }) : c.json(NO_SUCH_SAVED, 404);
    } catch (e) {
      return fail(c, e);
    }
  });
}
