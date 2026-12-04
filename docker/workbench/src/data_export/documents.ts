// The caller's own documents with their versions, for the data export (rwr-data-export). Lives apart from catalog.ts because it
// reads the vault (documents/repo.ts pulls config.ts, which the contract's module graph must not import): src/app.ts injects it.
//
// Whose a document is is decided the way the documents API decides it (documents/repo.ts owned()): a file under the caller's own
// directory (documents/<key>/..., trash and archive included) whose listing row, if there is one, names the caller; or an older
// file elsewhere under documents/ whose listing row names the caller. Another person's file is never read.
import { type DocDeps, documentFiles } from "../documents/repo.ts";
import { DOCUMENTS_ROOT, isArchived, isTrashed } from "../documents/paths.ts";
import { versionsOf } from "../documents/versions.ts";
import { listingRow } from "../documents/listing.ts";
import { ownerKey } from "../middleware/identity.ts";
import { vaultExists, vaultRead } from "../util/vault.ts";
import { vaultBlob } from "../util/vault_versions.ts";
import type { ExportDocument } from "./catalog.ts";

const titleOf = (rel: string, text: string): string => {
  const m = /^---\r?\n[\s\S]*?^title:\s*(.+?)\s*$/m.exec(text.startsWith("---") ? text : "");
  const t = m ? m[1].replace(/^["']|["']$/g, "") : "";
  return t || rel.split("/").pop()!.replace(/\.md$/, "");
};

export function ownDocumentsReader(deps: DocDeps): (sub: string) => Promise<ExportDocument[]> {
  return async (sub: string) => {
    const key = await ownerKey(sub);
    const who = { sub, actor: sub, name: sub, key };
    const paths = new Set(await documentFiles(`${DOCUMENTS_ROOT}/${key}`));
    for (const r of await deps.db.query<{ path: string }>(`SELECT path FROM public.user_document_listings WHERE owner_sub = $1`, [sub])) paths.add(r.path);
    const out: ExportDocument[] = [];
    for (const rel of [...paths].sort()) {
      const row = await listingRow(deps.db, rel);
      if (row ? row.owner_sub !== sub : !rel.startsWith(`${DOCUMENTS_ROOT}/${key}/`)) continue; // someone else's: never read
      if (!(await vaultExists(rel))) continue;
      const content = await vaultRead(rel);
      const versions = [];
      for (const v of await versionsOf(rel, { db: deps.db, who })) {
        versions.push({ version: v.version, saved_at: v.date, author: v.author === sub || v.author === who.name ? "you" : "", message: v.message, content: (await vaultBlob(v.blob)) ?? "" });
      }
      out.push({ path: rel, title: row?.title || titleOf(rel, content), state: isTrashed(rel) ? "trashed" : isArchived(rel) ? "archived" : "live", content, versions });
    }
    return out;
  };
}
