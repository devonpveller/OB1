// What "Show details" may hold (rwr-research-fid fix round 1, F2/F3). A `Details` can be made ONLY from a status number, a known refusal code
// or a string literal in the source, so a response body, a question, a title or an id cannot be passed by accident: a plain string does not type-check.
declare const brand: unique symbol;
export type Details = string & { readonly [brand]: true };
const make = (s: string): Details => s as Details;

/** the status line: a number the server answered, or the fixed words when there was no answer */
export const statusDetails = (status: number | null | undefined): Details =>
  make(typeof status === "number" && Number.isInteger(status) && status >= 100 && status < 600 ? `The server answered ${status}.` : "The server did not give an answer this screen could read.");

/** a literal written in the source (a type that is not a literal string is refused by the compiler) */
export const literalDetails = <T extends string>(text: string extends T ? never : T): Details => make(text);

/** the research-service boundary's Refusal enum (integrations/research-service/boundary.ts) plus the one code the start door adds */
export const REFUSAL_CODES: readonly string[] = ["no_owner", "no_public_evidence", "no_candidate_passed", "identity_token", "link_not_public", "link_lookup_failed", "empty", "community_link_in_credible_run"];
/** a known code is shown as it is; anything else is the fixed word "refused" */
export const refusalDetails = (code: string | null | undefined): Details => make("reason: " + (code && REFUSAL_CODES.includes(code) ? code : "refused"));
