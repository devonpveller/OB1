// Is workbench sign-in on? (rwr-set-account-privacy) The privacy sentences that need sign-in ("other people are not shown them", "scoped to you") are said only
// while it is on; with it off, or when that could not be read, they change (privacy-data.ts `Mode`). One read of GET /auth/me, the Account pane's own
// (account-data.ts readAccount): bounded by its time-out, strict, and the answer of an earlier person or an earlier read is dropped.
import { useCallback, useEffect, useRef, useState } from "react";
import { readAccount } from "./account-data";
import type { Mode } from "./privacy-data";

export type SignIn = "loading" | Mode;

export function useSignIn(subject: string | null, epoch: () => number): SignIn {
  const [mode, setMode] = useState<SignIn>("loading");
  const turn = useRef(0);
  const load = useCallback(() => {
    const mine = ++turn.current;
    const person = epoch();
    setMode("loading");
    void readAccount(subject).then((r) => {
      if (mine !== turn.current || person !== epoch()) return; // another read, or another person, since: nothing of this answer is used
      setMode(r.kind === "ok" ? (r.account.state === "off" ? (r.account.mode === "header" ? "header" : "off") : "on") : "unknown");
    });
  }, [subject, epoch]);
  useEffect(() => { load(); return () => { turn.current++; }; }, [load]);
  return mode;
}
