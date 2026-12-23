// The common English words (rw-research-text-check). lexicon.ts is a byte-for-byte copy of the idea gate's list
// (integrations/research-service/boundary-lexicon.ts; SCOWL, its notice in the file and in THIRD-PARTY-NOTICES.md): the two
// services are separate images, so the list is copied, and textcheck_test.ts fails when the copies differ.
import { LEXICON_WORDS } from "./lexicon.ts";

let cache: ReadonlySet<string> | null = null;
export function words(): ReadonlySet<string> {
  return cache ??= new Set(LEXICON_WORDS.replace(/\r/g, "").split("\n"));
}
