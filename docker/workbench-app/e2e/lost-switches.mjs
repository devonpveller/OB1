// Switches for a lab stub (rw-lost-answers-honest): lose the answer of a write the stub has applied, take the reads down, land a write late, let a second person act in
// between. `withLoss(handler)` wraps a stub's request handler; the handler itself is not changed (it is called once for the request, or again, with a sink for its answer,
// to apply a write whose answer is then thrown away). Control routes, all POST with a JSON body:
//   /__lose      { method, re, how, apply, readDown?, lateMs?, other? }   the NEXT request with that method whose path matches the regexp `re` loses its answer.
//                how: "502" | "503" | "504" (the forwarder's answer) | "html200" (a 200 that is a page of HTML) | "drop" (the socket is destroyed; Chrome retries a POST on a
//                reset connection, so a browser lab uses 502 for a POST) | "hang" (no answer at all).
//                apply: the write is applied first (the answer is lost) or not (the request is lost).
//                lateMs: apply it that many ms LATER instead (a late landing: the read in between sees the old state).
//                readDown: the reads (GET) of the screens go down (502) from then on, until /__readdown {down:false}.
//                other: { mode, requests: [{ method, url, body }] } a second person acts first: the stub is switched to that mode (its own /__mode/<m>), the requests are sent,
//                and it is switched back to `back` (default "alice"), all before the lost request is applied.
//   /__readdown  { down: true|false, re? }   the reads whose path matches `re` (default: settings, change, attention, and the screens' GETs; never whoami) answer 502.
//   /__losestate                              the plan, the read switch and how many answers were lost
import { Readable } from "node:stream";

export function withLoss(handler, { reads = /^\/workbench\/(settings|documents\/changes|contract\/attention)/ } = {}) {
  let plan = null, down = false, downRe = reads, lost = 0;
  const sink = () => ({ writeHead() {}, setHeader() {}, write() {}, end() {}, on() {}, headersSent: false });
  return (req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const buf = Buffer.concat(chunks);
      const again = (method, url, body, out) => {
        const r = Readable.from(body === undefined ? [] : [Buffer.from(typeof body === "string" ? body : JSON.stringify(body))]);
        Object.assign(r, { method, url, headers: { ...req.headers, "content-type": "application/json" }, socket: req.socket });
        handler(r, out);
      };
      const json = (o, s = 200) => { res.writeHead(s, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(o)); };
      const p = new URL(req.url, "http://x").pathname;
      const body = buf.length ? (() => { try { return JSON.parse(buf.toString()); } catch { return undefined; } })() : undefined;
      if (p === "/__lose" && req.method === "POST") { plan = body; return json({ ok: true }); }
      if (p === "/__readdown" && req.method === "POST") { down = !!body?.down; downRe = body?.re ? new RegExp(body.re) : reads; return json({ down }); }
      if (p === "/__losestate") return json({ plan, down, lost });
      if (down && req.method === "GET" && downRe.test(p) && p !== "/workbench/workspace/whoami") { res.writeHead(502, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: "bad gateway" })); }
      if (plan && req.method === plan.method && new RegExp(plan.re).test(p)) {
        const pl = plan; plan = null; lost++;
        const act = () => again(req.method, req.url, buf.length ? buf.toString() : undefined, sink());
        const doOther = () => {
          if (!pl.other) return;
          again("POST", `/__mode/${pl.other.mode}`, undefined, sink());
          for (const r of pl.other.requests) again(r.method, r.url, r.body, sink());
          again("POST", `/__mode/${pl.other.back ?? "alice"}`, undefined, sink());
        };
        doOther();
        if (pl.readDown) down = true;
        if (pl.apply && pl.lateMs) setTimeout(act, pl.lateMs); else if (pl.apply) act();
        if (pl.how === "drop") return req.socket.destroy();
        if (pl.how === "hang") return; // never answers
        if (pl.how === "html200") { res.writeHead(200, { "content-type": "text/html" }); return res.end("<html><body>Sign in</body></html>"); }
        return json({ error: "gateway" }, Number(pl.how));
      }
      again(req.method, req.url, buf.length ? buf.toString() : undefined, res);
    });
  };
}
