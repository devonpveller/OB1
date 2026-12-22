// One pandoc run, bounded (moved here from render.ts by rw-md-fence-linebreaks, so that the conversion and
// the MD output's read-back - pandoc_read.ts - are limited and killed by the same code). pandoc is a
// SEPARATE PROCESS (D9): files or a stream in, a file or a stream out, never in-process.
export const PANDOC = "pandoc";

// pandoc's resource bounds: one capability (one core of CPU at most, no parallel GC) and a heap cap.
export const PANDOC_RTS = ["+RTS", "-N1", "-M2g", "-RTS"];

// Every process `pid` started, children first (from /proc; Linux).
function descendants(pid: number): number[] {
  const kids = new Map<number, number[]>();
  try {
    for (const e of Deno.readDirSync("/proc")) {
      if (!/^\d+$/.test(e.name)) continue;
      try {
        const stat = Deno.readTextFileSync(`/proc/${e.name}/stat`);
        const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
        kids.set(ppid, [...(kids.get(ppid) ?? []), Number(e.name)]);
      } catch { /* gone */ }
    }
  } catch {
    return [];
  }
  const out: number[] = [];
  const walk = (p: number) => {
    for (const k of kids.get(p) ?? []) {
      walk(k);
      out.push(k);
    }
  };
  walk(pid);
  return out;
}

export interface PandocRun {
  cwd?: string; // the scratch directory, also pandoc's HOME; none for a run that touches no file
  timeoutMs: number;
  stdin?: Uint8Array; // the bytes pandoc reads (default: none)
  signal?: AbortSignal; // aborted: pandoc is killed, as at the timeout (its result means nothing)
  maxStdout?: number; // most bytes of standard output kept; past it pandoc is killed and `overflow` is set
}
export interface PandocResult {
  code: number;
  stdout: Uint8Array;
  stderr: string;
  timedOut: boolean;
  overflow: boolean;
}

// Wall clock, a CPU-time limit on its process (prlimit, inherited by Typst), and on timeout pandoc and
// every process it started are killed.
export async function runPandoc(args: string[], o: PandocRun): Promise<PandocResult> {
  // a CLEAN environment: pandoc and Typst get the path, a home in the scratch directory and a locale -
  // never the workbench's own variables (the OpenAlex key, the Crossref mailto, the database password)
  const env: Record<string, string> = { PATH: Deno.env.get("PATH") ?? "/usr/local/bin:/usr/bin:/bin", HOME: o.cwd ?? "/nonexistent", LANG: "C.UTF-8" };
  const fonts = Deno.env.get("TYPST_FONT_PATHS");
  if (fonts) env.TYPST_FONT_PATHS = fonts;
  const child = new Deno.Command(PANDOC, { args, cwd: o.cwd, clearEnv: true, env, stdin: o.stdin ? "piped" : "null", stdout: "piped", stderr: "piped" }).spawn();
  let timedOut = false, overflow = false, killed = false;
  const kill = () => {
    killed = true;
    for (const p of descendants(child.pid)) {
      try {
        Deno.kill(p, "SIGKILL");
      } catch { /* gone */ }
    }
    try {
      child.kill("SIGKILL");
    } catch { /* gone */ }
  };
  // the clock starts with the process, before anything is awaited
  const timer = setTimeout(() => {
    timedOut = true;
    kill();
  }, Math.max(0, o.timeoutMs));
  o.signal?.addEventListener("abort", kill, { once: true });
  if (o.signal?.aborted) kill();
  const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];
  const drain = async (s: ReadableStream<Uint8Array>, max: number): Promise<Uint8Array> => {
    const r = s.getReader();
    readers.push(r);
    const parts: Uint8Array[] = [];
    let n = 0;
    for (;;) {
      const { done, value } = await r.read();
      if (done) break;
      n += value.byteLength;
      if (n > max) {
        overflow = true;
        kill();
        break;
      }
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
      await new Deno.Command("prlimit", { args: ["--pid", String(child.pid), `--cpu=${cpu}:${cpu}`], stdin: "null", stdout: "null", stderr: "null" }).output();
    } catch { /* no prlimit outside the image: the wall clock still bounds the run */ }
  };
  try {
    const [stdout, stderr, status] = await Promise.all([drain(child.stdout, o.maxStdout ?? Infinity), drain(child.stderr, Infinity), ended(), feed(), limit()]);
    return { code: status.code, stdout, stderr: new TextDecoder().decode(stderr), timedOut, overflow };
  } finally {
    clearTimeout(timer);
    o.signal?.removeEventListener("abort", kill);
  }
}
