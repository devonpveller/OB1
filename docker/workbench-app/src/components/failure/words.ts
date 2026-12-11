// rwr-fix-link (review F1): the card's own sentences are `Words`, and the only ways to make Words are
//   words("a string literal")                      - the type refuses any string that is not a literal (a server's `error`, a template with a
//                                                    runtime part, a concatenation): tsc fails the build, the image build runs tsc;
//   wordsTable({ code: words("...") }, fallback)   - a fixed code-to-sentence table: the code picks a sentence, it is never printed.
// A service's text has exactly one way in: the card's `details`, which goes through the allow-list in failure-data.ts.
// Chosen over "the card takes a code": 15 adopters each have their own codes and sentences, and a code map inside the card would be one file
// every item edits; with Words each screen keeps its sentences with its screen and the card stays small.
declare const brand: unique symbol;
export type Words = string & { readonly [brand]: true };
type OnlyLiteral<S extends string> = {} extends Record<S, 1> ? never : unknown; // a wide string or a template pattern is not a literal

export function words<S extends string>(s: S & OnlyLiteral<S>): Words {
  return s as unknown as Words;
}

export function wordsTable(table: Readonly<Record<string, Words>>, fallback: Words): (code: string) => Words {
  return (code) => (typeof code === "string" && Object.prototype.hasOwnProperty.call(table, code) ? table[code] : fallback);
}
