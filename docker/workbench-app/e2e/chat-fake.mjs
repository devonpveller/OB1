// The fake back end of the Chat screen (rwr-chat): ONE module that the vitest suite (test/chat.test.tsx) and the headless-Chromium lab
// (e2e/chat.stub.mjs) both use. It copies the real server's rooms code (OB1/docker/workbench/src/routes/rooms.ts, rooms/repo.ts,
// rooms/subjects.ts - rwr-chat-subjects-api) with the rules named:
//   GET  /workbench/rooms             the caller's rooms only (owner_sub = the subject), newest first; each {id, subject:{kind,id},
//                                     citations_go_to, scope, draft, created_at, updated_at} - NO title (shapeRoom)
//   POST /workbench/rooms             parseSubject: kind in idea|session|document|library|choice|source else 400; the library's id is
//                                     the nil uuid whatever is sent; any other id must be a uuid else 400; checkSubject: ONE refusal per
//                                     kind, 404 "no such document|choice|source|idea|session" for a missing row, someone else's row and
//                                     (state.actAs) a document or choice chat while the caller is an admin acting as that user; 201 new, 200 existing
//   GET  /workbench/rooms/:id         404 "no such room" for another person's room and a missing one (the same bytes); {room, subject,
//                                     chat:{state}, entries}; the subject is read AGAIN for the caller (a thing that is gone answers
//                                     {title:"", gone:true}); a session's subject is its card (no title), an idea's has title + status
//   POST /workbench/rooms/:id/chat    400 text; 409 refinery-archived for an archived idea; 503 {code:chat-off} when chat is off; a
//                                     refused context is the neutral 404; 503 {code:chat-not-local} when the context holds a private
//                                     passage and the model is not local; 201 {entries:[question, answer]}, the answer's `context` carries
//                                     ids, chunk, held (and kind / private for the new subjects only: an idea / session entry has none)
//   citations_go_to per kind: idea -> idea, session -> session, document -> document, choice -> run, source -> source, library -> none
// The routes an answer action calls are the other fakes' own (the SAME modules their screens' suites use): pending-refs and documents
// (refs-fake), research runs + steer (runs-fake), ideas edit (ideas-fake); the shell's reads and the account's UI state keys answer here too.
// rwr-chat-used-panel adds, each the real route's behaviour through the fake that already pins it: POST contract/saved (saved-fake), POST
// contract/flags (flags-fake), POST/GET contract/gaps (gaps-fake), and GET contract/sources/<id>/reader (contracts/routes/source_reader.ts,
// repo/source_reader.ts): a shared source's chunks in order with the claims placed in each chunk; a held or missing source is the ONE 404 body
// `no source with this id`; a private source is its owner's only. The claims a chat's answers "used" are the claims placed in the cited chunks.
// Test hooks added: plant-set (N shared sources and M claims, any size), inject (an error, a dropped connection or no answer for the next
// request(s) that match), claim-at (place a claim in a chunk).
// Planted data: every title and text of alice's carries ALPHA, every one of bob's BRAVO, so a leak is a string match.
// Test hooks (never reachable on the real server): see hook().
import { createRefsFake, CPU, BRAVO, S_SOCKET, S_POWER, S_COOL, S_NEW, S_BRAVO, C_POWER, PEOPLE } from "./refs-fake.mjs";
import { createSavedFake } from "./saved-fake.mjs";
import { createFlagsFake } from "./flags-fake.mjs";
import { createGapsFake } from "./gaps-fake.mjs";
import { textCheck } from "./text-check-fake.mjs";
import { createRunsFake } from "./runs-fake.mjs";
import { createFake as createIdeasFake } from "./ideas-fake.mjs";
import { uid as docUid } from "./docs-fake.mjs";

export const NIL = "00000000-0000-0000-0000-000000000000";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS = ["idea", "session", "document", "library", "choice", "source"];
const NEW = ["document", "library", "choice", "source"];
const UI_KEYS = ["ui.locked_document", "ui.last_document", "ui.start_screen", "library.recent"];
const NO_SUCH = { document: "no such document", choice: "no such choice", source: "no such source", idea: "no such idea", session: "no such session" };
export const MAX_QUESTION = 4000;

export function createChatFake(opts = {}) {
  const now = opts.now ?? (() => Date.now());
  const refs = createRefsFake(opts);
  const runs = createRunsFake(opts);
  const ideas = createIdeasFake(opts);
  const people = ideas.people; // alice, bob, nobody
  const rooms = new Map();     // id -> { id, owner, kind, subject, scopeOn, scopeSources, entries: [], created, updated }
  const choices = new Map();   // run id -> { question, options }
  const priv = new Map();      // private source id -> { owner, title }
  const account = { alice: new Map(), bob: new Map(), nobody: new Map() };
  let seq = 0;
  const id = (p = "d") => `${p}0000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
  const state = { mode: "alice", chat: "on", locality: "local", actAs: false, failList: false, answerCites: 2, log: [], inject: [] };
  const saved = createSavedFake({ now });
  const owns = (w, p) => refs.db().docs.get(p)?.owner === w.sub;
  const flags = createFlagsFake({ ownsDocument: owns, now });
  const gaps = createGapsFake({ ownsDocument: owns, isListed: owns, now });
  // claims the reader places: claim id -> { source, chunk } (the claim's text and source are refs-fake's own claims table)
  const claimsAt = new Map();
  const lifecycles = new Map(); // source id -> "suppressed" | "unlinked" | "erased" (a source that was hidden after it was cited); else active
  const CL_SOCKET = "c2000000-0000-4000-8000-000000000b01";
  refs.state().claims.set(CL_SOCKET, { text: "ALPHA the socket takes 165 W", source_id: S_SOCKET });
  claimsAt.set(CL_SOCKET, { source: S_SOCKET, chunk: 1 });
  claimsAt.set(C_POWER, { source: S_POWER, chunk: 1 });
  // every shared source and claim of this universe exists for the saved / flags fakes too (their own tables are another screen's planted data)
  const register = () => {
    for (const [sid, src] of refs.state().sources) if (!src.held) { saved.plant("source", sid, { title: src.title }); flags.plantItem("source", sid); }
    for (const [cid, c] of refs.state().claims) { saved.plant("claim", cid, { title: c.text }); flags.plantItem("claim", cid); }
  };
  register();
  const iso = (ms = 0) => new Date(now() - ms).toISOString();

  const subOf = (who) => people[who]?.sub ?? null;
  const docRow = (listingId, sub) => {
    for (const [path, d] of refs.db().docs) if (docUid(path) === listingId && d.owner === sub && !/\/\.(trash|archive)\//.test(path)) return { path, ...d };
    return null;
  };
  const sharedSource = (sid) => { const s = refs.state().sources.get(sid); return s && !s.held ? s : null; };

  // ── subjects (rooms/subjects.ts checkSubject): one refusal per kind, never says why ──
  function check(kind, sid, sub) {
    const no = () => ({ refused: { status: 404, body: { error: NO_SUCH[kind] } } });
    if (kind === "library") return { info: { title: "The library", private: false, detail: {} } };
    if (kind === "document") {
      if (state.actAs) return no(); // operator decision 12-06: an admin acting as the user is refused a chat on that user's document
      const d = docRow(sid, sub);
      return d ? { info: { title: d.title, private: true, detail: { path: d.path } } } : no();
    }
    if (kind === "choice") {
      if (state.actAs) return no();
      const c = choices.get(sid);
      const run = c && runs.find(sid);
      return c && run && run.owner === sub ? { info: { title: c.question, private: true, detail: { run_status: run.status, options: c.options.length } } } : no();
    }
    if (kind === "source") {
      const s = sharedSource(sid);
      if (s) return { info: { title: s.title, private: false, detail: { shared: true } } };
      const p = priv.get(sid);
      return p && p.owner === sub ? { info: { title: p.title, private: true, detail: { shared: false } } } : no();
    }
    if (kind === "idea") {
      const i = ideas.ideas.get(sid);
      return i && i.owner === sub ? { info: { title: i.title, private: false, detail: { status: i.status } } } : no();
    }
    const r = runs.find(sid);
    return r ? { info: { title: r.question, private: false, detail: { card: r } } } : no();
  }
  const goesTo = (kind, sid) => ({ idea: { kind: "idea", id: sid }, session: { kind: "session", id: sid }, document: { kind: "document", id: sid }, choice: { kind: "run", id: sid }, source: { kind: "source", id: sid } }[kind] ?? { kind: "none", id: null });
  const shape = (r) => ({ id: r.id, subject: { kind: r.kind, id: r.subject }, citations_go_to: goesTo(r.kind, r.subject), scope: { enabled: r.scopeOn, sources: r.scopeSources }, draft: "", draft_updated_at: null, created_at: r.created, updated_at: r.updated });
  const roomOf = (rid, sub) => { const r = rooms.get(String(rid)); return r && r.owner === sub ? r : null; };
  const NO_ROOM = { status: 404, body: { error: "no such room" } };

  function subjectOf(r, sub) {
    if (NEW.includes(r.kind)) {
      const c = check(r.kind, r.subject, sub);
      const sid = r.kind === "library" ? null : r.subject;
      if (c.refused) return { kind: r.kind, id: sid, title: "", gone: true };
      return { kind: r.kind, id: sid, title: c.info.title, private: c.info.private, ...c.info.detail };
    }
    if (r.kind === "idea") {
      const i = ideas.ideas.get(r.subject);
      return i && i.owner === sub ? { kind: "idea", id: r.subject, title: i.title, status: i.status } : { kind: "idea", id: r.subject, title: "", status: "gone" };
    }
    const run = runs.find(r.subject);
    if (!run) return { kind: "session", id: r.subject, card: null };
    return { kind: "session", id: r.subject, card: { id: run.id, status: run.status, origin: "workbench", badge: "Workbench", link: null, query: run.question } };
  }

  // the passages a question reads in the room (rooms/context.ts + subjects.ts): ids, chunk, held, kind, private - never text on the wire
  function passages(r, sub) {
    const shared = [S_SOCKET, S_POWER, S_COOL, S_NEW].map((s) => ({ source_id: s, chunk: 1, held: false }));
    if (r.kind === "idea" || r.kind === "session") return shared.slice(0, state.answerCites); // no `kind` key: those rooms are written exactly as before
    const tag = (c) => ({ ...c, kind: "source", private: false });
    if (r.kind === "source") return [{ source_id: r.subject, chunk: 0, held: false, kind: priv.has(r.subject) ? "private_source" : "source", private: priv.has(r.subject) }];
    if (r.kind === "choice") return [{ source_id: r.subject, chunk: 0, held: false, kind: "choice", private: true }, { source_id: r.subject, chunk: 1, held: false, kind: "choice", private: true }];
    if (r.kind === "document") {
      const d = docRow(r.subject, sub);
      const own = { source_id: r.subject, chunk: 0, held: false, kind: "document", private: true };
      const held = (refs.db().refs.holders.get(d.path) ?? []).map((h) => refs.db().refs.records.get(h.reference_id)).filter(Boolean)
        .map((rec) => ({ source_id: rec.source_id, chunk: rec.chunk_idx ?? 0, held: false, kind: "reference", private: false }));
      return [own, ...held].slice(0, 1 + state.answerCites);
    }
    // the library: shared knowledge + the caller's own private sources and thoughts (only when asked as themselves)
    const mine = [...priv.entries()].filter(([, p]) => p.owner === sub).map(([sid]) => ({ source_id: sid, chunk: 0, held: false, kind: "private_source", private: true }));
    return [...shared.slice(0, state.answerCites).map(tag), ...mine.slice(0, 1)];
  }
  const answerText = (q, ps) => `ANSWER about "${q.slice(0, 60)}". ` + ps.map((_, i) => `Point ${i + 1} is supported [${i + 1}].`).join(" ");
  const entryRow = (e) => ({ id: e.id, seq: e.seq, kind: e.kind, body: e.body, context: e.context, meta: e.meta, created_at: e.created, mine: true });

  function addEntry(room, kind, body, context = [], meta = {}) {
    const e = { id: id("e"), seq: room.entries.length + 1, kind, body, context, meta, created: iso() };
    room.entries.push(e);
    room.updated = iso();
    return e;
  }
  function addRoom(owner, kind, subject, o = {}) {
    const rid = o.id ?? id("c");
    const r = { id: rid, owner, kind, subject: kind === "library" ? NIL : subject, scopeOn: false, scopeSources: [], entries: [], created: iso(o.age ?? 0), updated: iso(o.age ?? 0) };
    rooms.set(rid, r);
    return rid;
  }

  const shell = (method, url, body, who) => ideas.handle(method, url, body, who);

  function handleRooms(method, p, body, sub) {
    if (p === "/workbench/rooms" && method === "GET") {
      if (state.failList) return { status: 500, body: { error: "internal" } };
      const own = [...rooms.values()].filter((r) => r.owner === sub).sort((a, b) => b.updated.localeCompare(a.updated)).slice(0, 100);
      return { status: 200, body: { rooms: own.map(shape) } };
    }
    if (p === "/workbench/rooms" && method === "POST") {
      const kind = body?.subject_kind;
      if (typeof kind !== "string" || !KINDS.includes(kind)) return { status: 400, body: { error: "subject_kind is idea, session, document, library, choice or source" } };
      let sid = typeof body.subject_id === "string" ? body.subject_id.trim().toLowerCase() : "";
      if (kind === "library") sid = NIL;
      else if (!UUID_RE.test(sid)) return { status: 400, body: { error: "subject_id is a uuid" } };
      const c = check(kind, sid, sub);
      if (c.refused) return c.refused;
      const have = [...rooms.values()].find((r) => r.owner === sub && r.kind === kind && r.subject === sid);
      if (have) return { status: 200, body: { room: shape(have), created: false } };
      const rid = addRoom(sub, kind, sid);
      return { status: 201, body: { room: shape(rooms.get(rid)), created: true } };
    }
    const m = /^\/workbench\/rooms\/([^/]+)(\/chat)?$/.exec(p);
    if (!m) return { status: 404, body: { error: "not found" } };
    const room = roomOf(decodeURIComponent(m[1]), sub);
    if (!room) return NO_ROOM;
    if (!m[2] && method === "GET") {
      return { status: 200, body: { room: shape(room), subject: subjectOf(room, sub), chat: { state: state.chat }, entries: room.entries.map(entryRow) } };
    }
    if (m[2] && method === "POST") {
      if (room.kind === "idea" && ideas.ideas.get(room.subject)?.status === "archived") return { status: 409, body: { error: "this idea's refinery is archived: reopen it from its document first", code: "refinery-archived" } };
      const t = typeof body?.text === "string" ? body.text.trim() : "";
      if (!t) return { status: 400, body: { error: "text is the question" } };
      if (t.length > MAX_QUESTION) return { status: 400, body: { error: `a question is at most ${MAX_QUESTION} characters` } };
      if (state.chat === "off") return { status: 503, body: { error: "chat is off: the workbench-chat key is not configured", code: "chat-off" } };
      if (NEW.includes(room.kind) && check(room.kind, room.subject, sub).refused) return { status: 404, body: { error: NO_SUCH[room.kind] } };
      const ps = passages(room, sub);
      if (ps.some((x) => x.private === true || x.held === true) && state.locality !== "local") return { status: 503, body: { error: "chat is refused: this chat reads private items and the model is not local", code: "chat-not-local" } };
      const q = addEntry(room, "user", t);
      const a = addEntry(room, "assistant", answerText(t, ps), ps, { scope: "all", refinery: false, passages: ps.length, ...(NEW.includes(room.kind) ? { subject: room.kind, local: ps.some((x) => x.private) ? "private-local" : "local" } : {}) });
      return { status: 201, body: { entries: [q, a].map(entryRow) } };
    }
    return { status: 404, body: { error: "not found" } };
  }

  // GET /workbench/sources/:id (a shared source; a held or private one is another route's), GET /contract/search (shared knowledge only)
  function handleSources(method, p, u) {
    const m = /^\/workbench\/sources\/([^/]+)$/.exec(p);
    if (m && method === "GET") {
      const s = sharedSource(decodeURIComponent(m[1]));
      return s ? { status: 200, body: { source: { id: m[1], title: s.title, content: s.revs[s.revs.length - 1].content } } } : { status: 404, body: { error: "no such source" } };
    }
    if (p === "/workbench/contract/search" && method === "GET") {
      const q = (u.searchParams.get("q") ?? "").toLowerCase();
      const results = [...refs.state().sources.entries()].filter(([, s]) => !s.held && s.title.toLowerCase().includes(q))
        .map(([sid, s]) => ({ kind: "source", id: sid, title: s.title, snippet: s.revs[s.revs.length - 1].content.slice(0, 80), state: "active", lifecycle: null, page_class: null }));
      return { status: 200, body: { results } };
    }
    return null;
  }

  // GET /workbench/contract/sources/<id>/reader (contracts/routes/source_reader.ts): the chunks in order, the claims placed in the chunk they sit in
  function reader(id, sub) {
    const NF = { status: 404, body: { error: "no source with this id" } };
    const sid = String(id).toLowerCase();
    const src = refs.state().sources.get(sid);
    const mineP = priv.get(sid);
    if (!src && !(mineP && mineP.owner === sub)) return NF;
    if (src && src.held) return NF;
    const title = src ? src.title : mineP.title;
    const content = src ? src.revs[src.revs.length - 1].content : "Private text.\n\nMore private text.";
    const chunks = content.split("\n\n").map((c, idx) => ({
      idx, chunk_id: `${sid}:${idx}`, section: null, content: c,
      claims: [...claimsAt.entries()].filter(([, at]) => at.source === sid && at.chunk === idx).map(([cid]) => ({
        claim_id: cid, text: refs.state().claims.get(cid)?.text ?? "", edge_type: "states", epistemic_tag: "sourced", status: "active", span: null, overlap: null,
      })),
    }));
    return { status: 200, headers: { "cache-control": "no-store" }, body: { source_id: sid, state: src ? "active" : "current", state_detail: {}, lifecycle: src ? "active" : null, revision: src ? src.revs.length : null, private: !src, title, url: null, sections: [], chunks, unplaced_claims: [] } };
  }

  // POST /workbench/contract/source-states {ids} (contracts/repo/knowledge.ts sourceStates, as library-fake.mjs has it): a sources row's lifecycle or a tombstone's
  // "erased"; a held source, an unknown id and a private source are ABSENT from by_id, never a hint; ids lower-cased, de-duplicated, at most 200 (else 400)
  function sourceStates(body) {
    if (!body || typeof body !== "object") return { status: 400, body: { error: "invalid request" } };
    if (body.ids !== undefined && (!Array.isArray(body.ids) || body.ids.length > 200)) return { status: 400, body: { error: "invalid request", detail: { issues: ["ids: at most 200"] } } };
    const ids = [...new Set((body.ids ?? []).filter((x) => typeof x === "string" && UUID_RE.test(x)).map((x) => x.toLowerCase()))].slice(0, 200);
    const by_id = {};
    for (const id of ids) {
      const s = refs.state().sources.get(id);
      if (s && !s.held) by_id[id] = { id, url: null, lifecycle: lifecycles.get(id) ?? "active", tombstone_id: null };
      else if (lifecycles.get(id) === "erased") by_id[id] = { id, url: null, lifecycle: "erased", tombstone_id: null };
    }
    return { status: 200, body: { by_id, by_url: {} } };
  }

  // an injected failure (a status, a dropped connection, no answer at all) for the next request(s) that match; `after: true` lets the request RUN and then
  // drops the answer (the server saved it, the page never hears: the case a flag must not be doubled in)
  function handle(method, url, body, who = state.mode) {
    const u = new URL(url, "http://x");
    void u;
    const hit = state.inject.find((x) => (!x.method || x.method === method) && (!x.url || new RegExp(x.url).test(url)) && (!x.body || JSON.stringify(body ?? {}).includes(x.body)) && x.times > 0);
    if (hit) {
      hit.times--;
      if (hit.after) { handleCore(method, url, body, who); return { drop: true, status: 0, body: {} }; }
      return hit.drop ? { drop: true, status: 0, body: {} } : hit.hang ? { hang: true, status: 0, body: {} } : { status: hit.status, body: hit.reply ?? { error: "injected" } };
    }
    return handleCore(method, url, body, who);
  }
  function handleCore(method, url, body, who = state.mode) {
    method = method.toUpperCase();
    const u = new URL(url, "http://x");
    const p = u.pathname;
    const sub = subOf(who);
    state.log.push({ method, url, who, body });
    if (method === "POST" && p === "/workbench/text-check" && who !== "nobody") return textCheck(body); // textcheck/routes.ts
    const person = PEOPLE[who] ? { sub: PEOPLE[who].sub, key: PEOPLE[who].key } : null;
    if (person && (p === "/workbench/contract/saved" || p.startsWith("/workbench/contract/saved/"))) return saved.handle(person, method, url, body ?? {});
    if (person && p.startsWith("/workbench/contract/flags")) return flags.handle(person, method, url, body ?? {});
    if (person && p.startsWith("/workbench/contract/gaps")) return gaps.handle(person, method, url, body ?? {});
    if (p === "/workbench/contract/source-states" && method === "POST") return sourceStates(body);
    const rd = /^\/workbench\/contract\/sources\/([^/]+)\/reader$/.exec(p);
    if (rd && method === "GET") return sub ? reader(decodeURIComponent(rd[1]), sub) : { status: 401, body: { error: "sign in" } };
    if (p.startsWith("/workbench/rooms")) return sub ? handleRooms(method, p, body, sub) : { status: 401, body: { error: "sign in" } };
    if (p === "/workbench/settings" && method === "GET") return { status: 200, body: { admin: false, settings: UI_KEYS.map((k) => ({ key: k, value: account[who]?.get(k)?.value ?? null, version: account[who]?.get(k)?.version ?? 0 })) } };
    const sm = /^\/workbench\/settings\/(.+)$/.exec(p);
    if (sm) {
      const k = decodeURIComponent(sm[1]);
      const acct = account[who];
      if (!acct || !UI_KEYS.includes(k)) return { status: 404, body: { error: "not a setting" } };
      const n = (acct.get(k)?.version ?? 0) + 1;
      if (method === "DELETE") { acct.set(k, { value: null, version: n }); return { status: 200, body: { key: k, value: null, version: n } }; }
      if (method === "PUT") { acct.set(k, { value: body.value, version: n }); return { status: 200, body: { key: k, value: body.value, version: n } }; }
    }
    if (p === "/workbench/contract/attention" && method === "GET") return { status: 200, body: { state: "off", asked: false, rows: 0, untracked: [], notice: { counted: "", never_kept: "", used_for: "", private: "", retention: "", untracked: "" } } };
    const s = handleSources(method, p, u);
    if (s) return s;
    if (p.startsWith("/workbench/contract/research/runs") || /^\/workbench\/contract\/sessions\/[^/]+\/(steer|cancel)$/.test(p)) {
      return runs.handle(method, url, body, sub) ?? { status: 404, body: { error: "not found" } };
    }
    if (p.startsWith("/workbench/ideas") || p.startsWith("/workbench/contract/ideas") || p.startsWith("/workbench/workspace") || p.startsWith("/workbench/auth") || p === "/workbench/intake/jobs"
      || p.startsWith("/workbench/contract/cleanup") || p === "/workbench/contract/sessions") return shell(method, url, body, who);
    const r = refs.handle(who, method, url, body ?? {});
    return r ?? { status: 404, body: { error: "not found" } };
  }

  function hook(name, arg = {}) {
    if (name === "mode") { state.mode = arg.mode; return {}; }
    if (name === "chat") { state.chat = arg.state; return {}; }
    if (name === "locality") { state.locality = arg.locality; return {}; }
    if (name === "actas") { state.actAs = !!arg.on; return {}; }
    if (name === "fail-list") { state.failList = !!arg.on; return {}; }
    if (name === "answer-cites") { state.answerCites = Number(arg.n); return {}; }
    if (name === "plant-entry") { const r = rooms.get(arg.room); addEntry(r, arg.kind ?? "dossier", arg.body ?? "", arg.context ?? []); return {}; }
    if (name === "plant-rooms") { for (let i = 0; i < Number(arg.n); i++) addRoom(people.alice.sub, "library", NIL, { age: 10_000 + i }); return {}; }
    if (name === "inject") { state.inject.push({ times: 1_000_000, ...arg }); return {}; }
    if (name === "inject-clear") { state.inject.length = 0; return {}; }
    if (name === "source-state") { lifecycles.set(String(arg.id).toLowerCase(), arg.lifecycle); return {}; }
    if (name === "claim-at") { claimsAt.set(arg.claim, { source: arg.source, chunk: arg.chunk ?? 1 }); return {}; }
    if (name === "plant-set") {
      // n shared sources (every other one with a long unbroken word in its title when `long`), m claims placed round-robin in their chunk 1
      const n = Number(arg.n ?? 0), m = Number(arg.claims ?? 0), tag = arg.prefix ?? "SET";
      const hex = (x, w) => x.toString(16).padStart(w, "0");
      const sources = [], claimIds = [];
      for (let i = 0; i < n; i++) {
        const sid = `5e700000-0000-4000-8000-${hex(i + 1, 12)}`;
        const title = `ALPHA ${tag} source ${i + 1}` + (arg.long && i % 2 === 0 ? " " + "Unbroken".repeat(14) : " with a title of ordinary length");
        refs.state().sources.set(sid, { title, held: false, owner: null, quality: null, revs: [{ rev: 1, content: `Intro ${i + 1}.\n\nBody of source ${i + 1}.` }] });
        sources.push(sid);
      }
      for (let j = 0; j < m && n > 0; j++) {
        const cid = `5e800000-0000-4000-8000-${hex(j + 1, 12)}`;
        refs.state().claims.set(cid, { text: `ALPHA ${tag} claim ${j + 1}` + (arg.long && j % 2 === 0 ? " " + "Unbroken".repeat(14) : " says something plain"), source_id: sources[j % n] });
        claimsAt.set(cid, { source: sources[j % n], chunk: 1 });
        claimIds.push(cid);
      }
      register();
      return { sources, claims: claimIds };
    }
    if (name === "remove-document") { refs.db().docs.delete(arg.path); return {}; }
    return { error: "no such hook" };
  }

  return { handle, hook, state, people, refs, runs, ideas, rooms, choices, priv, saved, flags, gaps, claimsAt, addRoom, addEntry, id, iso, subOf, account, docRow, CPU, BRAVO, S_SOCKET, S_POWER, S_COOL, S_NEW, S_BRAVO, C_POWER, CL_SOCKET };
}

// Planted rooms for both people (every title carries ALPHA for alice, BRAVO for bob). Returns the ids a test needs.
export function plant(fake) {
  const A = fake.people.alice.sub, B = fake.people.bob.sub;
  const out = {};
  out.idea = fake.ideas.addIdea(A, { title: "ALPHA Plan the CPU upgrade", summary: "ALPHA move to a top part", status: "engaged" });
  out.ideaBob = fake.ideas.addIdea(B, { title: "BRAVO Bob's idea", summary: "BRAVO something of bob's", status: "engaged" });
  out.run = fake.runs.addRun({ owner: A, question: "ALPHA Which CPUs fit the board?", status: "done", step: "step-1" }).id;
  out.runBob = fake.runs.addRun({ owner: B, question: "BRAVO Which boards are quiet?", status: "done", step: "step-1" }).id;
  out.choice = fake.runs.addRun({ owner: A, question: "ALPHA Run that raised a choice", status: "done", step: "step-1" }).id;
  fake.choices.set(out.choice, { question: "ALPHA Two ways to cool it", options: [{ label: "ALPHA Air" }, { label: "ALPHA Water" }] });
  out.doc = docUid(CPU);
  out.docBob = docUid(BRAVO);
  out.privSrc = fake.id("f");
  fake.priv.set(out.privSrc, { owner: A, title: "ALPHA my private notes" });
  out.privSrcBob = fake.id("f");
  fake.priv.set(out.privSrcBob, { owner: B, title: "BRAVO bob's private notes" });
  const rm = (o, kind, sid, age) => fake.addRoom(o, kind, sid, { age });
  out.rLibrary = rm(A, "library", NIL, 1000);
  out.rDoc = rm(A, "document", out.doc, 2000);
  out.rIdea = rm(A, "idea", out.idea, 3000);
  out.rSession = rm(A, "session", out.run, 4000);
  out.rSource = rm(A, "source", S_SOCKET, 5000);
  out.rChoice = rm(A, "choice", out.choice, 6000);
  out.rBobLibrary = rm(B, "library", NIL, 1000);
  out.rBobDoc = rm(B, "document", out.docBob, 2000);
  out.rBobIdea = rm(B, "idea", out.ideaBob, 3000);
  fake.addEntry(fake.rooms.get(out.rBobDoc), "user", "BRAVO-PLANTED-71d2 question");
  fake.addEntry(fake.rooms.get(out.rBobDoc), "assistant", "BRAVO-PLANTED-71d2 answer");
  return out;
}
