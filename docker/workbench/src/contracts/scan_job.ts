// The nightly cleanup scan (rwr-cleanup-scan): runs the scan FOR each person, off hours, once a night. SHIPPED INERT: it starts only when
// WORKBENCH_CLEANUP_SCAN=on. It proposes; it never changes anything (repo/suggestions.ts writes only public.cleanup_suggestions).
//   WORKBENCH_CLEANUP_SCAN         "on" to run (anything else: no job; "Scan again" on the Cleanup screen still works)
//   WORKBENCH_CLEANUP_SCAN_WINDOW  local hours, "from-to" (to exclusive, may wrap midnight), default 02-05
// One scan per person at a time (the same lock "Scan again" takes), so a person who presses the button during the night is not scanned twice.
import { inWindow, parseWindow, type Window } from "./logic/suggestions.ts";
import { runScan, type ScanDeps, scanOnce } from "./repo/suggestions.ts";
import { type Identity, ownerKey } from "../middleware/identity.ts";
import { type PrivateViewConfig, privateEligible } from "../identity/private_view.ts";

export interface JobConfig {
  enabled: boolean;
  window: Window;
}
export function jobConfig(env = (k: string) => Deno.env.get(k)): JobConfig {
  return { enabled: (env("WORKBENCH_CLEANUP_SCAN") ?? "").trim().toLowerCase() === "on", window: parseWindow(env("WORKBENCH_CLEANUP_SCAN_WINDOW")) };
}

// the night a moment belongs to: the local date of the window's start, so a window that wraps midnight is one night
export function nightOf(d: Date, w: Window): string {
  const s = new Date(d.getTime() - w.from * 3600 * 1000);
  return `${s.getFullYear()}-${String(s.getMonth() + 1).padStart(2, "0")}-${String(s.getDate()).padStart(2, "0")}`;
}
// run now? inside the window, and this night has not run yet
export function shouldRun(now: Date, w: Window, lastNight: string | null): boolean {
  return inWindow(now, w) && nightOf(now, w) !== lastNight;
}

// the identity a scan acts as for a person: the person's own (never an admin's view of them), shaped as the seam shapes it
export async function identityFor(sub: string, cfg: PrivateViewConfig): Promise<Identity> {
  return { sub, actor: sub, name: sub, key: await ownerKey(sub), kind: cfg.signIn ? "user" : "default", admin: false, impersonating: null };
}

export interface NightlyDeps {
  scan: ScanDeps;
  people: () => Promise<string[]>; // the subjects to scan: the people the workbench has seen, or the one default identity
  view: PrivateViewConfig;
  log: (m: string) => void;
}
export async function runNightly(d: NightlyDeps): Promise<{ people: number; scanned: number; failed: number }> {
  const people = await d.people();
  let scanned = 0, failed = 0;
  for (const sub of people) {
    try {
      const who = await identityFor(sub, d.view);
      const r = await scanOnce(sub, () => runScan(d.scan, who, privateEligible(who, d.view) ? sub : null));
      if (r) scanned++;
    } catch (e) {
      failed++;
      d.log(`[cleanup-scan] a scan failed: ${(e as Error).message}`); // the error text only: no subject, no title, no url
    }
  }
  return { people: people.length, scanned, failed };
}

// A tick every `tickMs`: when it is off hours and tonight has not run, run it. Returns a stop function.
export function startNightlyScan(cfg: JobConfig, d: NightlyDeps, tickMs = 10 * 60_000, now: () => Date = () => new Date()): () => void {
  if (!cfg.enabled) return () => {};
  let last: string | null = null;
  let busy = false;
  const tick = async () => {
    const t = now();
    if (busy || !shouldRun(t, cfg.window, last)) return;
    busy = true;
    last = nightOf(t, cfg.window);
    try {
      const r = await runNightly(d);
      d.log(`[cleanup-scan] nightly: ${r.scanned}/${r.people} scanned, ${r.failed} failed`);
    } finally {
      busy = false;
    }
  };
  const h = setInterval(tick, tickMs);
  void tick();
  return () => clearInterval(h);
}
