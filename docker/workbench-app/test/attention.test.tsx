// Settings > Attention and the emitter (rwr-attention-api; Q7). The fake server follows the REAL one: off until switched on, the
// switch checked by the server on every event, a don't-track topic writes nothing, Clear history needs the typed phrase and
// deletes only the caller's events, and the answers never name anyone. Two identities prove one never sees the other's counts.
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { Settings } from "../src/screens/settings/Settings";
import { clearRequestLog, requestLog, setFetcher } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { bindSubject, flush, readAttention, setTracking, toSlug, track } from "../src/lib/attention";

const NOTICE = {
  counted: "Counted, per topic: opens, minutes, cites, searches, research, discussion, saves.",
  never_kept: "Never kept: any text, whether from a private source or typed by you.",
  used_for: "Used only for your own Insights and suggestions.",
  private: "Private to you: it stays on this server, no other person sees it and it goes to no model.",
  retention: "Events older than 12 weeks are removed every night; Clear history removes them all now.",
  untracked: "Your don't-track list holds the topic references you chose; it is kept until you track a topic again.",
};
const KINDS = ["open", "minutes", "cite", "search", "research", "discuss", "save"];
type Ev = { topic: string; kind: string; count: number };
const SRV = { prefs: new Map<string, string>(), untracked: new Map<string, Set<string>>(), events: new Map<string, Ev[]>(), bodies: [] as any[] };

function connect(who: string) {
  const view = () => ({ state: SRV.prefs.get(who) ?? "off", asked: SRV.prefs.has(who), rows: (SRV.events.get(who) ?? []).length, untracked: [...(SRV.untracked.get(who) ?? [])].sort(), notice: NOTICE });
  setFetcher(async (url, init) => {
    const method = init?.method ?? "GET";
    const send = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
    const [path] = url.split("?");
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (path === "/workbench/workspace/whoami") return send({ subject_sub: who, actor_sub: who, name: who });
    if (path === "/workbench/settings" && method === "GET") return send({ admin: false, settings: [] });
    if (path === "/workbench/contract/attention" && method === "GET") return send(view());
    if (path === "/workbench/contract/attention/state" && method === "PUT") {
      if (!["on", "paused", "off"].includes(body?.state) || Object.keys(body).length !== 1) return send({ error: "x" }, 422);
      SRV.prefs.set(who, body.state);
      return send(view());
    }
    if (path === "/workbench/contract/attention/events" && method === "POST") {
      SRV.bodies.push(body);
      let n = 0;
      for (const e of body.events) {
        if (Object.keys(e).some((k) => !["topic", "kind", "count"].includes(k)) || !KINDS.includes(e.kind) || !/^[a-z0-9][a-z0-9_.:-]{0,79}$/.test(e.topic)) return send({ error: "x" }, 400);
        if (SRV.prefs.get(who) !== "on" || SRV.untracked.get(who)?.has(e.topic)) continue;
        SRV.events.set(who, [...(SRV.events.get(who) ?? []), { topic: e.topic, kind: e.kind, count: e.count ?? 1 }]);
        n++;
      }
      return send({ recorded: n });
    }
    if (path === "/workbench/contract/attention/untracked" && (method === "PUT" || method === "DELETE")) {
      if (!body || Object.keys(body).join() !== "topic" || !/^[a-z0-9][a-z0-9_.:-]{0,79}$/.test(body.topic)) return send({ error: "x" }, 400);
      const t = body.topic as string;
      const set = SRV.untracked.get(who) ?? new Set<string>();
      if (method === "PUT") set.add(t); else set.delete(t);
      SRV.untracked.set(who, set);
      return send({ topic: t, tracked: method !== "PUT" });
    }
    if (path === "/workbench/contract/attention/history/clear" && method === "POST") {
      if (body?.confirm !== "clear history") return send({ error: "type the phrase" }, 400);
      const n = (SRV.events.get(who) ?? []).length;
      SRV.events.set(who, []);
      return send({ deleted: n });
    }
    return send({}, 404);
  });
}

const open = async (who: string) => {
  connect(who);
  bindSubject(who); // the shell does this and reads the person's own switch; Settings alone does not
  await readAttention();
  const r = render(<Settings subject={who} whoAnswered />);
  fireEvent.click(await screen.findByTestId("sec-attention"));
  await screen.findByTestId("attention");
  return r;
};
const posts = () => requestLog().filter((r) => r.method === "POST" && r.url.endsWith("/attention/events"));

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState();
  SRV.prefs.clear(); SRV.untracked.clear(); SRV.events.clear(); SRV.bodies.length = 0;
  bindSubject(null); setTracking(false);
  window.localStorage.clear(); window.sessionStorage.clear();
});

describe("Settings > Attention", () => {
  it("asks once, in the server's plain words, and nothing is recorded before the person says yes", async () => {
    await open("u-alice");
    const t = screen.getByTestId("attention-notice").textContent ?? "";
    for (const w of ["opens", "minutes", "cites", "searches", "research", "discussion", "saves", "Never kept", "any text", "your own Insights", "no other person", "no model", "12 weeks"]) expect(t).toContain(w);
    await waitFor(() => expect(screen.getByTestId("attention-ask")).toBeTruthy());
    expect(screen.queryByTestId("attention-controls")).toBeNull();
    // before the yes: the emitter queues nothing and sends nothing, even if a screen reports attention
    expect(track("rust", "open")).toBe(false);
    await flush();
    expect(posts()).toHaveLength(0);
    expect(SRV.events.get("u-alice") ?? []).toEqual([]);
  });

  it("'Keep it off' is an answer: the question is not asked again, and nothing is recorded", async () => {
    await open("u-alice");
    fireEvent.click(screen.getByTestId("attention-no"));
    await waitFor(() => expect(screen.getByTestId("attention-state").textContent).toContain("off"));
    expect(screen.queryByTestId("attention-ask")).toBeNull();
    cleanup();
    await open("u-alice");
    expect(screen.queryByTestId("attention-ask")).toBeNull();
    expect(track("rust", "open")).toBe(false);
    expect(posts()).toHaveLength(0);
  });

  it("switch on, record, pause (nothing is written), resume", async () => {
    await open("u-alice");
    fireEvent.click(screen.getByTestId("attention-yes"));
    await waitFor(() => expect(screen.getByTestId("attention-state").textContent).toContain("on"));
    expect(track("source:abc-1", "minutes", 7)).toBe(true);
    await flush();
    expect(SRV.events.get("u-alice")).toEqual([{ topic: "source:abc-1", kind: "minutes", count: 7 }]);
    fireEvent.click(screen.getByTestId("attention-pause"));
    await waitFor(() => expect(screen.getByTestId("attention-state").textContent).toContain("paused"));
    expect(track("rust", "open")).toBe(false);
    await flush();
    expect(SRV.events.get("u-alice")).toHaveLength(1);
    fireEvent.click(screen.getByTestId("attention-resume"));
    await waitFor(() => expect(screen.getByTestId("attention-state").textContent).toContain("on"));
    expect(track("rust", "open")).toBe(true);
  });

  it("an event carries a topic slug, a kind and a count and nothing else: the emitter has no text argument", async () => {
    await open("u-alice");
    fireEvent.click(screen.getByTestId("attention-yes"));
    await waitFor(() => expect(screen.getByTestId("attention-state").textContent).toContain("on"));
    expect(track("Rust & Go!", "cite")).toBe(false); // R: a name is REFUSED, never slugged into a topic
    expect(track("   ", "open")).toBe(false);
    expect(track("rust", "cite")).toBe(true);
    expect(track("rust", "open", 99999)).toBe(true);
    // deno-lint-ignore no-explicit-any
    track("rust", "keystroke" as any);
    await flush();
    const sent = JSON.stringify(SRV.bodies);
    expect(SRV.bodies).toHaveLength(1);
    for (const e of SRV.bodies[0].events) expect(Object.keys(e).sort()).toEqual(["count", "kind", "topic"]);
    expect(SRV.bodies[0].events.map((e: Ev) => e.count)).toEqual([1, 1440]);
    expect(sent).not.toMatch(/ |!|&/);
    expect(SRV.bodies[0].events.map((e: Ev) => e.topic)).toEqual(["rust", "rust"]);
    expect(toSlug("   ")).toBeNull();
    expect(toSlug("Über Café")).toMatch(/^[a-z0-9][a-z0-9_.:-]*$/);
  });

  it("a topic you do not track writes no rows, and tracking it again brings it back", async () => {
    await open("u-alice");
    fireEvent.click(screen.getByTestId("attention-yes"));
    await waitFor(() => expect(screen.getByTestId("attention-controls")).toBeTruthy());
    fireEvent.change(screen.getByTestId("attention-topic"), { target: { value: "Gossip" } });
    fireEvent.click(screen.getByTestId("attention-untrack"));
    await waitFor(() => expect(screen.getByTestId("attention-untracked").textContent).toContain("gossip"));
    expect(track("gossip", "open")).toBe(false); // the app does not even send it
    // and a stale tab that does send it still writes nothing: the server checks
    await (await import("../src/lib/api")).api("POST", "/workbench/contract/attention/events", { events: [{ topic: "gossip", kind: "open" }] });
    // R2: the don't-track topic went in a body, never in the path
    const ut = requestLog().filter((q) => q.url.includes("/attention/untracked"));
    expect(ut.length).toBeGreaterThan(0);
    for (const q of ut) expect(q.url).toBe("/workbench/contract/attention/untracked");
    expect(SRV.events.get("u-alice") ?? []).toEqual([]);
    fireEvent.click(screen.getByText("Track again"));
    await waitFor(() => expect(screen.queryByTestId("attention-untracked")).toBeNull());
    expect(track("gossip", "open")).toBe(true);
  });

  it("Clear history needs the typed phrase, deletes for good and shows the count at 0", async () => {
    SRV.prefs.set("u-alice", "on");
    SRV.events.set("u-alice", [{ topic: "rust", kind: "open", count: 1 }, { topic: "rust", kind: "cite", count: 1 }]);
    await open("u-alice");
    await waitFor(() => expect(screen.getByTestId("attention-controls").parentElement!.textContent).toContain("2 events are held"));
    const btn = screen.getByTestId("attention-clear") as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    fireEvent.change(screen.getByTestId("attention-clear-typed"), { target: { value: "clear" } });
    expect(btn.disabled).toBe(true);
    fireEvent.change(screen.getByTestId("attention-clear-typed"), { target: { value: "clear history" } });
    expect(btn.disabled).toBe(false);
    fireEvent.click(btn);
    await waitFor(() => expect(screen.getByTestId("attention-msg").textContent).toBe("Deleted 2 events."));
    expect(SRV.events.get("u-alice")).toEqual([]);
    await waitFor(() => expect(screen.getByTestId("attention").textContent).toContain("No events are held for you."));
  });

  it("two identities: Bob's panel and Clear history never show or touch Alice's counts", async () => {
    SRV.prefs.set("u-alice", "on");
    SRV.untracked.set("u-alice", new Set(["secret-topic"]));
    SRV.events.set("u-alice", [{ topic: "secret-topic", kind: "open", count: 1 }, { topic: "rust", kind: "open", count: 3 }]);
    await open("u-bob");
    await waitFor(() => expect(screen.getByTestId("attention-ask")).toBeTruthy()); // Bob was never asked, whatever Alice answered
    const all = screen.getByTestId("attention").textContent ?? "";
    expect(all).not.toMatch(/secret-topic|rust|held for you/);
    fireEvent.click(screen.getByTestId("attention-yes"));
    await waitFor(() => expect(screen.getByTestId("attention-controls")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("attention").textContent).toContain("No events are held for you."));
    expect(screen.getByTestId("attention").textContent).not.toMatch(/secret-topic/);
    fireEvent.change(screen.getByTestId("attention-clear-typed"), { target: { value: "clear history" } });
    fireEvent.click(screen.getByTestId("attention-clear"));
    await waitFor(() => expect(screen.getByTestId("attention-msg").textContent).toBe("Deleted 0 events."));
    expect(SRV.events.get("u-alice")).toHaveLength(2); // Alice's rows are untouched
  });

  it("a failed load says so in one plain sentence and offers to try again", async () => {
    setFetcher(async (url) => {
      if (String(url).endsWith("/workbench/workspace/whoami")) return new Response(JSON.stringify({ subject_sub: "u", actor_sub: "u", name: "u" }));
      if (String(url).startsWith("/workbench/settings")) return new Response(JSON.stringify({ admin: false, settings: [] }));
      return new Response(JSON.stringify({ error: "SQL: relation attention_prefs does not exist" }), { status: 500 });
    });
    render(<Settings subject="u" whoAnswered />);
    fireEvent.click(await screen.findByTestId("sec-attention"));
    const f = await screen.findByTestId("attention-failed");
    expect(f.textContent).toMatch(/Could not load this/);
    expect(document.body.textContent).not.toMatch(/SQL|attention_prefs/);
  });
});
