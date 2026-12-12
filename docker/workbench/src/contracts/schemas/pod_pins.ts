// Podcast pins (research-workbench redesign, rwr-pod-pins-api): a person pins a moment of an episode, with an optional note, and finds
// their pins again - on the episode, and across episodes (the Pinned tab). Per user: whose pin it is comes from the identity seam; no body
// has a user or an episode field beyond the one in the path, and an unknown field is refused (strict). A pin is private to its owner,
// also on a shared episode: nobody else is told it exists.
import { z } from "../deps.ts";
import { Iso, uuid } from "./common.ts";
import { FX } from "./fixtures.ts";

const PIN_ID = "7a000000-0000-4000-8000-000000000001";

export const PodPin = z.object({
  id: uuid(PIN_ID, "pin id"),
  episode_id: uuid(FX.podcastEpisode, "the episode the pin is on"),
  episode_title: z.string().openapi({ description: "the episode's title (read now, for the Pinned tab's row)" }),
  episode_seconds: z.number().nullable().openapi({ description: "the episode's length in seconds; null when it is not known" }),
  position: z.number().openapi({ description: "the pinned moment, in seconds from the start (millisecond precision)" }),
  note: z.string().openapi({ description: "the owner's note, '' when none; private text" }),
  created_at: Iso,
  updated_at: Iso,
}).openapi("PodPin");

export const PodPinList = z.object({
  pins: z.array(PodPin),
  total: z.number().int().openapi({ description: "the caller's own pins in this list (not only this page); never a count that includes anyone else's" }),
}).openapi("PodPinList");

export const PodPinCreate = z.object({
  position: z.number().min(0).openapi({ example: 12.5, description: "the moment to pin, in seconds from the start; past the end of the episode is refused" }),
  note: z.string().max(500).optional().openapi({ example: "check this against the report", description: "an optional note (at most 500 characters); private" }),
}).strict().openapi("PodPinCreate");

export const PodPinPatch = z.object({
  note: z.string().max(500).openapi({ example: "check this against the report", description: "the new note ('' clears it); only the note can be edited" }),
}).strict().openapi("PodPinPatch");

export const PodPinRemoved = z.object({ id: uuid(PIN_ID, "the pin that was taken away") }).openapi("PodPinRemoved");

const T = "2026-12-01T12:00:00.000Z";
export const PX = {
  pin: {
    id: PIN_ID, episode_id: FX.podcastEpisode, episode_title: "Fixture episode", episode_seconds: 12.5, position: 1.5,
    note: "check this against the report", created_at: T, updated_at: T,
  },
  list: { pins: [] as unknown[], total: 1 },
  create: { position: 1.5, note: "check this against the report" },
  patch: { note: "a better note" },
  removed: { id: PIN_ID },
};
PX.list.pins.push(PX.pin);
