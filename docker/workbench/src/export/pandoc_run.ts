// One pandoc run, bounded (moved here from render.ts by rw-md-fence-linebreaks, so that the conversion and
// the MD output's read-back - pandoc_read.ts - are limited and killed by the same code). pandoc is a
// SEPARATE PROCESS (D9): files or a stream in, a file or a stream out, never in-process.
export const PANDOC = "pandoc";

// pandoc's resource bounds: one capability (one core of CPU at most, no parallel GC) and a heap cap.
export const PANDOC_RTS = ["+RTS", "-N1", "-M2g", "-RTS"];

// rw-export-no-fetch, the third layer: nothing an export needs is on the network, so what pandoc and the programs it
// starts are told to go through is a proxy that is not there (both honour it: pandoc for an image, Typst for a package).
export const NO_NETWORK: Record<string, string> = Object.fromEntries([
  ...["http_proxy", "https_proxy", "all_proxy"].flatMap((k) => [[k, "http://127.0.0.1:9"], [k.toUpperCase(), "http://127.0.0.1:9"]]),
  ["no_proxy", ""], ["NO_PROXY", ""],
]);

// The program that is started, and its arguments. One start, not two: setsid becomes prlimit, prlimit becomes pandoc (a
// start holds the workbench's thread, 40 to 110 ms on a busy host), and pandoc never runs a moment without its limits.
// Only a Windows host, where the tests may run (rw-export-host-styles) and neither program exists, starts pandoc itself:
// no group, no limits but the wall clock. Pure (the OS is a parameter), so it is tested on any host.
export const startOf = (args: string[], limits: string[], os: string): [string, string[]] =>
  os === "windows" ? [PANDOC, args] : ["setsid", ["prlimit", ...limits, PANDOC, ...args]];

export interface PandocRun {
  cwd?: string; // the scratch directory, also pandoc's HOME; none for a run that touches no file
  timeoutMs: number;
  stdin?: Uint8Array; // the bytes pandoc reads (default: none)
  signal?: AbortSignal; // aborted: pandoc is killed, as at the timeout (its result means nothing)
  maxFile?: number; // most bytes of a file it may write (prlimit); past it the system stops pandoc
}
export interface PandocResult {
  code: number;
  stdout: Uint8Array;
  stderr: string;
  timedOut: boolean;
}

// Wall clock, a CPU-time limit on its process (prlimit, inherited by Typst), and on timeout pandoc and every process it
// started are killed. For that it is a process GROUP of its own (setsid, of the same package as prlimit; it becomes
// pandoc, so pandoc is still the workbench's child), and one signal ends the group. (Its children were looked up in
// /proc before, which Deno refuses without --allow-all: in the product Typst was never found, and a stopped PDF export
// waited for it to end.)
export async function runPandoc(args: string[], o: PandocRun): Promise<PandocResult> {
  // a CLEAN environment: pandoc and Typst get the path, a home in the scratch directory and a locale -
  // never the workbench's own variables (the OpenAlex key, the Crossref mailto, the database password)
  const env: Record<string, string> = { PATH: Deno.env.get("PATH") ?? "/usr/local/bin:/usr/bin:/bin", HOME: o.cwd ?? "/nonexistent", LANG: "C.UTF-8", ...NO_NETWORK };
  const fonts = Deno.env.get("TYPST_FONT_PATHS");
  if (fonts) env.TYPST_FONT_PATHS = fonts;
  const cpu = String(Math.max(1, Math.ceil(o.timeoutMs / 1000)));
  const limits = [`--cpu=${cpu}:${cpu}`, ...(o.maxFile ? [`--fsize=${o.maxFile}:${o.maxFile}`] : [])];
  const [program, argv] = startOf(args, limits, Deno.build.os);
  const child = new Deno.Command(program, { args: argv, cwd: o.cwd, clearEnv: true, env, stdin: o.stdin ? "piped" : "null", stdout: "piped", stderr: "piped" }).spawn();
  let timedOut = false;
  const kill = () => {
    for (const p of [-child.pid, child.pid]) { // the group; the process alone if it is not one yet
      try {
        Deno.kill(p, "SIGKILL");
      } catch { /* gone */ }
    }
  };
  // the clock starts with the process, before anything is awaited
  const timer = setTimeout(() => {
    timedOut = true;
    kill();
  }, Math.max(0, o.timeoutMs));
  o.signal?.addEventListener("abort", kill, { once: true });
  if (o.signal?.aborted) kill();
  const feed = async () => {
    if (!o.stdin) return;
    const w = child.stdin.getWriter();
    try {
      await w.write(o.stdin);
      await w.close();
    } catch { /* pandoc ended before it read everything: its exit code says so */ }
  };
  try {
    // (a killed run's pipes close with its group: nothing is left that could hold them)
    const [out] = await Promise.all([child.output(), feed()]);
    return { code: out.code, stdout: out.stdout, stderr: new TextDecoder().decode(out.stderr), timedOut };
  } finally {
    clearTimeout(timer);
    o.signal?.removeEventListener("abort", kill);
  }
}
