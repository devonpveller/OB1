// rw-gate-load-flakes: the image gate runs these suites in parallel on a host that other work shares. Testing Library's
// default for waitFor/findBy* is 1000 ms of real time, which a starved machine overruns while the code is still correct.
// Every awaited condition here waits for a thing to HAPPEN (it returns the moment it does), so a generous bound costs
// nothing when the machine is quiet and only changes how long a genuine failure takes to be reported.
// Tests that pass their own { timeout } keep it.
import { configure, getConfig, cleanup } from "@testing-library/react";
import { afterEach } from "vitest";


configure({ asyncUtilTimeout: Number(process.env.WAITFOR_MS) || 150000 }); // (WAITFOR_MS: the mutant runs shorten it so a failing case is reported in seconds)

// rw-app-gate-under-load: a commit that waitFor (or findBy*) has seen is not the end of what the screen does: its passive effects (useEffect) run after it, in a macrotask, and
// they set state and move the focus. A test that reads the page right after a wait can look before that (settings-pickers "0 reads Never": the field's value comes from an effect;
// chat-used-r8: the focus moves in an effect). So every SUCCESSFUL wait ends with a few real event-loop turns in which React's OWN scheduler runs the pending effects and the renders
// they cause (act environment off for that moment, as Testing Library's own wrapper does it). NOT through act(): act empties its queue in a synchronous loop, and an effect that
// sets its own dependency never lets it end: no test timeout can fire and the image build hangs instead of going red. Between the scheduler's turns timers and timeouts run.
// The turns: until IDLE_TURNS in a row brought no commit (so 2 on a screen that has settled, more only while React is still committing), never more than MAX_TURNS. An effect that never settles is named: React itself reports it after 50
// updates in a row from effects ("Maximum update depth exceeded"); the wait then unmounts the screen and fails with that. Only a success gets the turns: a wait that fails throws
// before them, with its own message and its own { timeout }.
// LIMITS, both real: (1) a state that is wrong for ONE commit and put right by an effect (another person's name for a moment) can never be caught by a check after a wait, with
// this wrapper on: check such a thing with a MutationObserver or at the commit itself. (2) An effect loop that starts inside an act() (a click) hangs with or without this wrapper.
// NO_EFFECT_FLUSH=1 switches it off (to measure how large the class was). Test mode: LATE_EFFECTS=<ms>, test/setup-late-effects.ts.
const IDLE_TURNS = 2; // turns in a row without a commit that count as settled. Measured: 1 is not enough (the flush of an effect and the render it causes are two tasks: a chain of effects was read half done); 2 covers the late-effects sites and a chain
const MAX_TURNS = 300;
if (!process.env.NO_EFFECT_FLUSH) {
  const base = getConfig().asyncWrapper;
  // taken now, before any test can fake it: vi.useFakeTimers() fakes setImmediate too, and a wait that succeeded at once under fake timers would then never return
  const tick = globalThis.setImmediate;
  const g = globalThis as any;
  let runaway = false;
  const realError = console.error;
  console.error = (...a: any[]) => { if (String(a[0]).includes("Maximum update depth exceeded")) runaway = true; realError.apply(console, a); };
  const failRunaway = () => {
    if (!runaway) return;
    runaway = false;
    cleanup(); // the screen is taken down, so the loop stops and cannot reach the next act()
    throw new Error("runaway effect: a useEffect keeps setting state and the screen never settles (React: Maximum update depth exceeded). Look for an effect that sets its own dependency.");
  };
  afterEach(failRunaway); // one that React reports outside a wait
  configure({ asyncWrapper: async (cb: () => Promise<any>) => {
    const result = await base(cb);
    const env = g.IS_REACT_ACT_ENVIRONMENT;
    g.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      for (let turn = 1, idle = 0; turn <= MAX_TURNS && !runaway; turn++) {
        const before = g.__commits;
        await new Promise<void>((r) => tick(r));
        idle = g.__commits === before ? idle + 1 : 0;
        if (idle >= IDLE_TURNS) break;
      }
    } finally { g.IS_REACT_ACT_ENVIRONMENT = env; }
    failRunaway();
    return result;
  } });
}

// rw-app-gate-under-load: FOCUS_DELAY=<ms> (unset = off) is the test mode that finds a check of the focus that does not wait for it. A screen moves the focus in an effect that runs
// AFTER the commit that waitFor (a MutationObserver) sees, so a test that reads document.activeElement right after waitFor can look too early on a busy computer. In this mode every
// focus move made by the app's own code (src/) that does not come from an event handler or from the act() that wraps a test's own interaction (those are finished when the test
// goes on) runs that many ms late, as it would if its effect had not run yet. Focus calls made by a test itself are untouched.
// Use: FOCUS_DELAY=150 npx vitest run [files]. Every red is a check that must `await waitFor(() => expect(document.activeElement)...)`.
if (process.env.FOCUS_DELAY) {
  const realFocus = HTMLElement.prototype.focus;
  const ms = Number(process.env.FOCUS_DELAY);
  HTMLElement.prototype.focus = function (this: HTMLElement, ...a: any[]) {
    const lim = Error.stackTraceLimit; Error.stackTraceLimit = 80; const st = new Error().stack ?? ""; Error.stackTraceLimit = lim;
    if (/[\\/]src[\\/](screens|components|shell|lib)[\\/]/.test(st) && !/dispatchEvent|executeDispatch|flushActQueue|actImplementation|ReactDOMTestUtils|act-compat|Object\.act|at act/.test(st)) {
      setTimeout(() => { try { (realFocus as any).apply(this, a); } catch { /* the element is gone */ } }, ms);
      return;
    }
    return (realFocus as any).apply(this, a);
  } as any;
}
