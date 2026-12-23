// What a link or an image may point at, and what a code block's language may be: the rules the cleaning
// (markdown.ts) and the last check on the MD export (pandoc_tree.ts) share. PURE, no parser loaded. Moved here
// unchanged from markdown.ts by rw-md-fence-linebreaks.
import { UNSAFE_SCHEME_TEXT } from "./schemes.ts";

// An inline image pandoc may be given: a raster by its declared type, and nothing but base64 after it.
export const INLINE_IMAGE = /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]*$/i;

// A code block's info string that is a plain language name (anything else is cut, or refused).
export const LANG = /^[A-Za-z0-9_+#.-]{1,40}$/;

// The target as a browser would read it: entities, backslash escapes and the whitespace/control
// characters browsers ignore are undone, lower-cased.
export function normaliseTarget(dest: string): string {
  return dest.trim().replace(/^<|>$/g, "")
    .replace(/&#x([0-9a-f]+);?/gi, (_m, h) => String.fromCodePoint(Math.min(parseInt(h, 16) || 0x20, 0x10ffff)))
    .replace(/&#([0-9]+);?/g, (_m, n) => String.fromCodePoint(Math.min(Number(n) || 0x20, 0x10ffff)))
    .replace(/&(colon|tab|newline|nbsp|amp);?/gi, (_m, n) => ({ colon: ":", tab: "\t", newline: "\n", nbsp: " ", amp: "&" })[(n as string).toLowerCase()]!)
    .replace(/\\([!-/:-@[-`{-~])/g, "$1")
    .replace(/[\u0000-\u0020\u007f-\u00a0\u00ad\u200b-\u200f\u2028\u2029\u2060\ufeff]/g, "")
    .toLowerCase();
}

// What a READER of the written file may be given (pandoc_tree.ts): a target the export keeps, or one that begins
// with `[`. A scheme begins with a letter, so such a target is a path to every browser whatever follows; it is
// what a reader without footnotes makes of the footnote `[^1]: [Smith](https://..)`, a link definition.
export const readTarget = (dest: string, image = false): boolean =>
  safeTarget(dest, image) || (normaliseTarget(dest).startsWith("[") && !UNSAFE_SCHEME_TEXT.test(normaliseTarget(dest)));

// The one link a reader makes by itself whose target the export does not keep: gfm links a bare `ftp://..` (its others
// are http(s) and mail). It can run nothing, and the text is the address, so what is read is what is seen. Only such
// a link: one a person wrote is judged by safeTarget, and no other scheme is on this list.
export function selfMadeLink(text: string, target: string): boolean {
  if (!/^ftp:\/\/[^\s<]+$/i.test(target)) return false; // (the reader takes in everything up to a space or `<`)
  try {
    return decodeURIComponent(target) === decodeURIComponent(text);
  } catch {
    return target === text;
  }
}

// A target the export keeps: http(s) or mailto; a fragment; a relative path that cannot be read as
// a scheme or an entity (no `:` before the first `/`, `?` or `#`, no `&`, no backslash); and, for an
// image only, an inline raster image.
export function safeTarget(dest: string, image = false): boolean {
  if (typeof dest !== "string") return false;
  const d = normaliseTarget(dest);
  if (UNSAFE_SCHEME_TEXT.test(d)) return false; // also inside an http(s) URL: the text checks would refuse it
  if (/^(https?:\/\/|mailto:)/.test(d)) return /^(https?:\/\/[^\s]|mailto:[^\s])/.test(d) || d === "";
  if (image && /^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=]*$/i.test(d)) return true;
  if (/[&\\]/.test(d)) return false;
  const head = d.split(/[/?#]/)[0];
  return !head.includes(":");
}
