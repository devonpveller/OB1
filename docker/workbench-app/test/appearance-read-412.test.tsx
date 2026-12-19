// V12 landing fix (rwr-appear-other-heals x rwr-settings-subject): a bound read the SERVER refuses as 412 subject_changed (whoami said alice before, the
// session is someone else's when the read arrives) is "other": status failed, the fixed APPEARANCE_OTHER_PERSON sentence, one bound retry pending, nothing merged.
// It must not go idle on defaults silently (the A7 state rwr-appear-other-heals removed).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "@testing-library/react";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { resetAppearance, syncAppearanceSubject, getAppearance, APPEARANCE_OTHER_PERSON } from "../src/lib/appearance";

let reads = 0;
let refuse = true;
const row = (key: string, value: unknown) => ({ key, type: "enum", label: key, default: null, validation: {}, editable: true, value, is_default: false, version: 1, updated_at: null });
async function fetchFake(url: any): Promise<Response> {
  const [path] = String(url).split("?");
  const j = (status: number, b: unknown) => new Response(JSON.stringify(b), { status });
  if (path === "/workbench/workspace/whoami") return j(200, { subject_sub: "u-alice", actor_sub: "u-alice", name: "alice" });
  if (path === "/workbench/settings") {
    reads++;
    if (refuse) return j(412, { code: "subject_changed", error: "subject_changed" });
    return j(200, { settings: [row("ui.accent", "rose")] });
  }
  return j(404, {});
}
beforeEach(() => { clearRequestLog(); resetState(); resetAppearance(); reads = 0; refuse = true; window.localStorage.clear(); setFetcher(fetchFake); });
afterEach(() => { resetAppearance(); vi.useRealTimers(); });
const adv = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe("a bound read answered 412 subject_changed", () => {
  it("is failed with the other-person sentence, one retry pending, nothing merged; the retry heals once the session is right", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    syncAppearanceSubject("u-alice");
    await adv(50);
    expect(reads).toBe(1);
    expect(getAppearance().status).toBe("failed");
    expect(getAppearance().error).toBe(APPEARANCE_OTHER_PERSON);
    expect(getAppearance().saved).toEqual([]);
    expect(getAppearance().look.accent).not.toBe("rose");
    expect(vi.getTimerCount()).toBe(1);
    refuse = false;
    await adv(2100);
    expect(getAppearance().status).toBe("ready");
    expect(getAppearance().look.accent).toBe("rose");
    expect(vi.getTimerCount()).toBe(0);
  });
});
