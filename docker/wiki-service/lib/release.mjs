// docker exec openbrain-wiki node lib/release.mjs <id>
// A person lets one held clean-up go through (sweep-guard.mjs, README.md): the id in the notice is noted; the next compile reads it.
import { appendFile, readFile } from "node:fs/promises";
import { STATE_FILE, RELEASE_FILE } from "./sweep-guard.mjs";

const dir = process.env.WIKI_OUT_DIR || "/wiki/content";
const id = process.argv[2] || "";
const end = (code, text) => { console.log(text); process.exitCode = code; };
try {
  const { holds } = JSON.parse(await readFile(`${dir}/${STATE_FILE}`, "utf8").catch((e) => { if (e.code === "ENOENT") return '{"holds":{}}'; throw e; }));
  const waiting = Object.entries(holds).some(([step, h]) => h.id === id && !step.endsWith("?"));
  if (!waiting) end(1, `Nothing was changed: no clean-up "${id}" is waiting for this command. It is over, or a newer notice took its place, or the id is not complete.`);
  else {
    await appendFile(`${dir}/${RELEASE_FILE}`, `\n${id}\n`);
    end(0, `Noted. At its next run the wiki removes, once, those pages of clean-up ${id} that it has not needed since. If the database lists nothing at that moment, the wiki waits for a run in which it does.`);
  }
} catch (e) { end(1, `Nothing was changed: the wiki's file could not be read or written (${e.message}).`); }
