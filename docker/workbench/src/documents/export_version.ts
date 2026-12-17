// A user document's text AT A VERSION, for the export (rwr-doc-details-export).
//
// The export route reads a document through this and nothing else, so one rule holds for every format and for the recorded run:
//   * no `version`: the document as it stands, READ ONLY. A GET never writes (the browser door skips its Origin check for GET on that premise,
//     and a commit here would run outside the document's path lock): text that is saved but not yet a version is exported as it is and the run
//     records NO version (the tab says "version not recorded"). The app saves the box as a version first, through the POST door, so a run from
//     the app names the version. The run records the newest version only when the file is exactly it.
//   * `version` N: that version's OWN text, read from git by the blob the version had - never the file on disk. A document whose
//     version N does not exist, a document that is not the caller's and a document that does not exist all answer null (the route's one
//     404), so the answer says nothing about another person's document.
// The run records the version's number, commit and blob (export_runs.doc_*): what "export this version again" asks for.
import type { Context } from "hono";
import { type Identity, identityOf } from "../middleware/identity.ts";
import type { DocVersionWiring } from "../export/exporter.ts";
import { ownedPath, type DocDeps } from "./repo.ts";
import { pendingText, versionsOf, type Version } from "./versions.ts";
import { vaultExists, vaultRead } from "../util/vault.ts";
import { vaultBlob } from "../util/vault_versions.ts";

export function docVersionWiring(deps: DocDeps, asExported: (md: string) => Promise<string>, whoOf: (c: Context) => Promise<Identity> = identityOf): DocVersionWiring {
  return {
    async resolve(c: Context, path: string, want: number | null) {
      const who = await whoOf(c);
      let rel: string;
      try {
        rel = await ownedPath(deps.db, path, who);
      } catch {
        return null; // not the caller's: the same answer as a document that is not there
      }
      if (!(await vaultExists(rel))) return null;
      const versions: Version[] = await versionsOf(rel, { db: deps.db, who });
      const at = (v: Version | undefined) => (v ? { version: v.version, commit: v.commit, blob: v.blob } : null);
      if (want !== null) {
        const v = versions.find((x) => x.version === want);
        const text = v ? await vaultBlob(v.blob) : null;
        return v && text !== null ? { md: await asExported(text), at: at(v)! } : null;
      }
      // the document as it stands: read only (see the header). Its version is recorded only when the file is exactly the newest version.
      const text = await vaultRead(rel);
      const last = versions[versions.length - 1];
      return { md: await asExported(text), at: last && !(await pendingText(rel, versions)) ? at(last) : null };
    },
  };
}
