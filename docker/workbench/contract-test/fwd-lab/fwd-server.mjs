// tester t3: the viewer's REAL forwarder (lib mounted at /vw) served by real Node, in front of the mini-lab workbench.
// Same wiring as serve.mjs:306 (isWorkbenchPath -> proxyWorkbench); no identity strip (the lab's X-Test-Sub must pass, as U14).
import http from "node:http";
const { isWorkbenchPath, proxyConfig, proxyWorkbench } = await import("/vw/workbench-proxy.mjs");
const cfg = proxyConfig({ WORKBENCH_URL: process.env.WORKBENCH_URL, WORKBENCH_KEY: process.env.WORKBENCH_KEY, WIKI_VIEWER_ALLOWED_HOSTS: process.env.WIKI_VIEWER_ALLOWED_HOSTS });
http.createServer((req, res) => {
  const path = (req.url || "/").split("?")[0];
  if (isWorkbenchPath(path)) return proxyWorkbench(req, res, cfg);
  res.writeHead(200, { "content-type": "text/plain" }); res.end("fwd ok");
}).listen(8080, () => console.log(`[fwd] node ${process.version} forwarding to ${process.env.WORKBENCH_URL}`));
for (const s of ["SIGTERM", "SIGINT"]) process.on(s, () => process.exit(0));
