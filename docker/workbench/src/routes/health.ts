// Health sub-router. Unauthenticated on purpose: the Docker healthcheck has no
// Caddy to inject the key, and the Quartz overlay's connectivity proof
// (fetch('/workbench/health')) just confirms the same-origin route works.
// It reports downstream reachability so P0's gate is observable.
import { Hono } from "hono";
import { dbHealthy } from "../db/pool.ts";
import { rest } from "../db/rest.ts";
import { uploadsHealth } from "../util/upload_store.ts";

export const health = new Hono();

health.get("/", async (c) => {
  // rw-upload-pool-reconnect: `uploads` is false when the upload store's own connection (it has its own, in its worker) cannot reach the database
  const [db, restOk] = await Promise.all([dbHealthy(), rest.restHealthy()]);
  const uploads = uploadsHealth(); // how the upload store's last real use of the database ended (null = no use in the last 60 s: not known)
  return c.json({
    ok: true,
    service: "openbrain-workbench",
    db,
    rest: restOk,
    uploads,
  });
});
