/**
 * compile-notify - the compile's research notifications (research-workbench
 * D13 items 6-7). They land INSIDE the research front end only - never
 * Mattermost, never Telegram (those are the sysadmin channels; a plane-wide
 * outage reaches them through that plane's own health monitoring).
 *
 * Sinks, in order:
 *   1. the retrieval contract's producer API, rpc/post_research_notification
 *      (research-workbench P0: research_notifications, deduped by class +
 *      subject + slug + entity) - used when the database has it;
 *   2. otherwise the compile's notification ledger, a JSONL file beside the
 *      failed-ids ledger (<out-dir>/.compile-notifications.jsonl, or
 *      WIKI_NOTIFY_FILE) that the front end reads until P0 is deployed.
 * Within one run a notification with the same (class, subject, slug, entity)
 * is posted once.
 *
 * Classes (P0's notification_classes registry): "transient" (the LLM did not
 * perform) and "structural" (not the LLM: validation, recipe, row or file
 * write).
 */
import fs from "node:fs";
import path from "node:path";

const OB_URL = () => (process.env.OPEN_BRAIN_URL || "http://openbrain-rest").replace(/\/+$/, "");
const _posted = new Set();
let _rpcMissing = false;

export function notifyFile(outDir) {
  return process.env.WIKI_NOTIFY_FILE ||
    path.join(outDir || process.env.OB_WIKI_OUT_DIR || "./wikis", ".compile-notifications.jsonl");
}

// latest: the row shows THIS error. A repeat of the same subject only raises its count and keeps the first error
// (post_research_notification), which tells the reader about an earlier incident.
export async function notify({ cls, subject, slug = null, entity = null, error = null, outDir, latest = false }) {
  const key = [cls, subject, slug ?? "", entity ?? ""].join("\u001f");
  if (_posted.has(key)) return false;
  _posted.add(key);
  const err = error == null ? null : String(error).slice(0, 1000);
  let viaLedger = true; // the return value: true = the database took it (or the ledger is the designated sink); "ledger" = it did not, the file has it
  console.error(`[notify] ${cls}: ${subject}${slug ? ` (slug ${slug})` : ""}${err ? ` - ${err.slice(0, 300)}` : ""}`);
  if (!_rpcMissing) {
    try {
      const r = await fetch(`${OB_URL()}/rest/v1/rpc/post_research_notification`, {
        method: "POST",
        headers: { "content-type": "application/json", ...restAuth() },
        body: JSON.stringify({ p_class: cls, p_subject: subject, p_slug: slug, p_entity: entity == null ? null : String(entity), p_error: err }),
        signal: AbortSignal.timeout(5000),
      });
      if (r.ok) {
        if (latest && err) await showLatestError(cls, subject, err);
        return true;
      }
      const t = await r.text().catch(() => "");
      // only the database's own answer that the function does not exist ends the asking (its error code, not a bare 404:
      // a proxy or a restarting door answers 404 too)
      if (/PGRST202|could not find the function/i.test(t)) _rpcMissing = true;
      else { console.error(`[notify] contract sink refused (${r.status} ${t.slice(0, 160)}); using the ledger file`); viaLedger = "ledger"; }
    } catch (e) {
      console.error(`[notify] contract sink unreachable (${e?.message || e}); using the ledger file`);
      viaLedger = "ledger";
    }
  }
  try {
    const f = notifyFile(outDir);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.appendFileSync(f, JSON.stringify({
      class: cls, subject, slug, entity: entity == null ? null : String(entity), error: err,
      origin: "compile", at: new Date().toISOString(),
    }) + "\n");
    return viaLedger;
  } catch (e) {
    console.error(`[notify] ledger write FAILED: ${e?.message || e}`);
    return false;
  }
}

async function showLatestError(cls, subject, err) {
  try {
    const e = encodeURIComponent;
    const r = await fetch(`${OB_URL()}/rest/v1/research_notifications?class=eq.${e(cls)}&subject=eq.${e(subject)}&slug=is.null&entity=is.null`, {
      method: "PATCH", headers: { "content-type": "application/json", prefer: "return=minimal", ...restAuth() },
      body: JSON.stringify({ error: err }), signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) console.error(`[notify] the notice keeps an earlier error (${r.status})`);
  } catch (x) {
    console.error(`[notify] the notice keeps an earlier error (${x?.message || x})`);
  }
}

// A long-lived caller (the wiki-service) releases the per-process dedupe of
// one notification when the condition it reported is over, so the NEXT
// occurrence is notified (rw-p1a-render attempt 4: one per database outage).
export function forgetNotification({ cls, subject, slug = null, entity = null }) {
  return _posted.delete([cls, subject, slug ?? "", entity ?? ""].join("\u001f"));
}

export function _resetNotifyForTests() {
  _posted.clear();
  _rpcMissing = false;
}

// rw-rest-door-auth: the REST door (openbrain-rest -> PostgREST) refuses a request that does not carry this caller's own
// token - a JWT minted per caller whose role holds only what the caller uses. OPEN_BRAIN_REST_TOKEN, or
// OPEN_BRAIN_SERVICE_KEY (the name the wiki compile hands its child scripts). No token = no header = 401 at the door.
function restAuth() {
  const t = String(process.env.OPEN_BRAIN_REST_TOKEN || process.env.OPEN_BRAIN_SERVICE_KEY || "").trim();
  return t && t !== "local-trust" ? { authorization: `Bearer ${t}` } : {};
}
