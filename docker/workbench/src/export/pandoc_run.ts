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
  const child = new Deno.Command("setsid", { args: [PANDOC, ...args], cwd: o.cwd, clearEnv: true, env, stdin: o.stdin ? "piped" : "null", stdout: "piped", stderr: "piped" }).spawn();
  let timedOut = false, killed = false;
  const kill = () => {
    killed = true;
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
  const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];
  const drain = async (s: ReadableStream<Uint8Array>): Promise<Uint8Array> => {
    const r = s.getReader();
    readers.push(r);
    const parts: Uint8Array[] = [];
    for (;;) {
      const { done, value } = await r.read();
      if (done) break;
      parts.push(value);
    }
    const out = new Uint8Array(parts.reduce((k, c) => k + c.byteLength, 0));
    let at = 0;
    for (const c of parts) {
      out.set(c, at);
      at += c.byteLength;
    }
    return out;
  };
  // A killed run is over when its process is: a child of it that lived on would hold the pipes open, and
  // the export with them (reading to the end would wait for that child).
  const ended = async () => {
    const st = await child.status;
    if (killed) for (const r of readers) await r.cancel().catch(() => {});
    return st;
  };
  const feed = async () => {
    if (!o.stdin) return;
    const w = child.stdin.getWriter();
    try {
      await w.write(o.stdin);
      await w.close();
    } catch { /* pandoc ended before it read everything: its exit code says so */ }
  };
  const cpu = String(Math.max(1, Math.ceil(o.timeoutMs / 1000)));
  const limit = async () => {
    try {
      await new Deno.Command("prlimit", { args: ["--pid", String(child.pid), `--cpu=${cpu}:${cpu}`, ...(o.maxFile ? [`--fsize=${o.maxFile}:${o.maxFile}`] : [])], stdin: "null", stdout: "null", stderr: "null" }).output();
    } catch { /* no prlimit outside the image: the wall clock still bounds the run */ }
  };
  try {
    const [stdout, stderr, status] = await Promise.all([drain(child.stdout), drain(child.stderr), ended(), feed(), limit()]);
    return { code: status.code, stdout, stderr: new TextDecoder().decode(stderr), timedOut };
  } finally {
    clearTimeout(timer);
    o.signal?.removeEventListener("abort", kill);
  }
}
