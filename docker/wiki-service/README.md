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
100 per compile). **One place decides, `lib/sweep-guard.mjs`: proven, ordinary or held.**

* **Proven** (`lib/sweep-proof.mjs`): a page that names a source or thought that is shown to be GONE is removed at once, with no
  limit, not counted, never held. Absence from a list is not proof. Gone is proven when ONE request asks for the missing ids together with
  control ids from this compile's own list (a few sources the list holds; a few shared thoughts), the answer is well formed, holds
  every control, and does not hold the asked id. Controls missing, an error, a malformed answer, or no controls at all (an empty
  list) prove nothing. An id that comes back is present (the list was short). No database grant: it is the wiki's own read of
  `sources` and of `thoughts` with the condition of its normal query (`user_id` is null = shared). Pages are judged only through ids
  they really name (their own id, or the sources and thoughts they cite); an entity page that names none has no proof.
* **Ordinary**: the rest. It is **held back, whole**, when the list it keeps by is empty while pages exist, or when it, with what
  the step already removed in the last 24 hours, is more than max(50, min(10% of the pages of that kind, `WIKI_SWEEP_MAX_PAGES`)).
  Slow drains (249 pages in every compile) are caught by the 24 hours.
* **Released** (below) pages go through, not counted. Proven and released deletions are not part of the 24 hours.
* Pages that name a source that is missing from the list of sources without proof (the standing check, `step standing`) stay; the
  guard names them in the notice.

Held back means: nothing of the held part is deleted (file or row), the compile result is **not ok** and names the step and the count
(`/status`, `error`), and **one** notice goes out through the research notification sink (`wiki clean-up held back: entity pages`,
class structural). It is not repeated by later compiles or by a restart; it counts as sent only when the database took it (a
refusal, or the ledger file, is tried again at the next compile). It is sent again only after the clean-up ran clean once in between.
An empty answer also keeps the last planned-pages manifest.

If more pages are removed on proof in one compile than the limit, nothing is held back, but one notice goes out
(`wiki pages removed: sources gone`: "The wiki removed N pages because their sources are no longer in the database. If you did not
erase that many sources, check the database before the next backup is overwritten."): a wrong restore of the database looks exactly
like this.

Not guarded: withdrawing pages that name a HIDDEN source (`hidden-leaves.mjs`; it never imports the guard), the retired `topic/` and
`notebook/` layers (a fixed list, not an answer), the reconciliation's rows without a file (own limit, `HEAL_MAX`), and the deletes of
notes a person removed in git.

### The setting

`WIKI_SWEEP_MAX_PAGES` (default `250`; a whole number above 0, anything else is the default). Also in `docker/docker-compose.yml` and,
commented, in `docker/.env.example`. The 10%, the floor of 50 and the 24 hours are fixed. "That kind" is what the step cleans,
counted as files on disk:

| step | pages of the kind (live, wiki_pages by folder, 2026-12-26) |
|---|---|
| `entity` | the entity pages: the type folders `tool` 16,780, `person` 15,420, `organization` 14,648, `project` 9,382, `place` 4,334, about 60,000 (not `source`, `thought`, `notebooks`, `topic`, `notebook`) |
| `leaves` | `source` 14,057 (and `thought`, if any) |
| `hubs` | the hub of each notebook (`notebooks/<slug>/<slug>.md`), a few hundred at most; the folder's 337 rows include AI notes, which are never cleaned |

The ordinary clean-ups of the last two weeks removed 2 to 57 pages (entity pages 2 and 48, leaves 2 to 57). So the limit is 250 in 24
hours for the entity pages and the leaves (10% would be 6,000 and 1,400), and 50 for the hubs: a clean-up of that size is a different
event, and a wrong answer costs at most 250 pages written again (about three compiles of the backfill at 100 per compile).
PostgREST's `max-rows` is not set in `docker/docker-compose.yml` or `docker/.env.example`, so the reads are not capped there.

### Letting a held clean-up through (the one step)

The held clean-ups are in `<content folder>/.sweep-held.json` (`/wiki/content/` in the container), one entry per step with the count,
the reason and the NAMES of the held pages. When the removal is right, copy that file to `.sweep-release.json` in the same folder:

```
cp /wiki/content/.sweep-held.json /wiki/content/.sweep-release.json
```

The next compile removes those of the named pages that are still held candidates (any other page goes through the guard as usual, so
one more dropped page does not make the release miss) and deletes the release, whatever remains. A release is ignored after 7 days.
After a very large removal a second step may be held in the same compile (leaves that no page names any more); it needs its own
release. The state files (`.sweep-held.json`, `.sweep-release.json`, `.sweep-spent.json` with the 24-hour counts) are gitignored; a
missing or corrupt `.sweep-spent.json` counts as nothing spent, which is one compile's limit at most.

### What deletes rows of `sources` (the proof does not depend on it)

Erase through the contract (`docker/workbench/src/contracts/repo/lifecycle.ts`) writes a tombstone and then deletes. The owner and
report-isolation paths (`init-inlet-owner.sql`, `init-personal-reports-private.sql`, `init-private-report-claims.sql`,
`init-report-isolation.sql`) delete `sources` rows with a plain `DELETE ... WHERE id = ANY(...)`; no tombstone was seen near them.
The wiki's role cannot read `source_tombstones`, so the proof above is a lookup of the source itself.
