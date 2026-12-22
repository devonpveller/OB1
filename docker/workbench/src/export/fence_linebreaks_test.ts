// deno test --allow-all src/export/fence_linebreaks_test.ts - rw-md-fence-linebreaks (V13): the MD
// output check's fenced-div pass (markdown.ts markdownOffence) refuses an opening fence that carries
// active attributes WHATEVER character a line holds. The pass used to split on LF only and test a
// line with a pattern ending in `(.*)$`; `.` does not match CR, U+2028 or U+2029, so a line holding
// one was never reported (CRLF - what pandoc writes on Windows - passed). Two readers matter and
// they disagree on a bare CR: CommonMark (micromark here) ends a line at LF, CR and CRLF, pandoc
// reads CRLF as one break and DELETES a lone CR (so `:\r:: {onclick=..}` is a fence for pandoc).
// The table is the anchor's: each character at the line end and inside the attribute, with LF as the
// control. FL-5 shows the first layer (schemes.ts noColonRuns) on its own.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { markdownOffence } from "./markdown.ts";
import { render, RenderFailed, type FormatDef, type RenderInput, type StyleDef } from "./render.ts";
import { fxEntries } from "./registry_fixtures.ts";
import { fixtureId, fixtureRefs } from "./test_fixtures.ts";
import { OutputRejected } from "./verify.ts";
import { secretIn } from "./credentials.ts";

const CHARS: Record<string, string> = {
  LF: "\n", CRLF: "\r\n", CR: "\r", LS: "\u2028", PS: "\u2029", NEL: "\u0085", FF: "\f", VT: "\v",
};
const EVIL = 'onclick="EVIL()"';
// [name, markdown, must be refused]. An ACTIVE row is one pandoc 3.11 turns into a <div> carrying the
// on* attribute (checked by hand with `pandoc -f markdown -t html` and again in FL-4); the rest are
// refused all the same, since the pass refuses any fence whose attributes are not the inert few.
const rows = (): [string, string][] => {
  const out: [string, string][] = [];
  for (const [n, c] of Object.entries(CHARS)) {
    out.push([`${n} at the line end`, `para\n\n::: {.a ${EVIL}}${c}text\n\n:::\n`]);
    out.push([`${n} inside the attribute (between words)`, `para\n\n::: {.a${c}${EVIL}}\ntext\n\n:::\n`]);
    out.push([`${n} inside the attribute name`, `para\n\n::: {on${c}click="EVIL()"}\ntext\n\n:::\n`]);
    out.push([`${n} before the fence`, `para\n\n${c}::: {${EVIL}}\ntext\n\n:::\n`]);
  }
  // the colons split by a CR (pandoc deletes it, CommonMark reads two lines)
  out.push(["CR inside the colon run", `para\n\n:\r:: {${EVIL}}\ntext\n\n:::\n`]);
  out.push(["CR between a bare fence and its braces", `para\n\n:::\r{${EVIL}}\ntext\n\n:::\n`]);
  out.push(["CRLF file, whole document", `para\r\n\r\n::: {${EVIL}}\r\ntext\r\n\r\n:::\r\n`]);
  return out;
};

Deno.test("FL-1: the table - an attribute-carrying fenced div is refused under every line-break character", () => {
  const missed: string[] = [];
  for (const [name, md] of rows()) if (markdownOffence(md) === null) missed.push(name);
  assertEquals(missed, [], `accepted by markdownOffence:\n${missed.join("\n")}`);
});

Deno.test("FL-2: pandoc's own inert reference divs are still accepted under LF and CRLF", () => {
  const refs = [
    '::: {#refs .references .csl-bib-body entry-spacing="0" line-spacing="2"}',
    '::: {#ref-a .csl-entry}',
    '::: csl-entry',
    ":::",
    ":::::",
    "::::: {.a}",
    "::: {.a} :::",
  ];
  for (const eol of ["\n", "\r\n"]) {
    const md = `para${eol}${eol}${refs.join(eol + "text" + eol)}${eol}`;
    assertEquals(markdownOffence(md), null, JSON.stringify(md));
  }
  // a line-break character that is only whitespace after a closing fence changes nothing
  assertEquals(markdownOffence("para\n\n::: {.a}\ntext\n\n:::\r\n"), null);
});

Deno.test("FL-3: the line numbers follow the parser - a fence inside a code block is ignored, with CRLF, CR and LF", () => {
  for (const eol of ["\n", "\r\n", "\r"]) {
    const code = ["para", "", "```", `::: {${EVIL}}`, "```", "", "after"].join(eol) + eol;
    assertEquals(markdownOffence(code), null, `fenced code, ${JSON.stringify(eol)}`);
    const indented = ["para", "", `    ::: {${EVIL}}`, "", "after"].join(eol) + eol;
    assertEquals(markdownOffence(indented), null, `indented code, ${JSON.stringify(eol)}`);
    // ... and the same fence once the block is closed IS found
    const after = ["para", "", "```", "x", "```", "", `::: {${EVIL}}`, "t", "", ":::"].join(eol) + eol;
    assert(markdownOffence(after)?.startsWith("a fenced div"), `after the block, ${JSON.stringify(eol)}: ${markdownOffence(after)}`);
  }
  // a block of code made of CR-ended lines: the parser counts each CR as a line
  const crCode = "para\r\r```\r:::\r::: {" + EVIL + "}\r```\r\r::: {" + EVIL + "}\r";
  assert(markdownOffence(crCode)?.startsWith("a fenced div"), String(markdownOffence(crCode)));
  // a code line that pandoc joins to the next (its CR is deleted) is still code: nothing is reported
  const CRc = String.fromCharCode(13);
  const joinedCode = ["para", "", "```", "::: {" + EVIL + "}" + CRc + "more", "```", ""].join("\n");
  assertEquals(markdownOffence(joinedCode), null, JSON.stringify(joinedCode));
});

Deno.test("FL-4: the character classes against pandoc itself - which break a reader sees", async () => {
  const pandoc = async (md: string) => {
    const p = new Deno.Command("pandoc", { args: ["-f", "markdown", "-t", "html"], stdin: "piped", stdout: "piped", stderr: "piped" }).spawn();
    const w = p.stdin.getWriter();
    await w.write(new TextEncoder().encode(md));
    await w.close();
    return new TextDecoder().decode((await p.output()).stdout);
  };
  // an attribute of its own, not text inside a quoted value (pandoc keeps a class named `{.a onclick=..}` inert)
  const active = (h: string) => /<div(?:[^>"]|"[^"]*")*\sonclick=/i.test(h);
  // every row pandoc opens as an active div MUST be refused; and the set is what the notes say
  const opened: string[] = [];
  for (const [name, md] of rows()) {
    if (active(await pandoc(md))) {
      opened.push(name);
      assert(markdownOffence(md) !== null, `pandoc opens an active div but markdownOffence accepts: ${name}`);
    }
  }
  assert(opened.includes("LF at the line end") && opened.includes("CRLF at the line end") && opened.includes("CR before the fence"), opened.join("|"));
  assert(opened.includes("CR inside the colon run"), "pandoc deletes a lone CR: ':\r::' is a fence for it");
});

// FL-5 (the first layer, shown separately): a note holding `::: {onclick=..}` with each character is
// exported through the real path (prepareDocument -> pandoc -> output verification) as MD, and the
// result - if one is served - read back by pandoc never carries a div with an event attribute.
const CSL_DIR = new URL("../../csl", import.meta.url).pathname;
const fmt = (k: string) => ({ key: k, ...fxEntries("export_formats").find((e) => e.key === k)!.definition }) as FormatDef;
const style = (k: string) => ({ key: k, ...fxEntries("citation_styles").find((e) => e.key === k)!.definition }) as StyleDef;
const input = (md: string): RenderInput => ({ md, refs: fixtureRefs(1), format: fmt("md"), style: style("ieee"), cslDir: CSL_DIR, wrapNone: true });
const cite1 = `[[source/${fixtureId(1)}|s]]`;
const FL5: [string, string][] = [];
for (const [n, c] of Object.entries(CHARS)) {
  FL5.push([`${n} at the line end`, `::: {.a ${EVIL}}${c}text\n\n:::`]);
  FL5.push([`${n} inside the attribute`, `::: {.a${c}${EVIL}}\ntext\n\n:::`]);
  FL5.push([`${n} inside the colon run`, `:${c}:: {${EVIL}}\ntext\n\n:::`]);
  FL5.push([`${n} after two colons`, `::${c}: {${EVIL}}\ntext\n\n:::`]);
  FL5.push([`${n} between a bare fence and its braces`, `:::${c}{${EVIL}}\ntext\n\n:::`]);
}
FL5.push(["CRLF whole note", `::: {${EVIL}}\r\ntext\r\n\r\n:::`]);
const readBack = async (md: string) => {
  const p = new Deno.Command("pandoc", { args: ["-f", "markdown", "-t", "html"], stdin: "piped", stdout: "piped", stderr: "piped" }).spawn();
  const w = p.stdin.getWriter();
  await w.write(new TextEncoder().encode(md));
  await w.close();
  return new TextDecoder().decode((await p.output()).stdout);
};
Deno.test("FL-5: the first layer - a note with an active fence and each character, exported through the real path, never yields an active div", async () => {
  const report: string[] = [];
  for (const [name, body] of FL5) {
    let served: string | null = null, how = "";
    try {
      served = new TextDecoder().decode((await render(input(`# P\n\nBody ${cite1}.\n\n${body}\n`))).bytes);
      how = "served";
    } catch (e) {
      assert(e instanceof OutputRejected || e instanceof RenderFailed, `${name}: ${e}`);
      how = `refused (${(e as OutputRejected).code ?? "render"}: ${(e as Error).message.slice(0, 90)})`;
    }
    if (served !== null) {
      const html = await readBack(served);
      assert(!/<[^>]*\son[a-z]+=/i.test(html), `${name}: pandoc reads the served MD as an active div:\n${served}\n${html}`);
      assertEquals(markdownOffence(served), null, `${name}: a served MD the output check would refuse`);
      how += ` (${/<div/.test(html) ? "a div" : "no div"} on read-back)`;
    }
    report.push(`${name}: ${how}`);
  }
  console.log("FL-5 first layer (real path, md):\n" + report.join("\n"));
});

// FL-5b: the same first layer without the style-integrity step (which fails on a Windows host, a known
// path-separator defect fixed by another item): prepareDocument's cleaned markdown is what pandoc is
// handed. Read back by pandoc, no div carries an event attribute, and written with the MD format's
// own writer options it passes the output check.
Deno.test("FL-5b: the first layer on the prepared markdown - no active div for any character, and the written MD passes the second layer", async () => {
  const { prepareDocument } = await import("./render.ts");
  const f = fmt("md");
  const report: string[] = [];
  for (const [name, body] of FL5) {
    const prepared = prepareDocument(`# P\n\nBody ${cite1}.\n\n${body}\n`, fixtureRefs(1), f);
    const html = await readBack(prepared.markdown);
    const active = /<[^>]*\son[a-z]+=/i.test(html);
    const written = await (async () => {
      const p = new Deno.Command("pandoc", { args: ["-f", "markdown", "-t", f.pandoc_to as string], stdin: "piped", stdout: "piped", stderr: "piped" }).spawn();
      const w = p.stdin.getWriter();
      await w.write(new TextEncoder().encode(prepared.markdown));
      await w.close();
      return new TextDecoder().decode((await p.output()).stdout);
    })();
    // the second layer: a written MD that holds an active fence is REFUSED (the export fails, nothing is
    // served); one it passes must read back with no active div. Never: passed and active.
    const refused = markdownOffence(written);
    const writtenActive = /<[^>]*\son[a-z]+=/i.test(await readBack(written));
    report.push(`${name}: prepared md ${active ? "ACTIVE DIV" : /<div/.test(html) ? "a div, no event attribute" : "no div"}; written md ${refused === null ? "passes" : "REFUSED by the output check"}${writtenActive ? ", reads back ACTIVE" : ""}`);
    assert(!active, `${name}: the prepared markdown reads back as an active div:\n${JSON.stringify(prepared.markdown)}\n${html}`);
    assert(refused !== null || !writtenActive, `${name}: a written MD the output check passes reads back as an active div: ${JSON.stringify(written)}`);
  }
  console.log("FL-5b first layer (prepareDocument, md):\n" + report.join("\n"));
});

// FL-6: the credential check (credentials.ts secretIn) and the same characters. Its views end in
// "letters and digits only", and none of its patterns uses `.` to reach a line's end (the tag, attribute
// and comment patterns use negated classes or [\s\S]), so a secret split by, or beside, a line-break
// character is still found. The row is the proof, for the key and for the mailto.
Deno.test("FL-6: a configured secret split by, or next to, any line-break character is still found", () => {
  const KEY = "fl6synth-key-0f1e2d3c4b5a", MAIL = "fl6-synthmail@example.invalid";
  const missed: string[] = [];
  for (const [n, c] of Object.entries(CHARS)) {
    for (const [what, secret] of [["key", KEY], ["mailto", MAIL]]) {
      const forms: Record<string, string> = {
        "split in the middle": `see ${secret.slice(0, 9)}${c}${secret.slice(9)} here`,
        "split after the first character": `${secret[0]}${c}${secret.slice(1)}`,
        "split before the last character": `${secret.slice(0, -1)}${c}${secret.slice(-1)}`,
        "split at every third character": secret.replace(/(.{3})/g, "$1" + c),
        "after the secret": `${secret}${c}tail`,
        "before the secret": `head${c}${secret}`,
        "in a quote block, split": `> ${secret.slice(0, 7)}${c}> ${secret.slice(7)}`,
        "inside an attribute": `<a title="${secret.slice(0, 5)}${c}${secret.slice(5)}">x</a>`,
      };
      for (const [form, text] of Object.entries(forms)) if (secretIn(text, [KEY, MAIL]) === null) missed.push(`${what}, ${n}, ${form}`);
    }
  }
  assertEquals(missed, [], `not found:\n${missed.join("\n")}`);
});
