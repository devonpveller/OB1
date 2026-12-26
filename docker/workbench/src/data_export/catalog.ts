// The data export's catalog (rwr-data-export): every kind of owner-scoped data a person's export holds, declared ONCE here.
// The export, its manifest and the completeness test all read this list, so a kind that is catalogued and not written is a
// failure (data_export_test.ts: every catalogued kind has its file in every zip), and a kind added here is in every export.
//
// PER USER (07-MULTI-USER): every collector filters on the caller's subject IN SQL (or goes through slot 480's owner-scoped
// functions, which answer nothing for any other subject); nothing is selected and then filtered. A collector reads, never writes.
//
// scope: 'private' kinds hold what only the caller can see; 'shared' kinds hold what the caller added that now sits in the
// shared library (as a reference: title and address, never a body the shared library already has). A zip of scope all holds
// both, private holds the private kinds, shared holds the shared kinds.
import type { Db } from "../contracts/db.ts";
import { claims as privateClaims } from "../contracts/repo/private.ts";
import { ownPrivateReportClaims } from "../contracts/repo/ideas.ts";
import { ownerKey } from "../middleware/identity.ts";

export interface ExportDocumentVersion { version: number; saved_at: string; author: string; message: string; content: string }
export interface ExportDocument { path: string; title: string; state: "live" | "archived" | "trashed"; content: string; versions: ExportDocumentVersion[] }

export interface ExportContext {
  db: Db;
  sub: string;
  // the caller's own documents with their versions (documents/ module, injected by src/app.ts: it pulls config.ts, which the
  // contract's module graph must not import). Absent = no documents are readable here (the kind still has its file, empty).
  exportDocuments?: (sub: string) => Promise<ExportDocument[]>;
}
export interface ExportFile { name: string; text: string }
export interface KindOutput { rows: unknown[]; files?: ExportFile[] }
export interface ExportKind {
  kind: string;
  label: string;
  scope: "private" | "shared";
  collect(ctx: ExportContext): Promise<KindOutput>;
  // CSL JSON items for the csl_json format; absent = the kind is not part of a references-only export
  csl?(rows: unknown[]): unknown[];
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "untitled";
const closed = (e: unknown) => ["42883", "42501", "42P01"].includes((e as { fields?: { code?: string } }).fields?.code ?? "");

async function guarded<T>(f: () => Promise<T[]>): Promise<T[]> {
  try {
    return await f();
  } catch (e) {
    if (closed(e)) return []; // fail closed: a missing or refused owner-scoped read exports nothing
    throw e;
  }
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : String(v));
const cslItem = (id: unknown, title: unknown, url: unknown, note?: unknown) => ({
  id: String(id), type: "webpage", title: String(title ?? ""), ...(url ? { URL: String(url) } : {}), ...(note ? { note: String(note) } : {}),
});

export const EXPORT_KINDS: ExportKind[] = [
  {
    kind: "documents", label: "documents with their versions", scope: "private",
    async collect(ctx) {
      const docs = ctx.exportDocuments ? await ctx.exportDocuments(ctx.sub) : [];
      const files: ExportFile[] = [];
      const rows = docs.map((d, i) => {
        const dir = `documents/${String(i + 1).padStart(4, "0")}-${slug(d.title || d.path)}`;
        files.push({ name: `${dir}/current.md`, text: d.content });
        for (const v of d.versions) files.push({ name: `${dir}/versions/v${v.version}.md`, text: v.content });
        return { path: d.path, title: d.title, state: d.state, folder: dir, versions: d.versions.map((v) => ({ version: v.version, saved_at: v.saved_at, author: v.author, message: v.message })) };
      });
      return { rows, files };
    },
  },
  {
    kind: "ideas", label: "ideas with their revisions", scope: "private",
    async collect(ctx) {
      const ideas = await ctx.db.query<Record<string, unknown>>(
        `SELECT i.id::text AS id, i.title, i.summary, i.status, i.current_revision, i.created_at, i.updated_at FROM public.ideas i WHERE i.owner_sub = $1 ORDER BY i.created_at, i.id`, [ctx.sub]);
      const revs = await ctx.db.query<Record<string, unknown>>(
        `SELECT r.idea_id::text AS idea_id, r.revision, r.summary, r.created_at FROM public.idea_revisions r JOIN public.ideas i ON i.id = r.idea_id
          WHERE i.owner_sub = $1 ORDER BY r.idea_id, r.revision`, [ctx.sub]);
      const files: ExportFile[] = [];
      const rows = ideas.map((i) => {
        const mine = revs.filter((r) => r.idea_id === i.id).map((r) => ({ revision: r.revision, summary: r.summary, created_at: iso(r.created_at) }));
        files.push({
          name: `ideas/${i.id}.md`,
          text: `# ${i.title}\n\n${i.summary}\n\n## Revisions\n\n${mine.map((r) => `### Revision ${r.revision} (${r.created_at})\n\n${r.summary}\n`).join("\n")}`,
        });
        return { ...i, created_at: iso(i.created_at), updated_at: iso(i.updated_at), revisions: mine };
      });
      return { rows, files };
    },
  },
  {
    kind: "private_claims", label: "private claims", scope: "private",
    async collect(ctx) {
      const out: unknown[] = [];
      // the claims of the caller's private (inlet) sources, through slot 480's owner-scoped read, paged by its cursor
      let before: { at: string; id: string } | null = null;
      for (let guard = 0; guard < 10000; guard++) {
        const page = await privateClaims(ctx.db, ctx.sub, { before, limit: 200 });
        for (const c of page) {
          out.push({
            origin: "private_source", id: c.id, kind: c.kind, text: c.text, status: c.status, epistemic_tag: c.epistemic_tag, confidence: c.confidence,
            contradicted: c.contradicted, created_at: iso(c.created_at), private_sources: c.private_sources, private_parents: c.private_parents, shared_sources: c.shared_sources,
          });
        }
        if (page.length < 200 || !page[page.length - 1].cursor_at) break;
        before = { at: page[page.length - 1].cursor_at as string, id: page[page.length - 1].id };
      }
      // the claims drawn from the caller's private idea reports (slot 570's owner-checked read, per idea)
      const seen = new Set(out.map((c) => (c as { id: string }).id)); // the same claim read both ways is exported once
      const ideas = await ctx.db.query<{ id: string }>(`SELECT i.id::text AS id FROM public.ideas i WHERE i.owner_sub = $1 ORDER BY i.id`, [ctx.sub]);
      for (const i of ideas) {
        for (const c of await ownPrivateReportClaims(ctx.db, i.id, ctx.sub)) {
          if (!seen.has(c.id)) out.push({ origin: "private_report", idea_id: i.id, id: c.id, text: c.text, confidence: Number(c.confidence) });
        }
      }
      return { rows: out };
    },
  },
  {
    kind: "private_sources", label: "private sources", scope: "private",
    async collect(ctx) {
      const files: ExportFile[] = [];
      const rows: unknown[] = [];
      let after: string | null = null;
      for (let guard = 0; guard < 100000; guard++) {
        const page: { id: string; title: string; kind: string; url: string; content: string; created_at: string }[] = await guarded(() =>
          ctx.db.query(`/*limit:scan*/ SELECT id::text AS id, title, kind, url, content, created_at FROM public.data_export_private_sources($1, $2::uuid, 200)`, [ctx.sub, after]));
        for (const s of page) {
          files.push({ name: `private_sources/${s.id}.md`, text: `# ${s.title}\n\n${s.content}\n` });
          rows.push({ id: s.id, title: s.title, kind: s.kind, url: s.url, created_at: iso(s.created_at), file: `private_sources/${s.id}.md` });
        }
        if (page.length < 200) break;
        after = page[page.length - 1].id;
      }
      return { rows, files };
    },
  },
  {
    kind: "private_reports", label: "private research reports", scope: "private",
    async collect(ctx) {
      const reps = await ctx.db.query<Record<string, unknown>>(
        `SELECT id::text AS id, idea_id::text AS idea_id, title, content, research_query, researched_on::text AS researched_on
           FROM public.research_private_reports WHERE owner_sub = $1 ORDER BY id`, [ctx.sub]);
      return { rows: reps.map((r) => ({ id: r.id, idea_id: r.idea_id, title: r.title, research_query: r.research_query, researched_on: r.researched_on, file: `private_reports/${r.id}.md` })),
        files: reps.map((r) => ({ name: `private_reports/${r.id}.md`, text: `# ${r.title}\n\n${r.content}\n` })) };
    },
  },
  {
    kind: "held_sources", label: "sources I added that are still private (held)", scope: "private",
    async collect(ctx) {
      const rows = await ctx.db.query<Record<string, unknown>>(
        `SELECT h.id::text AS id, h.refinery_id::text AS idea_id, h.url, h.title, h.content, h.content_type, h.revision, h.created_at
           FROM public.held_sources h JOIN public.ideas i ON i.id = h.refinery_id
           JOIN public.refinery_user_sources u ON u.source_id = h.id AND u.refinery_id = h.refinery_id AND u.status = 'held'
          WHERE i.owner_sub = $1 ORDER BY h.created_at, h.id`, [ctx.sub]);
      return {
        rows: rows.map((r) => ({ id: r.id, idea_id: r.idea_id, url: r.url, title: r.title, content_type: r.content_type, revision: r.revision, created_at: iso(r.created_at), file: `held_sources/${r.id}.md` })),
        files: rows.map((r) => ({ name: `held_sources/${r.id}.md`, text: `# ${r.title}\n\n${r.content}\n` })),
      };
    },
  },
  {
    kind: "references", label: "references in my documents", scope: "private",
    async collect(ctx) {
      const rows = await ctx.db.query<Record<string, unknown>>(
        `SELECT r.id::text AS id, d.path AS document_path, h.number, r.source_id::text AS source_id, r.selectors #>> '{quote,exact}' AS quote,
                r.provenance, r.state, coalesce(s.title, hs.title, '') AS title, coalesce(s.url, hs.url, '') AS url
           FROM public.user_document_listings d
           JOIN public.reference_holders h ON h.holder_kind = 'user_document' AND h.holder_ref = d.path
           JOIN public.reference_records r ON r.id = h.reference_id
           LEFT JOIN public.sources s ON s.id = r.source_id AND s.retracted_at IS NULL AND s.retraction_committed_at IS NULL AND NOT coalesce((s.metadata ->> 'purged')::boolean, false)
           LEFT JOIN (public.held_sources hs JOIN public.ideas hi ON hi.id = hs.refinery_id AND hi.owner_sub = $1) ON hs.id = r.source_id
          WHERE d.owner_sub = $1 ORDER BY d.path, h.seq`, [ctx.sub]);
      return { rows };
    },
    csl: (rows) => (rows as Record<string, unknown>[]).map((r) => cslItem(r.id, r.title, r.url, r.quote)),
  },
  {
    kind: "settings", label: "settings", scope: "private",
    async collect(ctx) {
      const rows = await ctx.db.query<Record<string, unknown>>(
        `SELECT key, value, version, updated_at FROM public.user_settings WHERE owner_sub = $1 ORDER BY key`, [ctx.sub]);
      return { rows: rows.map((r) => ({ ...r, updated_at: iso(r.updated_at) })) };
    },
  },
  {
    kind: "saved_items", label: "saved items (reading list and favourites)", scope: "private",
    async collect(ctx) {
      const rows = await ctx.db.query<Record<string, unknown>>(
        `SELECT id::text AS id, item_kind, item_id::text AS item_id, kind, read_at, created_at FROM public.saved_items WHERE owner_sub = $1 ORDER BY created_at, id`, [ctx.sub]);
      return { rows: rows.map((r) => ({ ...r, read_at: iso(r.read_at), created_at: iso(r.created_at) })) };
    },
  },
  {
    kind: "podcast_pins", label: "podcast pins (moments I pinned, with my notes)", scope: "private",
    async collect(ctx) {
      // rwr-pod-pins-api (slot 810): the person's OWN pins and their notes, all of them (also on an episode no longer shared to them: it is
      // their own text); by owner_sub in SQL, never filtered afterwards. rwr-data-delete finds the table here.
      const rows = await guarded(() => ctx.db.query<Record<string, unknown>>(
        `SELECT p.id::text AS id, p.episode_id::text AS episode_id, p.position_ms::float8 / 1000 AS position_seconds, p.note, p.created_at, p.updated_at
           FROM public.podcast_pins p WHERE p.owner_sub = $1 ORDER BY p.created_at, p.id`, [ctx.sub]));
      return { rows: rows.map((r) => ({ ...r, created_at: iso(r.created_at), updated_at: iso(r.updated_at) })) };
    },
  },
  {
    kind: "notifications", label: "notification history", scope: "private",
    async collect(ctx) {
      // what this person was told or has read: an event about their own documents or ideas, or one they acknowledged. The
      // same visibility rule the bell uses (contracts/repo/system.ts), so another person's event never rides along.
      const key = await ownerKey(ctx.sub);
      const rows = await ctx.db.query<Record<string, unknown>>(
        `SELECT n.id::text AS id, n.class, n.subject, n.slug, n.entity, n.first_seen, n.last_seen, n.count, a.acked_at
           FROM public.research_notifications n LEFT JOIN public.notification_acks a ON a.notification_id = n.id AND a.owner_sub = $1
          WHERE (n.entity IS NULL OR NOT starts_with(n.entity, 'document:')
                 OR starts_with(n.entity, 'document:documents/' || $2 || '/')
                 OR EXISTS (SELECT 1 FROM public.user_document_listings d WHERE 'document:' || d.path = n.entity AND d.owner_sub = $1))
            AND (n.entity IS NULL OR NOT starts_with(n.entity, 'idea:')
                 OR EXISTS (SELECT 1 FROM public.ideas i WHERE i.id::text = split_part(n.entity, ':', 2) AND i.owner_sub = $1))
            AND (a.owner_sub IS NOT NULL OR starts_with(coalesce(n.entity, ''), 'document:') OR starts_with(coalesce(n.entity, ''), 'idea:'))
          ORDER BY n.last_seen DESC, n.id`, [ctx.sub, key]);
      return { rows: rows.map((r) => ({ ...r, first_seen: iso(r.first_seen), last_seen: iso(r.last_seen), acked_at: iso(r.acked_at) })) };
    },
  },
  {
    kind: "added_shared_sources", label: "sources I added that are now in the shared library", scope: "shared",
    async collect(ctx) {
      const rows = await ctx.db.query<Record<string, unknown>>(
        `SELECT s.id::text AS id, u.refinery_id::text AS idea_id, u.status, s.title, s.url, s.content_type, u.added_at
           FROM public.refinery_user_sources u JOIN public.ideas i ON i.id = u.refinery_id JOIN public.sources s ON s.id = u.source_id
          WHERE i.owner_sub = $1 AND u.status <> 'held' AND s.retracted_at IS NULL AND s.retraction_committed_at IS NULL AND NOT coalesce((s.metadata ->> 'purged')::boolean, false)
          ORDER BY u.added_at, s.id`, [ctx.sub]);
      return { rows: rows.map((r) => ({ ...r, added_at: iso(r.added_at) })) };
    },
    csl: (rows) => (rows as Record<string, unknown>[]).map((r) => cslItem(r.id, r.title, r.url)),
  },
];

export const KIND_NAMES = EXPORT_KINDS.map((k) => k.kind);

// the kinds a scope holds
export function kindsFor(scope: string, kinds: ExportKind[] = EXPORT_KINDS): ExportKind[] {
  if (scope === "all") return kinds;
  if (scope === "private" || scope === "shared") return kinds.filter((k) => k.scope === scope);
  return [];
}
