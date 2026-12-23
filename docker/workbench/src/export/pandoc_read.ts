// What pandoc's own reader makes of the text it is about to convert (rw-export-no-fetch, the second layer).
// The cleaning (markdown.ts) is meant to leave no image but the prepared ones; this does not rely on it: pandoc
// PARSES the prepared text, in the input format of the conversion and with the metadata file, and every image it
// found must be one the export prepared (exactly that name) or an inline raster. Raw markup, which the input
// format has off, is refused too. Anything but a complete, readable answer is a refusal.
//
// D9 rule 4 (no JSON-AST round trip): this is the one file that asks pandoc for its parsed form. It is only READ,
// and only for a yes or no: nothing of it reaches the output, and nothing is ever handed back to pandoc. It runs
// with --sandbox: pandoc itself reads nothing but the files named here and has no network.
export const MAX_TREE_BYTES = 128 * 1024 * 1024; // the densest 1 MB note measured makes about 13 MB
export const INLINE_IMAGE = /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]*$/i;

export const treeArgs = (dir: string, from: string) =>
  ["--sandbox", "--from", from, "--to=json", "--metadata-file", `${dir}/meta.json`, "--output", `${dir}/tree.json`, `${dir}/in.md`];

// The first image (or raw markup) the export did not prepare, or null. Throws when the form is not one pandoc writes.
export function unpreparedImage(json: string, prepared: Set<string>): string | null {
  const doc = JSON.parse(json);
  if (!Array.isArray(doc?.["pandoc-api-version"]) || !Array.isArray(doc.blocks) || !doc.meta || typeof doc.meta !== "object") throw new Error("not pandoc's form");
  const todo: unknown[] = [doc.meta, doc.blocks];
  while (todo.length) {
    const v = todo.pop();
    if (!v || typeof v !== "object") continue;
    const { t, c } = v as { t?: string; c?: unknown[] };
    if (t === "RawInline" || t === "RawBlock") return "raw markup";
    if (t === "Image") {
      const target = (c?.[2] as unknown[] | undefined)?.[0];
      if (typeof target !== "string") throw new Error("an image without a target");
      if (!prepared.has(target) && !INLINE_IMAGE.test(target)) return target;
    }
    for (const x of Object.values(v)) todo.push(x);
  }
  return null;
}

// A target as pandoc's reader gives it back (its escapeURI): what the MD and TXT exports, which open no image, keep.
export const asPandocReads = (target: string) => target.replace(/[\s<>|"{}[\]^`]/gu, encodeURIComponent);
