// Attention tracking (research-workbench redesign, rwr-attention-api; Q7): the caller's own switch, don't-track topics,
// events and Clear history. Every call acts as the identity seam's subject (identityOf); the bodies have no user field.
// The caller reads and writes only their own; there is no id of another person's to name, so nothing can answer differently
// for "theirs" and "missing". No operation is an MCP tool, and the USER_ONLY rule keeps a service key out.
//
// Who emits events (the plan leaves it open; recorded here): the new app, from the screen the person is on, in batches -
// the server never infers attention from a request it served (a read of a document, a search) because those carry the text
// the person must never have kept. The app sends a topic slug, a kind and a count; nothing else is accepted.
import { createRoute } from "../deps.ts";
import * as at from "../repo/attention.ts";
import {
  ATX, Attention, AttentionClear, AttentionCleared, AttentionEvents, AttentionRecorded, AttentionStateSet, AttentionTopicSet, AttentionUntracked, NOTICE,
} from "../schemas/attention.ts";
import { body, type ContractApp, type ContractDeps, errors, fail, json, op, PREFIX, send } from "./http.ts";
import { identityOf } from "../../middleware/identity.ts";

const T = ["attention (Q7)"];
const P = `${PREFIX}/attention`;

export function registerAttention(app: ContractApp, deps: ContractDeps) {
  const view = async (c: Parameters<typeof identityOf>[0]) => ({ ...(await at.getAttention(deps.db, await identityOf(c))), notice: NOTICE });

  op(app, createRoute({
    method: "get", path: P, operationId: "attentionGet", tags: T,
    summary: "the caller's attention switch, what is counted, their don't-track topics and how many events are held",
    description: "State is off until the caller switches it on (asked once); `notice` is the plain description shown before they do.",
    responses: { 200: json(Attention, ATX.attention, "the caller's own attention state"), ...errors },
  }), async (c) => {
    try {
      return send(c, Attention, await view(c));
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "put", path: `${P}/state`, operationId: "attentionSetState", tags: T,
    summary: "switch the caller's attention tracking on, pause it, or switch it off",
    description: "The state is a key of the attention_states registry; anything else is refused (422). Pausing or switching off keeps what is held; Clear history removes it.",
    request: { body: body(AttentionStateSet, ATX.stateSet) },
    responses: { 200: json(Attention, ATX.attention, "the caller's attention state after the change"), ...errors },
  }), async (c) => {
    try {
      await at.setAttentionState(deps.db, deps.registry, await identityOf(c), c.req.valid("json").state);
      return send(c, Attention, await view(c));
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "post", path: `${P}/events`, operationId: "attentionRecord", tags: T,
    summary: "record the caller's own attention events (topic, kind, count); nothing is written unless tracking is on",
    description: "Up to 50 events. A topic is a slug, a kind a key of the attention_kinds registry, a count 1-1440; the time is the server's. With tracking off or paused, or for a topic the caller does not track, the answer is 200 with recorded 0.",
    request: { body: body(AttentionEvents, ATX.events) },
    responses: { 200: json(AttentionRecorded, ATX.recorded, "how many events were written"), ...errors },
  }), async (c) => {
    try {
      return send(c, AttentionRecorded, await at.recordEvents(deps.db, deps.registry, await identityOf(c), c.req.valid("json").events));
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "put", path: `${P}/untracked`, operationId: "attentionUntrack", tags: T,
    summary: "stop tracking one topic for the caller (no further rows for it)",
    description: "The topic is in the body ({topic}), never in the path. Earlier rows for the topic stay until Clear history or the 12-week retention.",
    request: { body: body(AttentionTopicSet, ATX.topicSet) },
    responses: { 200: json(AttentionUntracked, ATX.untracked, "the topic is on the caller's don't-track list"), ...errors },
  }), async (c) => {
    try {
      const t = c.req.valid("json").topic;
      await at.markUntracked(deps.db, await identityOf(c), t);
      return send(c, AttentionUntracked, { topic: t, tracked: false });
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "delete", path: `${P}/untracked`, operationId: "attentionTrack", tags: T,
    summary: "track one topic again for the caller",
    request: { body: body(AttentionTopicSet, ATX.topicSet) },
    responses: { 200: json(AttentionUntracked, { ...ATX.untracked, tracked: true }, "the topic is off the caller's don't-track list"), ...errors },
  }), async (c) => {
    try {
      const t = c.req.valid("json").topic;
      await at.unmarkUntracked(deps.db, await identityOf(c), t);
      return send(c, AttentionUntracked, { topic: t, tracked: true });
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "post", path: `${P}/history/clear`, operationId: "attentionClear", tags: T,
    summary: "Clear history: delete every attention event of the caller's, for good",
    description: "The body carries the typed confirmation, exactly \"clear history\"; anything else is refused (400) and nothing is deleted. The caller's switch and don't-track topics are kept.",
    request: { body: body(AttentionClear, ATX.clear) },
    responses: { 200: json(AttentionCleared, ATX.cleared, "how many events were deleted"), ...errors },
  }), async (c) => {
    try {
      c.req.valid("json");
      return send(c, AttentionCleared, { deleted: await at.clearHistory(deps.db, await identityOf(c)) });
    } catch (e) {
      return fail(c, e);
    }
  });
}
