import { it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { Settings } from "../src/screens/settings/Settings";
import { setFetcher } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { resetAppearance } from "../src/lib/appearance";
import { createFake, type Fake } from "../e2e/appearance-fake.mjs";
let F: Fake; let refuse: ((m: string, u: string) => boolean) = () => false; let gate: Promise<void> | null = null; let extra: any[] = []; let admin = false; let whoamiDown = false; let groups: any[] = [];
const j = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s });
const G = { /* the first group of the limits */ group: "run_size", label: "Run size", help: "", current: "standard", presets: ["small", "standard"].map((p) => ({ preset: p, label: p, help: "", values: [] })), values: [] };
beforeEach(() => { cleanup(); resetState(); resetAppearance(); F = createFake(); refuse = () => false; gate = null; extra = []; admin = false; whoamiDown = false; groups = [G];
  setFetcher(async (url, init) => {
    const m = (init?.method ?? "GET").toUpperCase(); const [p] = url.split("?");
    if (p.endsWith("/whoami")) return whoamiDown ? j({ error: "x" }, 500) : j({ subject_sub: "u-alice", actor_sub: "u-alice", name: "A" });
    if (m !== "GET") { if (gate) await gate; if (refuse(m, url)) return j({ error: "x" }, 503); }
    if (m === "PUT" && p.startsWith("/workbench/settings/admin/limits/")) return j({ ...G, current: JSON.parse(String(init!.body)).preset });
    if (p === "/workbench/settings/admin/limits") return j({ groups });
    if (p === "/workbench/settings/admin") return j({ settings: extra.filter((x) => x.tier === "admin") });
    const ex = extra.find((x) => p.endsWith("/" + x.key));
    if (ex && m === "PUT") return j({ ...ex, value: JSON.parse(String(init!.body)).value, is_default: false, version: 1 });
    const r = F.handle({ method: m, url, sub: "u-alice", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (r && p === "/workbench/settings") { const b: any = r.body; return j({ ...b, admin, settings: [...b.settings, ...extra.filter((x) => x.tier === "user")] }); }
    return r ? j(r.body, r.status) : j({}, 404);
  }); });
const settle = (ms = 80) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const head = () => screen.getByTestId("pane-saved").textContent;
const row = (o: any) => ({ position: 10, help: "", default: true, env: null, validation: {}, editable: true, type: "boolean", value: null, is_default: true, version: 0, tag: "only_you", ...o });
const go = async (n: string | RegExp) => { fireEvent.click(await screen.findByRole("button", { name: n })); await settle(); };
it("X1 start screen saved, then a theme refused", async () => {
  render(<Settings subject="u-alice" whoAnswered />); await screen.findByTestId("spanel"); await go("Appearance");
  const r = within(screen.getByTestId("setting-ui.start_screen")).getAllByRole("radio") as HTMLInputElement[];
  fireEvent.click(r.find((x) => !x.checked)!); await waitFor(() => expect(head()).toBe("Saved"));
  refuse = () => true; fireEvent.click(within(screen.getByTestId("ap-theme")).getByRole("radio", { name: /dark/i })); await settle(200);

  expect(screen.queryByTestId("ap-error")).toBeTruthy(); expect(head()).toBe("");
});
it("X2 late refused reset lands in another pane", async () => {
  F.plant("u-alice", "ui.theme", "dark"); extra = [row({ key: "fx.r", tier: "user", section: "research", label: "R" })];
  render(<Settings subject="u-alice" whoAnswered />); await screen.findByTestId("spanel"); await go("Appearance");
  let open = () => {}; gate = new Promise((r) => { open = r; }); refuse = (_m, u) => u.includes("ui.theme");
  fireEvent.click(screen.getByRole("button", { name: "Workbench default" })); await settle();
  await go("Research defaults"); open(); gate = null; await settle(200);
  fireEvent.click(within(screen.getByTestId("setting-fx.r")).getByTestId("control")); await settle(200);

  expect(head()).toBe("Saved");
});
it("X3 community switch saved, then a limits preset refused", async () => {
  admin = true; extra = [row({ key: "research.community_allowed", tier: "admin", section: "research", label: "Allow", tag: "admin_all" })];
  render(<Settings subject="u-alice" whoAnswered />); await screen.findByTestId("spanel"); await go("Research limits");
  fireEvent.click(within(screen.getByTestId("setting-research.community_allowed")).getByTestId("control")); await waitFor(() => expect(head()).toBe("Saved"));
  refuse = () => true; fireEvent.click(screen.getByTestId("preset-run_size-small")); await settle(200);

  expect(head()).toBe("");
});

// ---- the walk: in every pane that writes, one save works and the next is refused: the head never says Saved beside what the pane says about the refusal (review 1b)
// Every place in Settings that writes or shows an error, and how the head learns of it (findings, section 21): Field, HiddenSuggestions and the Notifications row by their
// status; the Research limits by what the panel shows; Appearance by what it shows (the store's sentence or its own); Attention never says Saved at all.
const refusedTwice = async (pane: string | RegExp, ok: () => void, bad: () => void, shown: () => unknown) => {
  render(<Settings subject="u-alice" whoAnswered />); await screen.findByTestId("spanel"); await go(pane);
  ok(); await waitFor(() => expect(head()).toBe("Saved"));
  refuse = () => true; bad(); await settle(250);
  expect(shown()).toBeTruthy(); expect(head()).toBe("");
};
const flip = (k: string) => fireEvent.click(within(screen.getByTestId("setting-" + k)).getByTestId("control"));
const userRow = (key: string, section: string) => row({ key, tier: "user", section, label: key });
it("W1 Research defaults: a Field saved, the next refused", async () => {
  extra = [userRow("fx.a", "research"), userRow("fx.b", "research")];
  await refusedTwice("Research defaults", () => flip("fx.a"), () => flip("fx.b"), () => screen.queryByTestId("error-fx.b"));
});
it("W2 Library and Recently viewed: a Field saved, the next refused", async () => {
  extra = [userRow("library.fx_a", "library"), userRow("library.fx_b", "library")];
  await refusedTwice(/Library/, () => flip("library.fx_a"), () => flip("library.fx_b"), () => screen.queryByTestId("error-library.fx_b"));
});
it("W3 Podcasts and voices: a Field saved, the next refused", async () => {
  extra = [userRow("fx.da", "digest"), userRow("fx.db", "digest")];
  await refusedTwice(/Podcasts/, () => flip("fx.da"), () => flip("fx.db"), () => screen.queryByTestId("error-fx.db"));
});
it("W4 Notifications: a switch saved, the next refused", async () => {
  extra = [row({ key: "notify.fx_a", tier: "user", section: "ui", label: "A" }), row({ key: "notify.fx_b", tier: "user", section: "ui", label: "B" })];
  await refusedTwice("Notifications", () => flip("notify.fx_a"), () => flip("notify.fx_b"), () => screen.queryByTestId("error-notify.fx_b"));
});
it("W5 Appearance: the start screen saved, then 'Workbench default' refused", async () => {
  F.plant("u-alice", "ui.theme", "dark");
  render(<Settings subject="u-alice" whoAnswered />); await screen.findByTestId("spanel"); await go("Appearance");
  const r = within(screen.getByTestId("setting-ui.start_screen")).getAllByRole("radio") as HTMLInputElement[];
  fireEvent.click(r.find((x) => !x.checked)!); await waitFor(() => expect(head()).toBe("Saved"));
  refuse = () => true; fireEvent.click(screen.getByRole("button", { name: "Workbench default" })); await settle(250);
  expect(screen.queryByTestId("ap-error") ?? screen.queryByTestId("ap-guard")).toBeTruthy(); expect(head()).toBe("");
});
it("W6 Research limits: a switch saved, then a preset refused (X3); while the refusal is on the pane a saved switch still does not make the head say Saved", async () => {
  admin = true; extra = [row({ key: "research.community_allowed", tier: "admin", section: "research", label: "Allow", tag: "admin_all" })];
  render(<Settings subject="u-alice" whoAnswered />); await screen.findByTestId("spanel"); await go("Research limits");
  refuse = () => true; fireEvent.click(screen.getByTestId("preset-run_size-small")); await settle(250);
  expect(screen.queryByTestId("limits-error-run_size")).toBeTruthy();
  refuse = () => false; flip("research.community_allowed"); await settle(250);
  expect(head()).toBe(""); // the preset's refusal is still on the pane, so the head still does not say Saved
});
it("W8 Appearance: the head is cleared the moment a look is picked or a theme is saved, and a later saved row does not bring Saved back beside the refusal still shown", async () => {
  render(<Settings subject="u-alice" whoAnswered />); await screen.findByTestId("spanel"); await go("Appearance");
  const start = () => within(screen.getByTestId("setting-ui.start_screen")).getAllByRole("radio") as HTMLInputElement[];
  fireEvent.click(start().find((x) => !x.checked)!); await waitFor(() => expect(head()).toBe("Saved"));
  let open = () => {}; gate = new Promise((r) => { open = r; });
  fireEvent.click(within(screen.getByTestId("ap-theme")).getByRole("radio", { name: /dark/i })); await settle(60);
  expect(head()).toBe(""); // picked: the write is out, the head says nothing yet
  refuse = () => true; open(); gate = null; await settle(250);
  expect(screen.queryByTestId("ap-error")).toBeTruthy();
  refuse = () => false;
  fireEvent.click(start().find((x) => !x.checked)!); await settle(250);
  if (screen.queryByTestId("ap-error")) expect(head()).toBe(""); // the refusal is still on the pane: no Saved beside it
});
it("W9 Appearance: saving a named theme clears the head when it starts", async () => {
  render(<Settings subject="u-alice" whoAnswered />); await screen.findByTestId("spanel"); await go("Appearance");
  const start = () => within(screen.getByTestId("setting-ui.start_screen")).getAllByRole("radio") as HTMLInputElement[];
  fireEvent.click(start().find((x) => !x.checked)!); await waitFor(() => expect(head()).toBe("Saved"));
  let open = () => {}; gate = new Promise((r) => { open = r; });
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Mine" } });
  fireEvent.click(screen.getByRole("button", { name: /save this look|save theme|save/i })); await settle(60);
  expect(head()).toBe("");
  open(); gate = null; await settle(150);
});

// review 1c: a second refusal while the first message still stands, then another row saves
const start = () => within(screen.getByTestId("setting-ui.start_screen")).getAllByRole("radio") as HTMLInputElement[];
const nameIt = async (n: string) => { fireEvent.change(screen.getByRole("textbox"), { target: { value: n } }); fireEvent.click(screen.getByRole("button", { name: "Save as theme" })); await settle(200); };
it("Y1 theme refused, named theme refused too, then the start screen saves", async () => {
  render(<Settings subject="u-alice" whoAnswered />); await screen.findByTestId("spanel"); await go("Appearance");
  refuse = () => true; fireEvent.click(within(screen.getByTestId("ap-theme")).getByRole("radio", { name: /dark/i })); await settle(200);
  await nameIt("Mine"); refuse = () => false;
  fireEvent.click(start().find((x) => !x.checked)!); await settle(250);
  expect(screen.queryByTestId("ap-error")).toBeTruthy(); expect(head()).toBe("");
});
it("Y2 the same name twice, then the start screen saves", async () => {
  render(<Settings subject="u-alice" whoAnswered />); await screen.findByTestId("spanel"); await go("Appearance");
  await nameIt("Mine"); await nameIt("Mine"); await nameIt("mine");
  fireEvent.click(start().find((x) => !x.checked)!); await settle(250);
  expect(screen.queryByTestId("ap-error")).toBeTruthy(); expect(head()).toBe("");
});
it("Y3 after all errors are gone the head says Saved again", async () => {
  render(<Settings subject="u-alice" whoAnswered />); await screen.findByTestId("spanel"); await go("Appearance");
  refuse = () => true; fireEvent.click(within(screen.getByTestId("ap-theme")).getByRole("radio", { name: /dark/i })); await settle(200);
  refuse = () => false; fireEvent.click(within(screen.getByTestId("ap-theme")).getByRole("radio", { name: /light/i })); await settle(200);
  fireEvent.click(start().find((x) => !x.checked)!); await settle(250);
  expect(screen.queryByTestId("ap-error")).toBeNull(); expect(head()).toBe("Saved");
});

// ---- review 7 (the tester's probes), and the rows the old mechanism let slip (O1, O2, O3, O5)
const alerts = () => Array.from(screen.getByTestId("spanel").querySelectorAll("[role=alert]")).map((x) => x.textContent ?? "").filter((t) => t.trim());
const seg = (id: string, re: RegExp) => within(screen.getByTestId(id)).getByRole("radio", { name: re });
const u = (key: string, section: string) => row({ key, tier: "user", section, label: key });
const begin = async (p: string | RegExp) => { const v = render(<Settings subject="u-alice" whoAnswered />); await screen.findByTestId("spanel"); await go(p); return v; };
it("T1 a theme refused, leave Appearance and come back, then the start screen saves: no Saved beside the message", async () => {
  await begin("Appearance"); refuse = () => true; fireEvent.click(seg("ap-theme", /dark/i)); await settle(200); refuse = () => false;
  await go("Privacy defaults"); await go("Appearance");
  expect(alerts().length).toBe(1); expect(head()).toBe(""); // the store's sentence is there on return, and the head says nothing
  fireEvent.click(start().find((x) => !x.checked)!); await settle(250);
  expect(alerts().length).toBe(1); expect(head()).toBe("");
});
it("T2 a theme refused only after the person left; back in Appearance the start screen saves", async () => {
  await begin("Appearance"); let open = () => {}; gate = new Promise((r) => { open = r; }); refuse = () => true;
  fireEvent.click(seg("ap-theme", /dark/i)); await settle(60); await go("Privacy defaults"); open(); gate = null; await settle(200); refuse = () => false;
  await go("Appearance"); fireEvent.click(start().find((x) => !x.checked)!); await settle(250);
  expect(alerts().length).toBe(1); expect(head()).toBe("");
});
it("T3 a dropped connection counts as a refusal, and Saved comes back when that row saves", async () => {
  extra = [u("fx.a", "research"), u("fx.b", "research")]; await begin("Research defaults");
  flip("fx.a"); await waitFor(() => expect(head()).toBe("Saved"));
  gate = Promise.reject(new TypeError("net")); gate.catch(() => {}); flip("fx.b"); await settle(250); expect(alerts().length).toBe(1); expect(head()).toBe("");
  gate = null; flip("fx.b"); await settle(250); expect(head()).toBe("Saved"); expect(alerts()).toEqual([]);
});
it("T4 leave with a refusal on the row, come back: nothing said; the next save says Saved", async () => {
  extra = [u("fx.a", "research"), u("fx.b", "research")]; await begin("Research defaults");
  refuse = () => true; flip("fx.b"); await settle(250); refuse = () => false; await go("Privacy defaults"); expect(head()).toBe("");
  await go("Research defaults"); expect([head(), alerts().length]).toEqual(["", 0]); flip("fx.a"); await settle(250); expect(head()).toBe("Saved");
});
it("T5 limits: refused, left and back, then the switch saves", async () => {
  admin = true; extra = [row({ key: "research.community_allowed", tier: "admin", section: "research", label: "Allow", tag: "admin_all" })]; await begin("Research limits");
  refuse = () => true; fireEvent.click(screen.getByTestId("preset-run_size-small")); await settle(250); refuse = () => false;
  await go("Privacy defaults"); await go("Research limits"); flip("research.community_allowed"); await settle(250); expect(alerts()).toEqual([]); expect(head()).toBe("Saved");
});
it("T6 Appearance: a start screen saved, then a theme that saves: the start screen row still says Saved, so does the head", async () => {
  await begin("Appearance"); fireEvent.click(start().find((x) => !x.checked)!); await waitFor(() => expect(head()).toBe("Saved"));
  fireEvent.click(seg("ap-theme", /dark/i)); await settle(300); expect(alerts()).toEqual([]); expect(head()).toBe("Saved");
});
it("O1 Appearance: its own 'could not confirm who is signed in' (a write through run(), whoami down) hides Saved too", async () => {
  await begin("Appearance"); fireEvent.click(start().find((x) => !x.checked)!); await waitFor(() => expect(head()).toBe("Saved"));
  whoamiDown = true; fireEvent.click(screen.getByRole("button", { name: "Workbench default" })); await settle(250);
  expect(screen.queryByTestId("ap-guard")).toBeTruthy(); expect(screen.queryByTestId("ap-error")).toBeNull(); expect(head()).toBe("");
});
it("L1 the limits: a preset that saves says Saved in the head (the panel's own message)", async () => {
  admin = true; extra = [row({ key: "research.community_allowed", tier: "admin", section: "research", label: "Allow", tag: "admin_all" })]; await begin("Research limits");
  expect(head()).toBe(""); fireEvent.click(screen.getByTestId("preset-run_size-small")); await waitFor(() => expect(head()).toBe("Saved"));
});
it("O2 the hidden-suggestions row: a refused 'Show them again' hides Saved, and the row tells the head", async () => {
  extra = [u("library.fx_a", "library"), row({ key: "library.hidden_suggestions", tier: "user", section: "ui", type: "ref_list", label: "Hidden", value: ["a", "b"], default: [], is_default: false, version: 1 })];
  await begin(/Library/); flip("library.fx_a"); await waitFor(() => expect(head()).toBe("Saved"));
  refuse = () => true; fireEvent.click(screen.getByTestId("hidden-show-again")); await settle(250);
  expect(screen.queryByTestId("error-library.hidden_suggestions")).toBeTruthy(); expect(head()).toBe("");
});
it("O3 a person who signs in after a save sees no Saved of the earlier one", async () => {
  extra = [u("fx.a", "research")]; const v = await begin("Research defaults"); flip("fx.a"); await waitFor(() => expect(head()).toBe("Saved"));
  v.rerender(<Settings subject="u-bob" whoAnswered />); await settle(200);
  expect(head()).toBe("");
});
it("O5 the limits: a refusal in the SECOND group counts", async () => {
  admin = true; groups = [G, { ...G, group: "strictness", label: "Strictness" }];
  extra = [row({ key: "research.community_allowed", tier: "admin", section: "research", label: "Allow", tag: "admin_all" })]; await begin("Research limits");
  fireEvent.click(screen.getByTestId("preset-run_size-small")); await waitFor(() => expect(head()).toBe("Saved")); // the first group saved
  refuse = () => true; fireEvent.click(screen.getByTestId("preset-strictness-small")); await settle(250);
  expect(screen.queryByTestId("limits-error-strictness")).toBeTruthy(); expect(head()).toBe("");
});

// ---- a random walk: saves, 503s, dropped connections, pane changes, a person change; one rule: Saved and a refusal on the pane are never there together, and a clean save says Saved
const walk = (seed0: number, pane: string, keys: string[], notify: boolean, steps: number) => async () => {
  let seed = seed0; const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >>> 8) % n; };
  extra = keys.map((k) => (notify ? row({ key: k, tier: "user", section: "ui", label: k }) : u(k, "research")));
  const waits: { k: string; answer: (how: "ok" | "503" | "drop") => void }[] = [];
  const v = await begin(pane);
  setFetcher(async (url, init) => {
    const m = (init?.method ?? "GET").toUpperCase(); const [p] = url.split("?");
    if (p.endsWith("/whoami")) return j({ subject_sub: "u-alice", actor_sub: "u-alice", name: "A" });
    const ex = extra.find((x) => p.endsWith("/" + x.key));
    if (ex && m === "PUT") {
      const how = await new Promise<"ok" | "503" | "drop">((r) => waits.push({ k: ex.key, answer: r }));
      if (how === "drop") throw new TypeError("net"); if (how === "503") return j({ error: "x" }, 503);
      return j({ ...ex, value: JSON.parse(String(init!.body)).value, is_default: false, version: 1 });
    }
    const r = F.handle({ method: m, url, sub: "u-alice", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (r && p === "/workbench/settings") { const b: any = r.body; return j({ ...b, admin, settings: [...b.settings, ...extra] }); }
    return r ? j(r.body, r.status) : j({}, 404);
  });
  const log: string[] = []; let sawSaved = 0, sawAlert = 0;
  for (let n = 0; n < steps; n++) {
    const a = rnd(10);
    if (a < 4) { const k = keys[rnd(keys.length)]; const c = within(screen.getByTestId("setting-" + k)).getByTestId("control") as HTMLInputElement; if (!c.disabled) { fireEvent.click(c); log.push("click " + k); } }
    else if (a < 8) { if (waits.length) { const w = waits.splice(rnd(waits.length), 1)[0]; const how = (["ok", "ok", "503", "drop"] as const)[rnd(4)]; await act(async () => { w.answer(how); }); log.push(how + " " + w.k); } }
    else if (a === 8) { await go("Privacy defaults"); await go(pane); log.push("away and back"); }
    else { await go("Appearance"); await go(pane); log.push("to Appearance and back"); }
    await settle(5);
    const al = alerts().length > 0; if (head() === "Saved") sawSaved++; if (al) sawAlert++;
    if (al && head() === "Saved") throw new Error(`seed ${seed0}: Saved beside a refusal after: ${log.slice(-8).join(", ")}`);
  }
  // a clean save says Saved: answer what is out, then save every row once and answer ok
  while (waits.length) { const w = waits.splice(0, 1)[0]; await act(async () => { w.answer("ok"); }); }
  await settle(30);
  for (const k of keys) { const c = within(screen.getByTestId("setting-" + k)).getByTestId("control") as HTMLInputElement; fireEvent.click(c); await settle(10); while (waits.length) { await act(async () => { waits.splice(0, 1)[0].answer("ok"); }); } await settle(20); }
  expect(alerts(), `seed ${seed0}`).toEqual([]); expect(head(), `seed ${seed0}`).toBe("Saved");
  expect(sawSaved, `seed ${seed0}`).toBeGreaterThan(0); expect(sawAlert, `seed ${seed0}`).toBeGreaterThan(3);
  void v;
};
const FRESH = Date.now() % 1000003; // a fresh seed on every run, printed in a failure
it("walk, 500 steps, seed 7: Research defaults", walk(7, "Research defaults", ["fx.a", "fx.b", "fx.c"], false, 500), 150000);
it("walk, 500 steps, seed 20261223: Notifications", walk(20261223, "Notifications", ["notify.fx_a", "notify.fx_b", "notify.fx_c"], true, 500), 150000);
it(`walk, 500 steps, fresh seed ${FRESH}: Research defaults`, walk(FRESH, "Research defaults", ["fx.a", "fx.b", "fx.c"], false, 500), 150000);
