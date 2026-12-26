// docker exec openbrain-wiki node lib/release.mjs <id>
// A person lets one held clean-up go through (README.md): the running service is asked over its own door, and its answer is printed.
const { PORT = "8000", MCP_ACCESS_KEY = "" } = process.env;
let text;
try {
  const r = await fetch(`http://127.0.0.1:${PORT}/sweep-release?id=${encodeURIComponent(process.argv[2] || "")}`, { method: "POST", headers: { "x-brain-key": MCP_ACCESS_KEY }, signal: AbortSignal.timeout(60_000) });
  text = r.ok ? (await r.json()).text : `Nothing was changed: the wiki did not take the command (${r.status}).`;
} catch (e) {
  text = e.cause?.code === "ECONNREFUSED" ? "Nothing was changed: the wiki is not running."
    : "The wiki did not answer, so it is not known whether it noted this. Run the command again: the answer says how things stand.";
}
console.log(text);
process.exitCode = /^Noted/.test(text) ? 0 : 1;
