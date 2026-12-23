// The server's text check and its rule at the three doors, for the app's tests and labs (rw-research-text-check). The rule is the
// real one's (docker/workbench/src/textcheck/rule.ts, routes.ts): the same codes, statuses and sentences, compared with that file by
// test/text-check-words.test.ts. WHAT is private is not the real rules: only the invented details planted here, so a screen test
// never depends on a pattern.
export const PLANTED = [
  ["Marisol Featherstone", "name", "a person"], ["Mrs Okonkwo", "name", "a person"], ["Chloe Marchetti", "name", "a person"],
  ["14 Elm Street", "address", "an address"], ["9 Orchard Way", "address", "an address"], ["62704", "postcode", "a postcode"],
  ["marisol@example.com", "email", "an e-mail address"], ["+44 7700 900123", "phone", "a phone number"],
];
export const RESEARCH_CAP = 1000, MAX_TEXT = 10000, MAX_TEXTS = 50, MAX_SHOWN = 2000;
export const NOT_REVIEWED = "Nothing was started. This page is out of date: reload it, then try again.";
export const NEEDS_LOOK = "Nothing was started. This text holds something that looks private, so look at it first.";
// one way to write a text (rule.ts sameWords): what makes two starts the same research, with the person and the place
export const sameWords = (t) => String(t).replace(/\r\n?/g, "\n").trim();

export function partsOf(text) {
  const out = [];
  for (const [detail, kind, word] of PLANTED) {
    for (let at = text.indexOf(detail); at >= 0; at = text.indexOf(detail, at + detail.length)) out.push({ start: at, end: at + detail.length, kind, word });
  }
  return out.sort((a, b) => a.start - b.start);
}
const inCut = (text, cut) => partsOf(text).filter((p) => cut === undefined || p.start < cut);

/** POST /workbench/text-check */
export function textCheck(body) {
  const no = (status) => ({ status, body: { error: "the text could not be checked", code: "text_not_checked" } });
  if (!body || !["document", "gaps", "chat"].includes(String(body.from)) || !Array.isArray(body.texts) || !body.texts.length) return no(400);
  if (body.texts.length > MAX_TEXTS || body.texts.some((t) => typeof t !== "string" || t.length > MAX_TEXT)) return no(422);
  return { status: 200, body: { items: body.texts.map((t) => ({ parts: inCut(t, body.from === "document" ? RESEARCH_CAP : undefined) })) } };
}

/** The refusal of a start, or null. `texts`: what the server would check. */
export function reviewRefusal(review, texts, { typed = false, cut } = {}) {
  const ok = review && (review.state === "checked" || review.state === "shown" || (typed && review.state === "typed"));
  if (!ok) return { status: 409, body: { error: NOT_REVIEWED, code: "text_not_reviewed" } };
  if (review.state === "checked" && texts.some((t) => inCut(t, cut).length)) return { status: 409, body: { error: NEEDS_LOOK, code: "text_needs_look" } };
  return null;
}
