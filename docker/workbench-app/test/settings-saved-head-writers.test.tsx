import { it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { Settings } from "../src/screens/settings/Settings";
import { setFetcher } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { resetAppearance } from "../src/lib/appearance";
import { createFake, type Fake } from "../e2e/appearance-fake.mjs";
let F: Fake; let refuse: ((m: string, u: string) => boolean) = () => false; let gate: Promise<void> | null = null; let extra: any[] = []; let admin = false;
const j = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s });
const G = { group: "run_size", label: "Run size", help: "", current: "standard", presets: ["small", "standard"].map((p) => ({ preset: p, label: p, help: "", values: [] })), values: [] };
beforeEach(() => { cleanup(); resetState(); resetAppearance(); F = createFake(); refuse = () => false; gate = null; extra = []; admin = false;
  setFetcher(async (url, init) => {
    const m = (init?.method ?? "GET").toUpperCase(); const [p] = url.split("?");
    if (p.endsWith("/whoami")) return j({ subject_sub: "u-alice", actor_sub: "u-alice", name: "A" });
    if (m !== "GET") { if (gate) await gate; if (refuse(m, url)) return j({ error: "x" }, 503); }
    if (p === "/workbench/settings/admin/limits") return j({ groups: [G] });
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
it("W7 Attention never reaches the head: the panel is given no row callback, so it can never say Saved beside its own messages", async () => {
  const src = (await import("node:fs")).readFileSync("src/screens/settings/Settings.tsx", "utf8");
  const tag = /<Attention(?![A-Za-z])[^>]*>/.exec(src)![0];
  expect(tag).not.toMatch(/onRow|onState/);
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
