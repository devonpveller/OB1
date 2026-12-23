// deno test --allow-net --allow-env --allow-read src/textcheck/doors_test.ts - rw-research-text-check, no database: the three
// doors that turn a person's own text into internet searches (Research this, Research the ticked gaps, Use this: steer), over
// their REAL routes, with the research service's address replaced by a recorder. What the recorder gets is what would leave.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Hono } from "hono";
import type { Db } from "../contracts/db.ts";
import { RegistryReader } from "../contracts/registry.ts";
import { unavailableScorer } from "../contracts/logic/reopen.ts";
import { createContractApp } from "../contracts/app.ts";
import { documentsRouter } from "../routes/documents.ts";
import { researchClient } from "../documents/clients.ts";
import * as refinery from "../documents/refinery.ts";

export const PLANTED = ["14 Elm Street", "marisol@example.com", "+44 7700 900123", "Marisol Featherstone"];
export const DIRTY = "My neighbour Marisol Featherstone at 14 Elm Street (marisol@example.com, +44 7700 900123) has a loud heat pump. What are the rules?";
export const CLEAN = "How loud may a heat pump be at night in a terraced street?";
const REF = "7d3f0a52-1111-4222-8333-444455556666";
const JOB = "99999999-9999-4999-8999-999999999999";
const G1 = "9a900000-0000-4000-8000-000000000001";
const G2 = "9a900000-0000-4000-8000-000000000002";
const DOC = "documents/operator/notes.md";
const RESEARCH = "http://research.test";

// ── the world: one document, two gaps, one steerable run, and a recorder where the research service would be ──
export interface World { left: { url: string; body: string }[]; sql: { q: string; args: string }[]; logged: string[]; app: Hono; health: Record<string, unknown>; gaps: Record<string, { text: string; state: string }>; onRead?: (q: string) => void; answer: (url: string) => Response | Promise<Response> }
export async function world(gapTexts = [CLEAN, "What does a ground survey cost?"], run?: (w: World) => Promise<void>): Promise<World> {
  const w: World = {
    left: [], sql: [], logged: [], app: new Hono(), health: { ok: true, starts_once: true },
    gaps: { [G1]: { text: gapTexts[0], state: "open" }, [G2]: { text: gapTexts[1], state: "open" } },
    answer: (url) => /\/steer$/.test(url)
      ? Response.json({ steer_id: JOB, child_job_id: JOB, root_job_id: JOB, parent_job_id: JOB, step_id: "s1", steer_kind: "human" }, { status: 201 })
      : Response.json({ job_id: JOB }, { status: 202 }),
  };
  const raw = (id: string) => ({ id, doc_path: DOC, text: w.gaps[id].text, origin: "user", state: w.gaps[id].state, job_id: null, covered_at: null, created_at: "t", updated_at: "t" });
  const db: Db = {
    query: <T>(sql: string, args: unknown[] = []) => {
      const q = sql.replace(/\s+/g, " ").trim();
      w.sql.push({ q, args: JSON.stringify(args) });
      w.onRead?.(q);
      const rows = (): unknown[] => {
        if (/FROM public\.document_gaps WHERE id = ANY/.test(q)) return (args[0] as string[]).filter((i) => w.gaps[i]).map(raw);
        if (/^UPDATE public\.document_gaps SET state = 'researching'/.test(q)) { for (const i of args[0] as string[]) w.gaps[i].state = "researching"; return []; }
        if (/^UPDATE public\.document_gaps SET state = 'open'/.test(q)) { for (const i of args[0] as string[]) w.gaps[i].state = "open"; return []; }
        if (/FROM public\.user_document_listings WHERE path = \$1/.test(q)) return [{ id: G1, path: DOC, title: "Notes", owner_sub: "operator", refinery_id: null, outbound_links: [] }];
        if (/SELECT kind FROM public\.research_job_events/.test(q)) return [{ kind: "steering" }];
        if (/AS private_other/.test(q)) {
          return [{ id: JOB, root_id: JOB, branch_kind: "root", status: "running", origin: "workspace", caller: "workspace", inlet_ref: null, refinery_id: null, query: "q",
            phase: "plan", created_at: "2026-12-22T00:00:00.000Z", started_at: null, finished_at: null, queue_position: null, idea_inlet: false, foreign_: false, private_other: false,
            started: "none", owner_sub: "operator" }];
        }
        return [];
      };
      return Promise.resolve(rows() as T[]);
    },
    tx: (fn) => fn(db),
  };
  const env: Record<string, string> = { RESEARCH_URL: RESEARCH, RESEARCH_WORKSPACE_KEY: "lab-key", WORKSPACE_DEFAULT_SUB: "operator" }; // another test file in the same process may have set the subject
  const before = Object.keys(env).map((k) => [k, Deno.env.get(k)] as const);
  for (const [k, v] of Object.entries(env)) Deno.env.set(k, v);
  const realFetch = globalThis.fetch;
  const keep = { log: console.log, warn: console.warn, error: console.error };
  const reg = new RegistryReader(db);
  const deps = { db, reg, embed: () => Promise.resolve([]), chunk: () => [], refetch: null, research: researchClient((k) => env[k]) };
  const contract = createContractApp({
    db, registry: reg, embed: () => Promise.resolve([]), chunk: () => [], scorer: unavailableScorer, log: (m: string) => w.logged.push(m),
    queueGapResearch: (path: string, text: never, who: never) => refinery.queueResearch(deps, path, { query: text, kind: "gap" }, who),
    // deno-lint-ignore no-explicit-any
  } as any);
  w.app.route("/workbench/documents", documentsRouter(deps));
  try { // the check's own route, once it exists
    const mod = await import("./" + "routes.ts");
    w.app.route("/workbench/text-check", mod.textCheckRouter());
  } catch { /* the base has none */ }
  w.app.route("/", contract as unknown as Hono);
  if (run) {
    globalThis.fetch = ((url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (!u.startsWith(RESEARCH)) return Promise.reject(new Error("unexpected address " + u));
      if (u === `${RESEARCH}/health`) return Promise.resolve(Response.json(w.health));
      w.left.push({ url: u, body: String(init?.body ?? "") });
      return Promise.resolve(w.answer(u));
    }) as typeof fetch;
    for (const k of ["log", "warn", "error"] as const) console[k] = (...a: unknown[]) => { w.logged.push(a.map(String).join(" ")); };
    try { await run(w); } finally {
      globalThis.fetch = realFetch;
      Object.assign(console, keep);
      for (const [k, v] of before) v === undefined ? Deno.env.delete(k) : Deno.env.set(k, v);
    }
  }
  return w;
}
export const post = async (w: World, path: string, body: unknown) => {
  const r = await w.app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, text, json: JSON.parse(text || "{}") };
};
type Review = { state: string; ref?: string } | undefined;
/** Each door as its button sends it; `text` is the person's words. */
export const DOORS: Record<string, { gaps?: (t: string) => string[]; send: (w: World, text: string, review?: Review, shown?: Record<string, string>) => ReturnType<typeof post> }> = {
  "Research this": { send: (w, text, review) => post(w, "/workbench/documents/research", { path: DOC, query: text, kind: "research", ...(review ? { review } : {}) }) },
  "Research the ticked gaps": {
    gaps: (t) => [t, "What does a ground survey cost?"],
    send: (w, text, review) => post(w, "/workbench/contract/gaps/research", {
      ids: [G1, G2], ...(review ? { review } : {}),
      ...(review?.state === "shown" ? { texts: [{ id: G1, text }, { id: G2, text: "What does a ground survey cost?" }] } : {}),
    }),
  },
  "Use this: steer": { send: (w, text, review) => post(w, `/workbench/contract/sessions/${JOB}/steer`, { step_id: "s1", text, ...(review ? { review } : {}) }) },
};
const outgoing = (w: World) => w.left.map((x) => x.body).join("\n");
const none = (hay: string, what: string) => { for (const p of PLANTED) assert(!hay.includes(p), `${what} holds "${p}"`); };

for (const [name, door] of Object.entries(DOORS)) {
  Deno.test(`${name}: the request the button sends today, with four private details in it, starts nothing`, async () => {
    await world(door.gaps?.(DIRTY), async (w) => {
      const r = await door.send(w, DIRTY);
      none(outgoing(w), "what left the workbench");
      assertEquals(w.left.length, 0, "nothing was started");
      assertEquals(r.status, 409, r.text);
      assertEquals(r.json.code, "text_not_reviewed");
      assert(/reload/i.test(r.json.error), "the refusal says to reload the page");
      none(r.text, "the refusal"); none(w.logged.join("\n"), "the log");
      for (const g of Object.values(w.gaps)) assertEquals(g.state, "open", "a refused gap stays open");
    });
  });

  Deno.test(`${name}: a clean text without a word about the check is refused too (a new button cannot skip the rule)`, async () => {
    await world(door.gaps?.(CLEAN), async (w) => {
      const r = await door.send(w, CLEAN);
      assertEquals([r.status, r.json.code, w.left.length], [409, "text_not_reviewed", 0], r.text);
    });
  });

  Deno.test(`${name}: "checked" and nothing found starts at once with exactly the person's words`, async () => {
    await world(door.gaps?.(CLEAN), async (w) => {
      const r = await door.send(w, CLEAN, { state: "checked", ref: REF });
      assert(r.status === 201 || r.status === 202, r.text);
      assertEquals(w.left.length, 1);
      const b = JSON.parse(w.left[0].body);
      assert(String(b.query ?? b.text).includes(CLEAN), w.left[0].body);
      assert(typeof b.request_ref === "string" && b.request_ref.length >= 32, "the start carries its reference");
      assert(!("review" in b), "the review mark stays in the workbench");
    });
  });

  Deno.test(`${name}: "checked" is not taken on trust: the server looks again and refuses`, async () => {
    await world(door.gaps?.(DIRTY), async (w) => {
      const r = await door.send(w, DIRTY, { state: "checked", ref: REF });
      assertEquals([r.status, r.json.code, w.left.length], [409, "text_needs_look", 0], r.text);
      none(r.text, "the refusal"); none(w.logged.join("\n"), "the log");
      for (const g of Object.values(w.gaps)) assertEquals(g.state, "open");
    });
  });

  Deno.test(`${name}: "shown" sends the confirmed words and nothing of what was taken out, anywhere`, async () => {
    await world(door.gaps?.(DIRTY), async (w) => {
      const confirmed = "My neighbour a person at an address has a loud heat pump. What are the rules?";
      const r = await door.send(w, confirmed, { state: "shown", ref: REF });
      assert(r.status === 201 || r.status === 202, r.text);
      assertEquals(w.left.length, 1);
      const b = JSON.parse(w.left[0].body);
      assert(String(b.query ?? b.text).includes(confirmed), w.left[0].body);
      none(outgoing(w), "what left the workbench");
      none(w.logged.join("\n"), "the log");
      // everything the start writes: the prompt row, the gap rows (which keep the person's own words, never copied into the job)
      for (const s of w.sql.filter((x) => /^(INSERT|UPDATE)/.test(x.q))) none(s.args, s.q.slice(0, 60));
    });
  });

  Deno.test(`${name}: "shown" with a detail the person put back sends it (their choice)`, async () => {
    await world(door.gaps?.(DIRTY), async (w) => {
      const r = await door.send(w, DIRTY, { state: "shown", ref: REF });
      assert(r.status === 201 || r.status === 202, r.text);
      assert(outgoing(w).includes("14 Elm Street"));
    });
  });

  Deno.test(`${name}: a made-up state, or no reference, is refused like no review at all`, async () => {
    for (const review of [{ state: "fine", ref: REF }, { state: "checked" }, { state: "checked", ref: "x" }, { state: "", ref: REF }]) {
      await world(door.gaps?.(CLEAN), async (w) => {
        const r = await door.send(w, CLEAN, review);
        assertEquals([r.status, r.json.code, w.left.length], [409, "text_not_reviewed", 0], JSON.stringify(review) + r.text);
      });
    }
  });

  Deno.test(`${name}: the same start sent twice carries the same reference; other words carry another`, async () => {
    const refs: string[] = [];
    for (const [text, ref] of [[CLEAN, REF], [CLEAN, REF], [CLEAN + " And by day?", REF], [CLEAN, "8d3f0a52-1111-4222-8333-444455556666"]]) {
      await world(door.gaps?.(text), async (w) => {
        const r = await door.send(w, text, { state: "shown", ref });
        assert(r.status < 300, r.text);
        refs.push(JSON.parse(w.left[0].body).request_ref);
      });
    }
    assert(refs.every((r) => typeof r === "string"), JSON.stringify(refs));
    assertEquals(refs[0], refs[1]);
    assertEquals(new Set(refs).size, 3);
  });
}

for (const [name, door] of Object.entries(DOORS)) {
  Deno.test(`${name}: no clear answer is said to be one, and "only once" is promised only on the service's own word`, async () => {
    const lost: Record<string, () => Response | Promise<Response>> = {
      "no answer": () => Promise.reject(new DOMException("timed out with My neighbour", "TimeoutError")),
      "a server error": () => Response.json({ error: "steer_failed", detail: "14 Elm Street" }, { status: 500 }),
      "a broken body": () => new Response("<html>", { status: 502 }),
    };
    for (const [what, answer] of Object.entries(lost)) {
      for (const [health, once] of [[{ starts_once: true }, true], [{ ok: true }, undefined]] as const) {
        await world(door.gaps?.(DIRTY), async (w) => {
          w.answer = answer; w.health = health;
          const r = await door.send(w, DIRTY, { state: "shown", ref: REF });
          assertEquals([r.status, r.json.code, r.json.once], [502, "start_unknown", once], `${what}: ${r.text}`);
          none(r.text, "the answer"); none(w.logged.join("\n"), "the log");
          for (const g of Object.values(w.gaps)) assertEquals(g.state, "open");
        });
      }
    }
  });
}

Deno.test("a start the research service refuses is a plain no", async () => {
  for (const n of ["Research this", "Research the ticked gaps"]) {
    await world(undefined, async (w) => {
      w.answer = () => Response.json({ error: "unauthorized" }, { status: 401 });
      const r = await DOORS[n].send(w, CLEAN, { state: "checked", ref: REF });
      assertEquals([r.status, r.json.code, r.json.once], [502, "start_refused", undefined], n + r.text);
    });
  }
});

Deno.test("a typed steer says so and is not looked at; the two other doors do not take that word", async () => {
  await world(undefined, async (w) => {
    const r = await DOORS["Use this: steer"].send(w, DIRTY, { state: "typed", ref: REF });
    assertEquals([r.status, w.left.length], [201, 1], r.text);
  });
  for (const n of ["Research this", "Research the ticked gaps"]) {
    await world(undefined, async (w) => {
      const r = await DOORS[n].send(w, CLEAN, { state: "typed", ref: REF });
      assertEquals([r.status, r.json.code, w.left.length], [409, "text_not_reviewed", 0], n + r.text);
    });
  }
});

Deno.test("ticked gaps, shown: every ticked gap needs its confirmed words, and only those", async () => {
  const T = (texts: unknown) => ({ ids: [G1, G2], review: { state: "shown", ref: REF }, texts });
  for (const texts of [undefined, [], [{ id: G1, text: "one" }], [{ id: G1, text: "one" }, { id: G2, text: "  " }], [{ id: G1, text: "a" }, { id: G1, text: "b" }],
    [{ id: G1, text: "a" }, { id: G2, text: "b" }, { id: "9a900000-0000-4000-8000-000000000003", text: "c" }]]) {
    await world([DIRTY, "b"], async (w) => {
      const r = await post(w, "/workbench/contract/gaps/research", T(texts));
      assertEquals([r.status, w.left.length], [400, 0], JSON.stringify(texts) + r.text);
      none(r.text, "the refusal");
      assertEquals(w.gaps[G1].state, "open");
    });
  }
});

Deno.test("ticked gaps, checked: a gap reworded while it was being checked starts nothing", async () => {
  await world([CLEAN, "b"], async (w) => {
    w.onRead = (q) => { if (/FOR UPDATE/.test(q)) w.gaps[G1].text = DIRTY; }; // the first read is checked; the locked read finds other words
    const r = await post(w, "/workbench/contract/gaps/research", { ids: [G1, G2], review: { state: "checked", ref: REF } });
    assertEquals(w.left.length, 0, r.text);
    assertEquals([r.status, r.json.code], [409, undefined], r.text);
    none(r.text, "the refusal");
  });
});

Deno.test("every door sends the text the rule passed, not the one that came in", async () => {
  for (const n of ["Research this", "Use this: steer"]) {
    await world(undefined, async (w) => {
      assert((await DOORS[n].send(w, `  ${CLEAN}
 `, { state: "shown", ref: REF })).status < 300);
      const b = JSON.parse(w.left[0].body);
      assertEquals(b.query ?? b.text, CLEAN, n);
    });
  }
});

Deno.test("Research this: a detail across the 1,000 character cut is found, and half of it never leaves", async () => {
  for (const detail of ["14 Elm Street", "+44 7700 900123", "marisol@example.com", "BS6 5TX"]) {
    for (let keep = 1; keep < detail.length; keep++) {
      const head = "The rules differ. ".repeat(80).slice(0, 1000 - keep - 6) + " near ";
      await world(undefined, async (w) => {
        const r = await DOORS["Research this"].send(w, head + detail + " and so on.", { state: "checked", ref: REF });
        assertEquals([r.json.code, w.left.length], ["text_needs_look", 0], `${detail} with ${keep} characters before the cut: ${r.text}`);
      });
    }
  }
});

Deno.test("Research this: a detail that starts after the cut does not open the window, and only the first 1,000 characters go", async () => {
  const text = "The rules differ. ".repeat(80).slice(0, 1010) + " Call +44 7700 900123.";
  await world(undefined, async (w) => {
    const r = await DOORS["Research this"].send(w, text, { state: "checked", ref: REF });
    assertEquals(r.status, 202, r.text);
    assertEquals(JSON.parse(w.left[0].body).query, text.slice(0, 1000).trim());
  });
});

Deno.test("a text longer than a door can send could not be checked: never clean", async () => {
  const long = "How loud is it? ".repeat(2000);
  for (const n of ["Research this", "Use this: steer"]) {
    await world(undefined, async (w) => {
      const r = await DOORS[n].send(w, long, { state: "checked", ref: REF });
      assertEquals([r.status, r.json.code, w.left.length], [409, "text_not_checked", 0], n + r.text);
    });
  }
});

Deno.test("the check's own route: parts with their neutral words, nothing started, the text in no answer and no log", async () => {
  await world(undefined, async (w) => {
    const r = await post(w, "/workbench/text-check", { from: "chat", texts: [DIRTY] });
    assertEquals(r.status, 200, r.text);
    const parts = r.json.items[0].parts as { start: number; end: number; kind: string; word: string }[];
    assertEquals(parts.map((p) => DIRTY.slice(p.start, p.end)).sort(), [...PLANTED].sort());
    assertEquals(parts.find((p) => p.kind === "address")!.word, "an address");
    none(r.text, "the answer"); none(w.logged.join("\n"), "the log");
    assertEquals([w.left.length, w.sql.length], [0, 0]);
    assertEquals((await post(w, "/workbench/text-check", { from: "chat", texts: [CLEAN] })).json, { items: [{ parts: [] }] });
    // a name found in one gap is found in the others
    const two = await post(w, "/workbench/text-check", { from: "gaps", texts: ["My neighbour Marisol Featherstone objects.", "Can Marisol stop the work?"] });
    assertEquals(two.json.items[1].parts.length, 1, two.text);
    // refused input is "could not be checked", never an empty list
    for (const b of [{}, { from: "chat" }, { from: "new", texts: ["a"] }, { from: "chat", texts: [] }, { from: "chat", texts: [1] }, { from: "chat", texts: ["x".repeat(20_000)] }, { from: "gaps", texts: Array(51).fill("a") }]) {
      const bad = await post(w, "/workbench/text-check", b);
      assert(bad.status >= 400 && !("items" in bad.json), JSON.stringify(b).slice(0, 80) + bad.text);
    }
  });
});
