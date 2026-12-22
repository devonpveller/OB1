// rwr-set-pickers-r2, tester round 1 finding 2: the person guard AFTER the awaited write, for each new control kind.
// Every other guard test flips whoami (or the epoch) BEFORE the PUT goes out, so the check after `await run()` in Field.apply (sameWho) was never
// reached and deleting it (mutant M3) survived. Here whoami answers alice until the PUT has been SENT; the PUT is then held; the person changes
// (the shell hands the page to bob); the held answer lands. It must be dropped: bob's page shows his own (default) value, no "Set by you", no
// "Saved". Mutant M3 (delete `if (!sameWho(w, who())) { ...onStale(); return; }` after `await run()` in Field.apply) turns every case red.
// A second mutant, M4, drops the same check from guardedWrite (HiddenSuggestions, limits) - not a new control kind, covered by settings-guards-r2.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { Settings } from "../src/screens/settings/Settings";
import { setFetcher } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { createFake } from "../e2e/voices-fake.mjs";

const R = (o: Record<string, unknown> & { key: string }) => ({ tier: "user", help: "", default: null, env: null, validation: {}, editable: true, tag: "only_you", unit: null, unit_divisor: 1, ...o });
const ROWS = [
  R({ key: "research.default_depth", type: "enum", section: "research", position: 10, label: "How deep a run goes", default: "standard", validation: { enum: ["quick", "standard", "deep"], labels: { quick: "Quick", standard: "Standard", deep: "Deep" } } }),
  R({ key: "refinery.dormancy_days", type: "integer", section: "refinery", position: 20, label: "A quiet idea rests after", default: 14, unit: "days", validation: { min: 0, max: 365, labels: { "0": "Never" } } }),
  R({ key: "research.max_wall_ms", type: "integer", section: "research", position: 40, label: "Time limit per run", default: 600000, unit: "minutes", unit_divisor: 60000, validation: { min: 60000, max: 1800000 } }),
  R({ key: "podcast.default_format", type: "string", section: "digest", position: 110, label: "Starting format for a new episode", validation: { max_len: 120, ref: "podcast_format", picker: "podcast_format" } }),
  R({ key: "library.recent_size", type: "integer", section: "ui", position: 120, label: "Recently viewed keeps", default: 8, unit: "items", validation: { min: 5, max: 15, options: [5, 8, 10, 15], labels: { "5": "5 items", "8": "8 items", "10": "10 items", "15": "15 items" } } }),
];
const PANE = { research: "Research defaults", library: "Library and Recently viewed", podcasts: "Podcasts and voices" };
type Kind = { name: string; key: string; pane: string; act: (el: HTMLElement) => void | Promise<void> };
const KINDS: Kind[] = [
  { name: "enum word", key: "research.default_depth", pane: PANE.research, act: (el) => void fireEvent.click(within(el).getByLabelText("Deep")) },
  { name: "number choice", key: "library.recent_size", pane: PANE.library, act: (el) => void fireEvent.click(within(el).getByLabelText("15 items")) },
  { name: "Never", key: "refinery.dormancy_days", pane: PANE.research, act: (el) => void fireEvent.click(within(el).getByLabelText("Never")) },
  { name: "number box", key: "research.max_wall_ms", pane: PANE.research, act: (el) => { const f = within(el).getByTestId("control"); fireEvent.change(f, { target: { value: "12" } }); fireEvent.blur(f); } },
  { name: "format", key: "podcast.default_format", pane: PANE.podcasts, act: async (el) => { await within(el).findByTestId("format-picker"); fireEvent.click(within(el).getAllByRole("radio")[0]); } },
];

beforeEach(() => { cleanup(); resetState(); });
afterEach(() => { cleanup(); });

describe("an answer that lands after the write was sent, for each new control kind", () => {
  for (const k of KINDS) {
    it(`${k.name}: the person changes while the PUT is in flight; its answer is dropped, never shown to the next person`, async () => {
      let who = "u-alice"; let sent = false; let release: () => void = () => {};
      const held = new Promise<void>((r) => { release = r; });
      const cast = createFake();
      const t = cast.seed.team("u-alice", { name: "T", members: [] });
      cast.seed.format("u-alice", { name: "Alice format", team_id: t });
      const out = (r: Record<string, unknown>, v: unknown, ver: number, d: boolean) => ({ ...r, value: v, is_default: d, version: ver, updated_at: null });
      setFetcher(async (url, init) => {
        const [path] = url.split("?"); const method = (init?.method ?? "GET").toUpperCase();
        const json = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s });
        if (path === "/workbench/workspace/whoami") return json({ subject_sub: who, actor_sub: who, name: who });
        if (path === "/workbench/auth/me") return json({ mode: "forward-auth", kind: "user", subject_sub: who, name: who });
        if (path.startsWith("/workbench/contract/cast/")) { const a = cast.handle(method, url, undefined, who === "u-bob" ? "bob" : "alice"); return json(a.body, a.status); }
        if (path === "/workbench/settings" && method === "GET") return json({ admin: false, settings: ROWS.map((r) => out(r, null, 0, true)) });
        if (path === "/workbench/settings/" + k.key && method === "PUT") {
          sent = true;
          await held; // the write reached the server for alice; its answer is slow
          const b = JSON.parse(String(init?.body));
          return json(out(ROWS.find((r) => r.key === k.key)!, b.value, 1, false));
        }
        return json({}, 404);
      });
      const ui = (s: string) => <Settings subject={s} whoAnswered />;
      const { rerender } = render(ui("u-alice"));
      fireEvent.click(await screen.findByRole("button", { name: k.pane }));
      await k.act(await screen.findByTestId("setting-" + k.key));
      await waitFor(() => expect(sent).toBe(true)); // whoami said alice, so the write went out
      who = "u-bob"; rerender(ui("u-bob")); // the shell hands the page to bob while it is in flight
      fireEvent.click(await screen.findByRole("button", { name: k.pane }));
      await waitFor(() => expect(screen.getByTestId("setting-" + k.key).textContent).toMatch(/Using the default|You have no formats/));
      await act(async () => { release(); await new Promise((r) => setTimeout(r, 200)); });
      const after = screen.getByTestId("setting-" + k.key);
      expect(after.textContent).toMatch(/Using the default/);
      expect(after.textContent).not.toMatch(/Set by you/);
      expect(after.textContent).not.toMatch(/Saved/);
      expect(screen.queryByTestId("saved-" + k.key)?.textContent ?? "").toBe("");
    });
  }
});
