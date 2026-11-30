// rw-upload-inflight-cap (fix round 3; from tester attempt 3's S1-S3): pieces through the viewer's REAL forwarder (wiki-viewer/lib/workbench-proxy.mjs) on REAL
// Node (node:22-slim, run-uploads-tests.ps1 step 5a3) against the lab workbench (UPLOAD_PIECE_READ_MS=8000). Deno's node:http shim is not Node: it
// aborts a large upstream body write and fails raw chunked bodies part-way, which is why this is not a Deno test. S3 is the lab's U12 (chunked), S2 its U14.
//   S1 whole 16 MiB and 8 MiB pieces pass with their length (200, stored size exact)
//   S2 two people's concurrent STALLED length-framed pieces: each is streamed (t-* files), held per session (2) / per person (4),
//      cut at the deadline (400); D's extras 409; E is never 409 and E's whole piece is 200 meanwhile; nothing left after
//   S3 pieces with NO length (chunked to the forwarder): F is held to the per-person cap (4 held, the rest 409 detail.inflight),
//      G's chunked piece is held (400 at the deadline), never 409; no t-* file (buffered in the middleware)
// env: FWD (http://rwt3-fwd:8080), WB (direct, setup only), KEY, SCEN (comma list, default S1,S2,S3)
import net from "node:net";
import fs from "node:fs/promises";

const FWD = new URL(process.env.FWD);
const WB = process.env.WB;
const KEY = process.env.KEY;
const SUBH = "X-Test-Sub";
const MB = 1024 * 1024;
const U = "/workbench/contract/uploads";
const SCEN = (process.env.SCEN || "S1,S2,S3").split(",");
const rnd = () => Math.random().toString(16).slice(2, 10);
let fails = 0;
const check = (ok, msg) => { console.log(`${ok ? "PASS" : "FAIL"}  ${msg}`); if (!ok) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function direct(method, path, as, body) {
  const h = { "x-brain-key": KEY, [SUBH]: as };
  if (body !== undefined) h["content-type"] = "application/json";
  const r = await fetch(WB + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j = {}; try { j = JSON.parse(t); } catch { /* */ }
  return { status: r.status, json: j, text: t };
}
const start = async (as, size) => {
  const r = await direct("POST", U, as, { filename: `fwd-${rnd()}.pdf`, size, sha256: "0".repeat(64) });
  if (r.status !== 201) throw new Error(`start for ${as}: ${r.status} ${r.text}`);
  return r.json.id;
};
const pdfBody = (n) => { const b = Buffer.alloc(n, 0x41); b.write("%PDF-1.4\n", 0); return b; };
// a whole piece through the forwarder (fetch sends content-length for a Buffer body)
async function wholeViaFwd(as, id, offset, buf) {
  const t0 = Date.now();
  const r = await fetch(`${FWD.origin}${U}/${id}/pieces?offset=${offset}`, { method: "PUT", headers: { "content-type": "application/octet-stream", origin: FWD.origin, [SUBH]: as }, body: buf, duplex: "half" });
  const t = await r.text(); let j = {}; try { j = JSON.parse(t); } catch { /* */ }
  return { status: r.status, json: j, text: t, ms: Date.now() - t0 };
}
// a raw stalled piece through the forwarder: 1 MiB then silence; length-framed (16 MiB declared) or chunked (no length)
function stallViaFwd(as, id, offset, chunked) {
  const s = net.connect(Number(FWD.port), FWD.hostname);
  let text = "";
  const t0 = Date.now();
  const done = new Promise((resolve) => {
    let fin = false;
    const end = () => { if (fin) return; fin = true; resolve({ status: Number(/^HTTP\/1\.1 (\d+)/.exec(text)?.[1] ?? -1), text, ms: Date.now() - t0 }); };
    s.on("data", (d) => { text += d.toString("latin1"); if (text.includes("\r\n\r\n") && text.trimEnd().endsWith("}")) end(); });
    s.on("end", end); s.on("close", end); s.on("error", end);
  });
  s.on("connect", async () => {
    try {
      s.write(`PUT ${U}/${id}/pieces?offset=${offset} HTTP/1.1\r\nHost: ${FWD.host}\r\nOrigin: ${FWD.origin}\r\n${SUBH}: ${as}\r\n` +
        `content-type: application/octet-stream\r\n${chunked ? "transfer-encoding: chunked" : `content-length: ${16 * MB}`}\r\nconnection: close\r\n\r\n`);
      const c = pdfBody(256 * 1024);
      for (let i = 0; i < 4; i++) {
        if (chunked) s.write(`${c.length.toString(16)}\r\n`);
        s.write(c);
        if (chunked) s.write("\r\n");
        await sleep(25);
      }
    } catch { /* answered first */ }
  });
  return { done, close: () => s.destroy() };
}
async function temps(id) {
  try { return (await fs.readdir(`/uploads/${id}`)).filter((n) => n.startsWith("t-")).length; } catch { return 0; }
}
const bodyOf = (t) => { const i = t.indexOf("\r\n\r\n"); return i < 0 ? "" : t.slice(i + 4); };
const hdr = (t, h) => new RegExp(`^${h}:\\s*(.*)$`, "im").exec(t.slice(0, t.indexOf("\r\n\r\n")))?.[1]?.trim();

console.log(`[client] node ${process.version}; forwarder ${FWD.origin}; scenarios ${SCEN.join(",")}`);

if (SCEN.includes("S1")) {
  const W = `fwd-w-${rnd()}`;
  const id = await start(W, 32 * MB);
  const r1 = await wholeViaFwd(W, id, 0, pdfBody(16 * MB));
  check(r1.status === 200 && r1.json.received === 16 * MB, `S1 a whole 16 MiB piece through the forwarder: ${r1.status} received=${r1.json.received} in ${r1.ms} ms ${r1.status !== 200 ? r1.text : ""}`);
  const r2 = await wholeViaFwd(W, id, 16 * MB, pdfBody(16 * MB));
  check(r2.status === 200 && r2.json.received === 32 * MB, `S1 a second whole 16 MiB piece: ${r2.status} received=${r2.json.received} in ${r2.ms} ms`);
  let sz = -1; try { sz = (await fs.stat(`/uploads/${id}/p-0`)).size; } catch { /* */ }
  check(sz === 16 * MB, `S1 the stored piece p-0 is exactly 16 MiB on the volume (${sz})`);
  const id8 = await start(W, 8 * MB);
  const r3 = await wholeViaFwd(W, id8, 0, pdfBody(8 * MB));
  check(r3.status === 200 && r3.json.received === 8 * MB, `S1 a whole 8 MiB piece: ${r3.status} received=${r3.json.received}`);
  const over = await wholeViaFwd(W, id8, 0, pdfBody(16 * MB + 1));
  check(over.status === 413 || over.status === 416, `S1 a piece over the cap is refused (413/416), not stored: ${over.status}`);
  check((await temps(id)) + (await temps(id8)) === 0, "S1 no t-* file left");
  for (const x of [id, id8]) await direct("DELETE", `${U}/${x}`, W);
}

if (SCEN.includes("S2")) {
  const D = `fwd-d-${rnd()}`, E = `fwd-e-${rnd()}`;
  const D1 = await start(D, 8 * 16 * MB), D2 = await start(D, 8 * 16 * MB), D3 = await start(D, 8 * 16 * MB);
  const E1 = await start(E, 8 * 16 * MB), E2 = await start(E, 8 * 16 * MB);
  const t0 = Date.now();
  const dStalls = [0, 1, 2].map((k) => stallViaFwd(D, D1, k * 16 * MB, false)).concat([0, 1, 2].map((k) => stallViaFwd(D, D2, k * 16 * MB, false)));
  const eStalls = [0, 1].map((k) => stallViaFwd(E, E1, k * 16 * MB, false));
  await sleep(1500);
  const tD1 = await temps(D1), tD2 = await temps(D2), tE1 = await temps(E1);
  console.log(`S2 t-* files 1.5 s in: D1=${tD1} D2=${tD2} E1=${tE1}`);
  check(tD1 === 2 && tD2 === 2, `S2 D's length-framed pieces through the forwarder reach the STORE (streamed), 2 per session: D1=${tD1} D2=${tD2}`);
  check(tE1 === 2, `S2 E's concurrent stalled pieces are held too (streamed, 2 in E's session): E1=${tE1}`);
  // while all of that is held: E's whole piece 200; D's whole piece on a third session 409 (D's person limit of 4 is full)
  const eWhole = await wholeViaFwd(E, E2, 0, pdfBody(16 * MB));
  check(eWhole.status === 200, `S2 E's whole 16 MiB piece while D holds 4 and E holds 2: ${eWhole.status} in ${eWhole.ms} ms ${eWhole.status !== 200 ? eWhole.text : ""}`);
  const dMore = await wholeViaFwd(D, D3, 0, pdfBody(MB));
  check(dMore.status === 409 && dMore.json?.detail?.inflight === true, `S2 D's 7th piece (another session) is refused by D's person limit: ${dMore.status} ${dMore.text}`);
  const dr = await Promise.all(dStalls.map((h) => h.done));
  const er = await Promise.all(eStalls.map((h) => h.done));
  dStalls.concat(eStalls).forEach((h) => h.close());
  const dc = dr.map((r) => r.status).sort(), ec = er.map((r) => r.status).sort();
  console.log(`S2 D statuses ${dc.join(",")} (ms ${dr.map((r) => r.ms).join(",")}); E statuses ${ec.join(",")} (ms ${er.map((r) => r.ms).join(",")}); ${Date.now() - t0} ms`);
  check(dc.join(",") === "400,400,400,400,409,409", `S2 D: 4 held and cut (400), 2 refused 409: ${dc.join(",")}`);
  check(dr.filter((r) => r.status === 409).every((r) => bodyOf(r.text).includes("a piece is arriving already")), "S2 D's 409s say 'a piece is arriving already'");
  check(dr.filter((r) => r.status === 400).every((r) => bodyOf(r.text).includes("did not arrive") && r.ms >= 7000), "S2 D's 400s are the deadline ('did not arrive', after ~8 s)");
  check(ec.join(",") === "400,400" && er.every((r) => bodyOf(r.text).includes("did not arrive")), `S2 E is never 409: both held and cut at the deadline: ${ec.join(",")}`);
  await sleep(500);
  const left = (await temps(D1)) + (await temps(D2)) + (await temps(E1)) + (await temps(E2));
  check(left === 0, `S2 no t-* file left (${left})`);
  const again = await wholeViaFwd(D, D3, 0, pdfBody(MB));
  check(again.status === 200, `S2 D's slots are released afterwards: ${again.status}`);
  for (const [as, x] of [[D, D1], [D, D2], [D, D3], [E, E1], [E, E2]]) await direct("DELETE", `${U}/${x}`, as);
}

if (SCEN.includes("S3")) {
  const F = `fwd-f-${rnd()}`, G = `fwd-g-${rnd()}`;
  const F1 = await start(F, 20 * 16 * MB), G1 = await start(G, 4 * 16 * MB);
  const fStalls = [];
  for (let k = 0; k < 6; k++) { fStalls.push(stallViaFwd(F, F1, k * 16 * MB, true)); await sleep(150); }
  await sleep(1000);
  const gStall = stallViaFwd(G, G1, 0, true);
  await sleep(1000);
  const tmpMid = (await temps(F1)) + (await temps(G1));
  const fr = await Promise.all(fStalls.map((h) => h.done));
  const gr = await gStall.done;
  fStalls.forEach((h) => h.close()); gStall.close();
  const fc = fr.map((r) => r.status).sort();
  console.log(`S3 F statuses ${fc.join(",")} (ms ${fr.map((r) => r.ms).join(",")}); G status ${gr.status} in ${gr.ms} ms: ${bodyOf(gr.text)}`);
  check(tmpMid === 0, `S3 a piece with no length is buffered in the middleware, never in the store (t-* ${tmpMid})`);
  check(fc.filter((c) => c === 400).length === 4 && fc.filter((c) => c === 409).length === 2, `S3 F is held to the per-person cap: 4 held (400), 2 refused 409: ${fc.join(",")}`);
  const f409 = fr.filter((r) => r.status === 409);
  check(f409.every((r) => /"inflight":true/.test(bodyOf(r.text)) && hdr(r.text, "retry-after") === "2"), "S3 F's 409s carry detail.inflight and Retry-After: 2 through the forwarder");
  check(fr.filter((r) => r.status === 400).every((r) => /did not arrive/.test(bodyOf(r.text)) && r.ms >= 6500), "S3 F's 400s are the DEADLINE (did not arrive, after about 8 s), not a part-way read failure");
  check(gr.status === 400 && /did not arrive/.test(bodyOf(gr.text)) && gr.ms >= 6500, `S3 G's chunked piece while F holds 4 is HELD for about the deadline (400 did not arrive after >= 6.5 s), never 409: ${gr.status} in ${gr.ms} ms`);
  const ok = await wholeViaFwd(F, F1, 0, pdfBody(2000));
  check(ok.status === 200, `S3 F's slots are released afterwards: ${ok.status}`);
  for (const [as, x] of [[F, F1], [G, G1]]) await direct("DELETE", `${U}/${x}`, as);
}

console.log(fails ? `== FWD CHECK FAILED (${fails})` : "== FWD CHECK ALL PASSED");
process.exit(fails ? 1 : 0);
