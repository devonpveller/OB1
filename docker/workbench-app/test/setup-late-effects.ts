// rw-app-gate-under-load: LATE_EFFECTS=<ms> (unset = off) is a test mode that makes React's passive effects (useEffect) late for certain. React's scheduler flushes them in a
// macrotask it starts with setImmediate (captured when the scheduler is first loaded, which is why this is a setup file of its own and runs BEFORE test/setup-load-tolerance.ts,
// which loads Testing Library and React). Here every setImmediate call runs that many ms late, so a commit that waitFor has seen is followed by its effects only after that time.
// An act() is not affected (it flushes the effects itself). Use: LATE_EFFECTS=150 npx vitest run [files].
if (process.env.LATE_EFFECTS) {
  const ms = Number(process.env.LATE_EFFECTS);
  // the REAL timers, taken before any test can fake them: a test that fakes setTimeout (and not setImmediate) must still get its immediates, only late
  const later = globalThis.setTimeout.bind(globalThis);
  const drop = globalThis.clearTimeout.bind(globalThis);
  globalThis.setImmediate = ((fn: (...a: any[]) => void, ...a: any[]) => later(fn, ms, ...a)) as any;
  globalThis.clearImmediate = ((t: any) => drop(t)) as any;
}

// rw-app-gate-under-load: how many commits React has made (test/setup-load-tolerance.ts looks at it after a wait, to know whether the screen is still changing). React reports each
// commit to this hook when it finds it at load time, so it is installed here, before anything imports React.
const g = globalThis as any;
g.__commits = 0;
g.__REACT_DEVTOOLS_GLOBAL_HOOK__ ??= {
  isDisabled: false, supportsFiber: true, renderers: new Map(), inject: () => 1, checkDCE: () => {}, onScheduleFiberRoot: () => {},
  onCommitFiberRoot: () => { g.__commits++; }, onCommitFiberUnmount: () => {}, onPostCommitFiberRoot: () => {},
};
