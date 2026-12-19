import { setPageSubject } from "./lib/page-subject";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { syncAppearanceSubject, useAppearance } from "./lib/appearance";
import { useRoute } from "./lib/router";
import { bindSubject, readAttention } from "./lib/attention";
import { loadKept, resetKept, syncKeptSubject } from "./lib/kept-query";
import { getLastDocument, getLockedDocument, loadAccountState, setLockedDocument, stateEpoch, subscribeState } from "./lib/state";
import { loadShellData, useShellData, type Load } from "./lib/shell-data";
import { matchRoute, routeParams } from "./routes";
import { TopBar } from "./shell/TopBar";
import { Rail } from "./shell/Rail";
import { DefaultSubjectBanner } from "./shell/Banner";
import { SearchOverlay } from "./shell/SearchOverlay";
import { Placeholder, NotFound } from "./shell/Placeholder";
import { Overview } from "./shell/Overview";
import { PlayerHost } from "./shell/PlayerHost";
import { setPlayerSubject } from "./lib/player";
import { ToastProvider, useToast, setToastSubject } from "./shell/Toast";

function Shell({ load }: { load: Load }) {
  const route = useRoute();
  const d = useShellData(load);
  const locked = useSyncExternalStore(subscribeState, getLockedDocument);
  const last = useSyncExternalStore(subscribeState, getLastDocument);
  // the shell re-renders when the person's look loads or changes, as it did while the rail read the theme. Kept on purpose: without it
  // test/source.test.tsx (private source = missing source page) fails about half its runs (the Library Saved check races the first render).
  useAppearance();
  const [searching, setSearching] = useState(false);
  const toast = useToast();
  const def = route.bad ? null : matchRoute(route.path);

  // Ctrl+K (or Cmd+K) opens the overlay on every screen; Esc is handled inside the overlay.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") { e.preventDefault(); setSearching(true); }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  useEffect(() => {
    document.title = (def === "overview" ? "What moved where" : def ? def.label : "Not found") + " - Research workbench";
  }, [def]);

  // The locked / last document and the rest of the per-person state live in the ACCOUNT: read them once the person
  // is known, and again when a different person is on the page (shell-data has just reset the local copy).
  const subject = d.who?.subject ?? null;
  setPageSubject(subject); // rwr-callers-subject: set while rendering, so a screen's mount effect (which runs before this component's) already sends the right subject
  useEffect(() => { setToastSubject(subject); }, [subject]); // a change of person drops every toast (rwr-lib-saved-fid review F1)
  useEffect(() => { setPlayerSubject(subject); }, [subject]); // ... and closes the player: an episode of the last person never plays on for the next (rwr-pod-player)
  // The person's look (theme, accent, density, text size) is kept with the account too: read when the person is known, and
  // forgotten at once (then read for the new person) when a different person is on the page.
  // rwr-settings-subject: this effect runs BEFORE the account state's: the look's read is bound to the person (lib/settings-read.ts), and the
  // account state and kept queries, which start in the same commit, share it, so the page still sends one settings read.
  useEffect(() => { syncAppearanceSubject(subject); }, [subject]);
  useEffect(() => {
    syncKeptSubject(subject);
    if (subject === null) resetKept(); // nobody is known (signed out, or not answered yet): no person's kept queries stay in memory
    if (subject !== null) { void loadAccountState(); void loadKept(); } // the kept search queries (rwr-r3-memory) come with the account
  }, [subject]);
  // Attention tracking belongs to the person (rwr-attention-emitters, R1/R3): a different person on the page empties the previous
  // person's switch, don't-track list and queued events at once, then their OWN switch and list are read as the server has them.
  useEffect(() => {
    bindSubject(subject);
    if (subject !== null) void readAttention().catch(() => {});
  }, [subject]);

  const unlock = useCallback(() => {
    const was = getLockedDocument();
    if (!was) return;
    const epoch = stateEpoch();
    setLockedDocument(null);
    // Undo restores the document only for the person who unlocked it: after a switch of person it does nothing
    toast({ message: "Unlocked a document.", onUndo: () => { if (stateEpoch() === epoch) setLockedDocument(was); } });
  }, [toast]);

  return (
    <div className="frame">
      {/* the ONE audio element of the app, above the router: it is never torn down when the person moves between screens (rwr-pod-player) */}
      <PlayerHost />
      {/* the page behind the Ctrl+K dialog is inert while it is open (no focus, clicks or screen reader reach it) */}
      <div className="page" data-testid="page" inert={searching}>
      <a className="skip" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById("main")?.focus(); }}>Skip to the screen</a>
      <TopBar who={d.who} locked={locked} logout={d.logout} onSearch={() => setSearching(true)} onUnlock={unlock} />
      {d.defaultSubject && <DefaultSubjectBanner />}
      <div className="body">
        <Rail path={route.path} d={d} locked={locked} last={last} />
        <main className="main" id="main" tabIndex={-1} data-testid="main">
          {def === "overview" ? <Overview />
            : def?.screen ? <def.screen route={route} params={routeParams(def, route)} subject={d.who?.subject ?? null} whoAnswered={d.whoDone === true} />
            : def ? <Placeholder def={def} /> : <NotFound path={route.path} />}
        </main>
      </div>
      </div>
      {searching && <SearchOverlay onClose={() => setSearching(false)} />}
    </div>
  );
}

// `load` is the shell's one read of "who am I and the menu counts"; a test passes its own.
export function App({ load = loadShellData }: { load?: Load }) {
  return <ToastProvider><Shell load={load} /></ToastProvider>;
}
