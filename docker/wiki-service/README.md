# wiki-service

The compiler of the wiki vault (`wiki-service.mjs`): it writes the pages, removes the ones that no longer belong, commits the vault.
This file only covers what has no other home: the clean-up guard. Settings of the service are listed in the header of
`wiki-service.mjs` and in `docker/docker-compose.yml`.

## The clean-up guard (rw-wiki-sweep-guard)

After the pages are written a compile removes pages (file and row) that its lists no longer name. Three clean-ups do this in
bulk, in `lib/orphan-sweeps.mjs`:

| step (state-file key) | what it removes | the list it keeps by |
|---|---|---|
| `entity` | `content/<type>/<name>.md` of entities that are gone, merged, renamed or no longer linked | entities and their thought and source links (database) |
| `hubs` | notebook hubs (`content/notebooks/<slug>/<slug>.md`) of notebooks that are not active | active notebooks (database) |
| `leaves` | `content/thought/<id>.md` and `content/source/<id>.md` that no page names | the citations in the pages' files (disk) and the withdrawn-hub ledger |

An answer that was empty, or short, used to read as "keep nothing" and every page missing from it was deleted (they come back about
100 per compile). Every one of these clean-ups now asks `lib/sweep-guard.mjs` first and is **held back, whole**, when

* the list it keeps by is empty while pages of that kind exist (an empty answer is not trusted, however few pages there are), or
* it would remove more than `WIKI_SWEEP_MAX_SHARE` of the pages of that kind (at least 50 pages may always go).

Held back means: nothing of it is deleted (file or row), the compile result is **not ok** and names the step and the count
(`/status`, `error`), and **one** notice goes out through the research notification sink
(`wiki clean-up held back: entity pages`, class structural). It is not repeated by later compiles or by a restart; it is
sent again only after the clean-up ran clean once in between. An empty answer also keeps the last planned-pages manifest.

Not guarded: withdrawing pages that name a hidden or erased source (`hidden-leaves.mjs`; it never imports the guard), the retired
`topic/` and `notebook/` layers (a fixed list, not an answer), the reconciliation's rows without a file (own limit, `HEAL_MAX`),
and the deletes of notes a person removed in git.

### The setting

`WIKI_SWEEP_MAX_SHARE` (default `0.1`, a share above 0 up to 1; anything else is the default). Also in `docker/docker-compose.yml`
and, commented, in `docker/.env.example`. 10% of the live size on 2026-12-26 (2,588 entity pages, 74,918 page files, about 72,000
of them source and thought pages) is 258 entity pages and about 7,200 leaves per compile: far above a day's normal merges and
renames, and what a wrong answer costs is 258 pages written again (three compiles of the backfill at 100 per compile), not the
wiki. A wiki of up to 500 pages is held by the share only above 50 pages.

### Letting a held clean-up through (the one step)

The held clean-ups are in `<content folder>/.sweep-held.json` (`/wiki/content/` in the container), one entry per step with the
count, the reason and a fingerprint of the exact pages. When the removal is right, copy that file to
`.sweep-release.json` in the same folder:

```
cp /wiki/content/.sweep-held.json /wiki/content/.sweep-release.json
```

The next compile removes exactly those pages and deletes the release. A release carries the fingerprint of the clean-up it was
copied from: if the set of pages has changed since (or it is a different step, or a later clean-up), nothing is let through and
the clean-up is held again. After a very large removal a second step may be held in the same compile (leaves that no page names
any more); it needs its own release. Both files are gitignored.
