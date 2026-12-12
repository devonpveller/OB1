// Podcast pins (research-workbench redesign, rwr-pod-pins-api): pin a moment of an episode, list the pins of one episode, list them
// across episodes (the Pinned tab), edit a pin's note, delete a pin. Every call acts as the identity seam's subject (identityOf); no body
// has a user field. A pin is PRIVATE to its owner, also on a shared episode (repo/pod_pins.ts): another person's pin, a pin that is not
// there, a pin on an episode the caller can no longer open, an episode that is not theirs to open and a malformed id are ONE answer, the
// same 404 body with the same headers. Every answer is `Cache-Control: private, no-store`. No operation is an MCP tool: a pin is one
// person's own context. User-only (middleware/identity.ts USER_ONLY): a service key has no pins.
import { createRoute, z } from "../deps.ts";
import { identityOf } from "../../middleware/identity.ts";
import * as pins from "../repo/pod_pins.ts";
import { cleanNote, NOT_FOUND_BODY, PAST_END_MESSAGE, PRIVATE_NO_STORE, TOO_MANY_MESSAGE } from "../logic/pod_pins.ts";
import { parseLimit as lim } from "../logic/scope.ts";
import { PodPin, PodPinCreate, PodPinList, PodPinPatch, PodPinRemoved, PX } from "../schemas/pod_pins.ts";
import { limit, pathParam, UUID_RE } from "../schemas/common.ts";
import { FX } from "../schemas/fixtures.ts";
import { body, type ContractApp, type ContractDeps, errors, fail, json, op, PREFIX, send } from "./http.ts";

const T = ["podcast pins"];
const NO_STORE = { "cache-control": PRIVATE_NO_STORE };
const OFFSET_MAX = 100_000;

export function registerPodPins(app: ContractApp, deps: ContractDeps) {
  // the one refusal: not yours, not there, not openable, not an id - nothing says which
  // deno-lint-ignore no-explicit-any
  const missing = (c: any) => c.json(NOT_FOUND_BODY, 404, NO_STORE);

  op(app, createRoute({
    method: "post", path: `${PREFIX}/podcasts/{id}/pins`, operationId: "podcastPinCreate", tags: T,
    summary: "pin a moment of an episode the caller can open (their own, or a shared one), with an optional note; the pin is the caller's alone",
    description: "A position past the end of the episode is refused (400, a plain message). An episode that is not the caller's to open, no such episode and a " +
      "malformed id are the same 404 with the same body. The pin belongs to the caller also on someone else's shared episode, and the episode's owner never " +
      "sees it. Every answer is `Cache-Control: private, no-store`.",
    request: { params: z.object({ id: pathParam("id", FX.podcastEpisode, "episode id") }), body: body(PodPinCreate, PX.create) },
    responses: { 201: json(PodPin, PX.pin, "the pin, recorded as the caller's"), ...errors },
  }), async (c) => {
    try {
      const id = c.req.valid("param").id;
      const b = c.req.valid("json");
      const who = await identityOf(c);
      if (!UUID_RE.test(id)) return missing(c);
      const r = await pins.createPin(deps.db, who, id, b.position, cleanNote(b.note));
      if ("refused" in r) {
        if (r.refused === "past_end") return c.json({ error: PAST_END_MESSAGE }, 400, NO_STORE);
        if (r.refused === "full") return c.json({ error: TOO_MANY_MESSAGE }, 409, NO_STORE);
        return missing(c);
      }
      c.header("cache-control", PRIVATE_NO_STORE);
      return send(c, PodPin, r.pin, 201);
    } catch (e) {
      c.header("cache-control", PRIVATE_NO_STORE);
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "get", path: `${PREFIX}/podcasts/{id}/pins`, operationId: "podcastPinsOfEpisode", tags: T,
    summary: "the caller's own pins on one episode, by moment (the markers on the scrubber and the per-episode list)",
    description: "Only the caller's own: nobody else's pin, count or total is in the answer, also on a shared episode. An episode the caller cannot open is the same 404 as a missing one.",
    request: { params: z.object({ id: pathParam("id", FX.podcastEpisode, "episode id") }) },
    responses: { 200: json(PodPinList, PX.list, "the caller's pins on the episode"), ...errors },
  }), async (c) => {
    try {
      const id = c.req.valid("param").id;
      const who = await identityOf(c);
      if (!UUID_RE.test(id)) return missing(c);
      const r = await pins.pinsOfEpisode(deps.db, who, id);
      if (!r) return missing(c);
      c.header("cache-control", PRIVATE_NO_STORE);
      return send(c, PodPinList, { pins: r, total: r.length });
    } catch (e) {
      c.header("cache-control", PRIVATE_NO_STORE);
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "get", path: `${PREFIX}/podcast-pins`, operationId: "podcastPinsList", tags: T,
    summary: "the caller's own pins across episodes, newest first (the Pinned tab)",
    description: "Only pins on episodes the caller can open now (their own, or shared now): an episode unshared later stops being returned. `total` is the caller's own, not only this page.",
    request: { query: z.object({ limit: limit(200, 500), offset: z.string().optional().openapi({ param: { name: "offset", in: "query", example: "0" }, description: "pins to skip" }) }) },
    responses: { 200: json(PodPinList, PX.list, "the caller's pins"), ...errors },
  }), async (c) => {
    try {
      const q = c.req.valid("query");
      const who = await identityOf(c);
      const off = Math.min(OFFSET_MAX, Math.max(0, Number.parseInt(q.offset ?? "0", 10) || 0));
      const r = await pins.allPins(deps.db, who, lim(q.limit, 200, 500), off);
      if (!r) return missing(c);
      c.header("cache-control", PRIVATE_NO_STORE);
      return send(c, PodPinList, r);
    } catch (e) {
      c.header("cache-control", PRIVATE_NO_STORE);
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "patch", path: `${PREFIX}/podcast-pins/{id}`, operationId: "podcastPinEdit", tags: T,
    summary: "change the note of one of the caller's own pins; another person's pin is not found, exactly as a missing one is",
    request: { params: z.object({ id: pathParam("id", PX.pin.id, "pin id") }), body: body(PodPinPatch, PX.patch) },
    responses: { 200: json(PodPin, { ...PX.pin, note: PX.patch.note }, "the pin, updated"), ...errors },
  }), async (c) => {
    try {
      const id = c.req.valid("param").id;
      const b = c.req.valid("json");
      const who = await identityOf(c);
      if (!UUID_RE.test(id)) return missing(c);
      const r = await pins.editNote(deps.db, who, id, cleanNote(b.note));
      if (!r) return missing(c);
      c.header("cache-control", PRIVATE_NO_STORE);
      return send(c, PodPin, r);
    } catch (e) {
      c.header("cache-control", PRIVATE_NO_STORE);
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "delete", path: `${PREFIX}/podcast-pins/{id}`, operationId: "podcastPinRemove", tags: T,
    summary: "take one of the caller's own pins away; another person's pin is not found, exactly as a missing one is",
    request: { params: z.object({ id: pathParam("id", PX.pin.id, "pin id") }) },
    responses: { 200: json(PodPinRemoved, PX.removed, "the pin is gone; the episode is untouched"), ...errors },
  }), async (c) => {
    try {
      const id = c.req.valid("param").id;
      const who = await identityOf(c);
      if (!UUID_RE.test(id)) return missing(c);
      if (!(await pins.removePin(deps.db, who, id))) return missing(c);
      c.header("cache-control", PRIVATE_NO_STORE);
      return send(c, PodPinRemoved, { id });
    } catch (e) {
      c.header("cache-control", PRIVATE_NO_STORE);
      return fail(c, e);
    }
  });
}
