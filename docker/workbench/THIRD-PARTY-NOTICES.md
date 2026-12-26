# Third-party notices - Open Brain research workbench

The one third-party notices file of the research workbench (D9 rule 5). It ships in the
workbench image (`/app/THIRD-PARTY-NOTICES.md`) and `src/contracts/notices_test.ts` checks it
at every image build: a dependency in `deno.lock`, an import in `deno.json` or an
openbrain-mcp import without a row here fails the build.

Policy (D9): permissive code only (MIT, Apache-2.0, BSD-2/3, ISC, PostgreSQL, MPL-2.0 file-level,
BSD-2-Clause-Patent), Apache-2.0 preferred; AGPL, GPL, BUSL, FCL and non-commercial terms are
design-only; copyleft programs only as separate, unmodified processes or services; model
weights follow the same rule (a model card is a licence). Each licence below was read from the
pinned version's own metadata on 2026-10-17 (registry entry, LICENSE at the tag, model card).

## Code linked into the workbench (deno.lock)

| Name | Version | Licence | Copyright | URL |
|---|---|---|---|---|
| @hono/hono | 4.13.5 | MIT | 2021-present Yusuke Wada and Hono contributors | https://jsr.io/@hono/hono |
| @hono/zod-openapi | 1.6.3 | MIT | Hono contributors (honojs/middleware) | https://jsr.io/@hono/zod-openapi |
| @hono/zod-validator | 0.9.1 | MIT | Hono contributors (honojs/middleware) | https://jsr.io/@hono/zod-validator |
| @asteasolutions/zod-to-openapi | 9.1.0 | MIT | 2022 Astea Solutions | https://github.com/asteasolutions/zod-to-openapi |
| openapi3-ts | 4.6.2 | MIT | Metadev | https://github.com/metadevpro/openapi3-ts |
| yaml | 2.9.1 | ISC | Eemeli Aro | https://github.com/eemeli/yaml |
| zod | 4.6.5 | MIT | Colin McDonnell | https://github.com/colinhacks/zod |
| SCOWL (Spell Checker Oriented Word Lists), the English word list src/textcheck/lexicon.ts (data, rw-research-text-check: copied from integrations/research-service/boundary-lexicon.ts; its notice is in the file) | 2020.12.07 | SCOWL licence (permissive, MIT-style) | 2000-2018 Kevin Atkinson, and the sources SCOWL names | http://wordlist.aspell.net/ |
| jose (rw-identity2: verifies the Authentik forward-auth token; no dependencies; licence read from the 6.2.12 registry entry on 2026-10-30) | 6.2.12 | MIT | 2018 Filip Skokan | https://github.com/panva/jose |
| deno-postgres (deno.land/x/postgres) | 0.19.3 | MIT | 2018-2022 Bartlomiej Iwanczuk and Steven Guerrero | https://github.com/denodrivers/postgres |
| @std/assert (tests only) | 1.0.19 | MIT | 2018-2022 the Deno authors | https://jsr.io/@std/assert |
| @std/internal (tests only) | 1.0.14 | MIT | 2018-2022 the Deno authors | https://jsr.io/@std/internal |
| Deno standard library, deno.land/std (via deno-postgres) | 0.214.0 | MIT | the Deno authors | https://github.com/denoland/std |

The export's markdown parser and writer (rw-p6a-resolve attempt 3, src/export/markdown.ts): micromark
with its GFM footnote, strikethrough, table and task-list extensions and its math extension, read into
and written from an mdast syntax tree by mdast-util-from-markdown / mdast-util-to-markdown and the
matching mdast-util-* extensions - all MIT, by Titus Wormer and the unified collective, each LICENSE
file read in the package tarball at the locked version on 2026-10-18. The rows marked "(dependency)"
and "(type declarations)" are what those twelve packages pull in at their locked versions (katex and
commander come with micromark-extension-math, whose HTML output is not used; debug and ms with
micromark).

| Name | Version | Licence | Copyright | URL |
|---|---|---|---|---|
| @types/debug (type declarations) | 4.1.13 | MIT | Microsoft Corporation. | https://www.npmjs.com/package/@types/debug |
| @types/hast (type declarations) | 3.0.5 | MIT | Microsoft Corporation. | https://www.npmjs.com/package/@types/hast |
| @types/katex (type declarations) | 0.16.8 | MIT | Microsoft Corporation. | https://www.npmjs.com/package/@types/katex |
| @types/mdast (type declarations) | 4.0.4 | MIT | Microsoft Corporation. | https://www.npmjs.com/package/@types/mdast |
| @types/ms (type declarations) | 2.1.0 | MIT | Microsoft Corporation. | https://www.npmjs.com/package/@types/ms |
| @types/unist (type declarations) | 3.0.3 | MIT | Microsoft Corporation. | https://www.npmjs.com/package/@types/unist |
| character-entities (dependency) | 2.0.2 | MIT | 2015 Titus Wormer | https://www.npmjs.com/package/character-entities |
| commander (dependency) | 8.3.0 | MIT | 2011 TJ Holowaychuk | https://www.npmjs.com/package/commander |
| debug (dependency) | 4.4.3 | MIT | 2014-2017 TJ Holowaychuk | https://www.npmjs.com/package/debug |
| decode-named-character-reference (dependency) | 1.3.0 | MIT | Titus Wormer | https://www.npmjs.com/package/decode-named-character-reference |
| dequal (dependency) | 2.0.3 | MIT | Luke Edwards (lukeed.com) | https://www.npmjs.com/package/dequal |
| devlop (dependency) | 1.1.0 | MIT | 2023 Titus Wormer | https://www.npmjs.com/package/devlop |
| katex (dependency) | 0.16.47 | MIT | 2013-2020 Khan Academy and other contributors | https://www.npmjs.com/package/katex |
| longest-streak (dependency) | 3.1.0 | MIT | 2015 Titus Wormer | https://www.npmjs.com/package/longest-streak |
| markdown-table (dependency) | 3.0.4 | MIT | Titus Wormer | https://www.npmjs.com/package/markdown-table |
| mdast-util-from-markdown | 2.1.0 | MIT | Titus Wormer | https://www.npmjs.com/package/mdast-util-from-markdown |
| mdast-util-gfm-footnote | 2.1.0 | MIT | Titus Wormer | https://www.npmjs.com/package/mdast-util-gfm-footnote |
| mdast-util-gfm-strikethrough | 2.0.1 | MIT | Titus Wormer | https://www.npmjs.com/package/mdast-util-gfm-strikethrough |
| mdast-util-gfm-table | 2.0.0 | MIT | 2020 Titus Wormer | https://www.npmjs.com/package/mdast-util-gfm-table |
| mdast-util-gfm-task-list-item | 2.0.0 | MIT | 2020 Titus Wormer | https://www.npmjs.com/package/mdast-util-gfm-task-list-item |
| mdast-util-math | 3.0.0 | MIT | 2020 Titus Wormer | https://www.npmjs.com/package/mdast-util-math |
| mdast-util-phrasing (dependency) | 4.1.0 | MIT | 2017 Titus Wormer | https://www.npmjs.com/package/mdast-util-phrasing |
| mdast-util-to-markdown | 2.2.0 | MIT | Titus Wormer | https://www.npmjs.com/package/mdast-util-to-markdown |
| mdast-util-to-string (dependency) | 4.0.0 | MIT | 2015 Titus Wormer | https://www.npmjs.com/package/mdast-util-to-string |
| micromark-core-commonmark (dependency) | 2.0.4 | MIT | Titus Wormer | https://www.npmjs.com/package/micromark-core-commonmark |
| micromark-extension-gfm-footnote | 2.1.0 | MIT | 2021 Titus Wormer | https://www.npmjs.com/package/micromark-extension-gfm-footnote |
| micromark-extension-gfm-strikethrough | 2.1.0 | MIT | 2020 Titus Wormer | https://www.npmjs.com/package/micromark-extension-gfm-strikethrough |
| micromark-extension-gfm-table | 2.1.2 | MIT | Titus Wormer | https://www.npmjs.com/package/micromark-extension-gfm-table |
| micromark-extension-gfm-task-list-item | 2.1.0 | MIT | 2020 Titus Wormer | https://www.npmjs.com/package/micromark-extension-gfm-task-list-item |
| micromark-extension-math | 3.1.0 | MIT | 2020 Titus Wormer | https://www.npmjs.com/package/micromark-extension-math |
| micromark-factory-destination (dependency) | 2.0.1 | MIT | Titus Wormer | https://www.npmjs.com/package/micromark-factory-destination |
| micromark-factory-label (dependency) | 2.0.1 | MIT | Titus Wormer | https://www.npmjs.com/package/micromark-factory-label |
| micromark-factory-space (dependency) | 2.1.0 | MIT | Titus Wormer | https://www.npmjs.com/package/micromark-factory-space |
| micromark-factory-title (dependency) | 2.0.1 | MIT | Titus Wormer | https://www.npmjs.com/package/micromark-factory-title |
| micromark-factory-whitespace (dependency) | 2.0.1 | MIT | Titus Wormer | https://www.npmjs.com/package/micromark-factory-whitespace |
| micromark-util-character (dependency) | 2.1.1 | MIT | Titus Wormer | https://www.npmjs.com/package/micromark-util-character |
| micromark-util-chunked (dependency) | 2.0.1 | MIT | Titus Wormer | https://www.npmjs.com/package/micromark-util-chunked |
| micromark-util-classify-character (dependency) | 2.0.1 | MIT | Titus Wormer | https://www.npmjs.com/package/micromark-util-classify-character |
| micromark-util-combine-extensions (dependency) | 2.0.1 | MIT | Titus Wormer | https://www.npmjs.com/package/micromark-util-combine-extensions |
| micromark-util-decode-numeric-character-reference (dependency) | 2.0.2 | MIT | Titus Wormer | https://www.npmjs.com/package/micromark-util-decode-numeric-character-reference |
| micromark-util-decode-string (dependency) | 2.0.1 | MIT | Titus Wormer | https://www.npmjs.com/package/micromark-util-decode-string |
| micromark-util-edit-map (dependency) | 1.0.0 | MIT | Titus Wormer | https://www.npmjs.com/package/micromark-util-edit-map |
| micromark-util-encode (dependency) | 2.0.1 | MIT | Titus Wormer | https://www.npmjs.com/package/micromark-util-encode |
| micromark-util-html-tag-name (dependency) | 2.0.1 | MIT | Titus Wormer | https://www.npmjs.com/package/micromark-util-html-tag-name |
| micromark-util-normalize-identifier (dependency) | 2.0.1 | MIT | Titus Wormer | https://www.npmjs.com/package/micromark-util-normalize-identifier |
| micromark-util-resolve-all (dependency) | 2.0.1 | MIT | Titus Wormer | https://www.npmjs.com/package/micromark-util-resolve-all |
| micromark-util-sanitize-uri (dependency) | 2.0.1 | MIT | Titus Wormer | https://www.npmjs.com/package/micromark-util-sanitize-uri |
| micromark-util-subtokenize (dependency) | 2.1.0 | MIT | Titus Wormer | https://www.npmjs.com/package/micromark-util-subtokenize |
| micromark-util-symbol (dependency) | 2.0.1 | MIT | Titus Wormer | https://www.npmjs.com/package/micromark-util-symbol |
| micromark-util-types (dependency) | 2.0.3 | MIT | Titus Wormer | https://www.npmjs.com/package/micromark-util-types |
| micromark (dependency) | 4.0.3 | MIT | Titus Wormer | https://www.npmjs.com/package/micromark |
| ms (dependency) | 2.1.3 | MIT | 2020 Vercel, Inc. | https://www.npmjs.com/package/ms |
| unist-util-is (dependency) | 6.0.1 | MIT | 2015 Titus Wormer | https://www.npmjs.com/package/unist-util-is |
| unist-util-remove-position (dependency) | 5.0.0 | MIT | 2016 Titus Wormer | https://www.npmjs.com/package/unist-util-remove-position |
| unist-util-stringify-position (dependency) | 4.0.0 | MIT | 2016 Titus Wormer | https://www.npmjs.com/package/unist-util-stringify-position |
| unist-util-visit-parents (dependency) | 6.0.2 | MIT | 2016 Titus Wormer | https://www.npmjs.com/package/unist-util-visit-parents |
| unist-util-visit (dependency) | 5.1.0 | MIT | 2015 Titus Wormer | https://www.npmjs.com/package/unist-util-visit |
| zwitch (dependency) | 2.0.4 | MIT | 2016 Titus Wormer | https://www.npmjs.com/package/zwitch |

## Code linked into openbrain-mcp (the MCP host of the contract, D14)

| Name | Version | Licence | Copyright | URL |
|---|---|---|---|---|
| @hono/mcp | 0.1.1 | MIT (package.json at the monorepo tag; honojs/middleware has no root LICENSE) | Hono contributors | https://www.npmjs.com/package/@hono/mcp |
| @modelcontextprotocol/sdk | 1.24.3 | MIT | Anthropic, PBC | https://github.com/modelcontextprotocol/typescript-sdk |
| hono (npm) | 4.9.2 | MIT | 2021-present Yusuke Wada and Hono contributors | https://www.npmjs.com/package/hono |
| zod (npm, openbrain-mcp) | 4.1.13 | MIT | Colin McDonnell | https://github.com/colinhacks/zod |
| deno-postgres (deno.land/x/postgres, openbrain-mcp) | 0.19.3 | MIT | 2018-2022 Bartlomiej Iwanczuk and Steven Guerrero | https://github.com/denodrivers/postgres |

## Runtimes, separate programs and test tools (not linked)

| Name | Version | Licence | Use | URL |
|---|---|---|---|---|
| Deno | 2.3.3 | MIT | runtime (base image denoland/deno:2.3.3) | https://github.com/denoland/deno |
| pandoc | 3.11 (upstream release binary pandoc-3.11-linux-amd64, sha256 37edb3bb...062ab6) | GPL-2.0-or-later (COPYRIGHT and pandoc.cabal at tag 3.11) | SEPARATE PROCESS only (the export: markdown + a JSON metadata file + a CSL-JSON bibliography file + the verified CSL style in, PDF/DOCX/MD/TXT out, --citeproc built in; and, for the check of a finished MD export, that file in and its parsed form out as JSON, which is only read, never given back to pandoc); never linked, no Lua or JSON filter, no JSON-AST round trip (D9 rule 4); source offer below | https://pandoc.org |
| Typst | 0.15.1 (upstream release binary typst-x86_64-unknown-linux-musl, sha256 a6d077d0...33118c) | Apache-2.0 (LICENSE in the release archive; its NOTICE is carried to /usr/local/share/doc/typst/NOTICE) | separate process: pandoc's PDF engine | https://typst.app |
| Noto CJK fonts (fonts-noto-cjk) | Debian 1:20240730+repack1-1 | OFL-1.1 (Debian copyright: SIL-1.1, Copyright 2010-2012 Google Corporation) | font data: Noto Serif CJK SC is the PDF's main face (CJK glyphs, acceptance 4) | https://github.com/notofonts/noto-cjk |
| Noto Color Emoji (fonts-noto-color-emoji) | Debian 2.051-0+deb13u1 | OFL-1.1 for the font (Debian copyright: `Files: fonts/*`, SIL-1.1, Copyright 2013-2017 Google Inc.; the build tooling is Apache-2.0 and not shipped) | font data: the face Typst falls back to for emoji (rw-p6a-resolve attempt 2) | https://github.com/googlefonts/noto-emoji |
| DejaVu fonts (fonts-dejavu-core) | Debian 2.37-8 | Bitstream-Vera (Debian copyright: `License: bitstream-vera`, Copyright (c) 2003 Bitstream, Inc.; DejaVu changes in the public domain) | font data: Hebrew, Arabic and other scripts in the PDF, the same coverage as Typst's embedded DejaVu Sans Mono (rw-p6a-resolve attempt 2) | https://dejavu-fonts.github.io/ |
| poppler-utils (pdftoppm, pdftotext, pdffonts, pdfinfo) | 25.03.0 (Debian 25.03.0-5+deb13u4) | GPL-2.0-only OR GPL-3.0-only (Debian copyright: GPL-2 or GPL-3) | SEPARATE PROCESS only, over files, unmodified Debian package: in the RUNTIME image since research-workbench P6b - pdftoppm rasterises every PDF export for the verification gate (src/export/gate.ts runs the program over a file; no poppler library is linked, loaded or imported by the workbench or the gate's Python); in the TEST and PARITY stages the four programs read the export's PDFs back. If the image ships, its source is offered as Debian's (source package poppler 25.03.0-5+deb13u4) | https://poppler.freedesktop.org |
| WeasyPrint (parity stage only, never shipped) | 62.3 (Debian 62.3-1) | BSD-3-Clause | the PDF engine before P6a; kept ONLY in the image's parity stage to render the parity fixture through the retired path (acceptance 6); removed from the runtime image | https://weasyprint.org |
| git | 2.47.3 (Debian 1:2.47.3-0+deb13u1) | GPL-2.0-only | SEPARATE PROCESS only (vault commits) | https://git-scm.com |
| Python (python3, python3-venv) | 3.13.5 (Debian 3.13.5-2+deb13u5) | PSF-2.0 | the interpreter of the export gate's structure checks (gate/structure.py), run as its own process with -I; research-workbench P6b | https://www.python.org |
| PostgreSQL + pgvector (image pgvector/pgvector:pg16@sha256:ccc6e83d...4d6b) | 16.15 / pgvector library 0.8.6 (extension catalog 0.8.2 on the live volume) | PostgreSQL | separate service | https://github.com/pgvector/pgvector |
| Dredd (contract test tool, never shipped) | 14.1.0 | MIT | contract-test/run-contract-tests.ps1 | https://github.com/apiaryio/dredd |
| Node.js (Dredd's runtime, test image only) | 20 (node:20-alpine) | MIT | contract test image only | https://nodejs.org |

## The export verification gate's Python environment (research-workbench P6b)

`/opt/export-gate` in the workbench image: the libraries `gate/structure.py` imports - pikepdf and
pdfplumber - and what they pull in, installed UNMODIFIED from `gate/requirements.txt` (each wheel
pinned by version and sha256, binary only, `--no-deps`; pip is removed after the install). It runs as a
separate process the workbench starts over a file. Each licence was read on 2026-10-30 from the
installed wheel's own metadata (`License-Expression` / classifier) and its `licenses/` files at the
pinned version. `src/contracts/notices_test.ts` checks, at every image build, that every distribution
installed there has a row here at its installed version.

| Name | Version | Licence | Copyright | URL |
|---|---|---|---|---|
| pikepdf (python) | 10.17.0 | MPL-2.0 (used unmodified; a modified file would be published under MPL-2.0) | James R. Barlow and contributors | https://github.com/pikepdf/pikepdf |
| pdfplumber (python) | 0.11.10 | MIT | 2015, Jeremy Singer-Vine | https://github.com/jsvine/pdfplumber |
| pdfminer.six (python) | 20260107 | MIT | 2004-2016 Yusuke Shinyama | https://github.com/pdfminer/pdfminer.six |
| pypdfium2 (python) | 5.14.0 | Apache-2.0 OR BSD-3-Clause (the bindings; its bundled PDFium build below) | pypdfium2-team | https://github.com/pypdfium2-team/pypdfium2 |
| pillow (python) | 13.0.0 | MIT-CMU (HPND) | 1997-2011 Secret Labs AB; 1995-2011 Fredrik Lundh and contributors; 2010 Jeffrey A. Clark and contributors | https://python-pillow.github.io |
| lxml (python) | 6.1.3 | BSD-3-Clause | 2004 Infrae; lxml dev team | https://lxml.de |
| cryptography (python) | 50.0.2 | Apache-2.0 OR BSD-3-Clause (elected: Apache-2.0) | The Python Cryptographic Authority and individual contributors | https://github.com/pyca/cryptography |
| cffi (python) | 2.1.1 | MIT-0 | Armin Rigo, Maciej Fijalkowski | https://github.com/python-cffi/cffi |
| pycparser (python) | 3.12 | BSD-3-Clause | 2008-2027 Eli Bendersky | https://github.com/eliben/pycparser |
| charset-normalizer (python) | 3.5.2 | MIT | 2025 TAHRI Ahmed R. | https://github.com/jawah/charset_normalizer |
| packaging (python) | 26.3 | Apache-2.0 OR BSD-2-Clause (elected: Apache-2.0) | Donald Stufft and individual contributors | https://github.com/pypa/packaging |

Native libraries the wheels bundle (from each wheel's own third-party licence files):

| Bundled in | Library | Licence |
|---|---|---|
| pikepdf | qpdf 12.4.1 (libqpdf) | Apache-2.0 |
| pikepdf | libjpeg-turbo 1.5.3 (manylinux build) | IJG + BSD-3-Clause + Zlib (its README.ijg is carried in the wheel) |
| pypdfium2 | PDFium (the PDFium Authors, 2014) and its build dependencies: abseil, agg23, fast_float, FreeType, ICU, lcms, libjpeg-turbo, OpenJPEG, libpng, libtiff, llvm-libc, simdutf, zlib | BSD-3-Clause / Apache-2.0 / permissive per library (BUILD_LICENSES in the wheel); FreeType under the FreeType License (FTL, elected over its General Public License alternative); ICU's licence file quotes General Public License text only for ICU's autoconf build files, which are not in the library |
| pillow | FreeType, HarfBuzz, lcms2, libjpeg-turbo, OpenJPEG, libpng, libtiff, libwebp, libavif, brotli, xz (liblzma), zstd, libxcb, libXau | permissive per library (Pillow's LICENSE carries each text); FreeType under the FTL (elected over its General Public License alternative) |

pikepdf's manylinux wheel bundles no GCC runtime and no OpenSSL (its third-party README: those are in
the musllinux and Windows wheels only, which are not installed here).

## Data services queried by the research service (research-workbench P3a; no code used)

The research service (`integrations/research-service/scholarly.ts`) resolves scholarly
identifiers for the D15 credibility model by calling two public REST APIs through its egress
proxy. No code, SDK or dataset of either is copied, linked or shipped: the client is written in
this repository. The terms below are as the services publish them and were NOT re-read in
rw-p3a-entail (the item made no network call); re-verify before enabling the resolver
(`RESEARCH_SCHOLARLY_MAILTO`).

| Service | Used for | Data terms (as published) | URL |
|---|---|---|---|
| OpenAlex API (OurResearch) | work metadata (`cited_by_count`, `publication_date`, authorships) and author `works_count`; keyed client | data CC0; API key per the service's terms | https://openalex.org |
| Crossref REST API | fallback work metadata (`is-referenced-by-count`, `published`, authors) via the polite pool (`mailto`) | bibliographic metadata facts, no licence restriction stated for metadata | https://api.crossref.org |

## Model weights in use

Every weight the stack configures to serve or load, with the licence its model card states.
"Product" = reached by the research workbench (through LiteLLM, never directly); "beside" =
used by an upstream the product sits beside (D9 rule 7). Inventory taken 2026-10-17 from the
inference plane config, the intake classifier pin and the Open WebUI config (findings
rw-p0-contract).

| Model (repository) | Role | Licence (model card) | Product / beside | Note |
|---|---|---|---|---|
| unsloth/Qwen3.8-27B-GGUF (Qwen3.8-27B-Q4_K_M) | the live chat model behind local-large / local-small (llama-swap slot qwen36-27b) | apache-2.0 (base Qwen/Qwen3.8-27B: apache-2.0) | product | the slot is still labelled ThinkingCap in comments; it serves Qwen3.8 |
| lmstudio-community/Qwen3.6-27B-GGUF | the tracked default for the same slot (.env.example) | apache-2.0 (base Qwen/Qwen3.6-27B: apache-2.0) | product | |
| lmstudio-community/Qwen3.6-35B-A3B-GGUF | configured llama-swap entry, not registered in LiteLLM | apache-2.0 | product (not routed) | |
| bottlecapai/ThinkingCap-Qwen3.6-27B (fine-tune) and its GGUF quant repo | NOT configured live (weights on disk; the slot serves Qwen3.8) | fine-tune card apache-2.0; the GGUF quant repo carries NO licence field | product (not in use) | the missing field on the quant repo is the recorded gap (D9 table) |
| BAAI/bge-m3 (bge-m3-f16.gguf) | embeddings (local-embed) | MIT | product | |
| protectai/deberta-v3-base-prompt-injection-v2 @ 90c9989b | intake I3 classifier (CPU) | apache-2.0 (base microsoft/deberta-v3-base: MIT) | product | |
| hexgrad/Kokoro-82M | TTS - lands in P7a, not deployed | apache-2.0 | product (P7a) | the Kokoro-FastAPI runtime chain is GPL-3 and runs as a separate container (D9) |
| BAAI/bge-reranker-v2-m3 | Open WebUI hybrid-search reranker | apache-2.0 | beside (Open WebUI) | |
| Systran/faster-whisper-base | Open WebUI local speech-to-text | MIT | beside (Open WebUI) | |
| openai/whisper-medium | host STT service the extract sidecar calls | apache-2.0 (card); code MIT | beside (host service) | |
| rhasspy/piper-voices (en_US-amy-medium and four more) | Open Notebook TTS (retires in P7b) | repo card MIT; the amy voice's dataset says "See URL" | beside (Open Notebook) | per-voice dataset licences are not verified; recorded as a gap |

## Attribution text carried verbatim

- MIT (hono, zod, @hono/zod-openapi, @hono/zod-validator, zod-to-openapi, openapi3-ts,
  deno-postgres, deno std, @hono/mcp, @modelcontextprotocol/sdk, Deno, Dredd): "Permission is hereby
  granted, free of charge, to any person obtaining a copy of this software and associated
  documentation files (the "Software"), to deal in the Software without restriction ... THE
  SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND." - each with the copyright line
  in the tables above.
- ISC (yaml): "Permission to use, copy, modify, and/or distribute this software for any purpose
  with or without fee is hereby granted, provided that the above copyright notice and this
  permission notice appear in all copies."

## Code ported into the workbench (research-workbench P6a)

| Name | Version | Licence | Copyright | URL |
|---|---|---|---|---|
| manubot (ported, not installed: the citekey grammar and CSL item clean-up, in src/export/identifiers.ts and src/export/csl.ts) | trunk commit 859dd15850d7e89184e75c3a63e9d9e3f9ab9873 (2026-08-02; manubot/__init__.py says 0.6.1) | BSD-2-Clause-Patent (the repo's LICENSE.md, "BSD-2-Clause Plus Patent License", read at 859dd15) | 2017-2020, Contributors & the Greene Lab at the University of Pennsylvania | https://github.com/manubot/manubot |

**Recorded mismatch (D9 rule 6):** manubot disagrees with itself about its licence. The shipped
`LICENSE.md` at 859dd15 is BSD-2-Clause Plus Patent; `setup.cfg` at the same commit says
`license = BSD 3-Clause License`, and the PyPI metadata of 0.6.1 (`pypi.org/pypi/manubot/0.6.1/json`,
read 2026-10-18) says `BSD 3-Clause License` with the classifier `License :: OSI Approved :: BSD
License`. Both are permissive; this notice follows the repo's LICENSE.md file. Why a port and not
the package: manubot's own retrievers call doi.org, shortdoi.org, NCBI E-utilities and a Zotero
translation-server (AGPL-3.0, design-only under D9) with a User-Agent carrying its author's
address; the export may call only the keyed OpenAlex API and Crossref's polite pool, through the
egress proxy. The manubot licence, verbatim:

> # BSD-2-Clause Plus Patent License
>
> _Copyright © 2017–2020, Contributors & the Greene Lab at the University of Pennsylvania_
>
> Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:
>
> 1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
>
> 2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
>
> Subject to the terms and conditions of this license, each copyright holder and contributor hereby grants to those receiving rights under this license a perpetual, worldwide, non-exclusive, no-charge, royalty-free, irrevocable (except for failure to satisfy the conditions of this license) patent license to make, have made, use, offer to sell, sell, import, and otherwise transfer this software, where such license applies only to those patent claims, already acquired or hereafter acquired, licensable by such copyright holder or contributor that are necessarily infringed by:
>
> (a) their Contribution(s) (the licensed copyrights of copyright holders and non-copyrightable additions of contributors, in source or binary form) alone; or
>
> (b) combination of their Contribution(s) with the work of authorship to which such Contribution(s) was added by such copyright holder or contributor, if, at the time the Contribution is added, such addition causes such combination to be necessarily infringed. The patent license shall not apply to any other combinations which include the Contribution.
>
> Except as expressly stated above, no rights or licenses from any copyright holder or contributor is granted under this license, whether expressly, by implication, estoppel or otherwise.
>
> DISCLAIMER
>
> THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDERS OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

## Citation styles (data, used unmodified)

The export formats citations with styles from the **Citation Style Language (CSL) project**,
https://citationstyles.org/ (styles repository https://github.com/citation-style-language/styles,
fetched at commit 0e5503bd9a75668c402567a93e20b7327784e4fa). The styles are released under the
Creative Commons Attribution-ShareAlike 3.0 Unported licence (https://creativecommons.org/licenses/by-sa/3.0/);
the repository's README asks that software using them mention the CSL project with a link to
https://citationstyles.org/ and keep each style's listing of authors and contributors as is. Each
file in `csl/` is the upstream file byte for byte (its sha256 is in the `citation_styles` registry
and checked at every image build) - a style is never edited, so nothing here is a derivative
that BY-SA would require publishing. The export's about text (`GET /workbench/export/about`)
carries the same mention.

| Style (file) | Title | sha256 | Authors | Contributors |
|---|---|---|---|---|
| ieee.csl | IEEE Reference Guide version 11.29.2023 | b4c7619fc16c45a31e4cc3271eab94ffe83192d3b4c7fc729470a3b459448de3 | Michael Berkowitz | Julian Onions, Rintze Zelle, Stephen Frank, Sebastian Karcher, Giuseppe Silano, Patrick O'Brien, Brenton M. Wiernik, Oliver Couch, Andrew Dunning |
| elsevier-vancouver.csl | Elsevier - NLM/Vancouver (citation-sequence) | 005e915c3419eb2b84eb2b31bffc411dce3890619d3fd0ed23ac6591ac128335 | Richard Karnesky | (none listed) |
| apa.csl | APA Style 7th edition | 3917def5fc951b104d64216c3373096042368b9704ba269ca83c14ebaba889fc | Brenton M. Wiernik, Andrew Dunning | Jay Pfaffman |

## Metadata services the export's resolver calls (shipped inert)

| Service | Used for | Terms (as the service publishes them; re-read before enabling the resolver) |
|---|---|---|
| OpenAlex API (keyed: OPENALEX_API_KEY) | canonical metadata of a work by DOI, arXiv, PubMed, PMC or OpenAlex id | OpenAlex data is released under CC0 |
| Crossref REST API, polite pool (CROSSREF_MAILTO) | the fallback for a DOI | Crossref bibliographic metadata is offered without restriction (facts); abstracts are not used |

## pandoc: GPL-2.0-or-later source offer

The image carries the unmodified upstream pandoc 3.11 release binary
(https://github.com/jgm/pandoc/releases/tag/3.11), licensed under the GNU General Public License,
version 2 or later. The workbench runs it as a separate program (markdown and a metadata file in,
a document out); pandoc is not part of the workbench and is not linked to it. Its complete
corresponding source code is https://github.com/jgm/pandoc/archive/refs/tags/3.11.tar.gz (also
on Hackage as pandoc-3.11). Whoever distributes an image carrying this binary offers, for at
least three years from that distribution, to give anyone a copy of that source on a medium
customarily used for software interchange, for no more than the cost of performing the copy.
poppler-utils (GPL) is never in a distributed image: it is installed in the test and parity
build stages only.

## Fonts

- Noto CJK (Noto Serif CJK SC, the export PDF's main face): SIL Open Font License 1.1 (Debian's
  copyright file: `Files: *`, `Copyright: 2010-2012, Google Corporation`, `License: SIL-1.1`); the
  font files are used unmodified from Debian's `fonts-noto-cjk` 1:20240730+repack1-1, whose
  copyright file carries the licence text (`/usr/share/doc/fonts-noto-cjk/copyright` in the image).
- Noto Color Emoji (the export PDF's emoji fallback face): SIL Open Font License 1.1 (Debian's
  copyright file: `Files: fonts/*`, `Copyright: 2013-2017 Google Inc.`, `License: SIL-1.1`); the
  font file is used unmodified from Debian's `fonts-noto-color-emoji` 2.051-0+deb13u1, whose
  copyright file carries the licence text (`/usr/share/doc/fonts-noto-color-emoji/copyright`).
- DejaVu (Sans, Serif, Mono; Hebrew, Arabic and more in the export PDF): the Bitstream Vera licence
  (Copyright (c) 2003 by Bitstream, Inc.; DejaVu changes are in the public domain), unmodified from
  Debian's `fonts-dejavu-core` 2.37-8, whose copyright file carries the licence text
  (`/usr/share/doc/fonts-dejavu-core/copyright`).
- Typst embeds its own default fonts (Libertinus Serif, New Computer Modern, DejaVu Sans Mono);
  their licences are listed in Typst's NOTICE, carried to `/usr/local/share/doc/typst/NOTICE`.
