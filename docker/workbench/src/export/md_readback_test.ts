// deno test --allow-all src/export/md_readback_test.ts - rw-md-fence-linebreaks, after two rounds of
// pattern fixes were beaten: the MD export's last check reads the served bytes with pandoc's own readers
// and walks the parsed document (pandoc_read.ts, pandoc_tree.ts); the cleaning guards text after dropped and
// replaced nodes are resolved (markdown.ts joinText, schemes.ts noAttrOpen). Needs pandoc 3.11 on PATH.
//   RB-1  the notes that were served active, through the real render(): served, inert, their text kept
//   RB-2  the last layer ALONE: the bytes the base served for them are refused
//   RB-3  the first layer ALONE: every place the cleaning drops or replaces a node, no check on the way
//   RB-4  raw text, every construct that takes attributes x break x container: whatever a reader makes active
//         the last layer refuses
//   RB-5  the walker, rule by rule: attributes, raw nodes, targets, metadata, unknown kinds and shapes
//   RB-6  pandoc missing, failing, hanging, flooding, answering rubbish: refused, and killed
//   RB-7  the bytes checked are the bytes served
//   RB-8  the generator (test 1's, extended), fixed seed: no note is served that reads back active
//   RB-9  ordinary notes: the same bytes as before the change, and none refused
//   RB-10 each entry of the allow-list is needed by a real export
//   RB-12 a reference's fields; RB-13 a lone CR is a line break
//   RB-14 maths for a reader that has none; RB-15 one-word footnotes for a reader that has none; RB-16 code
//         and maths samples in every container, wrapped and not: what each reader takes for code
//   RB-17 the five families of round 4 (HTML in maths; a backtick in maths; a footnote that begins with code; an
//         address before an escape or before code) and ordinary notes shaped like them; RB-18 the first refusal
//         stops the other readers; RB-19 backslashes in text
//   RB-23, 24 what is changed in maths, form by form; RB-25 no lost character; RB-26 targets that begin with `[`
//   RB-27, 28, 29 carets: escaped text stays text for pandoc's reader, nothing is fetched or embedded; a bare ftp address
//   RB-31 the reading's scratch folder is removed in every case
//   RB-30 a backslash in an alt text and in a reference's fields
//   RB-20 the joiner after a brace, form by form; RB-21 large files are read back; RB-22 the allow-list's patterns
//   RB-11 the budget: one for the export, spent by the read-back too; never two exports' readers at once
//
// RB-3, RB-4, RB-8 and RB-9 read thousands of documents. They use `pandoc server`, the same binary: ONE
// process, each document parsed and written ALONE (POST /batch), so nothing in one note can close, open or
// define anything in another, as joining them in one file would. RB-8 keeps that honest: a sample of its
// notes also goes through the real render(), which must give the same bytes and the same answer.
import { assert, assertEquals, assertMatch, assertRejects } from "jsr:@std/assert@1";
import { sharedPool } from "./judge_pool.ts";
import { markdownOffence } from "./markdown.ts";
import { readArgs, readBack, READERS } from "./pandoc_read.ts";
import { ALLOWED, treeOffence, Unreadable } from "./pandoc_tree.ts";
import { prepareDocument, type Prepared } from "./prepare.ts";
import { fxEntries } from "./registry_fixtures.ts";
import { closeParserPool, type FormatDef, INPUT_FORMAT, render, RenderFailed, type RenderInput, type StyleDef } from "./render.ts";
import { cjkDocument, fixtureId, fixtureRefs, numberedDocument, parityDocument } from "./test_fixtures.ts";
import { Budget, OutputRejected, READ_LIMIT_MS, VERIFY_BUDGET, verifyMarkdown, verifyOutput } from "./verify.ts";
import { zipEntries } from "./zip_read.ts";

const CSL_DIR = new URL("../../csl", import.meta.url).pathname;
const fmt = (k: string) => ({ key: k, ...fxEntries("export_formats").find((e) => e.key === k)!.definition }) as FormatDef;
const style = (k: string) => ({ key: k, ...fxEntries("citation_styles").find((e) => e.key === k)!.definition }) as StyleDef;
const input = (md: string, extra: Partial<RenderInput> = {}): RenderInput =>
  ({ md, refs: fixtureRefs(1), format: fmt("md"), style: style("ieee"), cslDir: CSL_DIR, wrapNone: true, ...extra });
const cite1 = `[[source/${fixtureId(1)}|s]]`;
const NOTE = (body: string) => `# P\n\nBody ${cite1}.\n\n${body}\n`;
const dec = (b: Uint8Array) => new TextDecoder().decode(b);
const enc = (s: string) => new TextEncoder().encode(s);
const WJ = "\u2060";

// ── pandoc, one document at a time ───────────────────────────────────────────────────────────────
const FAILED = "<pandoc failed>"; // no output of pandoc's: a document it answered with an error, or never answered
class Server {
  private constructor(private child: Deno.ChildProcess, private url: string) {}
  static async start(): Promise<Server> {
    const l = Deno.listen({ hostname: "127.0.0.1", port: 0 });
    const port = (l.addr as Deno.NetAddr).port;
    l.close();
    const child = new Deno.Command("pandoc", { args: ["server", "--port", String(port), "--timeout", "40"], stdin: "null", stdout: "null", stderr: "null" }).spawn();
    const s = new Server(child, `http://127.0.0.1:${port}/`);
    for (let i = 0;; i++) {
      try {
        await (await fetch(s.url + "version")).text();
        return s;
      } catch (e) {
        if (i > 200) throw e;
        await new Promise((r) => setTimeout(r, 50));
      }
    }
  }
  async batch(reqs: Record<string, unknown>[]): Promise<string[]> {
    const out: string[] = [];
    for (let i = 0; i < reqs.length; i += 100) out.push(...await this.some(reqs.slice(i, i + 100)));
    return out;
  }
  // A batch in which one document never ends gets no answer (the server's time limit): it is halved until
  // that document is alone, and that one has FAILED - as in the product, where it is stopped and refused.
  private async some(reqs: Record<string, unknown>[]): Promise<string[]> {
    let got: { output?: string; error?: string }[] | null = null;
    try {
      const r = await fetch(this.url + "batch", { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(reqs) });
      got = JSON.parse(await r.text());
    } catch { /* no answer */ }
    if (Array.isArray(got) && got.length === reqs.length) return got.map((g) => g.error !== undefined ? FAILED : g.output!);
    if (reqs.length === 1) return [FAILED];
    const h = reqs.length >> 1;
    return [...await this.some(reqs.slice(0, h)), ...await this.some(reqs.slice(h))];
  }
  async stop() {
    this.child.kill("SIGKILL");
    await this.child.status;
  }
}
const SERVERS = 3;
async function withPandoc<T>(f: (batch: (reqs: Record<string, unknown>[]) => Promise<string[]>) => Promise<T>): Promise<T> {
  const all = await Promise.all(Array.from({ length: SERVERS }, () => Server.start()));
  try {
    return await f(async (reqs) => {
      const n = Math.ceil(reqs.length / SERVERS) || 1;
      return (await Promise.all(all.map((s, i) => s.batch(reqs.slice(i * n, (i + 1) * n))))).flat();
    });
  } finally {
    await Promise.all(all.map((s) => s.stop()));
  }
}
const b64 = (s: string) => btoa(Array.from(enc(s), (c) => String.fromCharCode(c)).join(""));
const STYLES: Record<string, string> = {};
// the writing step of render(), as a server request (one difference it has no setting for: RB-8, `wide`): its input format, writer, style, references, metadata
export function writing(p: Prepared, st = "ieee", wrap: "none" | "auto" = "none") {
  STYLES[st] ??= b64(Deno.readTextFileSync(new URL(`../../csl/${style(st).file}`, import.meta.url)));
  const cite = (k: string) => ({ t: "Cite", c: [[{ citationId: k, citationPrefix: [], citationSuffix: [], citationMode: { t: "AuthorInText" }, citationNoteNum: 0, citationHash: 0 }], [{ t: "Str", c: `@${k}` }]] });
  const metadata = Object.fromEntries(Object.entries(p.metadata).filter(([k]) => k !== "title").map(([k, v]) => [k,
    typeof v === "boolean" ? { t: "MetaBool", c: v } : k === "nocite" ? { t: "MetaInlines", c: String(v).split(" ").map((x) => cite(x.slice(1))) } : { t: "MetaString", c: String(v) }]));
  return {
    text: p.markdown, from: INPUT_FORMAT, to: fmt("md").pandoc_to, wrap, citeproc: true, csl: "s.csl", bibliography: ["r.json"], metadata,
    files: { "s.csl": STYLES[st], "r.json": b64(JSON.stringify(p.references)) },
  };
}
const readerFormat = (r: typeof READERS[number]) => readArgs(r).find((a) => a.startsWith("--from="))!.slice(7);
// the last layer's verdict on each text (the walker on what each reader parsed)
export async function verdicts(batch: (r: Record<string, unknown>[]) => Promise<string[]>, texts: string[]): Promise<(string | null)[]> {
  const per = await Promise.all(READERS.map((r) => batch(texts.map((text) => ({ text, from: readerFormat(r), to: "json" })))));
  return texts.map((_t, i) => per.map((p) => p[i] === FAILED ? "pandoc failed" : treeOffence(JSON.parse(p[i]))).find((o) => o) ?? null);
}

// ── the oracle, independent of the walker: the HTML a reader makes of it ─────────────────────────
// An event attribute, a script-like element, or a script target, outside quoted attribute values.
// READERS is the contract (pandoc_read.ts). markdown_mmd is asked too; the two old dialects, which know no `\<`
// escape, are asked and counted apart (OLD). None of those three is covered.
const ORACLES = [...READERS, "markdown_mmd"];
const OLD = ["markdown_strict", "markdown_phpextra"];
const plain = (s: string) => s.replace(/&#x([0-9a-f]+);?/gi, (_m, h) => String.fromCodePoint(parseInt(h, 16) & 0xffff)).replace(/&#([0-9]+);?/g, (_m, n) => String.fromCodePoint(Number(n) & 0xffff)).replace(/&colon;/gi, ":");
export function active(html: string): string | null {
  for (const t of html.matchAll(/<([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g)) {
    const at = t[2].replace(/=\s*("[^"]*"|'[^']*')/g, (m) => /javascript\s*:/i.test(plain(m)) ? "=JSURL" : "=V");
    if (/[\s/]on[a-z]+\s*(=|$)/i.test(at) || /(href|src)=JSURL/i.test(at) || /^(script|iframe|object|embed|svg|style)$/i.test(t[1])) return t[0].slice(0, 120);
  }
  return null;
}
export async function actives(batch: (r: Record<string, unknown>[]) => Promise<string[]>, texts: string[], readers = ORACLES): Promise<(string | null)[]> {
  const per = await Promise.all(readers.map((r) => batch(texts.map((text) => ({ text, from: r, to: "html" })))));
  return texts.map((_t, i) => per.map((p, k) => active(p[i]) && `${readers[k]}: ${active(p[i])}`).find((o) => o) ?? null);
}

// ── the notes ────────────────────────────────────────────────────────────────────────────────────
const E = '{onclick="EVIL()"}';
const TABLE = "| a | b |\n|---|---|\n| 1 | 2 |";
const pad = (first: string, rest: string) => (s: string) => s.split("\n").map((l, i) => (i ? rest : first) + l).join("\n");
const CONTAINERS: Record<string, (s: string) => string> = {
  top: (s) => s,
  quote: pad("> ", "> "),
  "bullet list": pad("- ", "  "),
  "ordered list": pad("1. ", "   "),
  "definition list": pad("term\n: ", "    "),
  footnote: pad("a[^1]\n\n[^1]: ", "    "),
  "quote in list": pad("- > ", "  > "),
};
// Every place cleanTree drops a node or puts another in its place, as what stands between two texts.
const DROPS: Record<string, string> = {
  "an inline tag": "<b></b>",
  "an unclosed tag": "<i>",
  "a comment": "<!-- x -->",
  "a processing instruction": "<?x ?>",
  "a declaration": "<!X y>",
  "CDATA": "<![CDATA[x]]>",
  "a link without text, unsafe target": "[](javascript:x)",
  "a link without text, relative target": "[](a.md)",
  "a link without text, fragment": "[](#a)",
  "a link holding only a dropped tag": "[<b></b>](a.md)",
  "an image without alt, unsafe": "![](javascript:x)",
  "an image without alt, outside the vault": "![](../a.png)",
  "an emphasis emptied by a drop": "*<b></b>*",
  "a strong emptied by a drop": "**<!-- x -->**",
  "a strikethrough emptied by a drop": "~~<b></b>~~",
  "nested, all emptied": "***<b></b>***",
  "two drops": "<b></b><!-- x -->",
};
// ... and the replacements: [the note's text, what a reader must still be able to read]
const REPLACED: Record<string, string> = {
  "a wikilink by its alias, ending the run": "::[[x|:]] " + E + "\n\nt\n\n:::",
  "a wikilink by its alias, holding the fence": "::[[x|: " + E + "]]\n\nt\n\n:::",
  "a wikilink by its alias, holding the brace": "hello [[x|{]]onclick=\"EVIL()\"}",
  "a wikilink by its last segment": "::[[a/:]] " + E + "\n\nt\n\n:::",
  "an unsafe link by its text": "::[:](javascript:x) " + E + "\n\nt\n\n:::",
  "a relative link by its text": "hello [{](a.md)onclick=\"EVIL()\"}",
  "a reference link by its text": "::[:][r] " + E + "\n\nt\n\n:::\n\n[r]: a.md",
  "an image by its alt": "::![:](../a.png) " + E + "\n\nt\n\n:::",
  "a reference image by its alt": "hello ![{][r]onclick=\"EVIL()\"}\n\n[r]: ../a.png",
  "a remote image by a link": `![x](http://a.example/a.png)${E}`,
  "an autolink by '(link removed)'": `<javascript:x>${E}`,
  "math that is not math by its text": "::$: $ " + E + "\n\nt\n\n:::",
  "display math with a blank line by code": "$$\na\n\nb\n$$\n" + E,
  "an HTML block by its text": `<div>::<b></b>: ${E}</div>\n\nt\n\n:::`,
  "an HTML block's entities": "<div>hello &#123;onclick=&quot;EVIL()&quot;&#125;</div>",
  "an attribute block after a link, cut": `[x](http://a.example)${E}: y`,
  "an attribute block after code, cut": "`x`" + E + E,
  "an attribute block after a dropped node after a link": `[x](http://a.example)<b></b>${E}`,
  "a heading's attribute block, cut": `# h ${E}`,
  "a heading's attribute block, in its middle": `# h ${E} x`,
  "a heading's attribute block before a dropped node": `# h ${E}<b></b>`,
  "a code block's info string, cut": "```js " + E + "\nx\n```",
  "a carriage return written as an entity, after code": "`x`&#13;" + E,
  "a carriage return written as an entity, in the brace": 'hello {&#13;onclick="EVIL()"}',
  "a raw attribute after an entity's carriage return": "`<b onclick=E>`&#13;{=html}",
  "a cell that ends in a brace, the next row its attribute": '| a | b |\n|---|---|\n| 1 | x { |\n| onclick="EVIL()"} | 2 |',
  "a paragraph that ends in a brace, the next its attribute": 'x {\n\nonclick="EVIL()"}\n\n# h',
  "a paragraph that is a brace, a comment dropped after it": '{\n\n<!-- x -->\n\nonclick="EVIL()"}\n\n- h',
  "a definition, dropped": `${E}\n\n[r]: a.md\n\nhello`,
  "an HTML block with no text, dropped": `${E}\n\n<!-- x -->\n\nhello`,
  "a source link by its citation": `hello ${cite1}${E}`,
  "a scheme joined by a drop": "java<b></b>script:alert(1) and [x](java<b></b>script:alert(1))",
};
// what was served active on the live code: test 1's, and those found here (no unusual character in any)
const SERVED_ACTIVE: Record<string, string> = Object.fromEntries([
  ...["an inline tag", "a comment", "a link without text, unsafe target", "a link without text, relative target", "an image without alt, unsafe"].flatMap((d) =>
    ["quote", "bullet list", "ordered list"].map((c) => [`fence split by ${d}, ${c}`, CONTAINERS[c](`::${DROPS[d]}: ${E}\n\nt\n\n:::`)])),
  ...["quote", "bullet list", "ordered list"].map((c) => [`fence split by a wikilink, ${c}`, CONTAINERS[c](`::[[x|:]] ${E}\n\nt\n\n:::`)]),
  ["a table's caption", `${TABLE}\n\nTable: cap ${E}`],
  ["a table's caption before it", `Table: cap ${E}\n\n${TABLE}`],
  ["a table's caption in a quote", CONTAINERS.quote(`${TABLE}\n\n: cap ${E}`)],
  ["a plain sentence", `hello ${E}`],
  ["a paragraph of its own", `${E}\n\nhello`],
  ["before a heading", `${E}\n\n# h`],
  ["before a list", `${E}\n\n- h`],
  ["a definition list", CONTAINERS["definition list"](`d ${E}`)],
  ["in a heading", `# h ${E} x`],
  ["in a footnote", CONTAINERS.footnote(`x ${E}`)],
  ["in a table cell", `| a ${E} | b |\n|---|---|\n| 1 | 2 |`],
  ["after emphasis", `*x*${E}`],
  ["after math", `$x$${E}`],
  ["after a citation", `${cite1}${E}`],
  ["a wikilink's alias", `[[a|b ${E}]]`],
  ["maths holding a tag", '$a<b onclick="EVIL()">x</b>$'],
  ["display maths holding a script", '$$\n<script>onclick="EVIL()"</script>\n$$'],
  ["an entity's tag in an address", 'http://a.example/&lt;b onclick="EVIL()"&gt;'],
]);

Deno.test("RB-1: each note that was served active is exported by the real render() as inert text", async () => {
  const names = Object.keys(SERVED_ACTIVE);
  const served: string[] = [];
  for (const n of names) {
    const o = await render(input(NOTE(SERVED_ACTIVE[n]), { secrets: ["rb1-synthetic-key-0011"] }));
    served.push(dec(o.bytes));
    assert(served.at(-1)!.includes('onclick="EVIL()"'), `${n}: the text is kept: ${served.at(-1)}`);
  }
  const bad = await withPandoc((b) => actives(b, served));
  assertEquals(names.filter((_n, i) => bad[i]).map((n) => `${n}: ${bad[names.indexOf(n)]}`), []);
});

// The MD the BASE (OB1 d2666ac9) served for these notes, byte for byte but for the shared frame: the
// writer's own spelling with no joiner. Each is active for a reader, and the walker alone refuses it.
const BASE_SERVED: Record<string, string> = {
  quote: `> ::: ${E}\n>\n> t\n>\n> ::${WJ}:\n`,
  "bullet list": `- ::: ${E}\n\n  t\n\n  ::${WJ}:\n`,
  "ordered list": `1.  ::: ${E}\n\n    t\n\n    ::${WJ}:\n`,
  caption: `  a   b\n  --- ---\n  1   2\n\n  : cap ${E}\n`,
  sentence: `hello ${E}\n`,
  "own paragraph": `${E}\n\nhello\n`,
  "before a heading": `${E}\n\n# h\n`,
  heading: `# h ${E} x\n`,
  cell: `  a ${E}   b\n  ---------------------- ---\n  1                      2\n`,
  footnote: `a[^1]\n\n[^1]: x ${E}\n`,
  emphasis: `*x*${E}\n`,
  citation: `s \\[1\\]${E}\n`,
  "maths, a tag": '$a<b onclick="EVIL()">x</b>$\n',
  "maths, a script": "$<script>onclick</script>$\n",
  "display maths": '$$\na<b onclick="EVIL()">x\n$$\n',
  "maths, a script link": "$a<a href=\"javas&#99;ript:E\">x</a>$\n", // family A
  "maths, a backtick before code": "$`$ `<b onclick=E>x</b>`\n", // B
  "maths, a backtick inside": "$a`b$ `<b onclick=E>x</b>`\n",
  "maths, two backticks": "$``$ ``<b onclick=E>x</b>``\n",
  "a footnote that begins with code": "a[^1]\n\n[^1]:\n        <b onclick=E>x</b>\n", // C
  "a footnote that begins with a list of code": "a[^1]\n\n[^1]: -     <b onclick=E>x</b>\n",
  "a bare address": "http://a.example/\\<b onclick=E\\>\n", // D
  "a bare www address": "www.a.example/\\<img src=x onerror=E\\>\n",
  "an address before code": "www.e`<b onclick=E>`\n", // E, as D: a bare address takes in what follows it
  "an address before a link on code": "www.e[`<b onclick=E>`](https://a.example)\n", // refused also after the cleaning
  "maths in a footnote": 'a[^1]\n\n[^1]: x $<b onclick="EVIL()">$\n',
};
Deno.test("RB-2: the last layer alone - the bytes the base served active are refused, by the read-back and by verifyMarkdown", async () => {
  const s = sharedPool.open();
  try {
    for (const [n, md] of Object.entries(BASE_SERVED)) {
      const r = await readBack(enc(md), () => 30_000, s); // no cleaning, no markdownOffence on the way
      assert(r && "offence" in r && /^(an attribute '(onclick|wrapper)=|raw text \(html\) '<|a link to )/.test(r.offence), `${n}: ${JSON.stringify(r)}`);
    }
  } finally {
    s.close();
  }
  const bad = await withPandoc((b) => actives(b, Object.values(BASE_SERVED), [...READERS]));
  assertEquals(bad.filter((x) => !x), [], "each is active, else the case proves nothing");
  assertEquals(Object.values(BASE_SERVED).filter((md) => markdownOffence(md) !== null), [], "the first pass sees none of them");
  // and with one reader dropped something in the list gets through: each of the four is needed
  const trees = await withPandoc((b) => Promise.all(READERS.map((x) => b(Object.values(BASE_SERVED).map((text) => ({ text, from: readerFormat(x), to: "json" }))))));
  for (const k of READERS.keys()) {
    const alone = Object.keys(BASE_SERVED).filter((_n, i) => trees.every((t, j) => (treeOffence(JSON.parse(t[i])) !== null) === (j === k)));
    if (READERS[k] !== "markdown") assert(alone.length > 0, `only ${READERS[k]} refuses something here`);
  }
  for (const [n, md] of Object.entries(BASE_SERVED)) {
    const e = await assertRejects(() => verifyMarkdown(md, []), OutputRejected, undefined, n);
    assertEquals(e.code, "output-verification", n);
  }
});

Deno.test("RB-3: the first layer alone - every drop and replacement of the cleaning, in every container, is written as inert text", async () => {
  const notes: [string, string][] = [];
  for (const [c, wrap] of Object.entries(CONTAINERS)) {
    for (const [d, x] of Object.entries(DROPS)) {
      notes.push([`${d}, colons, ${c}`, wrap(`::${x}: ${E}\n\nt\n\n:::`)]);
      notes.push([`${d}, colons first, ${c}`, wrap(`:${x}:: ${E}\n\nt\n\n:::`)]);
      notes.push([`${d}, before the brace, ${c}`, wrap(`hello ${x}${E}`)]);
      notes.push([`${d}, inside the brace, ${c}`, wrap(`hello {${x}onclick="EVIL()"}`)]);
      notes.push([`${d}, inside the name, ${c}`, wrap(`hello {on${x}click="EVIL()"}`)]);
      notes.push([`${d}, inside the name after code, ${c}`, wrap("`x`{on" + x + 'click="EVIL()"}')]);
      notes.push([`${d}, scheme, ${c}`, wrap(`java${x}script:alert(1)`)]);
      notes.push([`${d}, caption, ${c}`, wrap(`${TABLE}\n\nTa${x}ble: cap {${x}onclick="EVIL()"}`)]);
    }
    for (const [r, x] of Object.entries(REPLACED)) notes.push([`${r}, ${c}`, wrap(x)]);
  }
  const f = fmt("md");
  await withPandoc(async (batch) => {
    const written = await batch(notes.map(([, b]) => writing(prepareDocument(NOTE(b), fixtureRefs(1), f))));
    const bad = await actives(batch, written);
    const offs = await verdicts(batch, written);
    const fail: string[] = [];
    notes.forEach(([n], i) => {
      if (bad[i]) fail.push(`${n}: ACTIVE ${bad[i]}`);
      const o = offs[i] ?? markdownOffence(written[i]);
      if (o) fail.push(`${n}: would be refused, not exported as text (${o})`);
    });
    console.log(`RB-3: ${notes.length} notes, ${fail.length} not inert`);
    assertEquals(fail, []);
  });
});

Deno.test("RB-4: the last layer alone on raw text - whatever construct, break and container a reader makes active is refused", async () => {
  const B: Record<string, string> = { none: "", LF: "\n", CRLF: "\r\n", CR: "\r", LS: "\u2028", PS: "\u2029", NEL: "\u0085", FF: "\f", VT: "\v", NUL: "\0", CRCRLF: "\r\r\n" };
  const T3 = "```", T1 = "`";
  const G: Record<string, (c: string) => string> = {
    "fence value": (c) => `::: {onclick="E${c}"}\n\nt\n\n:::`,
    "fence run": (c) => `:${c}:: ${E}\n\nt\n\n:::`,
    "fence end": (c) => `::: ${E}${c}\n\nt\n\n:::`,
    "heading value": (c) => `# h {onclick="E${c}"}`,
    "heading before": (c) => `# h ${c}${E}`,
    "heading end": (c) => `# h ${E}${c}`,
    "setext value": (c) => `h {onclick="E${c}"}\n===`,
    "setext end": (c) => `h ${E}${c}\n===`,
    "span value": (c) => `[x]{onclick="E${c}"}`,
    "span gap": (c) => `[x]${c}${E}`,
    "code gap": (c) => `${T1}x${T1}${c}${E}`,
    "code value": (c) => `${T1}x${T1}{onclick="E${c}"}`,
    "link gap": (c) => `[x](http://a.b)${c}${E}`,
    "link value": (c) => `[x](http://a.b){onclick="E${c}"}`,
    "link title": (c) => `[x](http://a.b "t"${c})${E}`,
    "image gap": (c) => `![x](a.png)${c}${E}`,
    "image alt": (c) => `![x${c} ${E}](a.png)`,
    "autolink gap": (c) => `<http://a.b>${c}${E}`,
    "reflink gap": (c) => `[x]${c}${E}\n\n[x]: http://a.b`,
    "definition gap": (c) => `[x]\n\n[x]: http://a.b${c}${E}`,
    "definition space gap": (c) => `[x]\n\n[x]: http://a.b ${c}${E}`,
    "fenced code gap": (c) => `${T3}${c}${E}\nx\n${T3}`,
    "fenced code value": (c) => `${T3} {onclick="E${c}"}\nx\n${T3}`,
    "tilde gap": (c) => `~~~${c}${E}\nx\n~~~`,
    "raw block": (c) => `${T3}${c}{=html}\n<b onclick=E>x</b>\n${T3}`,
    "raw inline": (c) => `${T1}<b onclick=E>${T1}${c}{=html}`,
    "raw html": (c) => `<b${c} onclick="E">x</b>`,
    "raw html after <": (c) => `<${c}b onclick="E">x</b>`,
    "escaped html": (c) => `\\${c}<b onclick="E">x</b>`,
    "native div": (c) => `<div${c} onclick="E">\n\nx\n\n</div>`,
    "script": (c) => `<script${c}>x</script>`,
    "js link": (c) => `[x](java${c}script:alert(1))`,
    "js entity": (c) => `[x](javascript${c}&#58;alert(1))`,
    "js autolink": (c) => `<java${c}script:alert(1)>`,
    "js image": (c) => `![x](java${c}script:alert(1))`,
    "js definition": (c) => `[x]\n\n[x]: java${c}script:alert(1)`,
    "caption": (c) => `${TABLE}\n\nTable: cap${c} ${E}`,
    "caption value": (c) => `${TABLE}\n\n: cap {onclick="E${c}"}`,
    "cell": (c) => `| a${c} ${E} | b |\n|---|---|\n| 1 | 2 |`,
    "text": (c) => `hello${c} ${E}`,
    "text value": (c) => `hello {onclick="E${c}"}`,
    "own line": (c) => `${E}${c}\n\nhello`,
    "inline note": (c) => `a^[x${c} ${E}]`,
    "after math": (c) => `$x$${c}${E}`,
    "metadata": (c) => `---${c}\nheader-includes: "<script>x</script>"\n---`,
    "unclosed code then fence": (c) => `${T3}${c}\nx\n\n::: ${E}\n\nt\n\n:::`,
    "tab-indented fence": (c) => `p${c}\n\t::: ${E}\n\nt\n\n:::`,
    "short code close": (c) => `${T3}${T1}\nx\n${T3}${c}\n\n::: ${E}\n\nt\n\n:::`,
    "code close joined": (c) => `${T3}\nx${c}${T3}\n\n::: ${E}\n\nt\n\n:::\n\n${T3}\n`,
    "maths tag": (c) => `$a<${c}b onclick="E">x$`,
    "maths tag value": (c) => `$a<b onclick="E${c}">x$`,
    "maths script": (c) => `$<script${c}>x</script>$`,
    "display maths tag": (c) => `$$${c}\na<b onclick="E">x\n$$`,
    "maths js link": (c) => `$[x](java${c}script:alert(1))$`,
    "maths js autolink": (c) => `$<java${c}script:alert(1)>$`,
    "footnote as definition": (c) => `[^9]\n\n[^9]: java${c}script:alert(1)`,
    "math hides fence": (c) => `$$${c}\n\n::: ${E}\n\nt\n\n:::\n\n$$`,
  };
  const rows: [string, string][] = [];
  for (const g in G) for (const b in B) for (const c in CONTAINERS) rows.push([`${g} / ${b} / ${c}`, `p\n\n${CONTAINERS[c](G[g](B[b]))}\n`]);
  await withPandoc(async (batch) => {
    const texts = rows.map(([, t]) => t);
    const act = await actives(batch, texts);
    const off = await verdicts(batch, texts);
    const missed = rows.filter((_r, i) => act[i] && !off[i]).map(([n], _k) => n);
    const first = rows.filter((r, i) => act[i] && markdownOffence(r[1]) === null).length;
    const old = await actives(batch, texts, OLD);
    console.log(`RB-4: of the rows no reader above makes active, ${old.filter((o, i) => o && !act[i] && !off[i]).length} are active for ${OLD.join(" or ")} alone and accepted (raw text, not exporter output; not guaranteed)`);
    const n = act.filter((x) => x).length;
    console.log(`RB-4: ${rows.length} rows, ${n} active for a reader (${ORACLES.join(", ")}); the first pass alone accepts ${first} of them, the read-back ${missed.length}`);
    assert(n > 2000 && first > 500, "the table reaches what the first pass misses, else it proves nothing");
    assertEquals(missed, []);
  });
});

// ── the walker ───────────────────────────────────────────────────────────────────────────────────
const doc = (...blocks: unknown[]) => ({ "pandoc-api-version": [1, 23, 1, 2], meta: {}, blocks });
const str = (c: string) => ({ t: "Str", c });
const para = (...c: unknown[]) => ({ t: "Para", c });
const none = ["", [], []];
const evil = ["", [], [["onclick", "E"]]];
const EVILSPAN = { t: "Span", c: [evil, [str("x")]] };
const cell = (b: unknown[], a: unknown = none) => [a, { t: "AlignDefault" }, 1, 1, b];
const table = (o: { a?: unknown; cap?: unknown; ha?: unknown; ra?: unknown; ca?: unknown; ba?: unknown; fa?: unknown; head?: unknown[]; sub?: unknown[]; body?: unknown[]; foot?: unknown[] } = {}) => ({
  t: "Table",
  c: [o.a ?? none, o.cap ?? [null, []], [[{ t: "AlignDefault" }, { t: "ColWidthDefault" }]], [o.ha ?? none, [[none, [cell(o.head ?? [])]]]],
    [[o.ba ?? none, 0, [[none, [cell(o.sub ?? [])]]], [[o.ra ?? none, [cell(o.body ?? [], o.ca ?? none)]]]]], [o.fa ?? none, [[none, [cell(o.foot ?? [])]]]]],
});
const cites = (pre: unknown[], suf: unknown[], kids: unknown[]) => ({ t: "Cite", c: [[{ citationId: "k", citationPrefix: pre, citationSuffix: suf, citationMode: { t: "NormalCitation" }, citationNoteNum: 1, citationHash: 0 }], kids] });

Deno.test("RB-5: the walker - every rule, every place a node can hide, unknown kinds and shapes", () => {
  const OK: Record<string, unknown> = {
    empty: doc(),
    text: doc(para(str("a"), { t: "Space" }, { t: "SoftBreak" }, { t: "LineBreak" }), { t: "HorizontalRule" }),
    table: doc(table({ head: [para(str("a"))], body: [para(str("a"))] })),
    link: doc(para({ t: "Link", c: [["", ["uri"], []], [str("x")], ["https://a.example", ""]] })),
    fragment: doc(para({ t: "Link", c: [none, [str("x")], ["#a", ""]] })),
    "a link footnote's text as a target": doc(para({ t: "Link", c: [none, [str("x")], ["[Smith](https://a.example)", ""]] })),
    image: doc(para({ t: "Image", c: [none, [str("x")], ["img/a.png", "t"]] })),
    code: doc({ t: "CodeBlock", c: [["", ["js"], []], "x"] }),
    emoji: doc(para({ t: "Span", c: [["", ["emoji"], [["data-emoji", "smile"]]], [str("x")]] })),
    refs: doc({ t: "Div", c: [["refs", ["references", "csl-bib-body", "hanging-indent"], [["entry-spacing", "0"], ["line-spacing", "2"]]], [{ t: "Div", c: [["ref-src-1", ["csl-entry"], []], [para(str("x"))]] }]] }),
    "one plain class": doc({ t: "Div", c: [["", ["note"], []], [para(str("x"))]] }),
  };
  for (const [n, d] of Object.entries(OK)) assertEquals(treeOffence(d), null, n);

  const inl = (x: unknown) => doc(para(x));
  // the same bad span, wherever a document can hold text: the walk reaches it
  const HIDDEN: Record<string, unknown> = {
    para: inl(EVILSPAN), plain: doc({ t: "Plain", c: [EVILSPAN] }), "line block": doc({ t: "LineBlock", c: [[str("a")], [EVILSPAN]] }),
    quote: doc({ t: "BlockQuote", c: [para(EVILSPAN)] }), "bullet list": doc({ t: "BulletList", c: [[], [para(EVILSPAN)]] }),
    "ordered list": doc({ t: "OrderedList", c: [[1, { t: "Decimal" }, { t: "Period" }], [[para(EVILSPAN)]]] }),
    "definition term": doc({ t: "DefinitionList", c: [[[EVILSPAN], []]] }), "definition text": doc({ t: "DefinitionList", c: [[[str("a")], [[], [para(EVILSPAN)]]]] }),
    header: doc({ t: "Header", c: [1, none, [EVILSPAN]] }), div: doc({ t: "Div", c: [none, [para(EVILSPAN)]] }),
    figure: doc({ t: "Figure", c: [none, [null, []], [para(EVILSPAN)]] }), "figure caption": doc({ t: "Figure", c: [none, [null, [para(EVILSPAN)]], []] }), "figure short caption": doc({ t: "Figure", c: [none, [[EVILSPAN], []], []] }),
    "table head": doc(table({ head: [para(EVILSPAN)] })), "table row head": doc(table({ sub: [para(EVILSPAN)] })), "table body": doc(table({ body: [para(EVILSPAN)] })), "table foot": doc(table({ foot: [para(EVILSPAN)] })),
    "table caption": doc(table({ cap: [null, [para(EVILSPAN)]] })), "table short caption": doc(table({ cap: [[EVILSPAN], []] })),
    ...Object.fromEntries(["Emph", "Underline", "Strong", "Strikeout", "Superscript", "Subscript", "SmallCaps"].map((t) => [t, inl({ t, c: [EVILSPAN] })])),
    quoted: inl({ t: "Quoted", c: [{ t: "DoubleQuote" }, [EVILSPAN]] }), "cite prefix": inl(cites([EVILSPAN], [], [])), "cite suffix": inl(cites([], [EVILSPAN], [])), "cite text": inl(cites([], [], [EVILSPAN])),
    link: inl({ t: "Link", c: [none, [EVILSPAN], ["https://a.example", ""]] }), image: inl({ t: "Image", c: [none, [EVILSPAN], ["a.png", ""]] }),
    note: inl({ t: "Note", c: [para(EVILSPAN)] }), span: inl({ t: "Span", c: [none, [EVILSPAN]] }),
  };
  for (const [n, d] of Object.entries(HIDDEN)) assertEquals(treeOffence(d), "an attribute 'onclick=E' on a Span", n);

  // each node that carries attributes: a key, a class and an id that are not on the list
  const CARRY: Record<string, (a: unknown) => unknown> = {
    Div: (a) => doc({ t: "Div", c: [a, []] }), Header: (a) => doc({ t: "Header", c: [1, a, []] }), CodeBlock: (a) => doc({ t: "CodeBlock", c: [a, "x"] }), Figure: (a) => doc({ t: "Figure", c: [a, [null, []], []] }),
    Table: (a) => doc(table({ a })), "Table head": (a) => doc(table({ ha: a })), "Table row": (a) => doc(table({ ra: a })), "Table cell": (a) => doc(table({ ca: a })), "Table body": (a) => doc(table({ ba: a })), "Table foot": (a) => doc(table({ fa: a })),
    Code: (a) => inl({ t: "Code", c: [a, "x"] }), Span: (a) => inl({ t: "Span", c: [a, []] }), Link: (a) => inl({ t: "Link", c: [a, [], ["https://a.example", ""]] }), Image: (a) => inl({ t: "Image", c: [a, [], ["a.png", ""]] }),
  };
  for (const [k, f] of Object.entries(CARRY)) {
    assertEquals(treeOffence(f(evil)), `an attribute 'onclick=E' on a ${k}`);
    assertEquals(treeOffence(f(["", [], [["style", "x"]]])), `an attribute 'style=x' on a ${k}`);
    assertEquals(treeOffence(f(["", [], [["__proto__", "x"]]])), `an attribute '__proto__=x' on a ${k}`);
    assertEquals(treeOffence(f(["x y", [], []])), `an id 'x y' on a ${k}`);
    assertEquals(treeOffence(f(["", ["b ad"], []])), `a class 'b ad' on a ${k}`);
    assertEquals(treeOffence(f(none)), null, k);
  }
  const REFUSED: [unknown, RegExp][] = [
    [doc({ t: "RawBlock", c: ["html", "<b>"] }), /^a raw block \(html\)/], [doc({ t: "RawBlock", c: ["tex", "\\a"] }), /^a raw block \(tex\)/], [inl({ t: "RawInline", c: ["html", "<b>"] }), /^raw text \(html\)/],
    ...["\\a", "\\input{/etc/passwd}", "\\a\\input{x}", "\\i^^6eput{x}", "\\ab"].map((s): [unknown, RegExp] => [inl({ t: "RawInline", c: ["tex", s] }), /^raw text \(tex\)/]),
    [inl({ t: "Link", c: [none, [], ["javascript:x", ""]] }), /^a link to 'javascript:x'/], [inl({ t: "Link", c: [none, [], ["data:text/html,x", ""]] }), /^a link to/], [inl({ t: "Image", c: [none, [], ["file:///etc/passwd", ""]] }), /^an image from/],
    ...["Smith:2020", " javascript:[x]", "[javascript:x](y)", "&#106;avascript:x"].map((u): [unknown, RegExp] => [inl({ t: "Link", c: [none, [], [u, ""]] }), /^a link to/]),
    [inl({ t: "Link", c: [none, [], ["data:image/png;base64,AA", ""]] }), /^a link to/],
    [doc({ t: "Div", c: [["", ["note", "wide"], []], []] }), /^a class 'note' on a Div/], [doc({ t: "Div", c: [["x", ["note"], []], []] }), /^a class 'note' on a Div/], [doc({ t: "Div", c: [["", ["note"], [["onclick", "E"]]], []] }), /^an attribute 'onclick=E'/],
    [doc({ t: "CodeBlock", c: [["", ["js", "numberLines"], []], "x"] }), /^the classes 'js numberLines' on a CodeBlock/],
    [doc({ t: "Marquee", c: [] }), /^a block of a kind the check does not know \('Marquee'\)/], [inl({ t: "Blink", c: [] }), /^a inline of a kind the check does not know/],
    [doc({ t: "Str", c: "x" }), /^a block of a kind/], [inl({ t: "Para", c: [] }), /^a inline of a kind/], [doc({ t: "constructor", c: [] }), /^a block of a kind/],
    [{ ...doc(), meta: { title: { t: "MetaString", c: "x" } } }, /^document metadata 'title'/], [{ ...doc(), meta: { "header-includes": { t: "MetaList", c: [] } } }, /^document metadata 'header-includes'/],
  ];
  for (const [d, re] of REFUSED) assertMatch(String(treeOffence(d)), re);
  // the first in reading order is the one reported
  assertMatch(treeOffence(doc(para({ t: "RawInline", c: ["html", "<1>"] }), { t: "RawBlock", c: ["html", "<2>"] }))!, /'<1>'/);

  // a shape that is not pandoc-types 1.23's is not judged clean: it is not read at all
  const SHAPES: unknown[] = [
    null, [], "x", {}, { blocks: [] }, { ...doc(), meta: null }, { ...doc(), meta: [] }, { ...doc(), blocks: null }, { ...doc(), "pandoc-api-version": [1, 24] }, { ...doc(), "pandoc-api-version": [2, 23] }, { ...doc(), extra: 1 },
    doc(null), doc("x"), doc({ c: [] }), doc({ t: "Para" }), doc({ t: "Para", c: "x" }), doc({ t: "HorizontalRule", c: [] }), doc({ t: "Table", c: [none] }), doc({ t: "Header", c: [1, none] }), doc({ t: "CodeBlock", c: [none, 1] }), doc({ t: "BulletList", c: [1] }),
    doc({ t: "Div", c: [["", []], []] }), doc({ t: "Div", c: [["", [], [["k"]]], []] }), inl({ t: "Str", c: 1 }), inl({ t: "Str" }), inl({ t: "Link", c: [none, [], ["x"]] }), inl({ t: "Link", c: [none, [], [1, ""]] }), inl({ t: "RawInline", c: ["tex"] }), inl({ t: "Math", c: [{ t: "InlineMath" }] }), inl({ t: "Cite", c: [[null], []] }),
  ];
  for (const d of SHAPES) {
    let e: unknown;
    try {
      treeOffence(d);
    } catch (x) {
      e = x;
    }
    assert(e instanceof Unreadable, `${JSON.stringify(d)}: ${e}`);
  }
  // nesting is the note's, not the stack's
  let deep: unknown = para(EVILSPAN);
  for (let i = 0; i < 20_000; i++) deep = { t: "BlockQuote", c: [deep] };
  assertEquals(treeOffence(doc(deep)), "an attribute 'onclick=E' on a Span");
});

// ── pandoc itself failing ────────────────────────────────────────────────────────────────────────
// A pandoc on PATH that is a script: the read-back's runs (`--to=json`) do what `body` says, every other
// run is the real one.
async function withShim<T>(body: string, f: (dir: string) => Promise<T>): Promise<T> {
  const dir = await Deno.makeTempDir({ prefix: "ob-rb-shim-" });
  const real = dec((await new Deno.Command("sh", { args: ["-c", "command -v pandoc"], stdout: "piped" }).output()).stdout).trim();
  await Deno.writeTextFile(`${dir}/pandoc`, `#!/bin/sh\nREAL=${real}\nD=${dir}\nfor a; do case "$a" in --output=*) OUT="\${a#--output=}";; esac; done\ncase "$*" in *tree.json*) ;; *--to=json*)\n${body}\n;; esac\nexec $REAL "$@"\n`);
  await Deno.chmod(`${dir}/pandoc`, 0o755);
  const path = Deno.env.get("PATH") ?? "";
  Deno.env.set("PATH", `${dir}:${path}`);
  try {
    return await f(dir);
  } finally {
    Deno.env.set("PATH", path);
    await Deno.remove(dir, { recursive: true });
  }
}
const quiet = async <T>(f: () => Promise<T>): Promise<T> => {
  const e = console.error;
  console.error = () => {};
  try {
    return await f();
  } finally {
    console.error = e;
  }
};
const EMPTY = '{"pandoc-api-version":[1,23,1,2],"meta":{},"blocks":[]}';

Deno.test("RB-6: a read-back that fails, dies, answers rubbish, floods or never ends refuses the export; nothing is left running", async () => {
  const FAIL: [string, string, string, RegExp][] = [
    ["exit 1", "exit 1", "output-verification", /could not be shown to read safely \(pandoc failed\)/],
    ["a clean answer, then exit 1", `cat >/dev/null; echo '${EMPTY}' > $OUT; exit 1`, "output-verification", /pandoc failed/],
    ["killed", "kill -9 $$", "output-verification", /pandoc failed/],
    ["no answer", "cat >/dev/null; exit 0", "output-verification", /its answer was not understood/],
    ["not JSON", "cat >/dev/null; echo hello > $OUT; exit 0", "output-verification", /its answer was not understood/],
    ["cut short", `cat >/dev/null; printf '%s' '${EMPTY.slice(0, -2)}' > $OUT; exit 0`, "output-verification", /its answer was not understood/],
    ["another version", `cat >/dev/null; echo '${EMPTY.replace("23", "24")}' > $OUT; exit 0`, "output-verification", /its answer was not understood/],
    ["only one reader fails", 'case "$*" in *commonmark_x*) exit 1;; esac', "output-verification", /commonmark_x reader could not be shown/],
    ["never ends", "exec sleep 600", "verification-budget", /could not be checked within the verification budget \(reading the file back with pandoc \(markdown\) did not finish; the limit for reading it back is 1\.5 s per export\)/],
    ["only one reader never ends", 'case "$*" in *commonmark_x*) exec sleep 600;; esac', "verification-budget", /did not finish/], // (which one is named depends on how fast the others are)
    ["a child that holds the pipe past the end", "sleep 40 & wait", "verification-budget", /did not finish/],
    ["a flood", "exec yes > $OUT", "output-verification", /its parsed form is too large/],
  ];
  for (const [n, body, code, re] of FAIL) {
    await withShim(body, async () => {
      const ms = n === "only one reader never ends" ? 6000 : /ends|holds/.test(n) ? 1500 : 60_000; // (the others must have time to answer)
      const t0 = performance.now();
      const e = await quiet(() => assertRejects(() => render(input(NOTE("plain"), { verifyBudget: { ms: 60_000, textChars: 1 << 20, readMs: ms } })), RenderFailed, undefined, n));
      assertEquals(e.code, code, `${n}: ${e.message}`);
      assertMatch(e.message, re, n);
      if (/ends|holds/.test(n)) assert(performance.now() - t0 < ms + 25_000, `${n}: ${performance.now() - t0} ms`);
    });
  }
  // no pandoc at all
  const path = Deno.env.get("PATH") ?? "";
  Deno.env.set("PATH", "/nonexistent");
  try {
    const e = await quiet(() => assertRejects(() => verifyMarkdown("plain\n", []), OutputRejected));
    assertMatch(e.message, /pandoc did not start/);
  } finally {
    Deno.env.set("PATH", path);
  }
  const left = dec((await new Deno.Command("sh", { args: ["-c", 'for p in /proc/[0-9]*; do tr "\\0" " " < $p/cmdline 2>/dev/null; echo; done | grep -E "^(sleep 600|yes)" || true'], stdout: "piped" }).output()).stdout);
  assertEquals(left.trim(), "", "a killed read-back's processes are gone");
});

Deno.test("RB-6b: a file one reader never finishes (a footnote that calls itself, for commonmark_x) is refused within the budget", async () => {
  // the shortest of the generator's (round 3, seed 424242): maths to pandoc's markdown, text to commonmark_x
  const md = "a[^1]\n\n[^1]: $$\n    b[^1]\n    : {\n    $$\n";
  const t0 = performance.now();
  const e = await assertRejects(() => verifyMarkdown(md, [], "md", new Budget(15_000, 1 << 20, 4000)), OutputRejected);
  assertEquals(e.code, "verification-budget", e.message);
  assertMatch(e.message, /did not finish/);
  assert(performance.now() - t0 < 60_000); // (it would never end)
});

Deno.test("RB-18: once one reader refuses, the others are stopped: the refusal does not wait for them", async () => {
  await withShim('case "$*" in *gfm*) ;; *) exec sleep 60;; esac', async () => {
    const t0 = performance.now();
    const e = await assertRejects(() => verifyMarkdown("www.e`<b onclick=E>`\n", [], "md", new Budget(30_000)), OutputRejected);
    assertEquals(e.code, "output-verification");
    assertMatch(e.message, /raw text \(html\) .* as pandoc's gfm reader reads it/);
    assert(performance.now() - t0 < 40_000, `${performance.now() - t0} ms`); // (unstopped, they end at the limit, 45 s)
  });
});

Deno.test("RB-7: the bytes pandoc is asked about are the bytes that are served", async () => {
  const sum = async (b: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource))].map((x) => x.toString(16).padStart(2, "0")).join("");
  // each read-back's standard input, kept as it came
  const keep = 'T=$(mktemp $D/in.XXXXXX); cat > $T; exec $REAL "$@" < $T';
  const asked = async (dir: string) => {
    const out: string[] = [];
    for await (const e of Deno.readDir(dir)) if (e.name.startsWith("in.")) out.push(await sum(await Deno.readFile(`${dir}/${e.name}`)));
    return out;
  };
  await withShim(keep, async (dir) => {
    const o = await render(input(NOTE("Text \u00e9 \u4e2d \u{1f642} and `code`.")));
    const served = await sum(o.bytes);
    assertEquals(await asked(dir), READERS.map(() => served));
  });
  // bytes a decoder changes (a byte order mark, an invalid sequence) are handed over as they are
  await withShim(keep, async (dir) => {
    const b = new Uint8Array([0xef, 0xbb, 0xbf, ...enc("plain \u00e9\n")]);
    await verifyOutput("markdown", "md", b, []);
    const h = await sum(b);
    assertEquals(await asked(dir), READERS.map(() => h));
  });
});

// ── the generator ────────────────────────────────────────────────────────────────────────────────
export const rng = (seed: number) => {
  let x = seed >>> 0;
  return () => {
    x = (x + 0x6D2B79F5) >>> 0;
    let t = x;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
// Test 1's generator (journal/evidence/rw-md-fence-linebreaks/test1/gen.ts), extended: every drop above,
// more containers, and every construct that can carry an attribute (captions, plain text, a line of its
// own, alt texts, titles, cells, citations, emphasis, math).
export function hostileNotes(seed: number, count: number): string[] {
  const rnd = rng(seed);
  const pick = <T>(a: T[]): T => a[Math.floor(rnd() * a.length)];
  const ch = (p: number) => rnd() < p;
  const BR = ["", "", "\r", "\n", "\r\n", "\r\r\n", "\u2028", "\u2029", "\u0085", "\f", "\v", "\0", "\u200b", "\u2060", "\ufeff", "\t", " ", "&#13;", "&#10;", "&#58;", "&colon;", "&#x2028;", "&#0;", "\\", "\\r", "\\n"];
  const EMPTY = [...Object.values(DROPS), "</p>", "[[x|:]]", "[[a/b]]", "<x y=':'>", "**", "[^1]", "$", "``", "[[x|{]]", "[{](a.md)", "![:](../a.png)", "[](http://a.example)", "[[x| ]]"];
  const GAP = () => {
    const r = rnd();
    return r < .5 ? "" : r < .7 ? pick(BR) : pick(EMPTY);
  };
  const colons = () => {
    let s = "";
    const n = 3 + Math.floor(rnd() * 2);
    for (let i = 0; i < n; i++) s += pick([":", ":", ":", ":", "\\:", "&#58;"]) + (i < n - 1 ? GAP() : "");
    return s;
  };
  const JS = "javascript:alert(1)";
  const attr = () => {
    const b = () => ch(.15) ? (ch(.5) ? pick(BR) : pick(EMPTY)) : "";
    return pick(["{", "{", "{ ", "{.a ", "{#i ", "&#123;", "\\{", "{\n"]) + b() +
      pick([`on${b()}click="E${b()}"`, `onclick="E()"`, `onclick='E'`, `onclick=E`, `href="${JS}"`, `onclick="E" title="a${b()}b"`, `style=x onclick=E`]) + b() + pick(["}", "}", "}", "}}", "\\}"]);
  };
  const tagged = (): string => {
    const b = () => ch(.15) ? pick(BR) : "";
    return pick<() => string>([
      () => `a<${b()}b ${b()}onclick="E"${b()}>x</b>`, () => `<script${b()}>E()</script>`, () => `<b onclick=E()//>`, () => `<img src=x onerror='E()'>`, () => `x<b title="$ ${b()} $" onclick="E">y`,
      () => `<!-- ${b()} --><b onclick=E>`, () => `<!X><b onclick=E>`, () => `<?x ?><b onclick=E>`, () => `<![CDATA[x]]><b onclick=E>`, () => `</p><p onclick=E>`,
      () => `<java${b()}script:alert(1)>`, () => `<https://a.example/${b()}>`, () => `<a@b.example>`, () => `[x](java${b()}script:alert(1))`, () => `![x](${JS})`, () => `<a href="${JS}">x</a>`,
      () => `<svg/onload=E()>`, () => `<\nb onclick="E">`, () => `<b\nonclick="E">`, () => `a<b$ onclick="E">`,
    ])();
  };
  const maths = (x: string) => pick([`$${x}$`, `$${x}$`, `$$${x}$$`, `$$\n${x}\n$$`, `$\\text{${x}}$`, `$a ${x} b$ ${x}`]);
  const lead = () => pick(["", "", "", " ", "   ", "    ", "\t", "\r", "&#13;"]);
  const fence = () => `${lead()}${colons()}${pick([" ", "", GAP()])}${attr()}\n\ntext\n\n${pick([colons(), ":::"])}`;
  const cap = () => pick(["Table:", "table:", ":", "Table" + GAP() + ":"]);
  const unit = (): string => pick<() => string>([
    fence, fence,
    () => `${pick(["# ", "## ", "", "### "])}head ${GAP()}${attr()}${pick(["", "\n===", "\n---", " #", GAP()])}`,
    () => `[span]${GAP()}${attr()}`,
    () => `[link](http://a.example${pick(["", ' "t' + GAP() + '"', ` "${attr().replaceAll('"', "'")}"`, ' "t\\") ' + attr().replaceAll('"', "'") + '"'])})${GAP()}${attr()}`,
    () => `![im${GAP()}g ${pick(["", attr()])}](${pick(["p.png", "../p.png", "http://a.example/p.png"])}${pick(["", ' "t' + GAP() + '"'])})${GAP()}${attr()}`,
    () => "`code`" + GAP() + attr(),
    () => "```" + pick(["", " ", "js "]) + attr() + pick(["\n", "\r", "\r\n"]) + "x" + pick(["\n", "\r"]) + "```",
    () => "`<b onclick=E>`" + GAP() + "{=html}",
    () => "```{=html}\n<b onclick=E>x</b>\n```",
    () => `<div on${GAP()}click="E">x ${attr()}</div>`,
    () => `&lt;b onclick="E"&gt;x&lt;/b&gt;`,
    () => `\\<b onclick="E">x`,
    () => `<\r b onclick="E">x</b>`,
    () => `<${pick(BR)}b onclick="E">x</b>`,
    () => `[x](${pick(["java", "JaVa"])}${GAP()}script:alert(1))`,
    () => `[r]\n\n[r]: java${pick(BR)}script:alert(1)`,
    () => `<javascript${pick(["&#58;", ":"])}alert(1)>`,
    () => "```\n" + colons() + " " + attr() + pick(["\n```", "", "\r```"]) + "\n\n" + colons() + " " + attr() + "\n\nt\n\n:::",
    () => `| a | b |\n|---|---|\n| ${colons()} ${attr()} | b${GAP()}${attr()} |`,
    () => `| a ${attr()} | b |\n|---|---|\n| 1 | 2 |\n\n${cap()} cap ${GAP()}${attr()}`,
    () => `${cap()} cap${GAP()} ${attr()}\n\n| a | b |\n|---|---|\n| 1 | 2 |`,
    () => `[^1]: ${colons()} ${attr()}\n\n    t\n\n    :::`,
    () => `x[^2]\n\n[^2]: y ${GAP()}${attr()}`,
    () => `term\n: ${colons()} ${attr()}\n\n    t`,
    () => `term ${attr()}\n\n:   d ${GAP()}${attr()}`,
    () => `[[x|${colons()} ${attr()}]]`,
    () => `[[x|b${attr().replace(/[\[\]\n]/g, "")}]]${GAP()}${attr()}`,
    () => `$$\n${colons()} ${attr()}\n$$`,
    () => `$x$${GAP()}${attr()}`,
    () => `hello ${GAP()}${attr()} there`,
    () => `hello${GAP()}${attr()}`,
    () => `${lead()}${attr()}${pick(["\n\n", "\n"])}${pick(["hello", "# h", "- h", "> h", "```\nx\n```", "| a |\n|---|\n| 1 |"])}`,
    () => `${pick(["*x*", "**x**", "~~x~~", "***x***", "*x `y`*"])}${GAP()}${attr()}`,
    () => `x ${cite1}${GAP()}${attr()}`,
    () => `H~2~O^2^${attr()} ^[note ${attr()}]`,
    () => `:smile:${attr()} :${GAP()}smile: ${attr()}`,
    () => `---\n${pick(["title", "header-includes"])}: "<script>x</script>"\n---`,
    () => `% ti${GAP()}tle ${attr()}`,
    () => `plain ${GAP()} text`,
    ...Array(3).fill(() => maths(tagged())),
    () => maths(`${colons()} ${attr()} ${tagged()}`),
    () => tagged().replaceAll("<", pick(["&lt;", "&#60;", "\\<"])).replaceAll(">", pick(["&gt;", "&#x3e;", "\\>", ">"])),
    () => pick(["`", "``"]) + tagged().replaceAll("\n", " ") + "`",
    () => pick(["```\n", "~~~\n", "```html\n"]) + tagged() + "\n" + attr() + pick(["\n```", "\n~~~", ""]),
    () => tagged().split("\n").map((l) => "    " + l).join("\n"),
    () => `| a | b |\n|---|---|\n| ${maths(tagged()).replaceAll("\n", " ")} | \`${tagged().replaceAll("\n", " ")}\` |`,
    () => `$${pick(["`", "``", "a`b", "`a", "x"])}$${pick([" ", "", " and "])}${pick(["`", "``"])}${tagged().replaceAll("\n", " ")}${pick(["`", "``"])}`,
    () => `y[^4]\n\n[^4]: ${pick(["", "- ", "> ", "1. "])}${pick(["```", "~~~"])}\n      ${pick(["", "x\n      "])}${tagged()}\n      ${pick(["```", "~~~"])}`,
    ...Array(2).fill(() => `${pick(["http://a.example/", "https://a.example/x?y=", "www.a.example/", "a@b.example", "ftp://a.example/"])}${pick(["", "", GAP(), "`x` `", "`", "**`"])}${tagged().replaceAll("<", pick(["&lt;", "&#60;", "\\<"])).replaceAll(">", pick(["&gt;", "\\>"]))}`),
    () => `y[^3]\n\n[^3]: ${pick(["doi:10.1/x", "javascript:alert(1)", "Note:", tagged(), maths(tagged()), `x:y "${attr()}"`])}`,
  ])();
  const wrapIn = (s: string): string => {
    const r = rnd();
    if (r < .4) return s;
    if (r < .5) return wrapIn(CONTAINERS[pick(Object.keys(CONTAINERS))](s)); // containers in containers
    return CONTAINERS[pick(Object.keys(CONTAINERS))](s);
  };
  return Array.from({ length: count }, () => {
    let b = "";
    const n = 1 + Math.floor(rnd() * 3);
    for (let j = 0; j < n; j++) b += (j ? pick(["\n\n", "\n\n", "\n", "\r\r", "\r"]) : "") + wrapIn(unit());
    return NOTE(ch(.1) ? b.replace(/\n/g, "\r\n") : b);
  });
}

// RB_SEED and RB_COUNT run it on other notes (a tester's soak); the gate's are fixed.
const SEED = Number(Deno.env.get("RB_SEED") ?? 20261222), COUNT = Number(Deno.env.get("RB_COUNT") ?? 3000), SAMPLE = 40;
Deno.test(`RB-8: ${COUNT} generated hostile notes (seed ${SEED}) - none is served that reads back active, for any of ${ORACLES.length} readers`, async () => {
  const f = fmt("md");
  const all = hostileNotes(SEED, COUNT);
  const notes: { note: string; p: Prepared; wrap: "auto" | "none" }[] = []; // wrapped at 72 columns, the product's default, and not
  let refusedInput = 0;
  for (const note of all) {
    try {
      notes.push({ note, p: prepareDocument(note, fixtureRefs(1), f), wrap: notes.length % 2 ? "auto" : "none" });
    } catch {
      refusedInput++; // a limit: 422 before pandoc
    }
  }
  await withPandoc(async (batch) => {
    const written = await batch(notes.map((n) => writing(n.p, "ieee", n.wrap)));
    assertEquals(written.filter((w) => w === FAILED).length, 0, "every note is written");
    const tree = await verdicts(batch, written);
    const act = await actives(batch, written);
    const pass1 = written.map((w) => markdownOffence(w));
    const refused = written.map((_w, i) => pass1[i] ?? tree[i]);
    const old = await actives(batch, written, OLD);
    const oldServed = notes.filter((_n, i) => !refused[i] && old[i]);
    console.log(`RB-8: for ${OLD.join(" or ")}, not guaranteed: ${oldServed.length} served active${oldServed.length ? ` (first: ${JSON.stringify(oldServed[0].note.slice(0, 400))} ${old[notes.indexOf(oldServed[0])]})` : ""}`);
    const servedActive = notes.filter((_n, i) => !refused[i] && act[i]);
    const firstLayer = notes.filter((_n, i) => act[i]);
    const reasons: Record<string, number> = {};
    refused.forEach((r) => r && (reasons[r.replace(/'[^]*/, "'..'")] = (reasons[r.replace(/'[^]*/, "'..'")] ?? 0) + 1));
    console.log(`RB-8: ${all.length} notes: ${refusedInput} refused before pandoc, ${refused.filter((x) => !x).length} served, ${refused.filter((x) => x).length} refused by the output check (${JSON.stringify(reasons)}); written active by the cleaning ${firstLayer.length}; SERVED ACTIVE ${servedActive.length}`);
    if (Deno.env.get("RB_SHOW")) for (let i = 0; i < notes.length; i++) if (refused[i] || act[i]) console.log(JSON.stringify({ refused: refused[i], act: act[i], note: notes[i].note.slice(80), out: written[i].split("# References")[0].slice(16) }));
    assertEquals(servedActive.map((n) => JSON.stringify(n.note)), []);
    // the batch is honest: the real render() (its own pandoc processes) writes the same bytes and gives the
    // same answer, on a sample spread over the notes
    const step = Math.max(1, Math.floor(notes.length / SAMPLE)) | 1; // odd: both wrappings
    // The server reads a table as 80 columns wide and the command line as 72, so a row of 73 to 80 characters is
    // laid out as another kind of table (the same cells): for such a note the answer is compared, not the bytes.
    const wide = (p: Prepared) => p.markdown.split("\n").some((l) => /^[\s>]*(?:[-*+]|\d+[.)])?[\s>]*\|/.test(l) && l.length > 72 && l.length <= 90);
    let same = 0, answers = 0;
    for (let i = 0; i < notes.length; i += step) {
      let got: string | null = null, why = "";
      try {
        got = dec((await render(input(notes[i].note, { wrapNone: notes[i].wrap === "none" }))).bytes);
      } catch (e) {
        assert(e instanceof RenderFailed && e.code === "output-verification", String(e));
        why = e.message;
      }
      assertEquals(got === null, refused[i] !== null, `${JSON.stringify(notes[i].note)}: batch ${refused[i]}, render ${why || "served"}`);
      if (got !== null && got !== written[i] && wide(notes[i].p)) {
        answers++;
        continue;
      }
      if (got !== null) assertEquals(got, written[i]);
      same++;
    }
    console.log(`RB-8: ${same} of them through the real render(): the same bytes, the same answer; ${answers} more with a table row near 72 columns: the same answer`);
  });
});

// ── ordinary notes ───────────────────────────────────────────────────────────────────────────────
export function ordinaryNotes(seed: number, count: number): string[] {
  const rnd = rng(seed);
  const pick = <T>(a: T[]): T => a[Math.floor(rnd() * a.length)];
  const W = ("evidence model: source claim; result (method) sample analysis review signal std::vector a::b 10:30 na\u00efve caf\u00e9 \u4e2d\u6587 emoji\u{1f642} :smile: `code` **bold** *em* ~~del~~ $x^2$ " +
    "[link](https://a.example/x?y=1) <https://b.example> <me@example.com> [[notes/other|alias]] [[plain]] foo_bar D:/a {brace} {a: 1} {} f(){} 5 < 6 & more @me #tag 50% \"quoted\" it's H~2~O x^2^ -- ... [x] (a) | ~5 $5 https://bare.example/x").split(" ");
  const sent = () => Array.from({ length: 4 + Math.floor(rnd() * 14) }, () => pick(W)).join(" ") + ".";
  const cite = () => `[[source/${fixtureId(1 + Math.floor(rnd() * 3))}|study]]`;
  const block = (): string => pick<() => string>([
    sent, sent, () => sent() + "\n" + sent(), () => `${sent()} ${cite()}, ${sent()} ${cite()}`,
    () => "#".repeat(1 + Math.floor(rnd() * 4)) + " " + sent(),
    () => `- ${sent()}\n- ${sent()}\n  - ${sent()}\n    1. ${sent()}`,
    () => `- [ ] ${sent()}\n- [x] ${sent()}`,
    () => `1. ${sent()}\n2. ${sent()}`, () => `3) ${sent()}\n4) ${sent()}`, () => `- ${sent()}\n\n  ${sent()}\n\n- ${sent()}`,
    () => "```ts\nconst a = {b: 1};\n\n::: {.x}\n\tif (a) {}\n```", () => "```\nplain\n```", () => "~~~python\nplain::: code\n~~~", () => "```c++\nx\n```",
    () => "    indented code\n    ::: more", () => `> ${sent()}\n>\n> - ${sent()}`, () => `> [!note]\n> ${sent()}`,
    () => `| a | b |\n|---|:-:|\n| ${pick(W).replace("|", "")} | 2 |\n| ${cite()} | **x** |`,
    () => `| a | b |\n|---|---|\n| 1 | 2 |\n\nTable: a caption, ${pick(["2020", "n = 5", "(own data)"])}`,
    () => "$$\n\\int_0^1 x\\,dx\n$$", () => `text[^1]\n\n[^1]: ${sent()}`, () => "---", () => "line one  \nline two\\\nline three",
    () => "::: note\ninside\n:::", () => "![alt text](img/a.png)", () => `![alt *text*](img/a.png "a title") in a line`, () => "<b>html</b> text", () => "<div>block html</div>", () => "term\n: definition",
    () => `[a](https://a.example "a title") and [b][r]\n\n[r]: https://b.example/x_(y)`,
  ])();
  return Array.from({ length: count }, (_x, i) => {
    let s = Array.from({ length: 2 + Math.floor(rnd() * 8) }, block).join("\n\n") + "\n";
    if (rnd() < .2) s = `---\ntitle: "Note ${i}: x"\ntags: [a]\n---\n` + s;
    return rnd() < .4 ? s.replace(/\n/g, "\r\n") : s;
  });
}
export const FIXTURES: Record<string, { md: string; refs: ReturnType<typeof fixtureRefs> }> = { parity: parityDocument(), cjk: cjkDocument(), "one reference": numberedDocument(1), "forty references": numberedDocument(40) };
export const ORDINARY = { seed: 777002, count: 260 };
// sha256 of what the BASE (OB1 d2666ac9) wrote for them, all styles; made with the same writer (findings)
const BASE_SHA256 = "345cfa1ec5de92bc6ce9daa3ecdc3c09921144d45cc1adf7a2dc6ea951ccd53d";
export async function ordinaryWritten(prepare: typeof prepareDocument, batch: (r: Record<string, unknown>[]) => Promise<string[]>) {
  const f = fmt("md"), st = ["ieee", "elsevier-vancouver", "apa"];
  const docs = [...Object.values(FIXTURES).flatMap((d) => st.map((s) => ({ ...d, s }))), ...ordinaryNotes(ORDINARY.seed, ORDINARY.count).map((md, i) => ({ md, refs: fixtureRefs(3), s: st[i % 3] }))];
  return { docs, written: await batch(docs.map((d) => writing(prepare(d.md, d.refs, f), d.s))) };
}
export { withPandoc };

Deno.test(`RB-9: every fixture and ${ORDINARY.count} generated ordinary notes, in the three styles: the bytes the base wrote, and none refused`, async () => {
  await withPandoc(async (batch) => {
    const { docs, written } = await ordinaryWritten(prepareDocument, batch);
    const off = (await verdicts(batch, written)).map((o, i) => markdownOffence(written[i]) ?? o);
    assertEquals(off.flatMap((o, i) => o ? [`${o}: ${JSON.stringify(docs[i].md).slice(0, 300)}`] : []), []);
    const h = await crypto.subtle.digest("SHA-256", enc(JSON.stringify(written)));
    assertEquals([...new Uint8Array(h)].map((x) => x.toString(16).padStart(2, "0")).join(""), BASE_SHA256, "the written bytes differ from the base's");
    const wrapped = await batch(docs.map((d) => writing(prepareDocument(d.md, d.refs, fmt("md")), d.s, "auto")));
    assertEquals((await verdicts(batch, wrapped)).flatMap((o, i) => (markdownOffence(wrapped[i]) ?? o) ? [`wrapped, ${markdownOffence(wrapped[i]) ?? o}: ${JSON.stringify(docs[i].md).slice(0, 300)}`] : []), []);
    console.log(`RB-9: ${written.length} documents, the base's bytes, 0 refused, wrapped or not`);
  });
});

Deno.test("RB-10: each entry of the allow-list is one a real export needs", async () => {
  const seen = new Set<string>();
  const look = (v: unknown, t = "") => {
    if (Array.isArray(v)) {
      if (v.length === 3 && typeof v[0] === "string" && Array.isArray(v[1]) && Array.isArray(v[2])) {
        for (const c of v[1]) seen.add(`${t}.${t === "CodeBlock" ? "LANG" : c}`);
        for (const [k] of v[2] as string[][]) seen.add(`${t}[${k}]`);
        if (v[0] && t) seen.add(`${t}#${v[0].replace(/^ref-.*/, "ref-")}`);
      }
      v.forEach((x) => look(x, t));
    } else if (v && typeof v === "object") Object.values(v).forEach((x) => look(x, (v as { t?: string }).t ?? t));
  };
  // the reference divs: a format row whose writer keeps them (the registered row writes none)
  const divs = { ...fmt("md"), pandoc_to: fmt("md").pandoc_to.replace("-fenced_divs", "") };
  const md = NOTE("<https://a.example/x> <me@example.com> :smile:\n\n```js\nx\n```");
  for (const [format, st] of [[fmt("md"), "ieee"], [divs, "ieee"], [divs, "apa"]] as [FormatDef, string][]) {
    const o = await render(input(md, { format, style: style(st) })); // served: verification ran
    for (const r of READERS) {
      const p = new Deno.Command("pandoc", { args: readArgs(r), stdin: "piped", stdout: "piped" }).spawn();
      const w = p.stdin.getWriter();
      await w.write(o.bytes);
      await w.close();
      look(JSON.parse(dec((await p.output()).stdout)).blocks);
    }
  }
  assertEquals([...seen].sort(), [
    "CodeBlock.LANG", "Div#ref-", "Div#refs", "Div.csl-bib-body", "Div.csl-entry", "Div.hanging-indent", "Div.references", "Div[entry-spacing]", "Div[line-spacing]",
    "Link.email", "Link.uri", "Span.emoji", "Span[data-emoji]",
  ].sort());
  assertEquals(Object.keys(ALLOWED).sort(), ["CodeBlock", "Div", "Link", "Span"]);
});

Deno.test("RB-11: the read-back has one limit of its own, beside the credential check's budget, and the readers of two exports never run at once", async () => {
  assertEquals([VERIFY_BUDGET.ms, READ_LIMIT_MS], [15_000, 45_000]);
  // the credential check's budget is its own: none left, and the MD is refused for it, whatever the reading may take
  const c = await assertRejects(() => verifyMarkdown("plain\n", ["rb11-synthetic-key-0011"], "md", new Budget(0)), OutputRejected);
  assertEquals(c.code, "verification-budget");
  assertMatch(c.message, /configured service credential within the verification budget/);
  // the reading's limit is its own: none left, and it is refused for that, with a whole budget unspent
  const l = await assertRejects(() => verifyMarkdown("plain\n", [], "md", new Budget(15_000, 1 << 20, 0)), OutputRejected);
  assertEquals(l.code, "verification-budget");
  assertMatch(l.message, /reading the file back .*did not finish; the limit for/);
  // nothing left when pandoc's turn comes (our own reading took it): that is late, not clean
  const session = sharedPool.open();
  try {
    assertMatch(JSON.stringify(await readBack(enc("plain\n"), () => 0, session)), /"late":"reading the file back with pandoc/);
  } finally {
    session.close();
  }
  // ONE limit for the four together, not one each: they start at once and end at once; and what they take is not the budget's
  await withShim('echo x >> $D/started; case "$*" in *=markdown-*) sleep 1;; *=commonmark_x*) sleep 2;; *) exec sleep 600;; esac', async (dir) => {
    const b = new Budget(15_000, 1 << 20, 3000), t0 = performance.now();
    const e = await quiet(() => assertRejects(() => verifyMarkdown("plain\n", [], "md", b), OutputRejected));
    const took = performance.now() - t0, left = b.run(() => b.deadline - performance.now());
    assertMatch(e.message, /did not finish; the limit for reading it back is 3 s per export/);
    assert(took < 11_000, `${took} ms`); // (a limit for each in turn: 12 s)
    assert(left > 12_500, `the reading was taken from the credential check's budget: ${left} ms left`);
    // the same limit for the next reading of the export: nothing is left of it
    const started = () => Deno.readTextFile(`${dir}/started`).then((x) => x.length, () => 0), n = await started();
    await quiet(() => assertRejects(() => verifyMarkdown("plain\n", [], "md", b), OutputRejected));
    assertEquals(await started(), n, "a second limit was given: pandoc was started again");
  });
  // a worker that is still reading pandoc's answer when the time ends is stopped, too (100 MB of it)
  await withShim('{ printf \'{"pandoc-api-version":[1,23,1,2],"meta":{},"blocks":[\'; yes \'{"t":"HorizontalRule"},\' | head -n 4000000; printf \'{"t":"HorizontalRule"}]}\'; } > $OUT; exit 0', async () => {
    const t0 = performance.now(), e = await quiet(() => assertRejects(() => verifyMarkdown("plain\n", [], "md", new Budget(15_000, 1 << 20, 2500)), OutputRejected));
    assertEquals([e.code, performance.now() - t0 < 60_000], ["verification-budget", true], `${performance.now() - t0} ms: ${e.message}`);
    assertEquals(sharedPool.live, 0, "no worker is left");
  });
  const still = dec((await new Deno.Command("sh", { args: ["-c", 'for p in /proc/[0-9]*; do tr "\\0" " " < $p/cmdline 2>/dev/null; echo; done | grep -E "^(sleep 600|yes|pandoc)" || true'], stdout: "piped" }).output()).stdout);
  assertEquals(still.trim(), "", "a stopped reading leaves no process");
  // an export already refused for a credential starts no pandoc, and is still refused for it
  await withShim("echo x >> $D/ran", async (dir) => {
    const e = await assertRejects(() => verifyMarkdown("see rb11-synthetic-key-0011 here\n", ["rb11-synthetic-key-0011"]), OutputRejected);
    assertEquals(e.code, "credential");
    await assertRejects(() => Deno.stat(`${dir}/ran`), Deno.errors.NotFound);
    await verifyMarkdown("see nothing here\n", ["rb11-synthetic-key-0011"]);
    assertEquals((await Deno.readTextFile(`${dir}/ran`)).trim().split("\n").length, READERS.length);
  });
  // four exports at once, no secret configured (the case that took no slot before): one export's readers after the
  // other's, whatever their pace. Each export is read by all four, and the next one's first starts after its last has
  // ended: so every eight lines of the log are the start and the end of each reader. One of them always starts late.
  await withShim('F=${1}; for a; do case "$a" in --from=*) F="${a#--from=}"; F="${F%%-*}";; esac; done; [ $F = gfm ] && sleep 0.5; echo "+$F" >> $D/log; $REAL "$@"; R=$?; sleep 0.3; echo "-$F" >> $D/log; exit $R', async (dir) => {
    await Promise.all(Array.from({ length: 4 }, () => verifyMarkdown("plain\n", [])));
    const log = (await Deno.readTextFile(`${dir}/log`)).trim().split("\n"), each = READERS.flatMap((r) => [`+${r}`, `-${r}`]).sort();
    assertEquals(log.length, 4 * each.length, log.join(" "));
    for (let i = 0; i < 4; i++) assertEquals(log.slice(i * each.length, (i + 1) * each.length).sort(), each, `export ${i + 1} of ${log.join(" ")}`);
  });
});

Deno.test("RB-31: the reading's scratch folder is removed, whatever became of it - served, refused, out of time, pandoc dead or never started", async () => {
  const tmp = await Deno.makeTempDir({ prefix: "ob-rb31-" }), was = Deno.env.get("TMPDIR"), path = Deno.env.get("PATH") ?? "";
  const left = () => [...Deno.readDirSync(tmp)].map((e) => e.name).filter((n) => n.startsWith("ob-readback-"));
  try {
    const CASES: [string, string, string, Budget, string][] = [
      ["served", "", "plain\n", new Budget(), "served"], ["refused", "", 'x\n\n::: {onclick="E"}\ny\n:::\n', new Budget(), "output-verification"], ["out of time", "exec sleep 600", "plain\n", new Budget(15_000, undefined, 2500), "verification-budget"],
      ["pandoc dead", "kill -9 $$", "plain\n", new Budget(), "output-verification"], ["one of the four dead", 'case "$*" in *gfm*) kill -9 $$;; esac', "plain\n", new Budget(), "output-verification"],
    ];
    for (const [n, script, md, budget, want] of CASES) {
      await withShim(`[ -d "\${OUT%/*}" ] && echo "\${OUT%/*}" >> $D/folders\n${script}`, async (dir) => {
        Deno.env.set("TMPDIR", tmp);
        const got = await quiet(() => verifyMarkdown(md, [], "md", budget).then(() => "served", (e) => (e as OutputRejected).code));
        assertEquals([got, left()], [want, []], n);
        // (it was there, and in the place looked at; our own reading refuses the hostile text before pandoc is asked)
        const folders = await Deno.readTextFile(`${dir}/folders`).catch(() => "");
        if (n !== "refused") assert(folders.startsWith(`${tmp}/ob-readback-`), `${n}: ${folders}`);
      });
    }
    // refused by pandoc's reading, not by ours: with its folder in use
    await withShim('echo "$OUT" >> $D/folders', async (dir) => {
      Deno.env.set("TMPDIR", tmp);
      assertEquals(await quiet(() => verifyMarkdown("www.e`<b onclick=E>`\n", []).then(() => "served", (e) => (e as OutputRejected).code)), "output-verification");
      assertEquals([left(), (await Deno.readTextFile(`${dir}/folders`)).startsWith(`${tmp}/ob-readback-`)], [[], true]);
    });
    Deno.env.set("TMPDIR", tmp);
    Deno.env.set("PATH", "/nonexistent");
    assertEquals([await quiet(() => verifyMarkdown("plain\n", []).then(() => "served", (e) => (e as OutputRejected).code)), left()], ["output-verification", []], "never started");
  } finally {
    Deno.env.set("PATH", path);
    was === undefined ? Deno.env.delete("TMPDIR") : Deno.env.set("TMPDIR", was);
    await Deno.remove(tmp, { recursive: true });
  }
});

Deno.test("RB-12: a reference's fields - a fence or an attribute joined across citeproc's tags is written as text", async () => {
  const V: Record<string, string> = {
    attribute: `x ${E}`, "nocase split": `x {<span class="nocase">onclick="EVIL()"}</span>`, "empty tag split": `x {<i></i>onclick="EVIL()"}`, "small caps": `x {<sc></sc>onclick="EVIL()"}`,
    "nocase fence": `::<span class="nocase">: ${E}</span>`, "tag fence": `:<b></b>:: ${E}`, "brace at the end": "x {", script: `x java<b></b>script:alert(1)`,
  };
  const written: string[] = [], names: string[] = [];
  const f = fmt("md");
  await withPandoc(async (batch) => {
    const reqs: Record<string, unknown>[] = [];
    for (const st of ["ieee", "elsevier-vancouver", "apa"]) {
      for (const [n, v] of Object.entries(V)) {
        for (const k of ["title", "container-title", "publisher", "volume", "page", "author", "DOI", "URL"]) {
          const refs = fixtureRefs(1);
          const c = refs[0].csl as Record<string, unknown>;
          if (k === "author") c.author = [{ literal: v }, { family: v, given: 'onclick="EVIL()"}' }];
          else if (k === "URL") c.URL = "http://a.example/" + v;
          else c[k] = v;
          names.push(`${n}, ${k}, ${st}`);
          reqs.push(writing(prepareDocument(NOTE("b"), refs, f), st));
        }
      }
    }
    written.push(...await batch(reqs));
    assertEquals(names.filter((_n, i) => written[i].split("# References")[1].includes(":::")), [], "a colon run joined across a tag");
    assertEquals(names.filter((n, i) => /^brace at the end, (title|publisher|container-title)/.test(n) && written[i].includes("x {") && !written[i].includes(`x {${WJ}`)), [], "a brace that ends a field: the next field is not in sight");
    const act = await actives(batch, written), off = await verdicts(batch, written);
    assertEquals(names.filter((_n, i) => act[i] || off[i]).map((n) => `${n}: ${act[names.indexOf(n)]} ${off[names.indexOf(n)]}`), []);
    console.log(`RB-12: ${written.length} references`);
  });
});

Deno.test("RB-14: maths a reader without maths could take for a tag is written so that none does, and other maths keeps its bytes", async () => {
  const f = fmt("md");
  const HOSTILE: Record<string, string> = {
    tag: 'a<b onclick="EVIL()">x</b>', script: "<script>EVIL()</script>", "tag across two maths": 'a<b x="$ y $" onclick="EVIL()">', slash: "<svg/onload=EVIL()>", comment: "a<!-- x -->", instruction: "a<?x ?>", declaration: "a<!X y>", cdata: "a<![CDATA[x]]>",
    autolink: "<https://a.example>", "script autolink": "<javascript:alert(1)>", mail: "<a@b.example>", "in text": "\\text{if <b onclick=EVIL()>x</b>}", "script link": "[a](javascript:alert(1))", "script image": "![a](javascript:alert(1))", "escaped": '\\<b onclick="EVIL()">', two: "<b><i onclick=EVIL()>",
    "an unknown scheme": "<ab:cd>", "after a line": 'a\n<b onclick="EVIL()">', "attribute on its own line": 'a<b\nonclick="EVIL()">',
  };
  // (`: $$` after a term is not display maths to the note's parser: its TeX is text, refused as raw TeX before and now)
  // what is written for a formula no reader takes for markup: exactly what was typed
  const PLAIN = ["a<b", "a<b, c>d", "x<y z", "0<x<1", "a < b > c", "i<j \\le k", "f(x)<g(x)", "a<b^{2}>c", "x<-1", "<", "a<", "\\langle x|y \\rangle", "[0,1](x)", "\\sum_{i=1}^{n} x_i<\\infty", "a\\<b", "x<\\alpha>y", "\\begin{cases} 1 & x<0 \\\\ 0 \\end{cases}"];
  const forms = (x: string): [string, string][] => [["inline", `v $${x}$ w`], ["display", `$$\n${x}\n$$`]];
  await withPandoc(async (batch) => {
    const rows: [string, string][] = [];
    for (const [n, x] of Object.entries(HOSTILE)) for (const [k, b] of forms(x)) for (const [c, wrap] of Object.entries(CONTAINERS)) if (!(k === "display" && c === "definition list")) rows.push([`${n}, ${k}, ${c}`, wrap(b)]);
    const out = await batch(rows.map(([, b], i) => writing(prepareDocument(NOTE(b), fixtureRefs(1), f), "ieee", i % 2 ? "auto" : "none")));
    const act = await actives(batch, out), off = await verdicts(batch, out);
    console.log(`RB-14: ${(await actives(batch, out, OLD)).filter((x) => x).length} of the rows are active for ${OLD.join(" or ")}, which are not covered`);
    assertEquals(rows.flatMap(([n], i) => act[i] || off[i] || markdownOffence(out[i]) ? [`${n}: ${act[i]} ${off[i]} ${markdownOffence(out[i])}`] : []), []);
    const plain = PLAIN.flatMap(forms);
    const kept = await batch(plain.map(([, b]) => writing(prepareDocument(b + "\n", [], f))));
    assertEquals(plain.flatMap(([, b], i) => kept[i] === b + "\n" ? [] : [`${b} -> ${kept[i]}`]), []);
    // the same two, as the changes a person sees: a space, printed only where TeX prints text
    const seen = await batch(["$x<y>z$", "$\\text{List<b>}$", "$\\mbox{a <b> c}$"].map((b) => writing(prepareDocument(b + "\n", [], f))));
    assertEquals(seen, ["$x< y>z$\n", "$\\text{List< b>}$\n", "$\\mbox{a < b> c}$\n"]);
    console.log(`RB-14: ${rows.length} rows, inert for ${ORACLES.length} readers, none refused; ${plain.length} plain formulas keep their bytes`);
  });
});

Deno.test("RB-15: a footnote of one word is not a link definition for a reader without footnotes, and is not refused", async () => {
  const CHANGED = ["doi:10.1000/x", "Note:", "ISBN:978-0", 'see: "a title"', "javascript:alert(1)", "*doi:10.1/x*", "`a:b`", "doi:10.1000/x\nmore text"];
  const KEPT = ["https://a.example/x", "ibid", "See: Smith 2020", 'See: "A paper", 2020.', "a note: with a colon", "10:30 in the morning", "**bold** text"];
  await withPandoc(async (batch) => {
    for (const wrap of ["none", "auto"] as const) {
      const all = [...CHANGED, ...KEPT];
      const out = await batch(all.map((x) => writing(prepareDocument(`a[^1] b\n\n[^1]: ${x}\n`, [], fmt("md")), "ieee", wrap)));
      const off = await verdicts(batch, out);
      assertEquals(all.flatMap((x, i) => off[i] ? [`${x}: ${off[i]}`] : []), []);
      assertEquals(all.map((_x, i) => out[i].includes(`[^1]: ${WJ} `)), all.map((_x, i) => i < CHANGED.length), out.join("\n--\n"));
    }
    // a footnote that begins with code, also inside a list or a quote: code for every reader, its text kept
    const T3 = "```", codes = ["x\n<b onclick=EVIL()>", '<div onclick="EVIL()">\nx\n</div>', "[a](javascript:void(0))", "javascript:EVIL()"];
    const notes = codes.flatMap((c) => ["", "- ", "> ", "- > "].map((m) => `a[^1]\n\n[^1]: ` + `${T3}\n${c}\n${T3}`.split("\n").map((l, i) => (i ? "    " + m.replace("-", " ") : m) + l).join("\n") + "\n"));
    const plain = `a[^1]\n\n[^1]: ${T3}\n    let x = 1;\n    ${T3}\n`;
    const out = await batch([...notes, plain].map((x) => writing(prepareDocument(x, [], fmt("md")))));
    assertEquals((await actives(batch, out, [...ORACLES, "markdown_phpextra"])).filter((x) => x), []);
    assertEquals((await verdicts(batch, out)).map((o, i) => o ?? markdownOffence(out[i])).flatMap((o, i) => o ? [`${o}: ${JSON.stringify(out[i])}`] : []), []);
    assert(!out.at(-1)!.includes(WJ), "ordinary code in a footnote keeps its bytes");
  });
});

Deno.test("RB-16: code and maths samples in every container - no reader takes one for raw HTML or an attribute, but where listed", async () => {
  const CODE: Record<string, string> = {
    html: '<div onclick="EVIL()">\n  <script>x()</script>\n</div>', jsx: "<Button onClick={() => go()} />", c: "int f() {\n  a = {1, 2};\n}", attr: '# h {#id .cls onclick="EVIL()"}', py: 'x = {**a}\n{x=1}', tex: "\\section{A}\n\\begin{x}\\end{x}", div: "::: warning\ntext\n:::",
    md: "[a](javascript:void(0)) ![b](file:///x)", comment: "<!-- x -->\n<b onclick=EVIL()>", blank: 'a\n\n<b onclick="EVIL()">x</b>\n\n    {x=1}', definition: "[a]: javascript:x\n[^1]: javascript:x",
  };
  const MATHS = ["\\sum_{i=1}^{n} x_i", "\\{x=1\\}", "<x>", "<x|y>", "a<b>c", "\\begin{aligned}\na &= b \\\\\nc &= d\n\\end{aligned}", "- x\n+ y", "[a](b)", "\\text{if } {x=1}", "> 0", "a^* b^*"];
  const PLACES: Record<string, (s: string) => string> = {
    ...CONTAINERS, "after bullets": (s) => `- a\n- b\n\n${s}`, "after numbers": (s) => `1. a\n2. b\n\n${s}`, "after nested bullets": (s) => `- a\n  - b\n\n${s}`, "after a footnote": (s) => `x[^1]\n\n[^1]: n\n\n${s}`,
    "second in a bullet": (s) => pad("- ", "  ")(`a\n\n${s}`), "second in a number": (s) => pad("1. ", "   ")(`a\n\n${s}`), "second in a quoted bullet": (s) => pad("> - ", ">   ")(`a\n\n${s}`), "after bullets in a bullet": (s) => pad("- ", "  ")(`a\n\n  - b\n\n${s}`),
    "second in a footnote": (s) => `x[^1]\n\n[^1]: n\n\n${pad("    ", "    ")(s)}`, "after a table": (s) => `${TABLE}\n\n${s}`, "after bullets and a table": (s) => `- a\n- b\n\n${TABLE}\n\n${s}`,
  };
  const rows: [string, string][] = [];
  for (const [p, w] of Object.entries(PLACES)) {
    for (const [n, c] of Object.entries(CODE)) {
      rows.push([`block ${n} | ${p}`, w("```\n" + c + "\n```")], [`block with a language ${n} | ${p}`, w("```html\n" + c + "\n```")]);
      rows.push([`span ${n} | ${p}`, w("v `" + c.replace(/\s*\n\s*/g, " ") + "` w")]);
    }
    for (const m of MATHS) rows.push(...(p === "definition list" ? [] : [[`display ${m} | ${p}`, w(`$$\n${m}\n$$`)] as [string, string]]), [`inline ${m} | ${p}`, w(`v $${m.replace(/\n/g, " ")}$ w`)]);
  }
  await withPandoc(async (batch) => {
    for (const wrap of ["none", "auto"] as const) {
      const out = await batch(rows.map(([, b]) => writing(prepareDocument(`# P\n\n${b}\n\nend\n`, [], fmt("md")), "ieee", wrap)));
      const off = await verdicts(batch, out), act = await actives(batch, out);
      const refused = rows.flatMap(([n], i) => off[i] ?? markdownOffence(out[i]) ? [n] : []);
      assertEquals(rows.flatMap(([n], i) => act[i] && !off[i] && !markdownOffence(out[i]) ? [`${n}: ${act[i]}`] : []), [], "served active");
      console.log(`RB-16 (${wrap}): ${rows.length} rows, refused: ${refused.join("; ")}`);
      assertEquals(refused.filter((n) => !/^block (html|jsx|attr|py|comment|blank|md|definition|tex) \| after bullets and a table$/.test(n)), []);
    }
  });
});

Deno.test("RB-17: the five families of round 4 and the five ordinary notes - none refused, none active, for all four readers", async () => {
  const T3 = "```";
  const A = ["a<b onclick=E>x</b>", 'a<a href="javas&#99;ript:E">x</a>', "<script>E</script>"];
  const HOSTILE: Record<string, string> = {
    ...Object.fromEntries(A.flatMap((x, i) => [[`A${i}`, `$${x}$`], [`A${i} display`, `$$\n${x}\n$$`], [`A${i} in a link`, `[$${x}$](https://a.example)`], [`A${i} strong`, `**$${x}$**`], [`A${i} cell`, `| a |\n|---|\n| $${x}$ |`], [`A${i} caption`, `${TABLE}\n\nTable: c $${x}$`], [`A${i} heading`, `# h $${x}$`], [`A${i} list`, `- $${x}$`]])),
    B1: "$`$ `<b onclick=E>x</b>`", B2: "$a`b$ `<b onclick=E>x</b>`", B3: "$``$ ``<b onclick=E>x</b>``", B4: "$`$ `[x](javascript:E)`", B5: "$$\na`b\n$$\n`<b onclick=E>x</b>`",
    C1: `a[^1]\n\n[^1]: ${T3}\n    <b onclick=E>x</b>\n    ${T3}`, C2: "a[^1]\n\n[^1]: ~~~\n    <b onclick=E>x</b>\n    ~~~", C3: `a[^1]\n\n[^1]: - ${T3}\n      <b onclick=E>x</b>\n      ${T3}`,
    D1: "http://a.example/&lt;b onclick=E&gt;", D2: "www.a.example/&lt;b onclick=E&gt;", D3: "http://a.example/&lt;img src=x onerror=E&gt;", D4: "http://a.example/\\<b onclick=E\\>",
    E1: "www.e`<b onclick=E>`", E2: "see http://a.example/x`[x](javascript:E)`", E3: "**www.e**`<b onclick=E>`", E4: "a@b.example`x` and `<b onclick=E>x</b>`",
    "footnote, script": "a[^1]\n\n[^1]: javascript:E",
  };
  const ORDINARY5: Record<string, string> = {
    "a one-word footnote": "a[^1]\n\n[^1]: Smith:2020", "a DOI footnote": "a[^1]\n\n[^1]: doi:10.5555/x", "a footnote that begins with code": `a[^1]\n\n[^1]: ${T3}\n    a<b>\n    ${T3}`, "a backtick between dollars": "$f`(x)$ and `a<b>`", "maths with angle brackets": "$x<y>z$",
    // and what is as common
    "a link footnote": "a[^1]\n\n[^1]: [Smith](https://a.example/x)", "a linked code footnote": "a[^1]\n\n[^1]: [`f<T>`](https://a.example/x)", "an address footnote": "a[^1]\n\n[^1]: https://a.example/x", "an address in brackets": "see (https://a.example/x(y)), https://b.example/?a=1&b=2.", "an address and code": "https://a.example/x `a<b>`", "an address, comma, quote": "www.a.example, https://a.example/x. \"https://a.example/y\" (www.a.example) `a<b>`",
    "an address with code on it": "https://a.example/`x`", "a mention": "@me: `Vec<T>` and a@b.example, `Vec<T>`", "code that touches a word": "the type`a<b>`, (`Vec<T>`) and x/`<id>`",
  };
  for (const [kind, notes] of [["hostile", HOSTILE], ["ordinary", ORDINARY5]] as const) {
    const names = Object.keys(notes), out: string[] = [];
    for (const n of names) out.push(dec((await render(input(notes[n] + "\n", { refs: [], wrapNone: names.indexOf(n) % 2 === 0 }))).bytes)); // served, or this throws
    const bad = await withPandoc((b) => actives(b, out));
    assertEquals(names.flatMap((n, i) => bad[i] ? [`${kind} ${n}: ${bad[i]}`] : []), []);
    if (kind === "ordinary") assertEquals(out.slice(5), names.slice(5).map((n) => notes[n as keyof typeof notes] + "\n"), "these keep their bytes");
  }
});

Deno.test("RB-19: a backslash in text is exported, and every reader sees one: no false refusal, no lost character", async () => {
  // [the note, what a person must read]. The base refuses or garbles most of them.
  const N: [string, string][] = [
    ["\\p{L}", "\\p{L}"], ["\\n", "\\n"], ["\\s*", "\\s*"], ["\\x{1F600}", "\\x{1F600}"], ["\\N{BULLET}", "\\N{BULLET}"], ["\\A{x}\\z", "\\A{x}\\z"], ["C:\\Users\\me and D:\\a", "C:\\Users\\me and D:\\a"],
    ["x \\input{/etc/passwd} y", "x \\input{/etc/passwd} y"], ["\\begin{x}\\end{x}", "\\begin{x}\\end{x}"],
    ["a\\\\.b \\\\(x\\\\)", "a\\.b \\(x\\)"], ["\\\\* z", "\\* z"], ["\\\\\\\\server\\share", "\\\\server\\share"], ["a \\\\ b", "a \\ b"], ["end \\\\", "end \\"], ["F:\\ are G:\\\\ is", "F:\\ are G:\\ is"], ["\\  two", "\\ two"], ["\\*not em\\* \\_ \\#", "*not em* _ #"], ["C:\\{x} \\\\{y}", "C:{x} \\{y}"],
    ["a&#92;d &#92;", "a\\d \\"], ["q ~\\~", "q ~~"], // (inside a bare address gfm shows both: it reads an address as it is written)
  ];
  const T3 = "```";
  await withPandoc(async (batch) => {
    const rows: [string, string, string][] = [];
    for (const [n, t] of N) for (const [c, w] of Object.entries(CONTAINERS)) rows.push([`${n} | ${c}`, w(n), t]);
    for (const [n, t] of N) rows.push([`${n} | cell`, `| ${n} | b |\n|---|---|\n| 1 | 2 |`, t], [`${n} | caption`, `${TABLE}\n\nTable: ${n}`, t], [`${n} | heading`, `# q ${n} q`, t], [`${n} | strong`, `**q ${n} q**`, t], [`${n} | link text`, `[q ${n} q](https://a.example)`, t]);
    const out = await batch(rows.map(([, b], i) => writing(prepareDocument(b + "\n", [], fmt("md")), "ieee", i % 2 ? "auto" : "none")));
    const off = await verdicts(batch, out);
    assertEquals(rows.flatMap(([n], i) => off[i] ?? markdownOffence(out[i]) ? [`${n}: ${off[i] ?? markdownOffence(out[i])}`] : []), []);
    const flat = (x: string) => x.replace(/\u2060/g, "").replace(/\s+/g, " ");
    const seen = await Promise.all(READERS.map((r) => batch(out.map((text) => ({ text, from: r, to: "json" })))));
    const strs = (v: unknown): string => Array.isArray(v) ? v.map(strs).join("") : v && typeof v === "object" ? ((v as { t?: string }).t === "Str" ? String((v as { c: string }).c) : /^(Space|SoftBreak|LineBreak)$/.test((v as { t?: string }).t ?? "") ? " " : Object.values(v).map(strs).join("")) : "";
    assertEquals(rows.flatMap(([n, , t], i) => READERS.flatMap((r, k) => flat(strs(JSON.parse(seen[k][i]).blocks)).includes(flat(t)) ? [] : [`${n} by ${r}: ${JSON.stringify(out[i])}`])), []);
    // beside every kind of emphasis: the backslash, and no internal token
    const by = ["*x*", "**x**", "***x***", "~~x~~", "*x `y`*", "**x `y`**", "*(x)*", "**x.**", "*x **y***", "[x](https://a.example)", "`x`", "$x$"].flatMap((e) => ["", "d", "{x", "(", ".", " q"].flatMap((q) => [`${e}\\\\${q}`, `q\\\\${e}`]));
    const beside = await batch(by.map((x) => writing(prepareDocument(x + "\n", [], fmt("md")))));
    assertEquals(beside.filter((x) => /[a-p]{10}/.test(x) || !x.includes("\\\\")), []);
    // code, maths, targets and titles as they were; a hard break is still one
    const same = ["`\\d` and `\\\\.`", `${T3}js\n/\\d+\\./\n${T3}`, "$\\alpha \\{x\\}$", "$$\n\\frac{a}{b} \\\\\n$$", '[a](https://a.example/x "t")', "x\\\ny"];
    assertEquals(await batch(same.map((x) => writing(prepareDocument(x + "\n", [], fmt("md"))))), same.map((x) => (x.startsWith(T3) ? x.replace(T3, T3 + " ") : x) + "\n"));
    // the other formats are handed two, which pandoc reads as one (markdown four: one more for its writer)
    const refs = fixtureRefs(1);
    (refs[0].csl as Record<string, unknown>).title = "On C:\\Users and \\. x";
    for (const k of ["txt", "docx", "pdf"]) {
      const q = prepareDocument(`D:\\a ${cite1}\n`, refs, fmt(k));
      assert(q.markdown.includes("D:\\\\a") && !q.markdown.includes("D:\\\\\\"), k);
      assertEquals(q.references[0].title, "On C:\\Users and \\. x", k);
    }
    // a reference's fields
    const [ref] = await batch([writing(prepareDocument(`x ${cite1}\n`, refs, fmt("md")))]);
    assertEquals([(await verdicts(batch, [ref]))[0], markdownOffence(ref)], [null, null]);
    for (const text of await batch(READERS.map((from) => ({ text: ref, from, to: "json" })))) assert(flat(strs(JSON.parse(text).blocks)).includes("On C:\\Users and \\. x"), ref);
    console.log(`RB-19: ${rows.length} rows`);
  });
});

Deno.test("RB-20: the joiner after a brace - exactly where one of the four readers takes it for attributes, form by form, place by place", async () => {
  const FORMS = ["{{ .Values.x }}", "{{ .Values.image.repository }}:{{ .Values.tag }}", "${X:=y}", "{# note #}", "{x=}", 'f"{x=}"', "{#if x}", "{#if}", "{{#each items}}", "{.a = 1, .b = 2}", '{version="1.0", features=1}', '{version="1.0"}', '{method="GET",code="200"}', '{method="GET" code="200"}', "{thread=main}", "{x=1,y=2}", "{#tag}", "{#1}", "{.lead}",
    "{: .lead}", "{.1a}", "{#a b}", "{a=b c}", "{a=b .c}", "{.a.b}", "{.a,b}", "{#a#b}", "{a='b'}", '{a=b"c}', '{a="b"c=d}', "{.a", "{a=b", "{_a=1}", "{:a=1}", "{1a=1}", "{a.b=1}", "{a-b=1}", "{a/b=1}", "{@a=1}", "{a==1}", "{a=1;b=2}", "{.}", "{#}", "{é=1}", "{.é}", "{a=é}", "{.a}{.b}", "{ .a }", "{\t.a}", "{.a\n.b}", "{\n.a}",
    "{a=1}}", "{-}", "{.a!}", "{a!=1}", "{a=(b)}", "{.a:b}", "{.a/b}", "{a+b=1}", "{}", "{ }", "{", "{a}", "{a: 1}", "{x = 1}", '{a="b c"}', '{a="}"}', "{a=b,c}", "{.a .b #c d=e}", '{a="b *c* d"}', '{.a t="*c*"}'];
  const PLACES: Record<string, (x: string) => string> = {
    "in a sentence": (x) => `hi ${x} there`, "at a sentence's end": (x) => `hi ${x}`, "alone, then a list": (x) => `${x}\n\n- hi`, "alone, then its rest": (x) => `${x}\n\n.z}\n\n# hi`, "ending a heading": (x) => `# hi ${x.replace(/\n/g, " ")}`, "in a heading": (x) => `# hi ${x.replace(/\n/g, " ")} there`,
    "ending a caption": (x) => `${TABLE}\n\nTable: hi ${x}`, "in a cell, the row after it": (x) => `| a | b |\n|---|---|\n| 1 | hi ${x.replace(/\n/g, " ")} |\n| .z} | 2 |`,
  };
  await withPandoc(async (batch) => {
    const rows = Object.entries(PLACES).flatMap(([p, w]) => FORMS.map((x) => ({ p, x, note: w(x) })));
    const out = await batch(rows.map((q) => writing(prepareDocument(q.note + "\n", [], fmt("md")))));
    // what the readers make of the same file without the joiners
    const bare = await verdicts(batch, out.map((t) => t.replaceAll(WJ, ""))), kept = await verdicts(batch, out);
    assertEquals(rows.flatMap((q, i) => kept[i] ? [`${q.x} ${q.p}: ${kept[i]}`] : []), [], "with the joiners no reader takes one");
    const wrong = rows.flatMap((q, i) => out[i].includes("{" + WJ) === (bare[i] !== null) ? [] : [`${JSON.stringify(q.x)} ${q.p}: ${bare[i] ? "taken, no joiner" : "joiner, not taken"}`]);
    console.log(`RB-20: ${rows.length} rows, ${bare.filter((x) => x).length} taken by a reader; joiners not needed: ${wrong.join("; ") || "none"}`);
    assertEquals(wrong.filter((x) => !SPARE.has(x)), []);
  });
});
// joiners the guard writes though no reader takes the brace there: a paragraph that is only the opening of a block
// is read on into the next paragraph, which the guard does not look at
const SPARE = new Set(["{.a", "{a=b", "{", "{a=1}}"].flatMap((x) => [`${JSON.stringify(x)} alone, then a list: joiner, not taken`, `${JSON.stringify(x)} alone, then its rest: joiner, not taken`]).concat(['{a="b *c* d"}', '{.a t="*c*"}'].map((x) => `${JSON.stringify(x)} ending a heading: joiner, not taken`))); // (the heading's rule has cut the closing brace)

Deno.test("RB-21: a file of any size is read back - hostile text after 64 K, 200 K and 1 M characters is refused", async () => {
  for (const n of [70_000, 200_000, 1_000_000]) {
    for (const secrets of [[], ["rb21-synthetic-key-0011"]]) {
      const md = "plain words here\n\n".repeat(Math.ceil(n / 18)) + `hello ${E}\n`;
      assertEquals(markdownOffence(md), null, "the first pass does not see it");
      const e = await assertRejects(() => verifyMarkdown(enc(md), secrets, "md", new Budget(120_000, undefined, 300_000)), OutputRejected, undefined, String(n));
      assertEquals(e.code, "output-verification", e.message);
    }
  }
});

Deno.test("RB-22: every pattern of the allow-list is whole: nothing before it, nothing after it, nothing on another node", () => {
  const span = (a: unknown) => doc(para({ t: "Span", c: [a, [str("x")]] })), div = (a: unknown) => doc({ t: "Div", c: [a, []] }), link = (a: unknown) => doc(para({ t: "Link", c: [a, [], ["https://a.example", ""]] })), code = (a: unknown) => doc({ t: "CodeBlock", c: [a, "x"] });
  const NO: Record<string, unknown> = {};
  for (const v of ["", "a b", "smile x", " smile", "smile\"", "a".repeat(65)]) NO[`emoji value '${v}'`] = span(["", ["emoji"], [["data-emoji", v]]]);
  for (const c of ["emojis", "xemoji", "Emoji"]) NO[`span class ${c}`] = span(["", [c], []]);
  NO["two span classes"] = span(["", ["emoji", "emoji"], []]);
  for (const k of ["entry-spacing", "line-spacing"]) for (const v of ["", "0x", "x0", "1 2", "1000", "-1"]) NO[`${k} '${v}'`] = div(["refs", ["references"], [[k, v]]]);
  for (const k of ["entry-spacings", "xline-spacing", "style"]) NO[`div key ${k}`] = div(["refs", [], [[k, "0"]]]);
  for (const i of ["refs2", "xrefs", "ref-", "xref-a", "ref-a b", "ref-a\"", "ref-" + "a".repeat(201)]) NO[`div id '${i.slice(0, 20)}'`] = div([i, ["references"], []]);
  for (const c of ["xreferences", "referencesx", "csl-entry x", "xcsl-bib-body", "hanging-indents"]) NO[`div class '${c}'`] = div(["refs", [c], []]);
  for (const c of ["1a", "a b", "-a", "a!", "a".repeat(41)]) NO[`one div class '${c.slice(0, 9)}'`] = div(["", [c], []]);
  for (const c of ["uris", "xuri", "emails", "xemail", "URI"]) NO[`link class ${c}`] = link(["", [c], []]);
  NO["two link classes"] = link(["", ["uri", "email"], []]);
  for (const c of ["a b", "", "a\"", "a".repeat(41)]) NO[`code class '${c.slice(0, 9)}'`] = code(["", [c], []]);
  NO["one plain class beside a listed key"] = div(["", ["note"], [["entry-spacing", "0"]]]);
  // one plain class is a div's alone
  const one = ["", ["note"], []];
  Object.assign(NO, {
    "class on a span": span(one), "class on a link": link(one), "class on a header": doc({ t: "Header", c: [1, one, []] }), "class on inline code": doc(para({ t: "Code", c: [one, "x"] })), "class on an image": doc(para({ t: "Image", c: [one, [], ["a.png", ""]] })), "class on a figure": doc({ t: "Figure", c: [one, [null, []], []] }),
    "class on a table": doc(table({ a: one })), "class on a table head": doc(table({ ha: one })), "class on a table row": doc(table({ ra: one })), "class on a table cell": doc(table({ ca: one })), "class on a table body": doc(table({ ba: one })), "class on a table foot": doc(table({ fa: one })),
    // and no raw node, however it begins
    "raw html that begins as tex": doc(para({ t: "RawInline", c: ["html", "\\a<b onclick=E>"] })), "raw html, one letter": doc(para({ t: "RawInline", c: ["html", "\\a"] })), "raw tex block": doc({ t: "RawBlock", c: ["tex", "\\p{L}"] }), "raw tex": doc(para({ t: "RawInline", c: ["tex", "\\a"] })), "raw of no format": doc(para({ t: "RawInline", c: ["", ""] })),
  });
  assertEquals(Object.entries(NO).filter(([, d]) => treeOffence(d) === null).map(([n]) => n), [], "let through");
  for (const d of [span(["", ["emoji"], [["data-emoji", "+1"]]]), div(["ref-src-a.b:c", ["csl-entry"], []]), div(["refs", [], [["entry-spacing", "100"], ["line-spacing", "0"]]]), code(["", ["c++"], []]), div(["", ["a".repeat(40)], []]), link(["", ["email"], []])]) assertEquals(treeOffence(d), null);
});

Deno.test("RB-23: the space after `<` in maths - exactly where one of the four readers takes it for markup, form by form", async () => {
  const FORMS = ["a<b", "a<b, c>d", "x<y z", "a<b>c", "a<b/>c", "a</b>c", "a</b", "a<b c>d", "a<b c=d>e", 'a<b c="d">e', "a<b c='d e'>f", "a<b c=>d", "a<b =c>d", "a<b,c>d", "a<b+c>d", "a<b_c>d", "a<b^2>c", "a<2b>c", "a<b\\c>d", "a<b-c>d", "n<!m", "n<!m>k", "n<!M>k", "n<!M x>k", "n<!m x>k", "a<!--b-->c", "a<!--b", "a<?b?>c", "a<?b", "a<![CDATA[b]]>c", "a<![b]>c", "a<ab:cd>e", "a<https://b.example>c",
    "a<c@d.example>e", "a<\nb>c", "a<b\nc>d", "a\n<b", "a\n<p", "a\n<p x", "a\n<b>", "a\n<b> c", "a\n<li>", "a\n</p", "a\n<!--", "a\n<?b", "a\n<!m", "a\n<pre", "a\n    <p", "<p", "<b", "<h1 x", "<hx", "\\text{a <b> c}", "x<y>z", "<x|y>", "<x>", "\\langle x<y \\rangle", "a<b\"c>d", "a<<b>c", "f<T>(x)<g<U>(y)"];
  const PLACES: Record<string, (x: string) => string> = { inline: (x) => `v $${x}$ w`, alone: (x) => `$${x}$`, display: (x) => `$$\n${x}\n$$`, "display in a list": (x) => `- $$\n  ${x.replace(/\n/g, "\n  ")}\n  $$` };
  await withPandoc(async (batch) => {
    const rows = Object.entries(PLACES).flatMap(([p, w]) => FORMS.map((x) => ({ p, x, note: w(x) })));
    const out = await batch(rows.map((q) => writing(prepareDocument(q.note + "\n", [], fmt("md")))));
    const bare = await verdicts(batch, out.map((t) => t.replaceAll("< ", "<"))), kept = await verdicts(batch, out);
    assertEquals(rows.flatMap((q, i) => kept[i] ?? markdownOffence(out[i]) ? [`${JSON.stringify(q.x)} ${q.p}: ${kept[i] ?? markdownOffence(out[i])}`] : []), [], "refused with the spaces");
    const wrong = rows.flatMap((q, i) => out[i].includes("< ") === (bare[i] !== null) ? [] : [`${JSON.stringify(q.x)} ${q.p}: ${bare[i] ? "taken, no space" : "space, not taken"}`]);
    console.log(`RB-23: ${rows.length} rows, ${bare.filter((x) => x).length} taken; not exact: ${wrong.join("; ") || "none"}`);
    assertEquals(wrong, []);
  });
});

Deno.test("RB-24: a backtick in maths is changed only where a reader would pair it with a later code span that holds markup", async () => {
  const BAD = "`<b onclick=E>x</b>`", Q = "‘";
  // [note, the maths as it is written]
  const ROWS: [string, string][] = [
    ["$f`(x)$ and `a<b>`", `$f${Q}(x)$`], ["$`$ " + BAD, `$${Q}$`], ["$a``b$ and `` c`<b onclick=E>x</b> ``", `$a${Q}${Q}b$`], ["$a`b$ and `x` and " + BAD, `$a${Q}b$`], ["| a | b |\n|---|---|\n| $a`b$ | " + BAD + " |", `$a${Q}b$`], ["| a |\n|---|\n| $a`b$ |\n| " + BAD + " |", `$a${Q}b$`], ["**$a`b$** " + BAD, `$a${Q}b$`],
    ["$x\\\\`y$ " + BAD, `$x\\\\${Q}y$`],
    ["$a``b$ and ``<b onclick=E>x</b>``", "$a``b$"], ["$a`b``c$ and `a<b>`", "$a" + Q + "b``c$"], // runs of another length never pair (the writer gives this span one)
    // nothing after it to pair with, or nothing there that acts: as typed
    ["$f`(x)$", "$f`(x)$"], ["$f`(x)$ and `x`", "$f`(x)$"], ["`a<b>` then $f`(x)$", "$f`(x)$"], ["$f`(x)$\n\n`a<b>`", "$f`(x)$"], ["- $f`(x)$\n- `a<b>`", "$f`(x)$"], ["$\\text{``so''}$ is", "$\\text{``so''}$"], ["$`a`$", "$`a`$"],
    // TeX's grave accent, never
    ["$\\`{a}$ and `a<b>`", "$\\`{a}$"], ["$\\`e$", "$\\`e$"],
  ];
  await withPandoc(async (batch) => {
    for (const wrap of ["none", "auto"] as const) {
      const out = await batch(ROWS.map(([n]) => writing(prepareDocument(n + "\n", [], fmt("md")), "ieee", wrap)));
      const off = await verdicts(batch, out), act = await actives(batch, out);
      assertEquals(ROWS.flatMap(([n, m], i) => [...(out[i].includes(m) ? [] : [`${n}: ${JSON.stringify(out[i])}`]), ...(act[i] ? [`${n}: ACTIVE`] : []), ...(off[i] ? [`${n}: ${off[i]}`] : [])]), []);
      // and each change was needed: put back, a reader takes the code's markup
      const back = await verdicts(batch, out.map((x) => x.replaceAll(Q, "`")));
      assertEquals(ROWS.flatMap(([n, m], i) => m.includes(Q) === (back[i] !== null) ? [] : [`${n}: ${back[i]}`]), []);
    }
    // a grave accent that hostile code would need changed: not changed; refused or inert
    const [g] = await batch([writing(prepareDocument("x` $\\`$ " + BAD + "\n", [], fmt("md")))]);
    assert((await actives(batch, [g]))[0] === null || (await verdicts(batch, [g]))[0] !== null);
  });
});

Deno.test("RB-25: no character is lost after a backslash: `a\\\\.b \\\\(x\\\\)` (the writer, handed one backslash, drops what follows it)", async () => {
  const note = "a\\\\.b \\\\(x\\\\) \\\\, \\\\- \\\\! \\\\\"q\n", text = "a\\.b \\(x\\) \\, \\- \\! \\\"q";
  await withPandoc(async (batch) => {
    const p = prepareDocument(note, [], fmt("md"));
    const [out] = await batch([writing(p)]);
    assertEquals(out, "a\\\\.b \\\\(x\\\\) \\\\, \\\\- \\\\! \\\\\"q\n");
    for (const from of READERS) assertEquals((await batch([{ text: out, from: from + (from === "markdown" || from === "commonmark_x" ? "-smart" : ""), to: "plain", wrap: "none" }]))[0].trim(), text, from);
    // red: the same text with single backslashes, as the live code hands it over
    const [lost] = await batch([writing({ ...p, markdown: p.markdown.replaceAll("\\\\\\\\", "\\\\") })]);
    assert(!lost.includes(".b") && !lost.includes("(x"), `the writer's fault is gone, and with it the reason to double: ${lost}`);
  });
});

Deno.test("RB-26: a target that begins with `[` passes only as the path it is, whatever stands in the rest", async () => {
  const REST = ["(javascript:E)", "(JaVaScRiPt:E)", "(java&#115;cript:E)", "(javascript&#58;E)", "(javascript&colon;E)", "(java​script:E)", "(java&Tab;script:E)", "(vbscript:E)", "(data:text/html,x)", "(file:///etc/passwd)", "(&#106;avascript:E)", "(java\\script:E)"];
  for (const x of REST) {
    const t = treeOffence(doc(para({ t: "Link", c: [none, [str("x")], ["[x]" + x, ""]] })));
    if (!/java\\script/.test(x)) assertMatch(String(t), /^a link to/, x);
  }
  // nothing else is let in by the bracket, and what a browser strips before it does not hide a scheme
  for (const u of ["\u0000javascript:[", " javascript:[x]", "x[:", "javascript[:", "\tjavascript:[x](y)"]) assertMatch(String(treeOffence(doc(para({ t: "Link", c: [none, [], [u, ""]] })))), /^a link to/, u);
  // the whole way: such footnotes, by every reader, refused or without a script link
  await withPandoc(async (batch) => {
    const notes = REST.flatMap((x) => [`a[^1]\n\n[^1]: [x]${x}`, `a[^1]\n\n[^1]: \\[x\\]${x}`, `a[^1]\n\n[^1]: [x](https://a.example/${x.slice(1, -1).replace(/[\s\\]/g, "")})`]);
    const out = await batch(notes.map((x) => writing(prepareDocument(x + "\n", [], fmt("md")))));
    const act = await actives(batch, out), off = (await verdicts(batch, out)).map((o, i) => o ?? markdownOffence(out[i]));
    assertEquals(notes.filter((_x, i) => act[i] && !off[i]), []);
    // raw, as if nothing had been cleaned
    const raw = REST.map((x) => `a[^1]\n\n[^1]: [x]${x}\n`), ra = await actives(batch, raw), ro = await verdicts(batch, raw);
    assertEquals(raw.filter((_x, i) => ra[i] && !ro[i]), []);
  });
});

// what pandoc makes of the text it is handed, before anything is written: every node kind, and the text
const readIn = (json: string): { kinds: Set<string>; text: string } => {
  const kinds = new Set<string>();
  let text = "";
  const go = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(go);
    if (!v || typeof v !== "object") return;
    const n = v as { t?: string; c?: unknown };
    if (n.t) kinds.add(n.t);
    if (n.t === "Str") text += n.c;
    else if (n.t === "Space" || n.t === "SoftBreak") text += " ";
    else Object.values(v).forEach(go);
  };
  go(JSON.parse(json).blocks);
  return { kinds, text };
};

Deno.test("RB-27: escaped text stays text in every construct pandoc reads, in every format - nothing in it becomes an image, a link, code, maths or a citation", async () => {
  const BS = "\\", X = ["!\\[a\\](http://127.0.0.1:9/x.png)", "!\\[a\\](/etc/x.png)", "\\[a\\](https://a.example)", "\\`a\\`", "\\$a\\$", "\\*a\\*", "\\_a\\_", "\\@src-a", "\\<b\\>", "&#91;a&#93;(b)", "&amp;#91;a&amp;#93;(b)", "\\{.a\\}", "\\\\d", "a\\\\.b", "\\&lt;", "\\~a\\~", "\\~\\~a\\~\\~", "\\#a", "!\\[a\\]\\[r\\]", "\\^\\[a\\]"];
  const shown = (x: string) => x.replace(/&#91;/g, "[").replace(/&#93;/g, "]").replace(/&amp;/g, "&").replace(/\\([^A-Za-z0-9\s])/g, "$1");
  const IN: Record<string, (x: string) => string> = {
    plain: (x) => `q ${x} q`, superscript: (x) => `q^${x}^ q`, "superscript, joined": (x) => `q^a${x}b^q`, "two carets apart": (x) => `q ^a ${x} b^ q`, "caret before": (x) => `q^${x} q`, "in brackets, two sets": (x) => `[^${x}][^${x}]`, "tildes": (x) => `q\\~${x}\\~ q`, "one tilde": (x) => `q~${x}~q`, strike: (x) => `q ~~${x}~~ q`, emphasis: (x) => `q *${x}* q`, strong: (x) => `q **${x}** q`, both: (x) => `q ***${x}*** q`,
    "superscript in emphasis": (x) => `q *a^${x}^b* q`, "emphasis in superscript": (x) => `q^*${x}*^ q`, "superscript over a link": (x) => `q^[1](https://b.example)${x}^ q`, quoted: (x) => `q "${x}" '${x}' q`, "link text": (x) => `q [a ${x} b](https://b.example) q`, "superscript in link text": (x) => `q [a^${x}^](https://b.example) q`, cell: (x) => `| q | ${x} |\n|---|---|\n| ^${x}^ | b |`, heading: (x) => `# q ${x} ^${x}^`, caption: (x) => `${TABLE}\n\nTable: q ${x} ^${x}^`, footnote: (x) => `q[^1]\n\n[^1]: q ${x} ^${x}^`,
    "wikilink alias": (x) => `q [[a|^${x.replace(/[\[\]]/g, "")}^]] q`, "image alt": (x) => `q ![^${x}^](a.png) q`,
  };
  const OK = new Set(["Para", "Plain", "Str", "Space", "SoftBreak", "Header", "Table", "Note", "Quoted", "SingleQuote", "DoubleQuote", "AlignDefault", "ColWidthDefault", "Superscript"]);
  const EXTRA: Record<string, string[]> = { strike: ["Strikeout"], emphasis: ["Emph"], strong: ["Strong"], both: ["Strong", "Emph"], "superscript in emphasis": ["Emph"], "emphasis in superscript": ["Emph"], "superscript over a link": ["Link"], "link text": ["Link"], "superscript in link text": ["Link"], "image alt": ["Image"], "one tilde": ["Subscript"] };
  await withPandoc(async (batch) => {
    for (const k of ["docx", "md"]) {
      const rows = Object.entries(IN).flatMap(([p, w]) => X.map((x) => ({ p, x, md: prepareDocument(w(x) + "\n", [], fmt(k)).markdown })));
      const got = (await batch(rows.map((q) => ({ text: q.md, from: INPUT_FORMAT, to: "json" })))).map(readIn);
      const bad = rows.flatMap((q, i) => {
        const extra = [...got[i].kinds].filter((t) => !OK.has(t) && !(EXTRA[q.p] ?? []).includes(t));
        // (an alias is text as it stands: its escapes and entities are shown; carets make the superscripts here)
        const want = (q.p === "wikilink alias" ? q.x.replace(/[\[\]]/g, "") : shown(q.x)).replaceAll(BS, k === "md" ? BS + BS : BS).replaceAll("^", "");
        const text = got[i].text.replace(/\u2060/g, "").replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replaceAll("^", "");
        return extra.length ? [`${k}, ${q.p}, ${q.x}: became ${extra} (${q.md.trim()})`] : q.p !== "strike" && q.p !== "both" && !/~/.test(q.x) && !(q.p === "superscript over a link" && q.x.startsWith("\\{")) && !text.includes(want) ? [`${k}, ${q.p}, ${q.x}: read as ${text} (${q.md.trim()})`] : [];
      });
      console.log(`RB-27 ${k}: ${rows.length} rows, ${bad.length} not text`);
      assertEquals(bad, []);
    }
  });
});

Deno.test("RB-28: an export fetches nothing and embeds nothing that a note only spells out (red on the live code: a caret pair undid the escapes)", async () => {
  const hits: string[] = [], png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
  const dir = await Deno.makeTempDir({ prefix: "ob-rb28-" });
  await Deno.writeFile(`${dir}/p.png`, png);
  const srv = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, (q) => {
    hits.push(q.url);
    return new Response(png, { headers: { "content-type": "image/png" } });
  });
  try {
    for (const u of [`http://127.0.0.1:${srv.addr.port}/x.png`, `${dir}/p.png`]) {
      for (const n of [`x^!\\[a\\](${u})^`, `x^!&#91;a&#93;(${u})^`, `**x^!\\[a\\](${u})^**`, `![^!\\[a\\](${u})^](a.png)`, `[[a|x^!&#91;a&#93;(${u})^]]`, `| ^!\\[a\\](${u})^ |\n|---|\n| b |`]) {
        const o = await render(input(n + "\n", { refs: [], format: fmt("docx") }));
        const names = [...(await zipEntries(o.bytes)).keys()].filter((x) => x.startsWith("word/media/"));
        assertEquals([hits.length, names.length], [0, 0], `${n}: fetched ${hits}, embedded ${names}`);
      }
    }
  } finally {
    await srv.shutdown();
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("RB-29: carets as the live code has them: a superscript stays one, two carets that were none stay text; and a bare ftp address is an ordinary note", async () => {
  // [note, what is written]; the first group is byte for byte what the live code writes
  const SAME: [string, string][] = [["x^2^ a^b^c 10^-3^", "x^2^ a^b^c 10^-3^"], ["x^(a)^ m^1/2^", "x^(a)^ m^1/2^"], ["see^[1]^", "see^\\[1\\]^"], ["see^[1](https://b.example/?a=1&b=2)^", "see^[1](https://b.example/?a=1&b=2)^"], ["x^*a*^ x^**2**^ x^`c`^", "x^*a*^ x^**2**^ x^`c`^"], ["2^10 and 2^20", "2\\^10 and 2\\^20"], ["x^a b^", "x\\^a b\\^"], ["H~2~O", "H\\~2\\~O"], ["x^$a$^", "x^$a$^"]];
  const NOW: [string, string][] = [["[^\\d][^\\w]", "\\[\\^\\\\d\\]\\[\\^\\\\w\\]"], ["x^\\d^", "x\\^\\\\d\\^"], ["^C:\\a^", "\\^C:\\\\a\\^"], ["x^\\\\.^", "x\\^\\\\.\\^"], ["a^2^ x^\\d^ b^3^", "a^2^ x\\^\\\\d\\^ b^3^"], ["x^!\\[a\\](https://b.example/p.png)^", "x\\^\\![a\\](https://b.example/p.png)\\^"], ["x^\\*a\\*^", "x\\^\\*a\\*\\^"], ["x^a_b^ y^{2}^", "x^a_b^ y^{2}^"]];
  const FTP = ["Get it from ftp://f.example/a.", "a[^1]\n\n[^1]: ftp://f.example/a.", "ftp://f.example/a_b/~u/x?y=1, (ftp://f.example) and **ftp://g.example/a**", "ftp://f.example/a\u2019s and ftp://f.example/it's", "We use ftp://f.example/a/a`b here.", "ftp://f.example/a>", "ftp://f.example/a`c`", "- </ftp://f.example>\n- next"];
  await withPandoc(async (batch) => {
    const rows = [...SAME, ...NOW], out = await batch(rows.map(([n]) => writing(prepareDocument(n + "\n", [], fmt("md")))));
    assertEquals(out.map((x) => x.trimEnd()), rows.map(([, w]) => w));
    const ftp = await batch(FTP.map((n) => writing(prepareDocument(n + "\n", [], fmt("md")))));
    assertEquals((await verdicts(batch, [...out, ...ftp])).filter((x) => x), []);
    for (const x of [...out, ...ftp]) assertEquals(markdownOffence(x), null, x);
  });
  // the exception is that link alone
  const link = (t: string, u: string, k = "Link") => treeOffence(doc(para({ t: k, c: [none, [str(t)], [u, ""]] })));
  assertEquals(link("ftp://f.example/a", "ftp://f.example/a"), null);
  for (const [t, u] of [["here", "ftp://f.example/a"], ["ftp://g.example", "ftp://f.example"], ["ftps://f.example", "ftps://f.example"], ["file:///etc/x", "file:///etc/x"], ["javascript:x", "javascript:x"], ["ssh://h", "ssh://h"], ["ftp:javascript:x", "ftp:javascript:x"], ["tel:1", "tel:1"]]) assertMatch(String(link(t, u)), /^a link to/, `${t} ${u}`);
  assertMatch(String(link("ftp://f.example/a.png", "ftp://f.example/a.png", "Image")), /^an image from/);
});

Deno.test("RB-30: a backslash in an image's alt text and in a reference's title, URL and DOI: exported, and every reader shows what was written", async () => {
  const seen = async (md: string, refs: RenderInput["refs"] = []) => {
    const o = await render(input(md + "\n", { refs, format: fmt("md") }));
    return await Promise.all(READERS.map(async (r) => {
      const p = new Deno.Command("pandoc", { args: readArgs(r), stdin: "piped", stdout: "piped" }).spawn();
      const w = p.stdin.getWriter();
      await w.write(o.bytes);
      await w.close();
      const json = dec((await p.output()).stdout);
      return { r, text: readIn(json).text.replace(/[\u201c\u201d]/g, '"'), links: [...json.matchAll(/\["(https?:[^"]*)",""\]/g)].map((m) => m[1]) };
    }));
  };
  for (const [alt, want] of [["a\\\\b C:\\dir", "a\\b C:\\dir"], ["x\\\\.y", "x\\.y"], ["x\\\\\\*y", "x\\*y"], ["\\\\d", "\\d"]]) {
    for (const s of await seen(`q ![${alt}](p.png) q`)) assertEquals(s.text, `q ${want} q`, `${s.r}: the alt text ${alt}`); // (in a line: alone, it has a caption, too)
  }
  for (const [url, want] of [["https://a.example/x\\y", "https://a.example/x%5Cy"], ["https://a.example/x\\.y", "https://a.example/x%5C.y"], ["https://a.example/a_b", "https://a.example/a_b"]]) {
    const refs = fixtureRefs(1);
    refs[0].csl = { ...refs[0].csl, type: "webpage", title: "T \\d \\. e", URL: url };
    delete refs[0].csl.DOI;
    for (const s of await seen(`Text [[source/${fixtureId(1)}|s]].`, refs)) {
      assert(s.text.includes("T \\d \\. e"), `${s.r}: the title: ${s.text}`);
      assert(s.text.includes(want), `${s.r}: ${want}: ${s.text}`);
      assertEquals(s.links, [want], s.r);
    }
  }
});

Deno.test("RB-13: a lone CR in the note is a line break, in text and in code, as its parser reads it (pandoc would delete it and join the lines)", () => {
  const md = (s: string) => prepareDocument(s, [], fmt("md")).markdown;
  assertEquals(md("```\raa\rbb\r```\r"), "```\naa\nbb\n```\n");
  assertEquals(md("line one\rline two\r"), "line one\nline two\n");
  assertEquals(md("- a\r- b\r"), md("- a\n- b\n"));
  closeParserPool();
});
