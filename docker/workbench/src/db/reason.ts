// The text a log line may carry about a database failure: the driver's message and its code, nothing else. Secrets are removed before the text is cut to a
// log-line length. No import of the workbench (the upload store's worker uses it too and must not load config.ts or the main pool).
// (Moved from start_wait.ts in rw-upload-pool-reconnect; start_wait.ts keeps its `reasonOf` with the configured password as the default secret.)
export function reasonText(e: unknown, secrets: string[]): string {
  const err = e as { message?: unknown; code?: unknown; fields?: { code?: unknown } };
  const code = String(err?.fields?.code ?? err?.code ?? "");
  let msg = String(err?.message ?? e ?? "unknown error").replace(/\s+/g, " ");
  for (const s of secrets) if (s) msg = msg.split(s).join("***");
  msg = msg.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "<url removed>").replace(/\b(password|passwd|pwd)\s*[=:]\s*\S+/gi, "$1=***");
  const text = `${code && code !== "undefined" ? code + ": " : ""}${msg}`;
  return text.length > 200 ? text.slice(0, 200) + "..." : text;
}
