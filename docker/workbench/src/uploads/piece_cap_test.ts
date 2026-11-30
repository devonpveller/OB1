// deno test -A src/uploads/piece_cap_test.ts - rwr-upload-sessions on rw-body-size-stall's body cap: a piece of a
// large upload (PUT contract/uploads/<uuid>/pieces, application/octet-stream, ~8 MB) is a write the general 4 MiB cap would
// refuse. It has its own cap (UPLOAD_MAX_PIECE_BYTES, 16 MiB) on the ONE route list (body_limit.ts UPLOAD_PIECE_ROUTES), for
// that content type on that route only, and the owner scope's exemption comes from the same list. Hermetic.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Hono } from "hono";
import { bodyLimit, isUploadPieceRoute, maxBodyBytes, UPLOAD_PIECE_ROUTES } from "../middleware/body_limit.ts";
import { ownerScope, UPLOAD_PIECE } from "../middleware/owner-scope.ts";
import type { Identity } from "../middleware/identity.ts";
import { uploadLimits } from "./limits.ts";

const noRows = { query: () => Promise.resolve([]), tx: (f: (d: unknown) => unknown) => f(noRows) } as never;
const who: Identity = { sub: "bob", actor: "bob", name: "bob", key: "k-bob", kind: "user", admin: false, impersonating: null };
const MiB = 1024 * 1024;
const ID = "5e1d0c00-0000-4000-8000-000000000001";
const PIECE = `/workbench/contract/uploads/${ID}/pieces?offset=0`;
let reached = 0;
function app() {
  reached = 0;
  const a = new Hono();
  a.use("*", async (c, next) => { c.set("identity" as never, who as never); await next(); });
  a.use("/workbench/*", bodyLimit());
  a.use("/workbench/*", ownerScope(noRows));
  a.all("/workbench/*", async (c) => { reached++; return c.json({ bytes: (await c.req.arrayBuffer()).byteLength }); });
  return a;
}
const OCT = { "content-type": "application/octet-stream" };
const bytes = (n: number) => new Uint8Array(n).fill(7);

Deno.test("an 8 MiB piece (a size the general 4 MiB cap refuses) reaches the piece route; one byte over the piece cap is 413 before any route runs", async () => {
  const cap = uploadLimits().maxPieceBytes;
  assertEquals(cap, 16 * MiB);
  assert(8 * MiB > maxBodyBytes(), "the piece size is above the general cap, which is why the piece route needs its own");
  const ok = await app().request(PIECE, { method: "PUT", headers: OCT, body: bytes(8 * MiB) });
  assertEquals(ok.status, 200);
  assertEquals((await ok.json()).bytes, 8 * MiB);
  const exact = await app().request(PIECE, { method: "PUT", headers: OCT, body: bytes(cap) });
  assertEquals(exact.status, 200);
  const over = await app().request(PIECE, { method: "PUT", headers: OCT, body: bytes(cap + 1) });
  assertEquals(over.status, 413);
  assertEquals(reached, 0, "no route ran for the oversized piece");
  assertEquals((await over.json()).error, `the request is too large (at most ${cap} bytes)`);
});

Deno.test("the piece cap is for that route AND that content type only: the same bytes elsewhere keep the 4 MiB cap", async () => {
  const body = bytes(8 * MiB);
  for (const [path, headers] of [
    ["/workbench/notes/a.md", OCT], // octet-stream, another route
    [PIECE, { "content-type": "application/json" }], // the piece route, another type
    [PIECE, { "content-type": "text/plain" }],
    [`/workbench/contract/uploads/${ID}/finish`, OCT], // another upload-session route
    [`/workbench/contract/uploads/${ID}/pieces/x`, OCT],
    [`/workbench/contract/uploads/not-a-uuid/pieces`, OCT],
  ] as const) {
    const r = await app().request(path, { method: "PUT", headers, body });
    assertEquals(r.status, 413, `${path} ${headers["content-type"]}`);
  }
});

Deno.test("a piece sent chunked (no usable length) is counted as it arrives: over the piece cap is 413", async () => {
  const cap = uploadLimits().maxPieceBytes;
  const stream = (n: number) => new ReadableStream<Uint8Array>({ start(c) { for (let left = n; left > 0; left -= MiB) c.enqueue(bytes(Math.min(MiB, left))); c.close(); } });
  const mk = (n: number) => new Request(`http://x${PIECE}`, { method: "PUT", headers: { ...OCT, "transfer-encoding": "chunked" }, body: stream(n), duplex: "half" } as RequestInit);
  assertEquals((await app().fetch(mk(8 * MiB))).status, 200);
  assertEquals((await app().fetch(mk(cap + 1))).status, 413);
});

Deno.test("the piece route is on the one list the owner scope and the forwarder are checked against", async () => {
  assertEquals(UPLOAD_PIECE_ROUTES.length, 1);
  assert(isUploadPieceRoute(`/workbench/contract/uploads/${ID}/pieces`));
  assert(UPLOAD_PIECE.test(`/workbench/contract/uploads/${ID}/pieces`));
  for (const p of ["/workbench/contract/uploads", `/workbench/contract/uploads/${ID}`, `/workbench/contract/uploads/${ID}/finish`, "/workbench/import"]) {
    assert(!isUploadPieceRoute(p), p);
  }
  // the forwarder (wiki-viewer) lets the same path through at its upload cap
  let src: string;
  try { src = await Deno.readTextFile(new URL("../../../wiki-viewer/lib/workbench-proxy.mjs", import.meta.url)); } catch { return; }
  // fix round 2 (D10): not the viewer's general UPLOAD list any more, but its own piece rule: the same exact path as the workbench's
  const up = /^const UPLOAD_PIECE = (\/.*\/);$/m.exec(src);
  assert(up);
  const viewerRe = new RegExp(up![1].slice(1, -1));
  assert(viewerRe.test(`/workbench/contract/uploads/${ID}/pieces?offset=8388608`));
  assert(viewerRe.test(`/workbench/contract/uploads/${ID}/pieces`));
  for (const p of ["/workbench/contract/uploads/x/pieces", `/workbench/contract/uploads/${ID.toUpperCase()}/pieces`, `/workbench/contract/uploads/${ID}/pieces/x`,
    `/workbench/contract/uploads/${ID}/piecesx`, `/workbench/contract/uploads/${ID}/finish`]) assert(!viewerRe.test(p), `${p} is not a viewer piece path`);
  assert(/PUT/.test(src.slice(src.indexOf("const pieceUpload"), src.indexOf("export function bodyCap"))) && /application\/octet-stream/.test(src), "the viewer's piece cap needs PUT and octet-stream");
});

Deno.test("the owner scope still searches a piece's path and query for a foreign document path", async () => {
  const r = await app().request(`/workbench/contract/uploads/${ID}/pieces?offset=documents/someone-else/x.md`, { method: "PUT", headers: OCT, body: bytes(10) });
  assert(r.status === 404 || r.status === 403, `status ${r.status}`);
});

// ── fix round 1, D7: the piece cap is PUT only, on the exact path ──
Deno.test("D7: POST, PATCH and DELETE of 8 MiB on the piece path keep the 4 MiB cap (413); so do other spellings of the path", async () => {
  const body = bytes(8 * MiB);
  for (const method of ["POST", "PATCH", "DELETE"]) {
    const r = await app().request(PIECE, { method, headers: OCT, body });
    assertEquals(r.status, 413, method);
  }
  for (const path of [
    `/workbench/contract/uploads/${ID}/PIECES`, `/workbench/contract/UPLOADS/${ID}/pieces`, 
    `/workbench/contract/uploads/${ID.toUpperCase()}/pieces`, `/workbench/contract/uploads/${ID}/pieces/`, `/workbench//contract/uploads/${ID}/pieces`,
  ]) {
    const r = await app().request(path, { method: "PUT", headers: OCT, body });
    assertEquals(r.status, 413, path);
  }
  assertEquals(reached, 0);
});

Deno.test("D7: the owner scope's exemption is PUT + application/octet-stream + the exact path on its own (no door in front): any other method or type is read as text (415)", async () => {
  const bare = () => {
    reached = 0;
    const a = new Hono();
    a.use("*", async (c, next) => { c.set("identity" as never, who as never); await next(); });
    a.use("/workbench/*", ownerScope(noRows));
    a.all("/workbench/*", (c) => { reached++; return c.json({ ok: true }); });
    return a;
  };
  const ok = await bare().request(PIECE, { method: "PUT", headers: OCT, body: bytes(1000) });
  assertEquals(ok.status, 200, "the one exempt request reaches its route");
  for (const [method, ct] of [["POST", "application/octet-stream"], ["PATCH", "application/octet-stream"], ["DELETE", "application/octet-stream"], ["PUT", "text/plain"], ["PUT", "application/x-www-form-urlencoded"]] as const) {
    reached = 0;
    const r = await bare().request(PIECE, { method, headers: { "content-type": ct }, body: bytes(1000) });
    assert(r.status === 415 || r.status === 400, `${method} ${ct}: ${r.status}`);
    assertEquals(reached, 0, `${method} ${ct} did not reach the route`);
  }
});
