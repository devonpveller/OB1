// A fake of the one Insights read the time strip uses (rwr-lib-timeline): GET /workbench/contract/attention/insights/days, as the REAL
// route behaves at OB1 work/rwr-ins-api-a 817bed47 (contracts/routes/insights.ts, logic/insights.ts parseDay, repo/insights.ts days()):
//   - ?from=&to=  both or neither (neither: the last 12 weeks = 84 days ending today UTC); a day is YYYY-MM-DD and a REAL day between 2000-01-01
//     and 2099-12-31; from after to is refused; a range is at most 400 days (400 for every refusal, {error})
//   - the answer is {state, learning, range:{from,to}, days:[{day, points, events}]}, ONE entry per day with attention, ascending, days with none
//     ABSENT; state is on | paused | off, learning = state is "on"; when not learning, days is [] (the state is still said)
//   - the caller's OWN rows only: the person is the `who` the stub's mode / the test's `who` names, never a body or a query
// The fake is not the server: the server's own isolation is its lab's (rwr-ins-api-a N1-N12). The vitest suite and the e2e stub drive THIS one.
const DAY = 86_400_000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MIN_DAY = Date.parse("2000-01-01T00:00:00Z"), MAX_DAY = Date.parse("2099-12-31T00:00:00Z");
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);

export function createDaysFake({ now = () => Date.now() } = {}) {
  let plants, states, calls;
  const reset = () => { plants = { alice: new Map(), bob: new Map() }; states = { alice: "on", bob: "on" }; calls = []; };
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
  return {
    reset,
    // plant attention for one person: day "YYYY-MM-DD" -> {points, events}
    plant(person, day, points, events = Math.max(1, Math.round(points))) { plants[person].set(day, { points, events }); },
    setState(person, s) { states[person] = s; },
    calls: () => calls.slice(),
    // who = {sub, ...} from docs-fake PEOPLE; person = "alice" | "bob"
    handle(person, method, url) {
      const u = new URL(url, "http://x");
      if (u.pathname !== "/workbench/contract/attention/insights/days" || method !== "GET") return null;
      calls.push({ person, url });
      const f = parseDay(u.searchParams.get("from"), "from"), t0 = parseDay(u.searchParams.get("to"), "to");
      if (f.err) return f.err;
      if (t0.err) return t0.err;
      let from = f.v, to = t0.v;
      if ((from === null) !== (to === null)) return bad("give both from and to, or neither");
      if (from === null) { const today = Math.floor(now() / DAY) * DAY; to = today; from = today - 83 * DAY; }
      if (from > to) return bad("from is after to");
      if ((to - from) / DAY >= 400) return bad("a range is at most 400 days");
      const range = { from: iso(from), to: iso(to) };
      const s = states[person];
      const head = { state: s, learning: s === "on" };
      if (s !== "on") return { status: 200, body: { ...head, range, days: [] } };
      const days = [...plants[person].entries()].filter(([d]) => d >= range.from && d <= range.to).sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, v]) => ({ day, points: v.points, events: v.events }));
      return { status: 200, body: { ...head, range, days } };
    },
  };
}
