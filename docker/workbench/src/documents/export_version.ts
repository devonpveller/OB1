// A user document's text AT A VERSION, for the export (rwr-doc-details-export).
//
// The export route reads a document through this and nothing else, so one rule holds for every format and for the recorded run:
//   * no `version`: the document as it stands. Text that was saved but is not yet a version is made one first (settle: the same step
//     the History tab and a restore take), so the run can say which version it came from; the export is of the file's text.
//   * `version` N: that version's OWN text, read from git by the blob the version had - never the file on disk. A document whose
//     version N does not exist, a document that is not the caller's and a document that does not exist all answer null (the route's one
//     404), so the answer says nothing about another person's document.
// The run records the version's number, commit and blob (export_runs.doc_*): what "export this version again" asks for.
import type { Context } from "hono";
import { identityOf } from "../middleware/identity.ts";
import type { DocVersionWiring } from "../export/exporter.ts";
import { ownedPath, type DocDeps } from "./repo.ts";
import { isArchived, isTrashed } from "./paths.ts";
import { pendingText, settle, versionsOf, type Version } from "./versions.ts";
import { vaultExists, vaultRead } from "../util/vault.ts";
import { vaultBlob } from "../util/vault_versions.ts";

export function docVersionWiring(deps: DocDeps, asExported: (md: string) => Promise<string>): DocVersionWiring {
  return {
    async resolve(c: Context, path: string, want: number | null) {
      const who = await identityOf(c);
      let rel: string;
      try {
        rel = await ownedPath(deps.db, path, who);
      } catch {
        return null; // not the caller's: the same answer as a document that is not there
      }
      if (!(await vaultExists(rel))) return null;
      let versions: Version[] = await versionsOf(rel, { db: deps.db, who });
      const at = (v: Version | undefined) => (v ? { version: v.version, commit: v.commit, blob: v.blob } : null);
      if (want !== null) {
        const v = versions.find((x) => x.version === want);
        const text = v ? await vaultBlob(v.blob) : null;
        return v && text !== null ? { md: await asExported(text), at: at(v)! } : null;
      }
      // the document as it stands: a trashed or archived one is never written to (no version is made); its text is exported as it is
      // and no version is recorded unless the file is exactly its newest version
      if (!isTrashed(rel) && !isArchived(rel)) versions = await settle(deps, rel, versions, who);
      const text = await vaultRead(rel);
      const last = versions[versions.length - 1];
      return { md: await asExported(text), at: last && !(await pendingText(rel, versions)) ? at(last) : null };
    },
  };
}
