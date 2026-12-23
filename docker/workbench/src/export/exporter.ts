// The export route's logic (research-workbench P6a), with its dependencies INJECTED so the build gate
// can drive it without a database or a network (exporter_test.ts; rw-p6a-resolve attempt 2: the 422
// for an unresolved reference was caught only by the disposable runner). routes/export.ts wires it.
//
//   GET /?path=<vault .md>&format=<export_formats key>&style=<citation_styles key>[&wrap=none][&mode=copy]
//   GET /about      the CSL attribution, the styles, the programs and their licences
//
// EXPORT (no mode): every numbered reference becomes a CSL-JSON item - a source with a persistent
// identifier from the metadata cached on its reference record, resolved through OpenAlex/Crossref on
// first use (resolver.ts); a source without one, as the web page or document it is. pandoc --citeproc
// renders them in the chosen CSL style into the chosen format. An export that would leave any
// reference unresolved - a dead identifier, the resolver off, a malformed identifier, a citation of
// a source that does not exist or is suppressed - is REFUSED with 422, naming every such reference;
// nothing is rendered as text in its place (acceptance 1/2). Resolutions that DID succeed on a
// refused export stay cached on their reference records (findings, attempt 2 decision B): the cache
// is a fact about the reference at its pin, not about one export; a retry after the dead reference is
// fixed sends only that reference's requests.
//
// COPY (mode=copy, PageTools "Copy page"; attempt 2 decision C): the page's text for the clipboard,
// in a format whose registry entry says `copy: true` (plain text). It never calls the resolver (no
// egress from a copy), uses what is cached or needs no resolution, and prints every reference that is
// not resolved with an explicit "UNRESOLVED (<reason>)" marker in the list, under its holder number;
// a suppressed source's title is never printed. It answers 200 inline with x-export-unresolved: <n>.
// It is not an export: no file is offered, and the download formats keep acceptance 1's rule.
//
// FAILURES the browser sees name a code, never a program's report: a RenderFailed `glyphs` /
// `citation` / `pandoc` is 422 (the document), `font` / `style-integrity` is 503 (the server: a font
// or a style the registry names is not as registered). pandoc's stderr goes to the server log.
import { Hono } from "hono";
import type { RegistryEntry } from "../contracts/registry.ts";
import { MigrationRefused } from "../contracts/repo/references.ts";
import { safeRelPath } from "../util/paths.ts";
import { publicError } from "../util/public-error.ts";
import { type CslItem, printedTitle, recordToCsl } from "./csl.ts";
import { IdentifierError, type IdentifierKind, sourceIdentifier } from "./identifiers.ts";
import { RequestRefused, ResolutionFailed, type Resolver } from "./resolver.ts";
import type { ExportRef } from "./repo.ts";
import { citeKey, type FormatDef, type RefItem, render as realRender, RenderFailed, type StyleDef, UnnumberedCitation } from "./render.ts";
import { aboutExport } from "./about.ts";
import { vaultImages } from "./images.ts";
import type { Limits } from "./markdown.ts";
import { judgeSecret } from "./credentials.ts";
import { bibliographyEntries } from "./biborder.ts";
import { frontmatterOf, type GateInput, type GateResult, type RequiredSection } from "./gate.ts";
import type { ExportedVersion, RunStore } from "./runs.ts";
import type { Context } from "hono";

// research-workbench P6b (rw-p6b-gate): a format whose registry row says `gate: true` (the PDF) is
// checked by the verification gate (gate.ts) after it renders and BEFORE it is served; the run is
// recorded for the caller's subject (runs.ts). Passed: the file, with x-export-id. Blocked: 422
// `layout-gate` with the blocking findings and warnings - the file never leaves. A gated format with
// no gate or no run store wired, or a gate that throws, is 503 `gate`: never an unchecked file.
export interface GateWiring {
  gate(input: GateInput): Promise<GateResult>;
  runs: RunStore;
  whoOf(c: Context): Promise<{ sub: string; actor: string }>;
}

// rwr-doc-details-export: a user document is exported AT A VERSION. `want` null = the document as it stands (its newest text, made a
// version first if it was saved but not yet a version); a number = that version's own text, never the current one. `md` is the text as the
// export reads it (the document grammar already rewritten); `at` is the version recorded on the run (null: none could be: a document in the
// trash or archive with unsaved text). null = no such document or no such version (one answer for both, and for another person's).
export interface DocVersionWiring {
  resolve(c: Context, rel: string, want: number | null): Promise<{ md: string; at: ExportedVersion | null } | null>;
}

export interface ExporterDeps {
  reg: { entries(registry: string): Promise<RegistryEntry[]> };
  resolver: Resolver;
  cslDir: string;
  vaultDir: string;
  mayReadImage?(c: Context, rel: string): Promise<boolean>; // may the person exporting read the image file at this vault path (absent: none)
  readNote(rel: string): Promise<string | null>; // null: no such note
  loadRefs(rel: string, md: string, atVersion?: boolean): Promise<ExportRef[]>; // may throw MigrationRefused; atVersion: an explicit past version (no attached-only references)
  docVersion?: DocVersionWiring; // rwr-doc-details-export: a user document is read at a version (documents/ only)
  cache(referenceId: string, identifier: string, csl: CslItem, via: string): Promise<void>;
  render?: typeof realRender;
  log?: (m: string) => void;
  limits?: Limits; // the document limits before pandoc (markdown.ts; default from the environment)
  gated?: GateWiring; // P6b: the verification gate and the run store (required by a `gate: true` format)
}

export interface Unresolved {
  number: number;
  cited_ref: string;
  source_id: string | null;
  title: string | null;
  identifier: string | null;
  reason: string;
  marker: string; // the copy view's "UNRESOLVED (...)" text, from a closed vocabulary
}

const CONCURRENCY = 4;

export function kindsOf(entries: RegistryEntry[]): IdentifierKind[] {
  return entries.filter((e) => !e.retired_at).map((e) => ({ key: e.key, ...(e.definition as Omit<IdentifierKind, "key">) }));
}

// Every numbered reference -> a CSL item, or the reason it cannot be one. `offline`: never call the
// resolver (the copy view) - a reference that needs a resolution is then unresolved.
export async function referenceItems(
  deps: Pick<ExporterDeps, "resolver" | "cache">, refs: ExportRef[], kinds: IdentifierKind[], offline = false,
): Promise<{ items: RefItem[]; unresolved: Unresolved[] }> {
  const items: RefItem[] = [];
  const unresolved: Unresolved[] = [];
  const fail = (r: ExportRef, identifier: string | null, reason: string, marker: string) =>
    unresolved.push({ number: r.number, cited_ref: r.cited_ref, source_id: r.source_id, title: r.title, identifier, reason, marker });
  const queue = [...refs];
  const work = async () => {
    for (let r = queue.shift(); r; r = queue.shift()) {
      if (!r.source_id) {
        fail(r, null, "the document cites a source id that resolves to no source", "the cited source does not exist");
        continue;
      }
      if (r.suppressed) {
        fail(r, null, "the document cites a suppressed source; remove the citation to export", "suppressed source");
        continue;
      }
      let id;
      try {
        id = sourceIdentifier(kinds, r);
      } catch (e) {
        if (!(e instanceof IdentifierError)) throw e;
        fail(r, null, `the source declares a malformed identifier: ${e.message}`, "malformed identifier");
        continue;
      }
      let csl: CslItem;
      if (!id) {
        csl = recordToCsl(r);
      } else {
        const hit = r.cached.find((c) => c.identifier === id.citekey);
        if (hit && deps.resolver.unsafe(hit.csl)) {
          fail(r, id.citekey, "the cached record carries credential-shaped text (refused; delete the cached row to resolve anew)", "unsafe cached record");
          continue;
        }
        if (hit) csl = hit.csl;
        else if (offline) {
          fail(r, id.citekey, "not resolved yet (the export resolves it)", "not resolved yet");
          continue;
        } else {
          let res;
          try {
            res = await deps.resolver.resolve(id, kinds.find((k) => k.key === id.kind)!);
          } catch (e) {
            if (!(e instanceof ResolutionFailed || e instanceof RequestRefused)) throw e;
            fail(r, id.citekey, e.message, "not resolved");
            continue;
          }
          csl = res.csl;
          if (r.reference_id) await deps.cache(r.reference_id, id.citekey, csl, res.via);
        }
      }
      items.push({ key: citeKey(r.cited_ref), number: r.number, csl });
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, work));
  items.sort((a, b) => a.number - b.number);
  unresolved.sort((a, b) => a.number - b.number);
  return { items, unresolved };
}

// What the reference PANEL lists for one numbered reference (rw-p6b-gate round 2, tester D3/D4): the
// title the export will print - the cached resolution for the identifier the source declares NOW, else
// the record (its title at the pin, or its URL when it has none) - through printedTitle. The same
// choice referenceItems makes, without the resolver (a reference not yet resolved shows its record
// title until the first export caches the resolution).
export function listedCsl(r: ExportRef, kinds: IdentifierKind[]): CslItem {
  if (r.source_id && !r.suppressed) {
    let id = null;
    try {
      id = sourceIdentifier(kinds, r);
    } catch { /* a malformed identifier: the export refuses it; the panel shows the record */ }
    const hit = id ? r.cached.find((c) => c.identifier === id!.citekey) : undefined;
    if (hit) return hit.csl;
  }
  try {
    return recordToCsl(r);
  } catch {
    return { type: "document", title: r.title ?? "" } as CslItem;
  }
}
export const listedTitle = (r: ExportRef, kinds: IdentifierKind[]): string => printedTitle(listedCsl(r, kinds));

// The copy view's item for a reference it could not resolve: the marker first, then what the record
// says (never a suppressed source's title).
function markedItem(u: Unresolved, refs: ExportRef[]): RefItem {
  const r = refs.find((x) => x.number === u.number);
  const shown = r && !r.suppressed && r.source_id ? recordToCsl(r) : null;
  const what = shown ? `: ${shown.title}` : "";
  return {
    key: citeKey(u.cited_ref), number: u.number,
    csl: { type: "document", title: `UNRESOLVED (${u.marker})${what}`, ...(shown?.URL ? { URL: shown.URL } : {}) } as CslItem,
  };
}

const formatOf = (e: RegistryEntry): FormatDef => ({ key: e.key, ...(e.definition as Omit<FormatDef, "key">) });
const styleOf = (e: RegistryEntry): StyleDef => ({ key: e.key, ...(e.definition as Omit<StyleDef, "key">) });

// attempt 3: `too-complex` (a limit before pandoc, or pandoc's time) is the document's, 422; an output
// that fails its verification (`output-verification`, `credential`) or a format row whose writer the
// export cannot verify (`format`) is the server's, 503 - never a 200. rw-p6a-resolve2: an output the
// verifier could not judge within its budget (`verification-budget`) is 503 too, under its own code.
const STATUS_OF: Record<string, 422 | 503> = {
  glyphs: 422, citation: 422, pandoc: 422, images: 422, "too-complex": 422,
  font: 503, "style-integrity": 503, "output-verification": 503, credential: 503, "verification-budget": 503, "verification-busy": 503, format: 503,
};

// rw-p6a-resolve attempt 5 (the tester's attempt-4 near-miss 1): an ERROR body is an output too. A
// 422's reference whose text (a source record's title, an identifier) carries the configured key or
// mailto under the credential invariant (credentials.ts judgeSecret) is answered with that text withheld;
// any body that would still carry it is not served (503 credential).
// rw-p6a-followups (R2-4, error-as-fact): a field withheld because the check could not judge it (the views
// cap; credentials.ts judgeSecret `unjudged`) is reported as not judged - "carries the credential" is said
// only of a field judged to carry it.
export const WITHHELD = "withheld: it carries the configured service credential";
export const WITHHELD_UNJUDGED = "withheld: it could not be judged for the configured service credential (over the credential check's budget)";
export function withheldRefs<T extends Record<string, unknown>>(refs: T[], secrets: string[]): T[] {
  return refs.map((u) => {
    const out: Record<string, unknown> = { ...u };
    const carries: string[] = [], unjudged: string[] = [];
    for (const k of Object.keys(out)) {
      if (typeof out[k] !== "string") continue;
      const v = judgeSecret(out[k] as string, secrets);
      if (v) ("secret" in v ? carries : unjudged).push(k);
    }
    for (const k of [...carries, ...unjudged]) out[k] = null;
    const why = [carries.length ? `${carries.join(", ")} ${WITHHELD}` : "", unjudged.length ? `${unjudged.join(", ")} ${WITHHELD_UNJUDGED}` : ""].filter(Boolean).join("; ");
    return (why ? { ...out, withheld: why } : out) as T;
  });
}
export function guardBody(body: Record<string, unknown>, status: number, secrets: string[]): { body: Record<string, unknown>; status: number } {
  const v = judgeSecret(JSON.stringify(body), secrets);
  if (v === null) return { body, status };
  // rw-p6a-resolve2: a body that could not be judged is not a body that carries the credential
  if (!("secret" in v)) return { body: { error: "the response was not served: it could not be checked for the configured service credential within the verification budget", code: "verification-budget" }, status: 503 };
  return { body: { error: "the response was not served: it would carry the configured service credential", code: "credential" }, status: 503 };
}

export function createExporter(deps: ExporterDeps): Hono {
  const app = new Hono();
  const render = deps.render ?? realRender;
  const log = deps.log ?? ((m: string) => console.error(m));
  const live = async (registry: string) => (await deps.reg.entries(registry)).filter((e) => !e.retired_at);

  app.get("/about", async (c) => c.json(aboutExport(await live("citation_styles"), await live("export_formats"))));

  app.get("/", async (c) => {
    const json = (body: Record<string, unknown>, status: number) => {
      const g = guardBody(body, status, deps.resolver.secrets);
      return c.json(g.body, g.status as 400);
    };
    const path = c.req.query("path") || "";
    const mode = (c.req.query("mode") || "").toLowerCase();
    if (mode && mode !== "copy") return json({ error: `unsupported mode: ${mode}` }, 400);
    const copy = mode === "copy";
    const fmtKey = c.req.query("format")?.toLowerCase();
    const noWrap = copy || (c.req.query("wrap") || "").toLowerCase() === "none"; // "Copy page": no hard wrap
    const formats = await live("export_formats");
    const fmtEntry = fmtKey ? formats.find((e) => e.key === fmtKey) : formats.find((e) => (copy ? e.definition.copy : e.definition.default) === true);
    if (!fmtEntry) return json({ error: fmtKey ? `unsupported format: ${fmtKey}` : `no default ${copy ? "copy" : "export"} format is registered` }, 400);
    if (copy && fmtEntry.definition.copy !== true) return json({ error: `format ${fmtEntry.key} is not a copy format` }, 400);
    const styles = await live("citation_styles");
    const styleKey = c.req.query("style");
    const styleEntry = styleKey ? styles.find((e) => e.key === styleKey) : styles.find((e) => e.definition.default === true);
    if (!styleEntry) return json({ error: styleKey ? `unsupported citation style: ${styleKey}` : "no default citation style is registered" }, 400);

    let rel: string;
    try {
      rel = safeRelPath(path);
    } catch (e) {
      return json({ error: publicError(e, "not a valid note path", "export") }, 400);
    }
    if (!rel.endsWith(".md")) return json({ error: "only .md notes can be exported" }, 400);
    // rwr-doc-details-export: `version` is a whole number from 1, and only a user document has versions
    const versionQ = c.req.query("version");
    let want: number | null = null;
    if (versionQ !== undefined) {
      if (!/^[1-9][0-9]{0,6}$/.test(versionQ)) return json({ error: "version must be a whole number from 1" }, 400);
      want = Number(versionQ);
    }
    const isDoc = rel.startsWith("documents/") && !!deps.docVersion;
    if (want !== null && !isDoc) return json({ error: "only a document has versions" }, 400);
    let md: string | null;
    let at: ExportedVersion | null = null;
    if (isDoc) {
      const r = await deps.docVersion!.resolve(c, rel, want);
      md = r ? r.md : null;
      at = r ? r.at : null;
    } else {
      md = await deps.readNote(rel);
    }
    if (md === null) return json({ error: "note not found" }, 404);
    const base = (rel.split("/").pop() || "note").replace(/\.md$/, "");

    let refs: ExportRef[];
    try {
      refs = await deps.loadRefs(rel, md, want !== null);
    } catch (e) {
      if (e instanceof MigrationRefused) return json({ error: e.message, detail: e.detail }, 409);
      throw e;
    }
    const { items, unresolved } = await referenceItems(deps, refs, kindsOf(await live("reference_identifier_kinds")), copy);
    if (unresolved.length && !copy) {
      return json({
        error: `export refused: ${unresolved.length} of ${refs.length} references could not be resolved`,
        resolver: deps.resolver.status,
        // attempt 3 (the tester's near-miss 2): a suppressed source is named by its number and
        // "suppressed" only - never its title or its id
        references: withheldRefs(unresolved.map(({ marker: _m, ...u }) => refs.find((r) => r.number === u.number)?.suppressed
          ? { number: u.number, cited_ref: null, source_id: null, title: null, identifier: null, reason: "suppressed" }
          : u), deps.resolver.secrets),
      }, 422);
    }
    const refItems = copy ? [...items, ...unresolved.map((u) => markedItem(u, refs))].sort((a, b) => a.number - b.number) : items;

    const noteDir = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
    // Relative images resolve from the vault root and the note's folder; the exporter reads them, pandoc never
    // sees the vault (images.ts).
    const images = vaultImages(deps.vaultDir, noteDir, async (p) => await deps.mayReadImage?.(c, p) === true);
    const format = formatOf(fmtEntry);
    const gated = !copy && fmtEntry.definition.gate === true;
    if (gated && !deps.gated) {
      return json({ error: `the ${format.key} export is not served: its verification gate is not configured`, code: "gate" }, 503);
    }
    try {
      const out = await render({
        md, refs: refItems, format, style: styleOf(styleEntry), cslDir: deps.cslDir, wrapNone: noWrap, images,
        secrets: deps.resolver.secrets, limits: deps.limits,
      });
      let gateHeaders: Record<string, string> = {};
      if (gated) {
        const g = deps.gated!;
        const who = await g.whoOf(c);
        const filename = `${base}.${format.ext}`;
        let result: GateResult;
        try {
          result = await g.gate({
            pdf: out.bytes, format, numeric: styleEntry.definition.citation_format === "numeric",
            // round 3 (D10): an author-date style SORTS its list - the expected order is citeproc's; round 5: each
            // with the entry citeproc renders for it (the advisory parity check compares skeletons)
            refs: (await bibliographyEntries(refItems, styleOf(styleEntry), deps.cslDir))
              .map(({ item: r, text }) => ({ number: r.number, title: printedTitle(r.csl), ...(text ? { entry: text } : {}) })),
            frontmatter: frontmatterOf(md),
            required: (await live("export_required_sections")).map((e) => ({ key: e.key, ...(e.definition as Omit<RequiredSection, "key">) })),
          });
        } catch (e) {
          log(`[export] ${rel} (${format.key}): the verification gate failed: ${(e as Error)?.message ?? e}`);
          result = { status: "blocked", blocking_findings: [{ code: "gate-error", detail: "the verification gate could not complete", stage: "gate" }], warnings: [], checks: {} };
        }
        const id = await g.runs.record({
          owner_sub: who.sub, actor_sub: who.actor, path: rel, format: format.key, style: styleEntry.key, status: result.status,
          blocking_findings: result.blocking_findings, warnings: result.warnings, checks: result.checks,
          filename, mime: format.mime, file: result.status === "passed" ? out.bytes : null, doc: at,
        });
        if (result.status === "blocked") {
          return json({
            error: `export blocked by the verification gate: ${result.blocking_findings.length} blocking finding(s)`,
            code: "layout-gate", export_id: id, blocking_findings: result.blocking_findings, warnings: result.warnings,
          }, 422);
        }
        // round 5: the reference list's parity is advisory - a mismatch is served, and said so
        const parity = result.warnings.some((w) => w.code === "reference-mismatch") ? "mismatch" : "ok";
        gateHeaders = { "x-export-id": id, "x-export-gate": "passed", "x-export-warnings": String(result.warnings.length), "x-export-reference-parity": parity };
      }
      return new Response(out.bytes as unknown as BodyInit, {
        headers: {
          "content-type": format.mime,
          "content-disposition": copy ? "inline" : `attachment; filename="${base}.${format.ext}"`,
          "content-length": String(out.bytes.byteLength),
          "x-citation-style": styleEntry.key,
          ...(at ? { "x-export-version": String(at.version) } : {}),
          ...gateHeaders,
          ...(copy ? { "x-export-mode": "copy", "x-export-unresolved": String(unresolved.length) } : {}),
        },
      });
    } catch (e) {
      if (e instanceof UnnumberedCitation) return json({ error: e.message, references: [] }, 422);
      if (e instanceof RenderFailed) {
        if (e.detail) log(`[export] ${rel} (${format.key}, ${styleEntry.key}): ${e.code}: ${e.detail}`);
        return json({ error: e.message, code: e.code, ...e.extra }, STATUS_OF[e.code] ?? 422);
      }
      throw e;
    }
  });
  return app;
}
