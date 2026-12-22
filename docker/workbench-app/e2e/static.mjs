// A tiny read-only static file server for the lab (rwr-fordoc-refocus): serves /canvas (the approved canvas v95 project folder, mounted read-only)
// on :8000 so the driver can screenshot the artboard next to the built screen. No write route, no listing, no path outside /canvas.
import http from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
const ROOT = "/canvas";
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json", ".css": "text/css" };
http.createServer(async (req, res) => {
  try {
    const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
    const f = resolve(ROOT, "." + p);
    if (!f.startsWith(ROOT + "/")) { res.writeHead(403); return res.end(); }
    const b = await readFile(f);
    res.writeHead(200, { "content-type": TYPES[extname(f)] ?? "application/octet-stream" });
    res.end(b);
  } catch { res.writeHead(404); res.end(); }
}).listen(8000, () => console.log("static up"));
