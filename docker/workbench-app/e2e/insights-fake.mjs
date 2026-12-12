// A fake of the Insights back end for Library > Insights (rwr-ins-ui-a), written to match the REAL routes at OB1 work/rwr-ins-api-a 817bed47
// (contracts/routes/insights.ts, logic/insights.ts, repo/insights.ts) and the attention routes of rwr-attention-api (repo/attention.ts):
//   GET  contract/attention/insights/interests?from&to&limit   ranked by weighted points in the range (opens 1, minutes 0.1, cites 3, searches 1,
//        research 3, discuss 2, saves 2), ties by topic; then the don't-track topics that hold rows in the range, points 0, tracked false;
//        trend = this range against the equal span before it (new/up/down/steady/quiet, the 1.25 / 0.75 rule); both days or neither; a day is real,
//        2000-01-01..2099-12-31, a range at most 400 days; paused or off: {state, learning:false, total:0, interests:[]}
//   GET  .../heatmap?from&to&limit&weeks   Monday-start UTC weeks ending with the week that holds the range's last day (or today), oldest first;
//        one row per ranked topic (the SAME order); a not-tracked topic's cells are null; max = the largest cell
//   GET  .../tracked   {state, learning, asked, rows, oldest_at, untracked}      GET .../days   (as timeline-fake.mjs)      GET .../library
//   GET  contract/attention   {state, asked, rows, untracked, notice}     PUT contract/attention/state {state: on|paused|off} (the row says "asked")
//   PUT/DELETE contract/attention/untracked {topic}      (the topic is in the body, never the path; a topic is a slug)
// rwr-ins-ui-b adds the five reads of the cards, written to match OB1 work/rwr-ins-api-b 43e0f1d2 (contracts/routes/insights.ts, logic/insights_b.ts,
// repo/insights_b.ts, repo/insights.ts drifting):
//   GET  .../drifting?from&to&limit(10, max 20)   tracked topics with something in the prior window and less now, biggest fall first; {topic, kind, points,
//        prior_points, trend, last{action, at, days_ago}|null, new_since{available, reason, ...}, place|null}; paused or off: drifting []
//   GET  .../warming?days(1-28, 7)&limit(5, max 20)   .../shifted?days(1-90, 30)&limit   .../inlets?weeks(1-12, 8)   .../adjacent?limit
//        paused or off: the state and nothing else (no pairs, topics, inlets or suggestions); a bad span is 400
//   POST /workbench/ideas {summary, title?}  -> 201 {idea_id, title, status, research{...}} (idea_capture: an unknown field is 400)
// What a pair, a shift, an inlet or a suggestion IS comes from the shared library, which this fake does not hold: a test plants the answer the server would
// give that person (plantWarming / plantShifted / setInlets / plantAdjacent), and the fake gates, validates, limits and scopes it by person like the routes.
// Everything is the caller's OWN: the person is the `person` the stub's mode / the test's `who` names, never a body or a query.
// The fake is not the server: the server's own isolation is its lab's (rwr-ins-api-a N1-N12). The vitest suite and the e2e stub drive THIS one.
const DAY = 86_400_000;
const W = { open: 1, minutes: 0.1, cite: 3, search: 1, research: 3, discuss: 2, save: 2 };
const KINDS = Object.keys(W);
const SLUG = /^[a-z0-9][a-z0-9_.:-]{0,79}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MIN_DAY = Date.parse("2000-01-01T00:00:00Z"), MAX_DAY = Date.parse("2099-12-31T00:00:00Z");
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const pointsOf = (by) => Math.round(Object.entries(by).reduce((p, [k, n]) => p + (W[k] ?? 0) * n, 0) * 10) / 10;
export const NOTICE = {
  counted: "Per topic: what you open and for how long, what you cite, search for, research, discuss and save. Counts and minutes only.",
  never_kept: "The text of your private sources, what you type, anything other people do, and topics you mark don't track.",
  used_for: "This tab, and the explorations it suggests.",
  private: "It is private to you, stays on this server and is never sent to any model.",
  retention: "Kept until you clear it.", untracked: "Topics you mark don't track are left out.",
};

export function createInsightsFake({ now = () => Date.now() } = {}) {
  let st, events, library, calls, places, since, warm, shifted, inlets, near, ideasMade;
  const blank = () => ({ state: "off", asked: false, untracked: new Set() });
  const reset = () => {
    st = { alice: blank(), bob: blank() };
    events = { alice: [], bob: [] }; // {topic, kind, n, at(ms)}
    library = { alice: { documents: 0, ideas: 0, runs: 0, reading_unread: 0, favourites: 0 }, bob: { documents: 0, ideas: 0, runs: 0, reading_unread: 0, favourites: 0 } };
    calls = [];
    places = { alice: new Map(), bob: new Map() }; // topic -> {kind, id}: what the person may open (the server's resolvePlaces)
    since = { alice: new Map(), bob: new Map() }; // topic -> new_since answer
    warm = { alice: [], bob: [] }; shifted = { alice: [], bob: [] }; near = { alice: [], bob: [] };
    inlets = { alice: { inlets: [], interests: [] }, bob: { inlets: [], interests: [] } };
    ideasMade = [];
  };
  reset();
  const bad = (m) => ({ status: 400, body: { error: m } });
  const parseDay = (raw, name) => {
    if (raw === null || raw === "") return { v: null };
    if (!DAY_RE.test(raw)) return { err: bad(`${name} must be a day, YYYY-MM-DD`) };
    const t = Date.parse(raw + "T00:00:00Z");
    if (!Number.isFinite(t) || iso(t) !== raw) return { err: bad(`${name} must be a real day, YYYY-MM-DD`) };
    if (t < MIN_DAY || t > MAX_DAY) return { err: bad(`${name} must be between ${iso(MIN_DAY)} and ${iso(MAX_DAY)}`) };
    return { v: t };
  };
  const windows = (u) => {
    const f = parseDay(u.searchParams.get("from"), "from"), t = parseDay(u.searchParams.get("to"), "to");
    if (f.err) return { err: f.err };
    if (t.err) return { err: t.err };
    if ((f.v === null) !== (t.v === null)) return { err: bad("give both from and to, or neither") };
    const today = Math.floor(now() / DAY) * DAY;
    if (f.v !== null) {
      if (f.v > t.v) return { err: bad("from is after to") };
      const span = Math.round((t.v - f.v) / DAY) + 1;
      if (span > 400) return { err: bad("a range is at most 400 days") };
      const cur = { from: f.v, to: t.v + DAY }, prior = { from: f.v - span * DAY, to: f.v };
      return { rank: cur, trend: cur, prior, range: { from: iso(f.v), to: iso(t.v) }, compared_with: { from: iso(prior.from), to: iso(prior.to - DAY) } };
    }
    const trend = { from: today - 27 * DAY, to: today + DAY }, prior = { from: trend.from - 28 * DAY, to: trend.from };
    return { rank: null, trend, prior, range: null, compared_with: { from: iso(prior.from), to: iso(prior.to - DAY) } };
  };
  const within = (e, w) => w === null || (e.at >= w.from && e.at < w.to);
  const by = (list, w) => { const o = {}; for (const e of list) if (within(e, w)) o[e.kind] = (o[e.kind] ?? 0) + e.n; return o; };
  const trendOf = (cur, prior) => (cur === 0 && prior === 0 ? { direction: "steady", prior_points: 0 } : cur === 0 ? { direction: "quiet", prior_points: prior } : prior === 0 ? { direction: "new", prior_points: 0 }
    : cur >= prior * 1.25 ? { direction: "up", prior_points: prior } : cur <= prior * 0.75 ? { direction: "down", prior_points: prior } : { direction: "steady", prior_points: prior });
  const kindOf = (t) => { const k = t.split(":")[0]; return ["source", "claim", "doc", "idea", "run", "scope"].includes(k) ? k : "other"; };
  const ranked = (p, w) => {
    const topics = [...new Set(events[p].map((e) => e.topic))];
    const aggs = topics.map((topic) => {
      const mine = events[p].filter((e) => e.topic === topic);
      const b = by(mine, w.rank);
      return { topic, tracked: !st[p].untracked.has(topic), by_kind: b, points: pointsOf(b), tp: pointsOf(by(mine, w.trend)), pp: pointsOf(by(mine, w.prior)), last_at: new Date(Math.max(...mine.map((e) => e.at))).toISOString() };
    });
    const on = aggs.filter((a) => a.tracked && a.points > 0).sort((a, b) => b.points - a.points || (a.topic < b.topic ? -1 : 1));
    const off = aggs.filter((a) => !a.tracked && a.points > 0).map((a) => ({ ...a, by_kind: {}, points: 0, tp: 0, pp: 0 })).sort((a, b) => (a.topic < b.topic ? -1 : 1));
    return [...on, ...off];
  };
  const head = (p) => ({ state: st[p].state, learning: st[p].state === "on" });
  // logic/scope.ts parseLimit: not a number or <= 0 is the default; else whole, 1..max
  const num = (u, k, d, max) => { const n = Number(u.searchParams.get(k) ?? d); return !Number.isFinite(n) || n <= 0 ? d : Math.min(max, Math.max(1, Math.trunc(n))); };
  return {
    reset,
    // plant attention: topic, kind, count, daysAgo (UTC day boundary + 10 h)
    plant(p, topic, kind, n = 1, daysAgo = 0) { if (!KINDS.includes(kind)) throw new Error("kind " + kind); events[p].push({ topic, kind, n, at: (Math.floor(now() / DAY) - daysAgo) * DAY + 10 * 3600e3 }); },
    setState(p, state, asked = true) { st[p].state = state; st[p].asked = asked; },
    setLibrary(p, o) { Object.assign(library[p], o); },
    untracked: (p) => [...st[p].untracked],
    // the place a topic opens (only what the person may open) and what is new in the library since they last touched it
    setPlace(p, topic, place) { places[p].set(topic, place); },
    setNewSince(p, topic, v) { since[p].set(topic, v); },
    plantWarming(p, pair) { warm[p].push(pair); },
    plantShifted(p, topic) { shifted[p].push(topic); },
    setInlets(p, o) { inlets[p] = o; },
    plantAdjacent(p, row) { near[p].push(row); },
    ideasMade: () => ideasMade.slice(),
    calls: () => calls.slice(),
    // person = "alice" | "bob"
    handle(p, method, url, body) {
      const u = new URL(url, "http://x");
      const path = u.pathname;
      const A = "/workbench/contract/attention";
      if (path === "/workbench/ideas" && method === "POST") {
        calls.push({ person: p, method, url });
        const keys = Object.keys(body ?? {});
        if (!body || typeof body.summary !== "string" || !body.summary.trim() || keys.some((k) => !["summary", "title"].includes(k))) return bad("invalid request");
        const idea = { person: p, id: "3f2a6c1e-0000-4000-8000-" + String(ideasMade.length + 1).padStart(12, "0"), summary: body.summary, title: String(body.title ?? body.summary.split("\n")[0]).slice(0, 120) };
        ideasMade.push(idea);
        return { status: 201, body: { idea_id: idea.id, title: idea.title, status: "new", research: { mode: "immediate", queued: true, job_id: null, next_start: null } } };
      }
      if (!path.startsWith(A)) return null;
      calls.push({ person: p, method, url });
      if (path === A && method === "GET") return { status: 200, body: { state: st[p].state, asked: st[p].asked, rows: events[p].length, untracked: [...st[p].untracked], notice: NOTICE } };
      if (path === A + "/state" && method === "PUT") {
        if (!["on", "paused", "off"].includes(body?.state)) return bad("state must be on, paused or off");
        st[p].state = body.state; st[p].asked = true;
        return { status: 200, body: { state: st[p].state, asked: true, rows: events[p].length, untracked: [...st[p].untracked], notice: NOTICE } };
      }
      if (path === A + "/untracked" && (method === "PUT" || method === "DELETE")) {
        if (typeof body?.topic !== "string" || !SLUG.test(body.topic)) return bad("topic must be a slug");
        if (method === "PUT") st[p].untracked.add(body.topic); else st[p].untracked.delete(body.topic);
        return { status: 200, body: { ok: true, untracked: [...st[p].untracked] } };
      }
      const I = A + "/insights";
      if (!path.startsWith(I + "/") || method !== "GET") return null;
      if (path === I + "/tracked") {
        const own = events[p];
        return { status: 200, body: { ...head(p), asked: st[p].asked, rows: own.length, oldest_at: own.length ? new Date(Math.min(...own.map((e) => e.at))).toISOString() : null, untracked: [...st[p].untracked] } };
      }
      if (path === I + "/library") {
        return { status: 200, body: { mine: { ...library[p] }, shared: { sources: 120, claims: 640, claims_on_one_source: 18 } } };
      }
      if (path === I + "/days") {
        const f = parseDay(u.searchParams.get("from"), "from"), t0 = parseDay(u.searchParams.get("to"), "to");
        if (f.err) return f.err;
        if (t0.err) return t0.err;
        let from = f.v, to = t0.v;
        if ((from === null) !== (to === null)) return bad("give both from and to, or neither");
        if (from === null) { const today = Math.floor(now() / DAY) * DAY; to = today; from = today - 83 * DAY; }
        if (from > to) return bad("from is after to");
        if ((to - from) / DAY >= 400) return bad("a range is at most 400 days");
        const range = { from: iso(from), to: iso(to) };
        if (st[p].state !== "on") return { status: 200, body: { ...head(p), range, days: [] } };
        const g = new Map(), ev = new Map();
        for (const e of events[p]) {
          if (e.at < from || e.at >= to + DAY || st[p].untracked.has(e.topic)) continue;
          const d = iso(e.at);
          const o = g.get(d) ?? {}; o[e.kind] = (o[e.kind] ?? 0) + e.n; g.set(d, o); ev.set(d, (ev.get(d) ?? 0) + e.n);
        }
        return { status: 200, body: { ...head(p), range, days: [...g].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, o]) => ({ day, points: pointsOf(o), events: ev.get(day) })) } };
      }
      if (path === I + "/drifting") {
        const w = windows(u);
        if (w.err) return w.err;
        const limit = num(u, "limit", 10, 20);
        if (st[p].state !== "on") return { status: 200, body: { ...head(p), range: w.range, compared_with: w.compared_with, drifting: [] } };
        const falling = ranked(p, w).filter((a) => a.tracked && a.pp > 0 && a.tp < a.pp).sort((a, b) => (b.pp - b.tp) - (a.pp - a.tp) || (a.topic < b.topic ? -1 : 1)).slice(0, limit);
        const NA = (reason) => ({ available: false, reason, new_sources: null, new_claims: null, contested_claims: null, merged_claims: null, updated_sources: null, updated_sources_reason: null });
        return { status: 200, body: { ...head(p), range: w.range, compared_with: w.compared_with, drifting: falling.map((a) => {
          const k = kindOf(a.topic), place = places[p].get(a.topic) ?? null, lastMs = Date.parse(a.last_at);
          const lastEv = events[p].filter((e) => e.topic === a.topic).sort((x, y) => y.at - x.at)[0];
          const ns = since[p].get(a.topic) ?? (k === "scope" || k === "other" ? NA("no_library_mapping") : place || k === "claim" ? { available: true, reason: null, new_sources: 0, new_claims: 0, contested_claims: 0, merged_claims: 0, updated_sources: null, updated_sources_reason: "not_recorded" } : NA("not_openable"));
          return { topic: a.topic, kind: k, points: a.tp, prior_points: a.pp, trend: trendOf(a.tp, a.pp), last: { action: lastEv.kind, at: a.last_at, days_ago: Math.floor((now() - lastMs) / DAY) }, new_since: ns, place };
        }) } };
      }
      if (path === I + "/warming" || path === I + "/shifted" || path === I + "/inlets" || path === I + "/adjacent") {
        const name = path.slice(I.length + 1);
        const spec = { warming: ["days", 7, 28], shifted: ["days", 30, 90], inlets: ["weeks", 8, 12] }[name];
        let span = null;
        if (spec) {
          const raw = u.searchParams.get(spec[0]);
          if (raw !== null && raw !== "") {
            if (!/^[0-9]{1,3}$/.test(raw) || Number(raw) < 1 || Number(raw) > spec[2]) return bad(`${spec[0]} must be a whole number from 1 to ${spec[2]}`);
            span = Number(raw);
          }
          span = span ?? spec[1];
        }
        const limit = name === "inlets" ? 0 : num(u, "limit", 5, 20);
        if (name === "warming") return { status: 200, body: { ...head(p), days: span, pairs: st[p].state === "on" ? warm[p].slice(0, limit) : [] } };
        if (name === "shifted") {
          const on = st[p].state === "on";
          return { status: 200, body: { ...head(p), days: span, shift_states: { available: false, reason: "not_built" }, since: on ? new Date(now() - span * DAY).toISOString() : null, unmapped: 0, total: on ? shifted[p].length : 0, topics: on ? shifted[p].slice(0, limit) : [] } };
        }
        if (name === "inlets") {
          if (st[p].state !== "on") return { status: 200, body: { ...head(p), weeks: span, inlets: [], interests: [], without_inlet: 0 } };
          const i = inlets[p];
          return { status: 200, body: { ...head(p), weeks: span, inlets: i.inlets, interests: i.interests, without_inlet: i.interests.filter((x) => x.fed_by !== null && x.fed_by.length === 0).length } };
        }
        return { status: 200, body: { ...head(p), considered: st[p].state === "on" ? Math.min(8, new Set(events[p].filter((e) => !st[p].untracked.has(e.topic)).map((e) => e.topic)).size) : 0, suggestions: st[p].state === "on" ? near[p].slice(0, limit) : [] } };
      }
      if (path === I + "/interests" || path === I + "/heatmap") {
        const w = windows(u);
        if (w.err) return w.err;
        const limit = num(u, "limit", 20, 50);
        if (path === I + "/interests") {
          if (st[p].state !== "on") return { status: 200, body: { ...head(p), range: w.range, compared_with: w.compared_with, total: 0, interests: [] } };
          const order = ranked(p, w);
          return { status: 200, body: { ...head(p), range: w.range, compared_with: w.compared_with, total: order.length, interests: order.slice(0, limit).map((a, i) => ({
            rank: i + 1, topic: a.topic, kind: kindOf(a.topic), tracked: a.tracked, points: a.points, by_kind: a.by_kind, trend: a.tracked ? trendOf(a.tp, a.pp) : { direction: "steady", prior_points: 0 }, last_at: a.last_at })) } };
        }
        const n = num(u, "weeks", 8, 12);
        const endMs = w.rank ? w.rank.to - DAY : now();
        const d0 = Math.floor(endMs / DAY) * DAY, dow = (new Date(d0).getUTCDay() + 6) % 7, last = d0 - dow * DAY;
        const starts = Array.from({ length: n }, (_, i) => last - (n - 1 - i) * 7 * DAY);
        const weeks = starts.map(iso);
        if (st[p].state !== "on") return { status: 200, body: { ...head(p), range: w.range, weeks, max: 0, rows: [] } };
        let max = 0;
        const rows = ranked(p, w).slice(0, limit).map((a, i) => ({ rank: i + 1, topic: a.topic, tracked: a.tracked, cells: starts.map((s) => {
          if (!a.tracked) return null;
          const v = pointsOf(by(events[p].filter((e) => e.topic === a.topic), { from: s, to: s + 7 * DAY }));
          if (v > max) max = v;
          return v;
        }) }));
        return { status: 200, body: { ...head(p), range: w.range, weeks, max, rows } };
      }
      return null;
    },
  };
}
