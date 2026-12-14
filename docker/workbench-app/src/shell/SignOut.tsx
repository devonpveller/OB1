// The Sign out control (rwr-signout-button). With library.clear_on_signout on, Recently viewed is cleared on the server first (while the
// session still exists, bounded), then the browser goes to the logout address. If the clear did not happen the person is told in one plain
// sentence and is signed out anyway (no trap). The person and the page state at the click are captured and checked again before the write
// (state.ts clearForSignOut): if either changed, nothing is written and nobody is signed out.
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { clearForSignOut, stateEpoch, type SignOutClear } from "../lib/state";
import { goToLogout, signOutTuning } from "../lib/signout";
import { useToast } from "./Toast";

const FAILED = "Your Recently viewed list could not be cleared. You are being signed out anyway.";
const CHANGED = "The person signed in changed, so nothing was sent and you were not signed out.";

async function whoNow(): Promise<string | null> {
  try {
    const { data } = await api<any>("GET", "/workbench/workspace/whoami");
    return typeof data?.subject_sub === "string" && data.subject_sub !== "" ? data.subject_sub : null;
  } catch { return null; }
}

export function SignOut({ subject, logout }: { subject: string; logout: string }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const press = async () => {
    if (busy) return;
    setBusy(true);
    const my = stateEpoch();
    const t = signOutTuning();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bound = new Promise<SignOutClear>((r) => { timer = setTimeout(() => r("failed"), t.boundMs); });
    const r = await Promise.race([clearForSignOut(subject, my, whoNow), bound]);
    clearTimeout(timer);
    if (r === "changed") { toast({ message: CHANGED }); if (live.current) setBusy(false); return; }
    if (r === "failed") {
      toast({ message: FAILED, ms: t.noticeMs + 4000 });
      await new Promise((res) => setTimeout(res, t.noticeMs));
    }
    // the last look before the browser leaves: the same page state and the same person, or nobody is signed out (a hanging answer counts as no objection)
    const last = await Promise.race([
      (async () => (stateEpoch() !== my ? "changed" : (await whoNow().then((w) => (w !== null && w !== subject ? "changed" : "same")))))(),
      new Promise<string>((res) => setTimeout(() => res("same"), t.boundMs)),
    ]);
    if (last === "changed" || stateEpoch() !== my) { toast({ message: CHANGED }); if (live.current) setBusy(false); return; }
    goToLogout(logout);
  };
  return <button type="button" className="btn sm" onClick={() => void press()} disabled={busy} data-testid="signout">Sign out</button>;
}
