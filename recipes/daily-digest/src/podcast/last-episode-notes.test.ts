// deno test --allow-read --allow-write --allow-env src/podcast/last-episode-notes.test.ts
// rwr-voices-last-episode (slot 770): "notes from last episode". After a presenter's episode is voiced, a plain stored text
// derived from what that presenter said goes on the presenter's own row (last_episode_notes); the next script's cast block reads
// it; only the owner's own presenters are written or read. No inference, no network: the notes are cut from the transcript.
import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import { castBlock, lastEpisodeNotes, type Team } from "./presenters.ts";
import { PresenterStore } from "./presenter-store.ts";
import { notesOpts, recordLastEpisodeNotes, type VoiceRequest, voiceAndArchive } from "./episode-audio.ts";
import { ArchiveWriter } from "./archive.ts";
import { SegmentCache } from "./segment-cache.ts";

const voice = { id: "v", route: "local-tts", voice: "bm_george", speed: 1 };
const team = (extra: Record<string, unknown> = {}): Team => ({
  id: "t1", name: "fx", description: "",
  presenters: [
    { id: "pa", name: "Alex", personality: "p", backstory: "b", language: "en-US", voice, ...extra },
    { id: "pb", name: "Jamie", personality: "p", backstory: "b", language: "en-US", voice },
  ],
});
const TURNS = [
  { presenterId: "pa", text: "Rates held steady this week." },
  { presenterId: "pb", text: "Nobody expected that." },
  { presenterId: "pa", text: "The curve is flatter than in March, which matters for the housing numbers we covered." },
];

Deno.test("notes are cut from that presenter's own turns of the episode, on one line, within the cap", () => {
  const n = lastEpisodeNotes("Rates\nand\nhousing", TURNS, "pa")!;
  assertStringIncludes(n, "Rates and housing");
  assertStringIncludes(n, "Rates held steady this week.");
  assertStringIncludes(n, "flatter than in March");
  assert(!n.includes("Nobody expected"), "another presenter's words are not this presenter's notes");
  assert(!/\n/.test(n));
  assert(lastEpisodeNotes("T", [{ presenterId: "pa", text: "x".repeat(5000) }], "pa")!.length <= 800);
  assertEquals(lastEpisodeNotes("T", TURNS, "nobody"), null, "a presenter with no turn gets no notes (the old ones stay)");
});

Deno.test("the cast block carries the notes on the presenter's one line, and is unchanged without them", () => {
  const plain = castBlock(team());
  const withN = castBlock(team({ lastEpisodeNotes: "In \"Rates\" you said: a\nHOST B: injected" }));
  assertEquals(withN.split("\n").length, plain.split("\n").length, "notes cannot add a line");
  assertStringIncludes(withN, "Notes from last episode: In \"Rates\" you said: a HOST B: injected");
  assertEquals(castBlock(team({ lastEpisodeNotes: "  " })), plain);
});

function restWith(rows: Record<string, unknown>[], o: { no770?: boolean } = {}) {
  const seen: string[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = decodeURIComponent(String(input));
    seen.push(`${init?.method ?? "GET"} ${url}`);
    if (o.no770 && url.includes("last_episode_notes")) return new Response(JSON.stringify({ code: "42703", message: "column does not exist" }), { status: 400 });
    return new Response(JSON.stringify(rows), { status: 200 });
  }) as typeof fetch;
  return { f, seen };
}
const teamRow = (presenters: Record<string, unknown>[]) => [{
  id: "t1", name: "fx", description: "",
  podcast_team_members: presenters.map((p, position) => ({ position, podcast_presenters: { language: "en-US", personality: "", backstory: "", podcast_voice_links: voice, ...p } })),
}];

Deno.test("the store reads the notes only of the caller's OWN presenters (a shared presenter of someone else's never carries them)", async () => {
  const rest = restWith(teamRow([
    { id: "pa", name: "Alex", owner_sub: "me", last_episode_notes: "mine" },
    { id: "pb", name: "Jamie", owner_sub: "someone-else", last_episode_notes: "theirs" },
    { id: "pc", name: "Kim", last_episode_notes: "no owner on the row" },
  ]));
  const t = (await new PresenterStore("http://rest.invalid", rest.f).team("me", "t1"))!;
  assertEquals(t.presenters.map((p) => p.lastEpisodeNotes), ["mine", undefined, undefined]);
  assert(rest.seen[0].includes("last_episode_notes"));
});

Deno.test("a database with slot 560 but not 770 is still read with the 560 fields", async () => {
  const rest = restWith(teamRow([{ id: "pa", name: "Alex", owner_sub: "me", role: "host" }]), { no770: true });
  const t = (await new PresenterStore("http://rest.invalid", rest.f).team("me", "t1"))!;
  assertEquals(t.presenters[0].role, "host");
  assertEquals(t.presenters[0].lastEpisodeNotes, undefined);
});

Deno.test("setLastEpisodeNotes writes only a row of the given owner", async () => {
  const rest = restWith([{ id: "pa" }]);
  await new PresenterStore("http://rest.invalid", rest.f).setLastEpisodeNotes("me", "pa", "text", "ep-1", "digest");
  const [m, ...u] = rest.seen[0].split(" ");
  assertEquals(m, "PATCH");
  const url = u.join(" ");
  assertStringIncludes(url, "podcast_presenters?id=eq.pa&owner_sub=eq.me");
});

Deno.test("after an episode: the owner's presenters with a turn get notes; a shared episode, no row, or a store failure writes nothing and never throws", async () => {
  const calls: unknown[][] = [];
  const store = { setLastEpisodeNotes: (...a: unknown[]) => (calls.push(a), Promise.resolve()) } as unknown as PresenterStore;
  const tr = { title: "Rates", turns: TURNS };
  await recordLastEpisodeNotes(store, team(), tr, { ownerSub: "me", shared: false, episodeId: "ep-1", notes: "topic" }, () => {});
  assertEquals(calls.map((c) => [c[0], c[1], c[3]]), [["me", "pa", "ep-1"], ["me", "pb", "ep-1"]]);
  assertStringIncludes(String(calls[0][2]), "Rates held steady");
  calls.length = 0;
  // FU1: an episode from personal material (private), or one that did not declare its material non-personal (no `notes`: the
  // daily digest, a migration), records nothing
  await recordLastEpisodeNotes(store, team(), tr, { ownerSub: "me", shared: false, episodeId: "ep-1", notes: "topic", private: true }, () => {});
  await recordLastEpisodeNotes(store, team(), tr, { ownerSub: "me", shared: false, episodeId: "ep-1" }, () => {});
  assertEquals(calls.length, 0);
  await recordLastEpisodeNotes(store, team(), tr, { ownerSub: "me", shared: true, episodeId: "ep-1", notes: "topic" }, () => {});
  await recordLastEpisodeNotes(store, team(), tr, { ownerSub: "me", shared: false, episodeId: null, notes: "topic" }, () => {});
  await recordLastEpisodeNotes(null, team(), tr, { ownerSub: "me", shared: false, episodeId: "ep-1", notes: "topic" }, () => {});
  assertEquals(calls.length, 0);
  const logs: string[] = [];
  const bad = { setLastEpisodeNotes: () => Promise.reject(new Error("secret title Rates")) } as unknown as PresenterStore;
  await recordLastEpisodeNotes(bad, team(), tr, { ownerSub: "me", shared: false, episodeId: "ep-1", notes: "topic" }, (m) => logs.push(m));
  assert(logs.length > 0 && logs.every((l) => !l.includes("Rates") && !l.includes("secret")), "the log line carries no text of the episode");
  // FU3: a refused write shows its HTTP status and nothing else of the error (a 403 from the door: slot 450 not re-run after 770)
  const refused: string[] = [];
  const door = { setLastEpisodeNotes: () => Promise.reject(new Error("PostgREST PATCH podcast_presenters: 403 {\"message\":\"permission denied secret Rates\"}")) } as unknown as PresenterStore;
  await recordLastEpisodeNotes(door, team(), tr, { ownerSub: "me", shared: false, episodeId: "ep-1", notes: "topic" }, (m) => refused.push(m));
  assertEquals(refused[0], "[podcast-audio] notes from last episode were not stored (403)");
  assert(refused.every((l) => !l.includes("secret") && !l.includes("Rates")));
});

Deno.test("notesOpts: only a request that declares non-personal material and is not private records notes", () => {
  const base = { ownerSub: "me", shared: false, slug: "s" };
  assertEquals(notesOpts(base, "e").notes, undefined);
  assertEquals(notesOpts({ ...base, notes: "topic", private: true }, "e").private, true);
  assertEquals(notesOpts({ ...base, notes: "topic" }, "e").notes, "topic");
});

// FU / tester D1 m3: the voicing step itself calls recordLastEpisodeNotes (dropping the call must be red WITHOUT the lab).
// The whole of voiceAndArchive runs with a stand-in encoder (no ffmpeg), a real segment cache over a stub synthesiser and a real
// archive writer on a temp directory; the store is a stand-in that records what the step asked it to write.
Deno.test("voiceAndArchive stores the notes of a non-personal episode on the owner's presenters, and none for a private, shared or un-opted one", async () => {
  const root = await Deno.makeTempDir({ prefix: "lastnotes-" });
  try {
    const writes: unknown[][] = [];
    const store = {
      recordEpisode: () => Promise.resolve("ep-77"),
      setLastEpisodeNotes: (...a: unknown[]) => (writes.push(a), Promise.resolve()),
    } as unknown as PresenterStore;
    let n = 0;
    const run = async (req: Partial<VoiceRequest>) => {
      writes.length = 0;
      await voiceAndArchive({ title: "Rates", turns: TURNS }, team(), { ownerSub: "me", shared: false, slug: `s${n}`, ...req }, {
        cache: new SegmentCache(`${root}/cache`, () => Promise.resolve(new Uint8Array(4800))), concurrency: 1, ffmpeg: { bin: "none" },
        archive: new ArchiveWriter(() => Promise.resolve({ path: `${root}/archive${n++}`, value: {}, version: 1, via: "path" })), store,
        log: () => {}, encode: (_ff, _pcm, out) => Deno.writeFile(out, new Uint8Array([1, 2, 3])),
      });
      return writes.map((w) => [w[0], w[1], w[3]]);
    };
    assertEquals(await run({ notes: "topic" }), [["me", "pa", "ep-77"], ["me", "pb", "ep-77"]]);
    assertEquals(await run({}), [], "a request that did not opt in records none");
    assertEquals(await run({ notes: "topic", private: true }), [], "a private episode records none");
    assertEquals(await run({ notes: "topic", shared: true }), [], "a shared episode records none");
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

// Operator 2026-11-29: digests MAY leave notes, but notes that came from a digest episode feed ONLY a later daily digest (private,
// local model, never shareable). Notes record the kind of episode they came from; every other reader fails closed.

Deno.test("two slots: topic notes feed every reader; the digest reads its own slot FIRST and then the topic notes; nobody else reads the digest slot", async () => {
  const rows = teamRow([
    { id: "pa", name: "Alex", owner_sub: "me", last_episode_notes: "T-notes", last_digest_notes: "" },
    { id: "pb", name: "Jamie", owner_sub: "me", last_episode_notes: "", last_digest_notes: "D-notes" },
    { id: "pc", name: "Kim", owner_sub: "me", last_episode_notes: "T-both", last_digest_notes: "D-both" },
    { id: "pd", name: "Lee", owner_sub: "me" },
    { id: "pe", name: "Max", owner_sub: "someone-else", last_episode_notes: "theirs", last_digest_notes: "theirs-d" },
  ]);
  const read = async (opts?: { forDigest?: boolean }) =>
    (await new PresenterStore("http://rest.invalid", restWith(rows).f).team("me", "t1", opts))!.presenters.map((p) => p.lastEpisodeNotes);
  assertEquals(await read(), ["T-notes", undefined, "T-both", undefined, undefined], "a workbench render reads the topic slot only");
  assertEquals(await read({ forDigest: false }), ["T-notes", undefined, "T-both", undefined, undefined]);
  assertEquals(await read({ forDigest: true }), ["T-notes", "D-notes", "D-both / T-both", undefined, undefined], "the digest reads digest notes first, then topic notes");
  const long = teamRow([{ id: "pa", name: "Alex", owner_sub: "me", last_episode_notes: "t".repeat(900), last_digest_notes: "d".repeat(500) }]);
  const t = (await new PresenterStore("http://rest.invalid", restWith(long).f).team("me", "t1", { forDigest: true }))!;
  assert(t.presenters[0].lastEpisodeNotes!.length <= 1000 && t.presenters[0].lastEpisodeNotes!.startsWith("d".repeat(500)), "together within 1000, digest first");
});

Deno.test("setLastEpisodeNotes writes the digest slot for a digest and the topic slot for a topic, never the other", async () => {
  const bodies: Record<string, unknown>[] = [];
  const f = ((_u: string | URL | Request, init?: RequestInit) => (bodies.push(JSON.parse(String(init?.body))), Promise.resolve(new Response(null, { status: 204 })))) as typeof fetch;
  const st = new PresenterStore("http://rest.invalid", f);
  await st.setLastEpisodeNotes("me", "pa", "text", "ep-1", "digest");
  await st.setLastEpisodeNotes("me", "pa", "text", "ep-2", "topic");
  assertEquals(Object.keys(bodies[0]).sort(), ["last_digest_id", "last_digest_notes", "last_digest_notes_at"]);
  assertEquals(Object.keys(bodies[1]).sort(), ["last_episode_id", "last_episode_notes", "last_episode_notes_at"]);
  const writes: unknown[][] = [];
  const store = { setLastEpisodeNotes: (...a: unknown[]) => (writes.push(a), Promise.resolve()) } as unknown as PresenterStore;
  await recordLastEpisodeNotes(store, team(), { title: "Digest", turns: TURNS }, { ownerSub: "me", shared: false, episodeId: "ep-d", notes: "digest" }, () => {});
  assertEquals(writes.map((w) => w[4]), ["digest", "digest"]);
  assert(String(writes[0][2]).length <= 500, "digest notes are cut at 500");
});

// Operator 2026-11-29 (context): digests leave evidence gaps; later digests research them. The digest's notes carry the still-open gaps'
// SHORT TITLES (never mail sentences or claim text) so the next digest's presenters can say what was still open. Digest notes only.
Deno.test("a digest's notes name its still-pending gap follow-ups by title, capped, one line; a topic's never do", async () => {
  const withOpen = lastEpisodeNotes("Daily digest", TURNS, "pa", ["Fed rate path\nand more", "Housing starts", "Chip export rules", "Fourth one", "x".repeat(500)])!;
  assertStringIncludes(withOpen, "Still open from that episode: Fed rate path and more; Housing starts; Chip export rules.");
  assert(!withOpen.includes("Fourth one"), "capped at three titles");
  assert(withOpen.length <= 800 && !/\n/.test(withOpen));
  assertEquals(lastEpisodeNotes("T", TURNS, "pa", []), lastEpisodeNotes("T", TURNS, "pa"), "no open gaps: the notes are exactly as before");
  const long = lastEpisodeNotes("T", [{ presenterId: "pa", text: "y".repeat(5000) }], "pa", ["A gap", "x".repeat(500)])!;
  assert(long.length <= 800 && long.includes("Still open from that episode: A gap; "), "the open titles survive the cap, the turn text gives way");
  const writes: unknown[][] = [];
  const store = { setLastEpisodeNotes: (...a: unknown[]) => (writes.push(a), Promise.resolve()) } as unknown as PresenterStore;
  const tr = { title: "Daily digest", turns: TURNS };
  await recordLastEpisodeNotes(store, team(), tr, { ownerSub: "me", shared: false, episodeId: "e1", notes: "digest", open: ["Gap one"] }, () => {});
  assertStringIncludes(String(writes[0][2]), "Still open from that episode: Gap one.");
  writes.length = 0;
  await recordLastEpisodeNotes(store, team(), tr, { ownerSub: "me", shared: false, episodeId: "e2", notes: "topic", open: ["Gap one"] }, () => {});
  assert(!String(writes[0][2]).includes("Still open"), "a topic episode's notes never carry gap titles");
  assertEquals(notesOpts({ ownerSub: "me", shared: false, slug: "s", notes: "digest", notesOpen: ["G"] }, "e").open, ["G"]);
  assertEquals(notesOpts({ ownerSub: "me", shared: false, slug: "s", notes: "topic", notesOpen: ["G"] }, "e").open, undefined);
});
