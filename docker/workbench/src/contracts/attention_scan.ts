// The static "no model-call code reads the attention tables" scan (A11), as a function so a test can plant a reader.
// rwr-attention-emitters (R5): it walks ALL of OB1 (every service that could hold the service_role key and read the tables over
// PostgREST), not only workbench/src. Code files only; tests, labs, mutant copies, e2e and generated output are skipped.
const CODE = /\.(ts|tsx|js|mjs|cjs|py)$/;
const TEST = /(_test\.ts|\.test\.(ts|tsx|mjs|js)|\.stub\.mjs|-fake\.mjs|\.e2e\.mjs)$/;
const SKIP_DIR = new Set(["node_modules", ".git", "contract-test", "test", "e2e", "generated", "dist", "build", "__pycache__"]);
const TABLES = /attention_(events|prefs|untracked)/;

// the paths (relative to `root`, slash form) of every code file under `root` that names an attention table
export async function findAttentionReaders(root: URL): Promise<string[]> {
  const hits: string[] = [];
  async function walk(dir: URL, rel: string) {
    for await (const e of Deno.readDir(dir)) {
      if (e.isSymlink) continue;
      const u = new URL(e.name + (e.isDirectory ? "/" : ""), dir);
      if (e.isDirectory) {
        if (!SKIP_DIR.has(e.name)) await walk(u, rel + e.name + "/");
      } else if (CODE.test(e.name) && !TEST.test(e.name)) {
        if (TABLES.test(await Deno.readTextFile(u))) hits.push(rel + e.name);
      }
    }
  }
  await walk(root, "");
  return hits.sort();
}
