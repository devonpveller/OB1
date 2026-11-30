// deno test --allow-read --allow-write --allow-env --allow-net src/podcast/last-episode-privacy.test.ts
// FU1 of the rwr-episode-from review (the combined tree of rwr-episode-from and rwr-voices-last-episode): "notes from last
// episode" must never carry the text of an episode made from a person's own idea, report, run or document into a LATER script
// prompt, and never reach another owner's script. The path is real from the request on: RenderService over the real kind
// registry and the real PresenterStore (on an in-memory PostgREST), the script writer through a stub gateway on loopback
// that records every prompt. Only the voicing step is replaced (no ffmpeg here): the stand-in calls the SAME
// recordLastEpisodeNotes(notesOpts(req, ...)) that voiceAndArchive calls, with the request the service built.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { stubServer } from "../routine/testing.ts";
import { INPUT_KINDS } from "./input-kinds.ts";
import { notesOpts, recordLastEpisodeNotes, type Voiced } from "./episode-audio.ts";
import { castBlock } from "./presenters.ts";
import { PresenterStore } from "./presenter-store.ts";
import { RenderService } from "./render-service.ts";
import { makeScriptChat } from "./script-renderer.ts";

const MARK = "PLANTED-IDEA-7f3a91";
const A = "user-a", B = "user-b";
const UUID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

type Row = Record<string, unknown>;
function world() {
  // pa: A's presenter, in A's team AND shared into B's team; pb: A's second; pc: B's own
  const presenters: Row[] = [
    { id: "pa", name: "Alex", owner_sub: A, last_episode_notes: "" },
    { id: "pb", name: "Jamie", owner_sub: A, last_episode_notes: "" },
    { id: "pc", name: "Kim", owner_sub: B, last_episode_notes: "" },
  ];
  const teams: Record<string, { owner: string; members: string[] }> = {
    ta: { owner: A, members: ["pa", "pb"] },
    tb: { owner: B, members: ["pa", "pc"] }, // B uses A's shared presenter pa
  };
  const requests = new Map<string, Row>();
  const log: string[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = decodeURIComponent(String(input));
    const method = init?.method ?? "GET";
    const q = (k: string) => new RegExp(`[?&]${k}=eq\\.([^&]+)`).exec(url)?.[1];
    const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    log.push(`${method} ${url}`);
    if (url.includes("/podcast_render_requests")) {
      const r = requests.get(q("id")!)!;
      if (method === "PATCH") { Object.assign(r, JSON.parse(String(init!.body))); return ok(null); }
      return ok([r]);
    }
    if (url.includes("/podcast_episodes") && method === "POST") return ok([{ id: `ep-${log.length}` }]);
    if (url.includes("/podcast_presenters") && method === "PATCH") {
      const row = presenters.find((p) => p.id === q("id") && p.owner_sub === q("owner_sub"));
      if (row) Object.assign(row, JSON.parse(String(init!.body)));
      return ok(row ? [row] : []);
    }
    if (url.includes("/podcast_teams")) {
      const t = teams[q("id") ?? ""];
      if (!t || t.owner !== q("owner_sub")) return ok([]);
      return ok([{
        id: q("id"), name: q("id"), description: "",
        podcast_team_members: t.members.map((id, position) => ({
          position, podcast_presenters: { ...presenters.find((p) => p.id === id), language: "en-US", personality: "", backstory: "", podcast_voice_links: { id: "v", route: "local-tts", voice: "bm_george", speed: 1 } },
        })),
      }]);
    }
    return new Response("unexpected " + url, { status: 500 });
  }) as typeof fetch;
  return { presenters, requests, fetchFn, log };
}

Deno.test("FU1: a private idea episode leaves no notes on the presenter; the same owner's later topic episode and another owner's carry none of it", async () => {
  const w = world();
  const prompts: { system: string; user: string }[] = [];
  const gw = stubServer(async (req) => {
    const body = await req.json() as { messages: { content: string }[] };
    const [system, user] = [body.messages[0].content, body.messages[1].content];
    prompts.push({ system, user });
    const m = /PLANTED-[A-Z]+-[0-9a-f]+/.exec(user)?.[0];
    const line = m ? `the idea says ${m}` : user.includes("bravo") ? "bravo covered the topic" : "rates held steady this week";
    return Response.json({ choices: [{ message: { role: "assistant", content: `HOST A: ${line}.\nHOST B: and that matters.` }, finish_reason: "stop" }] });
  });
  try {
    const store = new PresenterStore("http://rest.invalid", w.fetchFn);
    const voice = async (t: Parameters<typeof recordLastEpisodeNotes>[2], team: Parameters<typeof recordLastEpisodeNotes>[1], req: Parameters<typeof notesOpts>[0]): Promise<Voiced> => {
      await recordLastEpisodeNotes(store, team, t, notesOpts(req, "ep-x"), () => {});
      return { dir: "", archiveId: "", episodeRowId: "ep-x", rendered: {} as Voiced["rendered"] };
    };
    const svc = new RenderService({
      store, cache: {} as never, archive: {} as never, destination: (() => Promise.resolve({})) as never, ffmpeg: { bin: "none" }, concurrency: 1, restBase: "http://rest.invalid",
      kinds: INPUT_KINDS, voice,
      chat: makeScriptChat({ chatApiBase: `${gw.url}/v1`, chatModel: "local-large", apiKey: "sk-chat", label: "t", attempts: 1, retryDelayMs: 0, withholdBody: true }),
    });
    const run = async (n: number, requester: string, team: string, kind: string, text: string) => {
      const id = UUID(n);
      w.requests.set(id, { id, state: "queued", requester_sub: requester, team_id: team, title: "T", input: { source: { kind, id: "x", title: "T", text, items: [] } } });
      assertEquals((await svc.render({ request_id: id })).status, 202);
      for (let i = 0; i < 300 && w.requests.get(id)!.state === "rendering"; i++) await new Promise((r) => setTimeout(r, 10));
      assertEquals(w.requests.get(id)!.state, "done", String(w.requests.get(id)!.error));
    };

    // 1. A makes a private idea episode with presenters pa, pb
    await run(1, A, "ta", "idea", `an idea: ${MARK}`);
    assert(prompts.at(-1)!.user.includes(MARK), "the stub writer got the idea");
    // 2. A makes a topic episode with the same presenters
    await run(2, A, "ta", "topic", "the topic page text");
    assert(!prompts.at(-1)!.system.includes(MARK), "A's topic script prompt carries the idea's marker");
    // 3. B makes a topic episode with the shared presenter pa
    await run(3, B, "tb", "topic", "the bravo topic page text");
    assert(!prompts.at(-1)!.system.includes(MARK), "B's script prompt carries A's marker");
    assert(!prompts.at(-1)!.system.includes("Notes from last episode"), "B reads none of A's notes");
    // nothing stored on any presenter holds the marker
    for (const p of w.presenters) assert(!String(p.last_episode_notes).includes(MARK), `presenter ${p.id} holds the marker`);
    // the feature still works for an episode with no personal material: A's topic episode wrote notes on A's presenter
    assert(String(w.presenters[0].last_episode_notes).includes("rates held steady"), "A's topic episode wrote notes on A's presenter");
    // B's episode wrote B's own presenter; its write on A's pa filtered on owner_sub = B and matched no row
    assert(String(w.presenters[2].last_episode_notes).includes("and that matters"), "B's own presenter got notes");
    assert(!String(w.presenters[0].last_episode_notes).includes("bravo"), "B's episode did not write A's presenter row");
  } finally {
    await gw.close();
  }
});

// B1 (review 1): the room transcript is the owner's own prompting (the workbench's share disclosure lists it as private), so
// its turns must not become notes either: a topic episode that follows would quote them and say "nothing private".
Deno.test("B1: a room-transcript episode leaves no notes; the next topic episode's prompt does not carry its text", async () => {
  const w = world();
  const TMARK = "PLANTED-TRANSCRIPT-5c2e08";
  const prompts: { system: string; user: string }[] = [];
  const gw = stubServer(async (req) => {
    const body = await req.json() as { messages: { content: string }[] };
    prompts.push({ system: body.messages[0].content, user: body.messages[1].content });
    return Response.json({ choices: [{ message: { role: "assistant", content: "HOST A: rates held steady this week.\nHOST B: and that matters." }, finish_reason: "stop" }] });
  });
  try {
    const store = new PresenterStore("http://rest.invalid", w.fetchFn);
    const voice = async (t: Parameters<typeof recordLastEpisodeNotes>[2], team: Parameters<typeof recordLastEpisodeNotes>[1], req: Parameters<typeof notesOpts>[0]): Promise<Voiced> => {
      await recordLastEpisodeNotes(store, team, t, notesOpts(req, "ep-x"), () => {});
      return { dir: "", archiveId: "", episodeRowId: "ep-x", rendered: {} as Voiced["rendered"] };
    };
    const svc = new RenderService({
      store, cache: {} as never, archive: {} as never, destination: (() => Promise.resolve({})) as never, ffmpeg: { bin: "none" }, concurrency: 1, restBase: "http://rest.invalid",
      kinds: INPUT_KINDS, voice,
      chat: makeScriptChat({ chatApiBase: `${gw.url}/v1`, chatModel: "local-large", apiKey: "sk-chat", label: "t", attempts: 1, retryDelayMs: 0, withholdBody: true }),
    });
    const go = async (n: number, input: unknown) => {
      const id = UUID(n);
      w.requests.set(id, { id, state: "queued", requester_sub: A, team_id: "ta", title: "T", input });
      assertEquals((await svc.render({ request_id: id })).status, 202);
      for (let i = 0; i < 300 && w.requests.get(id)!.state === "rendering"; i++) await new Promise((r) => setTimeout(r, 10));
      assertEquals(w.requests.get(id)!.state, "done", String(w.requests.get(id)!.error));
    };
    await go(11, { transcript: { title: `Room ${TMARK}`, turns: [{ presenterId: "pa", text: `my own words ${TMARK}` }, { presenterId: "pb", text: "and a reply" }] } });
    for (const p of w.presenters) assert(!String(p.last_episode_notes).includes(TMARK), `presenter ${p.id} holds the transcript marker`);
    await go(12, { source: { kind: "topic", id: "x", title: "T", text: "the topic page text", items: [] } });
    assert(!prompts.at(-1)!.system.includes(TMARK), "the topic script prompt carries the transcript's marker");
    assert(!prompts.at(-1)!.system.includes("Notes from last episode"));
  } finally {
    await gw.close();
  }
});

// Operator 2026-11-29: a digest episode MAY leave notes, but they feed only a later digest. A topic episode with the same presenter must
// not read them; the next digest must.
Deno.test("digest: a digest episode's notes reach the next digest's prompt and never a topic episode's, or another owner's", async () => {
  const w = world();
  const DMARK = "PLANTED-DIGEST-91d4b7";
  const prompts: { system: string; user: string }[] = [];
  const gw = stubServer(async (req) => {
    const body = await req.json() as { messages: { content: string }[] };
    prompts.push({ system: body.messages[0].content, user: body.messages[1].content });
    return Response.json({ choices: [{ message: { role: "assistant", content: "HOST A: rates held steady this week." + String.fromCharCode(10) + "HOST B: and that matters." }, finish_reason: "stop" }] });
  });
  try {
    const store = new PresenterStore("http://rest.invalid", w.fetchFn);
    const voice = async (t: Parameters<typeof recordLastEpisodeNotes>[2], team: Parameters<typeof recordLastEpisodeNotes>[1], req: Parameters<typeof notesOpts>[0]): Promise<Voiced> => {
      await recordLastEpisodeNotes(store, team, t, notesOpts(req, "ep-x"), () => {});
      return { dir: "", archiveId: "", episodeRowId: "ep-x", rendered: {} as Voiced["rendered"] };
    };
    const svc = new RenderService({
      store, cache: {} as never, archive: {} as never, destination: (() => Promise.resolve({})) as never, ffmpeg: { bin: "none" }, concurrency: 1, restBase: "http://rest.invalid",
      kinds: INPUT_KINDS, voice,
      chat: makeScriptChat({ chatApiBase: `${gw.url}/v1`, chatModel: "local-large", apiKey: "sk-chat", label: "t", attempts: 1, retryDelayMs: 0, withholdBody: true }),
    });
    // 1. A's daily digest is voiced (the path link-enrich takes: the request says notes: "digest")
    const digestTeam = (await store.team(A, "ta", { forDigest: true }))!;
    await recordLastEpisodeNotes(store, digestTeam, { title: "Daily digest", turns: [{ presenterId: "pa", text: `a mail said ${DMARK}` }, { presenterId: "pb", text: "noted" }] },
      notesOpts({ ownerSub: A, shared: false, slug: "d", notes: "digest", notesOpen: ["Open gap about OPENGAP-4471"] }, "ep-digest"), () => {});
    assert(String(w.presenters[0].last_digest_notes).includes(DMARK), "the digest left notes in A's presenter's digest slot");
    assertEquals(w.presenters[0].last_episode_notes, "", "a digest never writes the topic slot");
    // 2. the NEXT DIGEST reads them (its team is read forDigest, exactly as link-enrich does)
    assert(castBlock((await store.team(A, "ta", { forDigest: true }))!).includes(DMARK), "the next digest's cast block carries the digest notes");
    assert(castBlock((await store.team(A, "ta", { forDigest: true }))!).includes("Still open from that episode: Open gap about OPENGAP-4471"), "the next digest's cast block names the still-open gap");
    // 3. nothing else reads them: a plain read (a workbench render, a migration) and B's team with A's shared presenter
    assert(!castBlock((await store.team(A, "ta"))!).includes(DMARK), "a non-digest read of A's own team carries the digest notes");
    assert(!castBlock((await store.team(B, "tb", { forDigest: true }))!).includes(DMARK), "B's digest read of A's shared presenter carries A's digest notes");
    // 4. A's topic episode with the same presenters: its script prompt never carries the digest's marker
    const id = UUID(21);
    w.requests.set(id, { id, state: "queued", requester_sub: A, team_id: "ta", title: "T", input: { source: { kind: "topic", id: "x", title: "T", text: "the topic page text", items: [] } } });
    assertEquals((await svc.render({ request_id: id })).status, 202);
    for (let i = 0; i < 300 && w.requests.get(id)!.state === "rendering"; i++) await new Promise((r) => setTimeout(r, 10));
    assertEquals(w.requests.get(id)!.state, "done", String(w.requests.get(id)!.error));
    assert(!prompts.at(-1)!.system.includes(DMARK), "A's topic script prompt carries the digest's marker");
    assert(!prompts.at(-1)!.system.includes("OPENGAP-4471"), "A's topic script prompt carries the digest's open-gap title");
    assert(!prompts.at(-1)!.system.includes("Notes from last episode"), "the topic episode read digest notes");
    // 5. digest -> topic -> digest: the topic episode did not overwrite the digest's slot, so the NEXT digest still reads the open gap,
    //    digest notes first, then the topic's own notes; a plain read gets the topic notes only
    const next = castBlock((await store.team(A, "ta", { forDigest: true }))!);
    assert(next.includes(DMARK) && next.includes("Still open from that episode: Open gap about OPENGAP-4471"), "the second digest still carries the first digest's open gap");
    assert(next.includes("rates held steady"), "and the topic episode's notes");
    assert(next.indexOf(DMARK) < next.indexOf("rates held steady"), "digest notes come first");
    const plain = castBlock((await store.team(A, "ta"))!);
    assert(plain.includes("rates held steady") && !plain.includes(DMARK) && !plain.includes("OPENGAP-4471"), "a workbench read gets the topic notes only");
    // 6. each digest REPLACES the previous digest's notes; its open titles come from the current ledger, so a resolved gap drops off
    await recordLastEpisodeNotes(store, (await store.team(A, "ta", { forDigest: true }))!, { title: "Daily digest 2", turns: [{ presenterId: "pa", text: "a second digest" }, { presenterId: "pb", text: "ok" }] },
      notesOpts({ ownerSub: A, shared: false, slug: "d2", notes: "digest", notesOpen: [] }, "ep-digest-2"), () => {});
    const after = castBlock((await store.team(A, "ta", { forDigest: true }))!);
    assert(after.includes("a second digest") && !after.includes(DMARK) && !after.includes("OPENGAP-4471"), "the second digest replaced the first digest's notes (the resolved gap is gone)");
    assert(after.includes("rates held steady"), "the topic notes are still there");
  } finally {
    await gw.close();
  }
});
