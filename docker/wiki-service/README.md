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
* it would remove more than max(50, min(10% of the pages of that kind, `WIKI_SWEEP_MAX_PAGES`)) pages, so never more than 250 by default and always at least 50.

Held back means: nothing of it is deleted (file or row), the compile result is **not ok** and names the step and the count
(`/status`, `error`), and **one** notice goes out through the research notification sink
(`wiki clean-up held back: entity pages`, class structural). It is not repeated by later compiles or by a restart; it is
sent again only after the clean-up ran clean once in between. An empty answer also keeps the last planned-pages manifest.

Not guarded: withdrawing pages that name a hidden or erased source (`hidden-leaves.mjs`; it never imports the guard), the retired
`topic/` and `notebook/` layers (a fixed list, not an answer), the reconciliation's rows without a file (own limit, `HEAL_MAX`),
and the deletes of notes a person removed in git.

### The setting

`WIKI_SWEEP_MAX_PAGES` (default `250`; a whole number above 0, anything else is the default). Also in `docker/docker-compose.yml` and,
commented, in `docker/.env.example`. The 10% and the floor of 50 are fixed. "That kind" is what the step cleans, counted as files on disk:

| step | pages of the kind (live, wiki_pages by folder, 2026-12-26) |
|---|---|
| `entity` | the entity pages: the type folders `tool` 16,780, `person` 15,420, `organization` 14,648, `project` 9,382, `place` 4,334, about 60,000 (not `source`, `thought`, `notebooks`, `topic`, `notebook`) |
| `leaves` | `source` 14,057 (and `thought`, if any) |
| `hubs` | the hub of each notebook (`notebooks/<slug>/<slug>.md`), a few hundred at most; the folder's 337 rows include AI notes, which are never cleaned |

The ordinary clean-ups of the last two weeks removed 2 to 57 pages (entity pages 2 and 48, leaves 2 to 57). So the limit is 250 for
the entity pages and the leaves (10% would be 6,000 and 1,400), and 50 for the hubs: a clean-up of that size is a different event,
and a wrong answer costs at most 250 pages written again (about three compiles of the backfill at 100 per compile). PostgREST's
`max-rows` is not set in `docker/docker-compose.yml` or `docker/.env.example`, so the reads are not capped there.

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
