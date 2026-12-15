// rw-load-flakes-v9. A unit-test BUDGET ("this finishes in 5 s") measured on the wall clock measures the machine as much as the code: on a
// starved host the same work takes four times as long because the process was waiting for a CPU, not using one. CPU time (user + system of THIS
// process: each test file runs in its own process) is the time the work itself used, so it keeps a real slowdown (a quadratic render, a layout
// that loops) red and leaves a busy machine alone.
export const cpuMs = (): number => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; };
