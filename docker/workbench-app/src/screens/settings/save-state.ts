// The "Saved" chip in the pane head (review 1, B2). Every writer on a pane (a row, the limits panel, Appearance) says what it shows RIGHT NOW with useSaveState(status):
// it registers when it is mounted, updates on change and is removed when it goes. The head is a pure function of what is registered (headSays), so a refusal that
// outlives its pane, a late answer from a pane that is gone, or the order of effects cannot put "Saved" beside a refusal: nothing is stored about what happened,
// only what is there. test/settings-saved-head-writers.test.tsx walks the panes; test/settings-save-state.test.ts holds the table and the guard for a new writer.
import { createContext, useContext, useEffect, useId } from "react";

export type SaveStatus = "idle" | "saving" | "saved" | "refused";

/** "Saved" only when some writer says saved and none says saving or refused; otherwise nothing. */
export const headSays = (statuses: readonly SaveStatus[]): "Saved" | "" => (statuses.some((s) => s === "refused" || s === "saving") ? "" : statuses.includes("saved") ? "Saved" : "");

export const SaveStateContext = createContext<(id: string, status: SaveStatus | null) => void>(() => {});

export function useSaveState(status: SaveStatus) {
  const report = useContext(SaveStateContext);
  const id = useId();
  useEffect(() => { report(id, status); }, [report, id, status]);
  useEffect(() => () => report(id, null), [report, id]);
}
