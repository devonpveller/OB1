// rw-gate-load-flakes: the image gate runs these suites in parallel on a host that other work shares. Testing Library's
// default for waitFor/findBy* is 1000 ms of real time, which a starved machine overruns while the code is still correct.
// Every awaited condition here waits for a thing to HAPPEN (it returns the moment it does), so a generous bound costs
// nothing when the machine is quiet and only changes how long a genuine failure takes to be reported.
// Tests that pass their own { timeout } keep it.
import { configure } from "@testing-library/react";


configure({ asyncUtilTimeout: Number(process.env.WAITFOR_MS) || 150000 }); // (WAITFOR_MS: the mutant runs shorten it so a failing case is reported in seconds)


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
    if (/[\\/]src[\\/](screens|components|shell|lib|editor)[\\/]/.test(st) && !/dispatchEvent|executeDispatch|flushActQueue|actImplementation|ReactDOMTestUtils|act-compat|Object\.act|at act/.test(st)) {
      setTimeout(() => { try { (realFocus as any).apply(this, a); } catch { /* the element is gone */ } }, ms);
      return;
    }
    return (realFocus as any).apply(this, a);
  } as any;
}
