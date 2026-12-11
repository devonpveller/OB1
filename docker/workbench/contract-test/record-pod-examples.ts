// rwr-pod-failed: re-record ONLY the three podcast-request examples (podcastRequests, podcastRequest, podcastRequestRetried) over the
// fixture, with the same calls, order, subject and normalising as record-examples.ts, when the lab has no research service for that
// script's steer call. Prints the three values as JSON to <out-file>; the caller puts them into schemas/examples.ts.
//   deno run --allow-net --allow-write=<file> record-pod-examples.ts <base-url> <key> <out-file>
const [base, key, outFile] = Deno.args;
if (!base || !key || !outFile) { console.error("usage: record-pod-examples.ts <base-url> <key> <out-file>"); Deno.exit(2); }
const B = `${base.replace(/\/+$/, "")}/workbench/contract`;
const TS = /^\d{4}-\d{2}-\d{2}T[0-9:.]+(Z|[+-]\d{2}:\d{2})$/;
function norm(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(norm);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, norm(x)]));
  if (typeof v === "string" && TS.test(v)) return "2026-10-17T12:00:00.000Z";
  if (typeof v === "number" && !Number.isInteger(v)) return Math.round(v * 1000) / 1000;
  return v;
}
async function call(method: string, path: string, body?: unknown) {
  const r = await fetch(B + path, {
    method, headers: { "content-type": "application/json", "x-brain-key": key, "X-Test-Sub": "lab-podcaster-0001" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (r.status >= 400) throw new Error(`${method} ${path}: HTTP ${r.status} ${await r.text()}`);
  return norm(await r.json());
}
const podcastRequests = await call("GET", "/podcasts/requests");
const podcastRequest = await call("POST", "/podcasts/requests", {
  team_id: "pod-fx-team", title: "A recorded request",
  transcript: { title: "A recorded request", turns: [{ presenterId: "pod-fx-presenter-a", text: "Good morning." }, { presenterId: "pod-fx-presenter-b", text: "Morning!" }] },
}) as Record<string, unknown>;
const podcastRequestRetried = await call("POST", "/podcasts/requests/e8000000-0000-4000-8000-000000000002/retry");
podcastRequest.id = "e8000000-0000-4000-8000-0000000000c1";
await Deno.writeTextFile(outFile, JSON.stringify({ podcastRequests, podcastRequest, podcastRequestRetried }));
