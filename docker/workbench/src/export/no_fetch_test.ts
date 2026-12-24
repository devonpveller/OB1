// deno test --allow-all src/export/no_fetch_test.ts - rw-export-no-fetch: an export requests no address and reads no file
// because of what a note SAYS; the only images in it are the note's own, those the person exporting may read. Through
// the real pandoc + Typst (the image's test stage), with a listener on the loopback and images made here.
//   NF-1  the notes that fetched or embedded on the live code: nothing now, in any of the four formats
//   NF-2  the first layer alone: escaped text stays text for pandoc's reader in every construct (fixed-seed generator)
//   NF-9  the first layer, by its property: pandoc reads each text as exactly that text
//   NF-10 the same after a backslash and a caret, by its joins and places
//   NF-12 the first layer: the raw content of formulas and code stays raw, for the first lines and places it lists
//   NF-11 a stopped run ends with everything it started
//   NF-3  the second layer alone: an image slipped in after the cleaning is refused; so is a check that did not answer
//   NF-4  the third layer alone: an image slipped in after both is still not requested; nothing switches that off
//   NF-5  whose images: two people, an administrator, one acting as a person, through the export route
//   NF-6  every odd spelling of a path; refused and missing look the same
//   NF-7  the file that was checked is the file that is read; the limits
//   NF-8  ordinary superscripts and the note's own images are as they were
import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1";
import { Hono } from "hono";
import type { Db } from "../contracts/db.ts";
import { mayReadImage, ownedPathParam } from "../documents/ownership.ts";
import type { Identity } from "../middleware/identity.ts";
import { bibliographyEntries } from "./biborder.ts";
import { createExporter } from "./exporter.ts";
import { ImagesTooLarge, MAX_IMAGES, vaultImages } from "./images.ts";
import { type MdNode, parseMarkdown } from "./markdown.ts";
import { unpreparedImage } from "./pandoc_read.ts";
import { startOf } from "./pandoc_run.ts";
import { fxEntries } from "./registry_fixtures.ts";
import { type FormatDef, INPUT_FORMAT, literalMarkdown, prepareDocument, render, RenderFailed, type RenderInput, type StyleDef } from "./render.ts";
import type { Resolver } from "./resolver.ts";
import { fixtureId, fixtureRefs } from "./test_fixtures.ts";
import { zipEntries } from "./zip_read.ts";

const CSL_DIR = new URL("../../csl", import.meta.url).pathname;
const FORMATS = ["docx", "pdf", "md", "txt"];
const fmt = (k: string) => ({ key: k, ...fxEntries("export_formats").find((e) => e.key === k)!.definition }) as FormatDef;
const IEEE = { key: "ieee", ...fxEntries("citation_styles").find((e) => e.key === "ieee")!.definition } as StyleDef;
const input = (md: string, f: string, extra: Partial<RenderInput> = {}): RenderInput => ({ md, refs: [], format: fmt(f), style: IEEE, cslDir: CSL_DIR, wrapNone: true, ...extra });
const PNG_1PX = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
// a PNG that says which it is (bytes after its end chunk: readers ignore them, pandoc copies them)
const png = (label: string) => new Uint8Array([...PNG_1PX, ...new TextEncoder().encode(`<<${label}>>`)]);
const latin1 = (b: Uint8Array) => new TextDecoder("latin1").decode(b);
// the labels of the images in a DOCX (once each); the number of images in a PDF
const inDocx = async (b: Uint8Array) => [...new Set([...(await zipEntries(b))].filter(([n]) => n.startsWith("word/media/")).map(([, x]) => /<<(.*)>>/.exec(latin1(x))?.[1] ?? "?"))].sort();
const inPdf = (b: Uint8Array) => (latin1(b).match(/\/Subtype\s*\/Image/g) ?? []).length;
const embedded = async (f: string, b: Uint8Array) => f === "docx" ? (await inDocx(b)).length : f === "pdf" ? inPdf(b) : 0;

async function withListener(run: (url: string, hits: string[]) => Promise<void>) {
  const hits: string[] = [];
  const srv = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, (q) => {
    hits.push(q.url);
    return new Response(PNG_1PX as BodyInit, { headers: { "content-type": "image/png" } });
  });
  try {
    await run(`http://127.0.0.1:${srv.addr.port}/x.png`, hits);
  } finally {
    await srv.shutdown();
  }
}
async function withDir(run: (dir: string) => Promise<void>) {
  const dir = await Deno.realPath(await Deno.makeTempDir({ prefix: "ob-nf-" }));
  try {
    await run(dir);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}
// pandoc behind a shell script first on the path: $STEP is `read` for the second layer's parse (`back` for one that reads
// the finished MD export, md_readback_test.ts) and `convert` for the
// conversion, $IN the text it is given. The script runs before pandoc, so it can put into the text what a hole in the
// layers before would have left there.
async function withPandoc(script: string, run: (dir: string) => Promise<void>, env: Record<string, string> = {}) {
  await withDir(async (dir) => {
    const path = Deno.env.get("PATH")!, was = new Map(Object.keys(env).map((k) => [k, Deno.env.get(k)]));
    const real = new TextDecoder().decode((await new Deno.Command("sh", { args: ["-c", "command -v pandoc"] }).output()).stdout).trim();
    await Deno.writeTextFile(`${dir}/pandoc`, `#!/bin/sh\nD=${dir}\nREAL=${real}\nfor IN; do :; done\ncase "$*" in *tree.json*) STEP=read;; *--to=json*) STEP=back;; *) STEP=convert;; esac\n[ $STEP = back ] || echo $STEP >> $D/steps\n${script}\nexec $REAL "$@"\n`);
    await Deno.chmod(`${dir}/pandoc`, 0o755);
    try {
      Deno.env.set("PATH", `${dir}:${path}`);
      for (const [k, v] of Object.entries(env)) Deno.env.set(k, v);
      await run(dir);
    } finally {
      Deno.env.set("PATH", path);
      for (const [k, v] of was) v === undefined ? Deno.env.delete(k) : Deno.env.set(k, v);
    }
  });
}
const failure = async (p: Promise<unknown>): Promise<RenderFailed> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof RenderFailed) return e;
    throw e;
  }
  throw new Error("the export was served");
};

Deno.test("NF-1: a note that only spells out an image makes the export fetch nothing, open nothing and embed nothing - DOCX, PDF, MD, TXT (red on the live code)", async () => {
  await withDir(async (dir) => {
    await Deno.mkdir(`${dir}/vault/notes/me`, { recursive: true });
    await Deno.writeFile(`${dir}/p.png`, png("outside"));
    await Deno.writeTextFile(`${dir}/t.txt`, "PROBE-TEXT");
    const images = vaultImages(`${dir}/vault`, "notes/me", () => Promise.resolve(true));
    await withListener(async (url, hits) => {
      for (const u of [url, `${dir}/p.png`, `file://${dir}/p.png`, "../../../p.png", `${dir}/t.txt`]) {
        const spelled = [`x^!\\[a\\](${u})^`, `x^!&#91;a&#93;(${u})^`, `**x^!\\[a\\](${u})^**`, `![^!\\[a\\](${u})^](a.png)`, `[[a|x^!&#91;a&#93;(${u})^]]`, `| ^!\\[a\\](${u})^ |\n|---|\n| b |`, `x^!\\[a\\]\\[r\\]^\n\n[r]: ${u}`,
          ...["<b></b>", "*a*", "**b**", "`c`", "<br>", "[d](javascript:x)", ""].map((m) => `\\\\^${m}!\\[p\\](${u})^a^`)];
        for (const f of FORMATS) {
          const o = await render(input(spelled.join("\n\n") + "\n", f, { images }));
          assertEquals([hits.length, await embedded(f, o.bytes), latin1(o.bytes).includes("PROBE-TEXT")], [0, 0, false], `${f}, ${u}: requested ${hits}`);
        }
        // and written as an image: a link, or its alt text
        for (const f of ["docx", "pdf"]) assertEquals([await embedded(f, (await render(input(`![a](${u})\n`, f, { images }))).bytes), hits.length], [0, 0], `${f}, ![a](${u})`);
      }
    });
  });
});

const kindsIn = (json: string) => {
  const out: { t: string; c: unknown[] }[] = [];
  JSON.parse(json, (_k, v) => (v && typeof v === "object" && v.t && out.push(v), v));
  return out;
};
const readBy = async (md: string) => {
  const p = new Deno.Command("pandoc", { args: ["--sandbox", "-f", INPUT_FORMAT, "--to=json"], stdin: "piped", stdout: "piped", stderr: "null" }).spawn();
  const w = p.stdin.getWriter();
  await w.write(new TextEncoder().encode(md));
  await w.close();
  return new TextDecoder().decode((await p.output()).stdout);
};

Deno.test("NF-2 (the first layer): escaped images, links, raw text, code, maths and citations stay text for pandoc's reader in every construct, nested two deep (fixed seed)", async () => {
  const X = ["!\\[a\\](http://127.0.0.1:9/x.png)", "!\\[a\\](/etc/x.png)", "\\[a\\](https://bad.example)", "!&#91;a&#93;(/etc/x.png)", "&amp;#33;&amp;#91;a&amp;#93;(/etc/x.png)", "!\\\\\\[a\\\\\\](/etc/x.png)", "\\<https://bad.example>", "\\<img src=/etc/x.png>", "\\`a\\`\\{=typst\\}", "\\$a\\$", "\\[@src-a\\]", "\\@src-a", "\\^\\[!\\[a\\](/etc/x.png)\\]", "!\\[a\\]\\[r\\]", "\\\\input\\{/etc/x\\}"];
  const IN: [string, (x: string) => string][] = [
    ["superscript", (x) => `q^${x}^q`], ["superscript, spaced", (x) => `q ^${x} b^ q`], ["one caret", (x) => `q^${x} q`], ["tildes", (x) => `q~${x}~ \\~${x}\\~`], ["strike", (x) => `~~${x}~~`], ["emphasis", (x) => `*${x}*`], ["strong", (x) => `**${x}**`], ["quoted", (x) => `"${x}" '${x}'`],
    ["link text", (x) => `[q ${x} b](https://ok.example)`], ["image alt", (x) => `![q ${x}](ok.png)`], ["title", (x) => `[q](https://ok.example "${x.replaceAll('"', "")}")`], ["brackets", (x) => `[^${x}][^${x}]`],
  ];
  const BLOCK: ((x: string) => string)[] = [(x) => x, (x) => `# ${x}`, (x) => `- ${x}\n- b`, (x) => `> ${x}`, (x) => `| q | ${x} |\n|---|---|\n| ${x} | b |`, (x) => `| a |\n|---|\n| b |\n\nTable: ${x}`, (x) => `q[^n]\n\n[^n]: ${x}`, (x) => `${x}\n: ${x}`, (x) => `[[a|${x.replace(/[[\]]/g, "")}]]`];
  let seed = 20261222;
  const pick = <T>(a: T[]): T => a[(seed = (seed * 48271) % 2147483647) % a.length];
  const notes = X.flatMap((x) => IN.map(([, w]) => w(x))); // every pair once
  while (notes.length < 500) notes.push(pick(BLOCK)(pick(IN)[1](pick(IN)[1](pick(X)))));
  const bad: string[] = [];
  const work = async () => {
    for (let n = notes.pop(); n !== undefined; n = notes.pop()) {
      for (const f of ["docx", "md"]) {
        const md = prepareDocument(n + "\n\n[r]: /etc/x.png\n", [], fmt(f)).markdown;
        for (const { t, c } of kindsIn(await readBy(md))) {
          const target = t === "Link" || t === "Image" ? (c[2] as string[])[0] : "";
          if (/^(Raw|Math|Cite|Code$)/.test(t) || (t === "Image" && !/^(ob-image-1|ok)\.png$/.test(target)) || (t === "Link" && target !== "https://ok.example")) bad.push(`${f}: ${n} -> ${t} ${target} (${md.trim()})`);
        }
      }
    }
  };
  await Promise.all([1, 2, 3, 4].map(work));
  assertEquals(bad, []);
});

// What pandoc read, as text: a superscript as its two carets, smart punctuation as it was typed. Any node that is
// neither text nor one of `frame` is an answer of its own.
const readText = (json: string, frame: string[]): string => {
  const smart: Record<string, string> = { "‘": "'", "’": "'", "“": '"', "”": '"', "–": "--", "—": "---", "…": "...", " ": " " };
  const go = (v: unknown): string => {
    if (Array.isArray(v)) return v.map(go).join("");
    const { t, c } = (v ?? {}) as { t?: string; c?: unknown };
    if (!t) return "";
    if (t === "Str") return (c as string).replace(/[‘’“”–—… ]/g, (x) => smart[x]);
    if (t === "Space" || t === "SoftBreak") return " ";
    if (t === "Superscript") return `^${go(c)}^`;
    if (t === "Quoted") {
      const q = (c as [{ t: string }, unknown])[0].t === "SingleQuote" ? "'" : '"';
      return q + go((c as unknown[])[1]) + q;
    }
    if (t === "Code" && frame.includes("Code")) return "";
    return ["Para", "Plain", "AlignDefault", "ColWidthDefault", "ColWidth", ...frame].includes(t) ? go(c) : `<<${t}>>`;
  };
  return go(JSON.parse(json).blocks);
};

Deno.test("NF-9 (the first layer): whatever a text holds, pandoc reads exactly that text and nothing else - also after a backslash, beside a dropped node, at a line's end, in a cell, a link, an alt text, a footnote (fixed seed)", async () => {
  let seed = Number(Deno.env.get("NF9_SEED") ?? 20261223);
  const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const PIECES = ["\\", "\\", "\\\\", "^", "^", "$", "[", "]", "!", "<", ">", "(", ")", "{", "}", "*", "_", "`", "~", "@", "#", "&", "&amp;", "&#33;", "|", '"', "'", ".", "=", "-", "a", "b", "x1", " ", " ", "\n", "![p](/etc/x.png)", "[l](https://bad.example)", "@src-a", "<b>", "^a^", "\\^", "\\["];
  const any = () => Array.from({ length: 1 + next(9) }, () => PIECES[next(PIECES.length)]).join("").replace(/\s*\n\s*/g, "\n");
  // written so that the note's own parser reads each character as text, whatever it is
  const spelled = (x: string) => [...x].map((c) => /[a-z0-9]/i.test(c) || c === "\n" ? c : `&#${c.charCodeAt(0)};`).join("");
  const PLACES: [string, string[], (a: string, b: string) => string][] = [
    ["one text", [], (a, b) => `qq${a}${b}q`], ["a dropped tag between", [], (a, b) => `qq${a}<b></b>${b}q`], ["a dropped break between", [], (a, b) => `qq${a}<br>${b}q`], ["emphasis between", ["Emph"], (a, b) => `qq${a}*m*${b}q`],
    ["code between", ["Code"], (a, b) => `qq${a}\`m\`${b}q`], ["in emphasis", ["Emph"], (a, b) => `q *m${a}${b}m* q`], ["in strong", ["Strong"], (a, b) => `q **m${a}${b}m** q`], ["strike", ["Strikeout"], (a, b) => `q ~~m${a}${b}m~~ q`], ["at the end", [], (a, b) => `qq${a}${b}`],
    ["heading", ["Header"], (a, b) => `# qq${a}${b}`.replaceAll("\n", " ")], ["link text", ["Link"], (a, b) => `q [m${a}${b}m](https://ok.example) q`], ["a dropped link", [], (a, b) => `qq${a}[m](javascript:x)${b}q`], ["alt text", ["Image"], (a, b) => `q ![m${a}${b}m](ok.png) q`],
    ["list", ["BulletList"], (a, b) => `- qq${a}${b}\n- q`], ["quote", ["BlockQuote"], (a, b) => `> qq${a}${b}`.replaceAll("\n", "\n> ")], ["footnote", ["Note"], (a, b) => `q[^n]\n\n[^n]: qq${a}${b}q`.replaceAll("\n", " ").replace("q[^n]  ", "q[^n]\n\n")],
    ["cell", ["Table"], (a, b) => `| h |\n|---|\n| qq${a}${b}q |`.replace(/qq(.|\n)*q/, (m) => m.replaceAll("\n", " "))], ["wikilink", [], (a, b) => `qq${a}[[z|m]]${b}q`],
  ];
  // (carets apart: a superscript may be read as one, and two side by side are one to pandoc; NF-8 looks at them)
  const flat = (x: string) => x.replace(/[\s^\u2060]+/g, ""); // (and U+2060, which the cleaning puts where a reader would see a tag or an attribute)
  const cases: { place: string; frame: string[]; note: string; a: string; b: string }[] = [];
  const add = ([place, frame, w]: typeof PLACES[number], a: string, b: string) => {
    // (a brace after a link, or at a heading's end, is taken for attributes and removed: markdown.ts stripLeadingAttr)
    if ((/dropped link|code between/.test(place) && /^\s*\{/.test(b)) || (place === "heading" && /\}\s*$/.test(a + b)) || (/\n$/.test(a) && /^\n/.test(b))) return;
    cases.push({ place, frame, note: w(spelled(a), spelled(b)), a, b });
  };
  const HOT = ["\\^", "\\\\^", "\\$", "\\[", "\\]", "\\!", "\\<b>", "\\", "\\\\", "!", "^", "!\\"];
  for (const p of PLACES) {
    for (const h of HOT) for (const t of ["![p](/etc/x.png)^a^", "[l](https://bad.example)^a^", "$a$", "^b^"]) add(p, h, t);
    for (let i = 0; i < Number(Deno.env.get("NF9_N") ?? 25); i++) add(p, any(), any());
  }
  const bad: string[] = [], total = cases.length;
  const work = async () => {
    for (let c = cases.pop(); c; c = cases.pop()) {
      const md = prepareDocument(c.note + "\n", [], fmt("docx")).markdown;
      const got = flat(readText(await readBy(md), c.frame)), a = flat(c.a), b = flat(c.b);
      // both texts are there, whole, in their order, and pandoc read nothing it was not given
      const whole = c.place === "one text" ? flat(c.a + c.b) : "", i = got.indexOf(a), j = got.indexOf(b, i + a.length);
      if (whole ? !got.includes(whole) : i < 0 || j < 0) bad.push(`${c.place}: ${JSON.stringify([c.a, c.b])} was read as ${JSON.stringify(got)} (${md.trim()})`);
      else if ( /<<\w+>>/.test(got) || a.length + b.length + 24 < got.length && c.place !== "alt text") bad.push(`${c.place}: ${JSON.stringify([c.a, c.b])} was read as ${JSON.stringify(got)} (${md.trim()})`);
    }
  };
  await Promise.all([1, 2, 3, 4].map(work));
  console.log(`NF-9: ${total} texts, ${bad.length} read as something else`);
  // the note's title (metadata, which pandoc reads as markdown) and a reference's fields (which it does not)
  const texts = [...HOT.map((h) => `${h}![p](/etc/x.png)^a^`), ...Array.from({ length: 150 }, any)].map((x) => x.replace(/\s+/g, " ").trim()).filter((x) => x);
  await withDir(async (dir) => {
    const refs = texts.map((t, i) => ({ key: `src-${i}`, number: i + 1, csl: { type: "webpage", title: t, author: [{ literal: t }], "container-title": t, note: t, URL: "https://ok.example" } })) as unknown as RenderInput["refs"];
    const p = prepareDocument("Text.\n", refs, fmt("docx"));
    await Deno.writeTextFile(`${dir}/r.json`, JSON.stringify(p.references));
    await Deno.writeTextFile(`${dir}/m.json`, JSON.stringify({ nocite: p.metadata.nocite, titles: texts.map((t) => literalMarkdown(t)) }));
    await Deno.writeTextFile(`${dir}/in.md`, p.markdown);
    const o = await new Deno.Command("pandoc", { args: ["--sandbox", "--citeproc", "--csl", `${CSL_DIR}/${IEEE.file}`, "--bibliography", `${dir}/r.json`, "--metadata-file", `${dir}/m.json`, "-f", INPUT_FORMAT, "--to=json", `${dir}/in.md`] }).output();
    const json = new TextDecoder().decode(o.stdout), titles = JSON.parse(json).meta.titles.c as { c: unknown }[];
    assertEquals(titles.map((t) => flat(readText(JSON.stringify({ blocks: t.c }), []))), texts.map(flat));
    const kinds = kindsIn(JSON.stringify(JSON.parse(json).blocks)).filter(({ t, c }) => /^(Image|Math|Raw|Cite|Code)/.test(t) || (t === "Link" && (c[2] as string[])[0] !== "https://ok.example"));
    assertEquals([JSON.parse(json).blocks.length > 0, json.includes("ok.example"), kinds.map((k) => k.t)], [true, true, []]);
  });
  assertEquals(bad, []);
});

Deno.test("NF-10 (the first layer): a backslash before a caret, however it got there and whatever stood between, revives nothing - no image, link, citation, code, maths or raw text, in any place", async () => {
  const BEFORE = ["\\\\", "\\\\\\\\", "&#92;", "C:\\\\", "[[z|b\\]]", "\\\\\\["];
  const JOIN = ["", "<b></b>", "<!-- c -->", "[](a.md)", "[m](javascript:x)", "![](/no.png)", "![z](/no.png)", "<br>", "*m*", "**m**", "~~m~~", "[[z|m]]"];
  const HIDDEN_IN = ["!\\[p\\](/etc/x.png)^a^", "\\[l\\](https://bad.example)^a^", "\\@src-a^a^", "@src-a^a^", "\\[\\@src-a\\]^a^", "\\`c\\`^a^", "\\$c\\$^a^", "\\<i>^(^", "!&#91;p&#93;(/etc/x.png)^2^"];
  const PLACES: Record<string, [string, (x: string, i: number) => string]> = {
    paragraph: ["Para", (x) => `qq${x} q`], cell: ["Table", (x) => `| h |\n|---|\n| qq${x} q |`], heading: ["Header", (x) => `# qq${x} q`], item: ["BulletList", (x) => `- qq${x} q`], strong: ["Strong", (x) => `**qq${x} q**`], quote: ["BlockQuote", (x) => `> qq${x} q`],
    footnote: ["Note", (x, i) => `q[^n${i}]\n\n[^n${i}]: qq${x} q`], definition: ["DefinitionList", (x) => `term\n: qq${x} q`], caption: ["Table", (x) => `| h |\n|---|\n| b |\n\nTable: qq${x} q`], "link text": ["Link", (x) => `[qq${x} q](https://ok.example)`], "alt text": ["Image", (x) => `![qq${x} q](ok.png)`],
  };
  const all = BEFORE.flatMap((b) => JOIN.flatMap((j) => HIDDEN_IN.map((h) => `${b}^${j}${h}`)));
  const jobs = Object.entries(PLACES).flatMap(([place, [, w]]) => Array.from({ length: Math.ceil(all.length / 40) }, (_, k) => ({ place, notes: all.slice(k * 40, k * 40 + 40).map((x, i) => w(x, i)) })));
  const bad: string[] = [];
  const work = async () => {
    for (let q = jobs.pop(); q; q = jobs.pop()) {
      const md = prepareDocument(q.notes.join("\n\n") + "\n", [], fmt("docx")).markdown;
      for (const { t, c } of kindsIn(await readBy(md))) {
        const target = t === "Link" || t === "Image" ? (c[2] as string[])[0] : "";
        if (/^(Raw|Math|Cite|Code)/.test(t) || (t === "Image" && target !== "ob-image-1.png") || (t === "Link" && target !== "https://ok.example")) bad.push(`${q.place}: ${t} ${target} in ${md.slice(0, 300)}`);
      }
    }
  };
  await Promise.all([1, 2, 3, 4].map(work));
  assertEquals(bad.slice(0, 20), []);
});

Deno.test("NF-12 (the first layer): the raw content of a formula or of code stays raw for pandoc, for the lines in LINES and the places in IN", async () => {
  const IMG = "![p](/etc/x.png) @src-a [l](https://bad.example)";
  const LINES = ["", ": ", ":", "~ ", "===", "---", "- - -", "-", "- ", "|-|", "---|---", "|:-:|", "--- ---", "+---+", "# ", "> ", "1. ", "a. ", "i) ", "(@) ", "#. ", "| ", "```", ":::", "[r]: /x ", "[^1]: ", "Table: ", "\\\\", "%", "    ", "\t", "="];
  const KIND: Record<string, (a: string) => string> = {
    "formula block": (a) => `$$\n${a}\n$$`, "formula block, its end": (a) => `$$\n${IMG}\n${a}\n$$`, "formula inline": (a) => `$x\n${a}y$`, "formula in a line": (a) => `q $$x\n${a}y$$ q`, "code span": (a) => "`x\n" + a + "`", "code fence": (a) => "~~~~\n" + a + "\n~~~~", "indented code": (a) => a.split("\n").map((l) => "    " + l).join("\n"),
  };
  const IN: Record<string, (s: string, i: number) => string> = { plain: (s) => s, quote: (s) => s.split("\n").map((l) => "> " + l).join("\n"), item: (s) => s.split("\n").map((l, i) => (i ? "  " : "- ") + l).join("\n"), "numbered item": (s) => s.split("\n").map((l, i) => (i ? "   " : "1. ") + l).join("\n"), "numbered item in a quote": (s) => s.split("\n").map((l, i) => (i ? ">    " : "> 1. ") + l).join("\n"), footnote: (s, i) => `q[^n${i}]\n\n[^n${i}]: q\n\n${s.split("\n").map((l) => "    " + l).join("\n")}` };
  const bad: string[] = [], jobs = Object.entries(KIND).flatMap(([k, m]) => Object.entries(IN).flatMap(([p, w]) => [0, 1, 2, 3].map((v) => ({ k, p, notes: LINES.map((l) => m([`${l}${IMG}`, `${l}\n${IMG}`, `${l}\nz\n${l}\n${IMG}`, `${IMG}\n${l}`][v])).map(w) }))));
  // the note's own markup (where our parser reads the line as the end of the raw content) proves nothing: left out
  const own = (md: string) => {
    const go = (n: MdNode): boolean => ((n.type === "image" || n.type === "link") && /etc|bad/.test(n.url ?? "")) || (n.children ?? []).some(go);
    return go(parseMarkdown(md));
  };
  let tried = 0;
  const work = async () => {
    for (let q = jobs.pop(); q; q = jobs.pop()) {
      const notes = q.notes.filter((n) => !own(n));
      tried += notes.length;
      const md = prepareDocument(notes.join("\n\nzz\n\n") + "\n", [], fmt("docx")).markdown;
      const hit = new Set(kindsIn(await readBy(md)).map(({ t }) => t).filter((t) => /^(Image|Link|Cite|Raw)/.test(t)));
      if (hit.size) bad.push(`${q.k}, ${q.p}: ${[...hit]} (${md.slice(0, 200)})`);
    }
  };
  await Promise.all([1, 2, 3, 4].map(work));
  assertEquals(bad, []);
  assert(tried > 2000, `${tried} notes with raw content`);
  // the two notes that were refused (rw-export-no-fetch): exported, the code as it was, with nothing requested or drawn
  for (const note of ["1. ```\n   ---\n   title: Post\n   ---\n   ![Screenshot](images/a.png)\n   ```\n", "$$\n\n![k](x)\n$$\n"]) {
    for (const f of FORMATS) {
      const o = await render(input(note, f, { images: () => Promise.reject(new Error("an image was looked for")) }));
      assertEquals(await embedded(f, o.bytes), 0, f);
      if (f === "txt" || f === "md") assertMatch(new TextDecoder().decode(o.bytes), /!\\?\[(Screenshot|k)/, f);
    }
  }
  // and an ordinary formula is written as it was
  assertMatch(prepareDocument("$$\n-x = 5\n+ y\n$$\n", [], fmt("md")).markdown, /^\$\$\n-x = 5\n\+ y\n\$\$\n$/);
});

Deno.test("NF-11 (the start): everywhere but on a Windows host pandoc starts in a group of its own and under its limits", () => {
  for (const os of ["linux", "darwin", "freebsd", ""]) assertEquals(startOf(["-t", "plain"], ["--cpu=5:5"], os), ["setsid", ["prlimit", "--cpu=5:5", "pandoc", "-t", "plain"]], os);
  assertEquals(startOf(["-t", "plain"], ["--cpu=5:5"], "windows"), ["pandoc", ["-t", "plain"]]);
});

Deno.test("NF-11: a run stopped for time ends at once, with everything it started (under the product's own permissions)", async () => {
  const left = async () => new TextDecoder().decode((await new Deno.Command("sh", { args: ["-c", "for p in /proc/[0-9]*; do tr '\\0' ' ' < $p/cmdline 2>/dev/null; echo; done | grep -E '^sleep 14[0-9]\\.5' || true"] }).output()).stdout).trim();
  const stopped = async (f: string, timeoutMs: number) => {
    const t0 = performance.now(), e = await failure(render(input("Text.\n", f, { timeoutMs })));
    assertEquals([e.code, performance.now() - t0 < timeoutMs + 60_000, await left()], ["too-complex", true, ""], `${f}: ${Math.round(performance.now() - t0)} ms`);
  };
  // children that hold the pipes, and a child's child
  await withPandoc("sleep 140.5 & sh -c 'sleep 141.5 & sleep 142.5' & wait", async () => await stopped("txt", 1000));
  // Typst, as pandoc starts it for a PDF
  await withPandoc("", async (dir) => {
    await Deno.writeTextFile(`${dir}/typst`, `#!/bin/sh\necho x > ${dir}/typst-ran\nsleep 143.5 &\nwait\n`);
    await Deno.chmod(`${dir}/typst`, 0o755);
    const ran = () => Deno.stat(`${dir}/typst-ran`).then(() => true, () => false);
    await stopped("pdf", 6000);
    if (!(await ran())) await stopped("pdf", 60_000); // a busy host: pandoc had not come to it yet
    assert(await ran(), "Typst was started");
  });
});

// was the conversion ever started? (a run stopped early on a busy host may have written no line at all)
const converted = (dir: string) => Deno.readTextFile(`${dir}/steps`).then((x) => x.includes("convert"), () => false);

Deno.test("NF-3 (the second layer): an image the cleaning did not make is refused before the conversion, in every format; so is a check that fails, lies or is late", async () => {
  await withListener(async (url, hits) => {
    // its own image is prepared; the slipped-in ones are not on the list, however close
    const images = () => Promise.resolve(png("own"));
    for (const u of [url, "/etc/x.png", "../ob-image-1.png", "ob-image-2.png", "OB-IMAGE-1.png", "./ob-image-1.png", "ob-image-1.png?a", "data:text/html;base64,AA", "data:image/svg+xml;base64,AA"]) {
      await withPandoc(`[ $STEP = read ] && printf '\\n\\nx^![a](${u})^\\n' >> "$IN"`, async (dir) => {
        for (const f of u === url ? FORMATS : ["docx"]) {
          const e = await failure(render(input("![o](own.png)\n", f, { images })));
          assertEquals([e.code, e.message], ["images", "the document can't be exported: it has an image that is not one of its own"], `${f} ${u}`);
        }
        assert(!(await Deno.readTextFile(`${dir}/steps`)).includes("convert"), "nothing was converted");
      });
    }
    assertEquals(hits, []);
  });
  // no answer is not a yes
  const tree = `for a; do [ "$p" = --output ] && T=$a; p=$a; done`;
  for (const [what, script] of Object.entries({
    "pandoc fails": "exit 3", "pandoc fails after answering": `$REAL "$@"; exit 3`, "no answer": "exit 0", "not JSON": `${tree}; echo nonsense > $T; exit 0`,
    "another JSON": `${tree}; echo '{"blocks":[]}' > $T; exit 0`, "null": `${tree}; echo null > $T; exit 0`, "cut short": `${tree}; $REAL "$@"; head -c 60 $T > $T.x; mv $T.x $T; exit 0`,
  })) {
    await withPandoc(`if [ $STEP = read ]; then ${script}; fi`, async (dir) => {
      const e = await failure(render(input("Text.\n", "docx")));
      assertEquals([e.code, e.message], ["images", "the document can't be exported: its images could not be checked"], what);
      assertEquals(await Deno.readTextFile(`${dir}/steps`), "read\n", what);
    });
  }
  await withPandoc("[ $STEP = read ] && sleep 30", async (dir) => {
    const t0 = performance.now(), e = await failure(render(input("Text.\n", "docx", { timeoutMs: 1000 })));
    assertEquals([e.code, performance.now() - t0 < 25_000, await converted(dir)], ["too-complex", true, false]);
  });
  // late in reading the answer (100 MB of it), and with a slow limit program on a busy host: said to be late, too
  await withPandoc(`if [ $STEP = read ]; then ${tree}; ln $D/big $T; exit 0; fi`, async (dir) => {
    await new Deno.Command("sh", { args: ["-c", `{ printf '{"pandoc-api-version":[1],"meta":{},"blocks":['; yes '"x",' | head -n 25000000; printf '"x"]}'; } > ${dir}/big`] }).output();
    const e = await failure(render(input("Text.\n", "docx", { timeoutMs: 700 })));
    assertEquals([e.code, e.message, await converted(dir)], ["too-complex", "the document could not be converted within 1 s (pandoc was stopped)", false]);
  });
  await withPandoc("", async (dir) => {
    await Deno.writeTextFile(`${dir}/prlimit`, '#!/bin/sh\nsleep 90\nshift\nexec "$@"\n');
    await Deno.chmod(`${dir}/prlimit`, 0o755);
    const t0 = performance.now();
    assertEquals([(await failure(render(input("Text.\n", "docx", { timeoutMs: 700 })))).code, performance.now() - t0 < 60_000], ["too-complex", true]);
  });
  // both runs together have the one time limit
  await withPandoc("[ $STEP = read ] && sleep 2; [ $STEP = convert ] && sleep 2", async () => {
    assertEquals((await failure(render(input("Text.\n", "txt", { timeoutMs: 3500 })))).code, "too-complex");
  });
  // a text that is changed for a second conversion (a citation nobody holds) is read again before it
  await withPandoc(`N=$(wc -l < $D/steps); [ $N = 2 ] && { echo '[WARNING] Citeproc: citation zz not found' >&2; exit 0; }; [ $N = 3 ] && printf '\\n\\n![a](/etc/x.png)\\n' >> "$IN"`, async (dir) => {
    const e = await failure(render(input("Text.\n", "docx")));
    assertEquals([e.code, await Deno.readTextFile(`${dir}/steps`)], ["images", "read\nconvert\nread\n"], e.message);
  });
  const form = (x: unknown) => JSON.stringify({ "pandoc-api-version": [1], meta: {}, blocks: [{ t: "Para", c: [x] }] });
  assertMatch(String(unpreparedImage(form({ t: "RawInline", c: ["typst", "#read(..)"] }), new Set())), /raw/);
  const raw = { t: "RawBlock", c: ["typst", "#read(..)"] }, image = { t: "Image", c: [["", [], []], [], ["/etc/x.png", ""]] };
  assertMatch(String(unpreparedImage(JSON.stringify({ "pandoc-api-version": [1], meta: {}, blocks: [raw] }), new Set())), /raw/);
  assertEquals(unpreparedImage(JSON.stringify({ "pandoc-api-version": [1], meta: { title: { t: "MetaInlines", c: [image] } }, blocks: [] }), new Set()), "/etc/x.png");
  assertEquals(unpreparedImage(form({ t: "Image", c: [["", [], []], [], ["a.png", ""]] }), new Set(["a.png"])), null);
});

Deno.test("NF-4 (the third layer): pandoc and Typst have no way out - an image or a Typst package slipped in after both checks is not requested, whatever the environment or a defaults file says", async () => {
  await withListener(async (url, hits) => {
    const hostile = { NO_PROXY: "*", no_proxy: "127.0.0.1,localhost", No_Proxy: "*", HTTP_PROXY: "", http_proxy: url, https_proxy: url, HTTPS_PROXY: url, ALL_PROXY: "", all_proxy: url, XDG_DATA_HOME: "/tmp", XDG_CONFIG_HOME: "/tmp", TYPST_PACKAGE_PATH: "/tmp" };
    await withPandoc(`env | sort > $D/env; [ $STEP = convert ] && printf '\\n\\n![a](${url})\\n\\n![b](https${url.slice(4)})\\n' >> "$IN"`, async (dir) => {
      for (const f of FORMATS) {
        await render(input("Text.\n", f)).catch((e) => assert(e instanceof RenderFailed, String(e)));
        assertEquals(hits, [], f);
        const env = (await Deno.readTextFile(`${dir}/env`)).split("\n").filter((l) => /^\w+=/.test(l) && !/^(PWD|SHLVL|_|OLDPWD|TYPST_FONT_PATHS)=/.test(l));
        const off = "http://127.0.0.1:9";
        assertEquals(env.filter((l) => !/^(PATH|HOME)=/.test(l)).sort(), [`ALL_PROXY=${off}`, `HTTPS_PROXY=${off}`, `HTTP_PROXY=${off}`, "LANG=C.UTF-8", "NO_PROXY=", `all_proxy=${off}`, `http_proxy=${off}`, `https_proxy=${off}`, "no_proxy="].sort(), f);
        assertMatch(env.find((l) => l.startsWith("HOME="))!, /ob-export-|^HOME=[/]nonexistent$/, "its home, where a defaults file would be, is the scratch directory (or, for a run that touches no file of the export, nowhere)");
      }
    }, hostile);
    // Typst, which pandoc starts for a PDF with the same environment: its only way out is a package
    await withPandoc(`printf '#import "@preview/nf:0.0.1": *\\n' > $D/p.typ; [ $STEP = convert ] && typst compile $D/p.typ $D/p.pdf 2> $D/typst`, async (dir) => {
      await render(input("Text.\n", "pdf"));
      assertMatch(await Deno.readTextFile(`${dir}/typst`), /failed to download package[\s\S]*refused/);
    }, hostile);
    // the formats that draw no image may not read a file either, nor may the bibliography's own run
    await withPandoc(`echo "$*" >> $D/args; env > $D/env`, async (dir) => {
      for (const f of ["md", "txt"]) await render(input("Text.\n", f));
      await bibliographyEntries(fixtureRefs(2), IEEE, CSL_DIR);
      const args = (await Deno.readTextFile(`${dir}/args`)).trim().split("\n");
      assertEquals([args.length, args.every((a) => / --sandbox /.test(a))], [9, true], args.join("\n")); // read and convert, twice; the MD read back by four; the bibliography
      assertMatch(await Deno.readTextFile(`${dir}/env`), /^http_proxy=http:\/\/127\.0\.0\.1:9$/m);
    });
  });
});

// ── the export route, for four people ────────────────────────────────────────────────────────────
const [SEEN, HIDDEN, ERASED, NOWHERE] = [fixtureId(1), fixtureId(2), fixtureId(3), fixtureId(4)];
const db = {
  query: (sql: string, args: unknown[] = []) => {
    const ids = (Array.isArray(args[0]) ? args[0] : [args[0]]) as string[];
    if (/FROM public\.sources WHERE id/.test(sql)) return Promise.resolve(ids.filter((x) => [SEEN, HIDDEN].includes(x)).map(() => ({})));
    if (/source_tombstones/.test(sql)) return Promise.resolve(ids.filter((x) => [HIDDEN, ERASED].includes(x)).map((id) => ({ id })));
    if (/user_document_listings/.test(sql)) return Promise.resolve([]);
    throw new Error(`an unexpected query: ${sql}`);
  },
} as unknown as Db;
const person = (sub: string, o: Partial<Identity> = {}): Identity => ({ sub, actor: sub, name: sub, key: sub, kind: "user", admin: false, impersonating: null, ...o });
const PEOPLE = { ann: person("ann"), bob: person("bob"), admin: person("root", { admin: true }), "admin as ann": person("ann", { actor: "root", admin: true, impersonating: { reason: "help", since: "2026-12-22" } }) };

// as routes/export.ts wires it (the wiring itself is read below)
function route(vault: string, who: Identity, notes: Record<string, string>) {
  const app = new Hono();
  app.use("*", ownedPathParam(db, () => Promise.resolve(who)));
  app.route("/", createExporter({
    reg: { entries: (r: string) => Promise.resolve(fxEntries(r)) },
    resolver: { status: "inert", secrets: [], unsafe: () => false, resolve: () => Promise.reject(new Error("no")) } as unknown as Resolver,
    cslDir: CSL_DIR, vaultDir: vault, mayReadImage: (_c, rel) => mayReadImage(db, rel, who),
    readNote: (rel) => Promise.resolve(notes[rel] ?? null), loadRefs: () => Promise.resolve([]), cache: () => Promise.resolve(), log: () => {},
  }));
  return async (path: string, format = "docx") => {
    const r = await app.request(`/?path=${encodeURIComponent(path)}&format=${format}`);
    return { status: r.status, bytes: new Uint8Array(await r.arrayBuffer()) };
  };
}
async function withVault(run: (vault: string) => Promise<void>) {
  await withDir(async (dir) => {
    const v = `${dir}/vault`;
    for (const [rel, label] of [
      ["documents/ann/pics/a.png", "ann"], ["documents/bob/pics/b.png", "bob"], ["documents/loose.png", "loose"], ["notes/t/img/n.png", "note"], [`assets/${SEEN}/i.png`, "seen"], [`assets/${HIDDEN}/i.png`, "hidden"],
      [`assets/${ERASED}/i.png`, "erased"], [`assets/${NOWHERE}/i.png`, "no source"], ["assets/loose.png", "loose asset"], ["wiki/w.png", "wiki"], ["root.png", "root"], [".git/g.png", "git"], ["../out.png", "outside"],
    ]) {
      await Deno.mkdir(`${v}/${rel}`.replace(/\/[^/]*$/, ""), { recursive: true });
      await Deno.writeFile(`${v}/${rel}`, png(label));
    }
    await Deno.symlink(`${v}/documents/bob/pics/b.png`, `${v}/notes/t/link.png`);
    await Deno.symlink(`${v}/documents/bob/pics`, `${v}/notes/t/linkdir`);
    await Deno.symlink(`${dir}/out.png`, `${v}/documents/ann/out.png`);
    await run(v);
  });
}
const PLACES = ["documents/ann/pics/a.png", "documents/bob/pics/b.png", "documents/loose.png", "notes/t/img/n.png", `assets/${SEEN}/i.png`, `assets/${HIDDEN}/i.png`, `assets/${ERASED}/i.png`, `assets/${NOWHERE}/i.png`, "assets/loose.png", "wiki/w.png", "root.png", ".git/g.png",
  "notes/t/link.png", "notes/t/linkdir/b.png", "documents/ann/out.png", "img/n.png", "pics/a.png", "link.png"];
const NOTE = PLACES.map((p, i) => `![alt${i}](${p})`).join("\n\n") + "\n";

Deno.test("NF-5: an export embeds the images its person may read and no other - two people, an administrator, an administrator acting as a person; from a private document and from a shared note", async () => {
  await withVault(async (vault) => {
    const beside = "![w](w.png) ![b](b.png) ![i](i.png)\n"; // pages whose own folder holds images nobody is given
    const notes = { "wiki/x.md": beside, [`assets/${HIDDEN}/x.md`]: beside, "notes/t/x.md": NOTE, "documents/ann/x.md": NOTE, "documents/bob/x.md": NOTE };
    const want: Record<string, string[]> = { ann: ["ann", "note", "seen"], bob: ["bob", "note", "seen"], admin: ["hidden", "note", "seen"], "admin as ann": ["ann", "note", "seen"] };
    for (const [name, who] of Object.entries(PEOPLE)) {
      const get = route(vault, who, notes);
      for (const [path, own] of [["notes/t/x.md", null], ["documents/ann/x.md", "ann"], ["documents/bob/x.md", "bob"]] as const) {
        const r = await get(path);
        if (own && own !== who.key) {
          assertEquals(r.status, 404, `${name} ${path}`);
          continue;
        }
        assertEquals([r.status, await inDocx(r.bytes)], [200, want[name]], `${name} ${path}`);
        const xml = new TextDecoder().decode((await zipEntries(r.bytes)).get("word/document.xml"));
        for (let i = 0; i < PLACES.length; i++) assert(xml.includes(`alt${i}`), `${name} ${path}: the alt text of ${PLACES[i]}`);
        assert(!/bob|documents|assets/.test(xml), "nor is a path of the vault in it");
      }
    }
    for (const path of ["wiki/x.md", `assets/${HIDDEN}/x.md`]) {
      const r = await route(vault, PEOPLE.ann, notes)(path);
      assertEquals([r.status, await inDocx(r.bytes)], [200, []], path);
    }
    const besideBob = vaultImages(vault, "documents/bob/pics", (rel) => mayReadImage(db, rel, PEOPLE.ann));
    assertEquals(await besideBob("b.png", 1e6), null, "the images beside another person's page");
    const pdf = await render(input(NOTE, "pdf", { images: vaultImages(vault, "notes/t", (rel) => mayReadImage(db, rel, PEOPLE.ann)) }));
    assertEquals(inPdf(pdf.bytes), 6, "three images, each with its transparency as a second one");
  });
  // the route's own wiring: the identity of the request, and nothing else, decides
  const code = await Deno.readTextFile(new URL("../routes/export.ts", import.meta.url));
  assertMatch(code, /mayReadImage: async \(c, rel\) => await mayReadImage\(db, rel, await identityOf\(c\)\),/);
});

Deno.test("NF-6: no spelling of a path gets round the rule, and an image that may not be read looks exactly like one that is not there", async () => {
  await withVault(async (vault) => {
    const b = "documents/bob/pics/b.png", hid = `assets/${HIDDEN}/i.png`;
    const odd = [b, `./${b}`, `/${b}`, `${vault}/${b}`, `documents/ann/../bob/pics/b.png`, `documents/ann/%2e%2e/bob/pics/b.png`, `documents/ann/%252e%252e/bob/pics/b.png`, `documents/./bob/pics/b.png`, `documents//bob/pics/b.png`, `documents/bob//pics/b.png`, `Documents/bob/pics/b.png`, `DOCUMENTS/bob/pics/b.png`, `documents/BOB/pics/b.png`, `documents/%62ob/pics/b.png`, `documents%2fbob/pics/b.png`, `documents&#47;bob/pics/b.png`, `documents\\\\bob\\\\pics\\\\b.png`, `${b}#a`, `${b}?a=1`, `documents/ann/pics/a.png#x`, `file:${b}`, `file://${vault}/${b}`, `<documents/bob/pics/b.png >`, `../../${b}`, `../../../out.png`, `x/../../../out.png`, `Assets/${HIDDEN}/i.png`, hid, `assets/${HIDDEN.toUpperCase()}/i.png`, `assets/${SEEN}/../${HIDDEN}/i.png`, `assets//${HIDDEN}/i.png`, `notes/../${b}`, `notes/t/../../${b}`, `documents/ann`, `documents/ann/`, ".png", "documents/ann/.png"];
    const get = route(vault, PEOPLE.ann, Object.fromEntries([...odd, "documents/bob/pics/none.png"].map((p, i) => [`notes/t/${i}.md`, `Before ![alt](${p}) after.\n`])));
    const parts = async (b: Uint8Array) => [...(await zipEntries(b))].filter(([n]) => !/^docProps\//.test(n)).map(([n, x]) => `${n} ${latin1(x)}`).join("\n");
    const missing = await get(`notes/t/${odd.length}.md`), plain = await parts(missing.bytes);
    assertEquals([missing.status, await inDocx(missing.bytes), plain.includes("alt")], [200, [], true]);
    for (let i = 0; i < odd.length; i++) {
      const r = await get(`notes/t/${i}.md`);
      assertEquals([r.status, await inDocx(r.bytes)], [200, []], odd[i]);
      assertEquals(await parts(r.bytes), plain, odd[i]);
    }
    // nor does its size show: a file too large for the limit is as if missing when it may not be read
    const read = vaultImages(vault, "", (rel) => mayReadImage(db, rel, PEOPLE.ann));
    assertEquals(await read(b, 1), null);
    assert(await read("documents/ann/pics/a.png", 1).then(() => null, (e) => e) instanceof ImagesTooLarge);
  });
});

Deno.test("NF-7: only a regular raster file is read, the opened file is the checked one, and there are limits with a plain message", async () => {
  await withVault(async (vault) => {
    const read = vaultImages(vault, "notes/t", () => Promise.resolve(true)), at = `${vault}/notes/t`;
    await Deno.writeTextFile(`${at}/text.png`, "PROBE-TEXT PROBE-TEXT");
    await Deno.writeTextFile(`${at}/empty.png`, "");
    await Deno.mkdir(`${at}/dir.png`);
    await new Deno.Command("mkfifo", { args: [`${at}/pipe.png`] }).output(); // opening it would wait for ever
    for (const p of ["text.png", "empty.png", "dir.png", "pipe.png", "link.png", "linkdir/b.png", "none.png", "../../documents/bob/pics/b.png"]) assertEquals(await read(p, 1e6), null, p);
    assertEquals(await read("img/n.png", 1e6), png("note"));
    // the reader judges the name itself, whoever calls it
    for (const p of ["%41.png", "a#b.png", "a?b.png", "a:b.png", "a&b.png", ".h.png"]) {
      await Deno.writeFile(`${at}/${p}`, png("odd"));
      assertEquals(await read(p, 1e6), null, p);
    }
    // swapped between the check and the opening, for a link and for another file
    const real = Deno.realPath;
    for (const swap of [() => Deno.symlinkSync(`${vault}/documents/bob/pics/b.png`, `${at}/s.png`), () => Deno.linkSync(`${vault}/documents/bob/pics/b.png`, `${at}/s.png`)]) {
      await Deno.writeFile(`${at}/s.png`, png("mine"));
      Deno.realPath = async (p) => {
        const r = await real(p);
        if (String(p).endsWith("s.png")) {
          Deno.removeSync(`${at}/s.png`);
          swap();
        }
        return r;
      };
      try {
        assertEquals(await read("s.png", 1e6), null);
      } finally {
        Deno.realPath = real;
        await Deno.remove(`${at}/s.png`);
      }
    }
    // the limits
    const many = (n: number) => Array.from({ length: n }, (_, i) => `![a](i${i}.png)`).join("\n\n") + "\n";
    let asked = 0;
    const e = await failure(render(input(many(MAX_IMAGES + 1), "docx", { images: () => (asked++, Promise.resolve(null)) })));
    assertEquals([e.code, e.message, asked], ["too-complex", "the document can't be exported: it has 201 different images, and the limit is 200", 0]);
    const big = new Uint8Array(33 * 1024 * 1024);
    big.set(PNG_1PX);
    await Deno.writeFile(`${at}/i0.png`, big);
    await Deno.writeFile(`${at}/i1.png`, big);
    const l = await failure(render(input(many(2), "docx", { images: read })));
    assertEquals([l.code, l.message], ["too-complex", "the document can't be exported: its images are larger than 64 MB together"]);
    // a format that draws no image reads none
    await render(input(many(2), "md", { images: () => Promise.reject(new Error("asked")) }));
  });
});

Deno.test("NF-8: ordinary superscripts and the note's own images are as they were, in every format", async () => {
  const SAME = ["x^2^ a^b^c 10^-3^", "x^(a)^ m^1/2^", "x^*a*^ x^**2**^ x^`c`^", "see^[1](https://b.example/?a=1&b=2)^", "x^$a$^", "x^a_b^"];
  for (const n of SAME) assertEquals(kindsIn(await readBy(prepareDocument(n + "\n", [], fmt("docx")).markdown)).filter((k) => k.t === "Superscript").length, (n.match(/\^/g)!.length) / 2, n);
  // two carets that were none stay text, and so does what is escaped between two
  const txt = async (n: string) => new TextDecoder().decode((await render(input(n + "\n", "txt"))).bytes).trimEnd();
  assertEquals(await txt("2^10 and 2^20, x^a b^"), "2^10 and 2^20, x^a b^");
  assertMatch(await txt("see^\\[1\\]^ x^\\*a\\*^"), /\[1\].*\*a\*/);
  const own = "![a](img/n.png) ![a](img/n.png) ![in](data:image/png;base64," + btoa(String.fromCharCode(...PNG_1PX)) + ")\n";
  const images = () => Promise.resolve(png("own"));
  assertEquals(await inDocx((await render(input(own, "docx", { images }))).bytes), ["?", "own"]);
  assertEquals(new TextDecoder().decode((await render(input("![a b](<img/a ü.png> \"t\") ![c](x|y.png)\n", "md"))).bytes).trimEnd(), '![a b](img/a%20ü.png "t") ![c](x%7Cy.png)');
});
