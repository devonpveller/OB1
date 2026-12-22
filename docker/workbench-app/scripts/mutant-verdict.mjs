// mutant-verdict.mjs - the kill rule the node mutant runners share (rw-mutant-runner-align, round 2).
// killed = the run failed (status !== 0, a timeout gives null) AND at least one NAMED failing test; a failed run with none is an error (never a kill);
// status 0 with no failing test is survived. `named` is the list (or first match) of failing test names found in the output.
export function judge(status, named) {
  const hasNamed = Array.isArray(named) ? named.length > 0 : !!named;
  if (status === 0) return "survived";
  return hasNamed ? "killed" : "error";
}
export const namedFailure = (plain) => /(?:FAIL|×)\s+(\S+\.test\.\S+)/.exec(plain);
