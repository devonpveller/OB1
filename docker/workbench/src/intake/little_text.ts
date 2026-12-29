// "Little text could be read" (rw-imports-any-place): a finished import under this many characters says so on its row.
// MEASURED: see findings/rw-imports-any-place.md, section 3.
export const LITTLE_TEXT_CHARS = 500;

// The number of characters that could be READ, when that is little; null otherwise. `c` is an SQL expression: the stored text. The extractor writes
// "<!-- page N -->" before every page of a PDF (../extract/app.py), so a scan of many pages is a long text with nothing in it: the marks do not count,
// and a run of white space counts as one character. A text is unpacked only when it can be little: a short one, or a PDF of at most 64 KB (more
// than 2,000 empty pages), and of a PDF only the first 4,000 characters unless those hold little too.
const read = (c: string) => `char_length(btrim(regexp_replace(${c}, '([[:space:]]|<!-- page [0-9]+ -->)+', ' ', 'g')))`;
export const littleText = (c: string) =>
  `CASE WHEN octet_length(${c}) <= ${LITTLE_TEXT_CHARS * 4} THEN CASE WHEN ${read(c)} < ${LITTLE_TEXT_CHARS} THEN ${read(c)} END
    WHEN octet_length(${c}) > 65536 OR left(${c}, 15) <> '<!-- page 1 -->' THEN NULL
    WHEN ${read(`left(${c}, 4000)`)} >= ${LITTLE_TEXT_CHARS} THEN NULL
    WHEN ${read(c)} < ${LITTLE_TEXT_CHARS} THEN ${read(c)} END`;
