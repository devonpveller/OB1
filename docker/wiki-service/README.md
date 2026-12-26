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
| `leaves` | `content/source/<id>.md` (and `content/thought/<id>.md`) that no page names | the citations in the pages' files (disk) and the withdrawn-hub ledger |

An answer that was empty, or short, used to read as "keep nothing" and every page missing from it was deleted (they come back about
100 per compile). **One place decides, `lib/sweep-guard.mjs`: proven, ordinary or held.**

* **Proven** (`lib/sweep-proof.mjs`): a page that names a source that is shown to be GONE is removed at once, with no limit, not
  counted, never held. Absence from a list is not proof. Gone is proven when ONE request asks for the missing ids together with 3
  control ids from this compile's own list of sources, the answer is well formed, holds every control, and does not hold the asked id.
  Controls missing, an error, a malformed answer, or no controls at all (an empty list) prove nothing; an id that comes back is
  present (the list was short). Only strictly valid uuids are asked: a malformed id in a page text names nothing (it neither blocks,
  holds nor proves), and one refused request never affects another. A request that failed leaves the compile unfinished and says so,
  so the change watch asks again. No database grant: it is the wiki's own read of `sources`. Pages are judged only through the sources
  they name (their own id, or what they cite); an entity page that names none has no proof.
* **Thoughts have no proof** and do not pass through the guard: a thought leaf, and a page that names only thoughts, go as on the base,
  not counted. A page that names a thought AND a source is the guard's like any other. (A thought without an owner can only be a
  compile dossier, `init-inlet-stamp.sql`, and a dossier never enters the entity graph, `init-graph.sql` skips `generated_by` rows:
  on the live schema no shared thought is linked, so there is nothing to prove.)
* **Ordinary**: the rest. It is **held back, whole**, when the list it keeps by is empty while pages exist, or when it, with what the
  step already removed in the last 24 hours, is more than max(50, min(10% of the pages of that kind, `WIKI_SWEEP_MAX_PAGES`)).
  Slow drains (249 pages in every compile) are caught by the 24 hours (entries dated in the future are ignored).
* **Released** (below) pages go through, not counted; so do the steps that run after a used release in the same compile.
  Proven and released deletions are not part of the 24 hours.
* Pages that name a source that is missing from the list of sources, without proof (the standing check, `step standing`), stay; the
  guard names them in the notice.

Held back means: nothing of the held part is deleted (file or row), the compile result is **not ok** and names the step and the count
(`/status`, `error`), and **one** notice goes out through the research notification sink (`wiki clean-up held back: entity pages`,
class structural). **Notices go through one outbox** (`.sweep-outbox.json`): a notice is written there first and stays until the
database took it (its yes; a refusal, an unreachable door or a bare 404 keep it); every compile and the start of the service
deliver what waits. A notice that waited says when its event was. It is sent again only after the clean-up ran clean once in between.
An empty answer also keeps the last planned-pages manifest.

If more pages are really removed on proof in one compile than the limit, nothing is held back, but one notice goes out
(`wiki pages removed: sources gone`: "The wiki removed N pages because their sources are no longer in the database. If you did not
erase that many sources, check the database before the next backup is overwritten."): a wrong restore of the database looks exactly
like this.

Not guarded: withdrawing pages that name a HIDDEN source (`hidden-leaves.mjs`; it never imports the guard), the retired `topic/` and
`notebook/` layers (a fixed list, not an answer), the reconciliation's rows without a file (own limit, `HEAL_MAX`), and the deletes of
notes a person removed in git.

**Known limits.** When the last source of all is erased there is no control row, so its pages stay until a release and the compile result
says so ("the database names no source at all, but pages do"); a database role that cannot see part of the sources looks like erasure to the lookup, and the notice "wiki pages removed:
sources gone" is the sign. A row cap on the REST door below the size of a request (80 ids; none is set today) would make an answer
cut short look like erasure; that is not detected.

### The setting

`WIKI_SWEEP_MAX_PAGES` (default `250`; a whole number above 0, anything else is the default). Also in `docker/docker-compose.yml` and,
commented, in `docker/.env.example`. The 10%, the floor of 50 and the 24 hours are fixed. "That kind" is what the step cleans,
counted as files on disk:

| step | pages of the kind (live, wiki_pages by folder, 2026-12-26) |
|---|---|
| `entity` | the entity pages: the type folders `tool` 16,780, `person` 15,420, `organization` 14,648, `project` 9,382, `place` 4,334, about 60,000 (not `source`, `thought`, `notebooks`, `topic`, `notebook`) |
| `leaves` | `source` 14,057 |
| `hubs` | the hub of each notebook (`notebooks/<slug>/<slug>.md`), a few hundred at most; the folder's 337 rows include AI notes, which are never cleaned |

The ordinary clean-ups of the last two weeks removed 2 to 57 pages (entity pages 2 and 48, leaves 2 to 57). So the limit is 250 in 24
hours for the entity pages and the leaves (10% would be 6,000 and 1,400), and 50 for the hubs: a clean-up of that size is a different
event, and a wrong answer costs at most 250 pages written again (about three compiles of the backfill at 100 per compile).

### Letting a held clean-up through (the one step)

The held clean-ups are in `<content folder>/.sweep-held.json` (`/wiki/content/` in the container), one entry per step with the count,
the reason and the NAMES of the held pages. When the removal is right, copy that file to `.sweep-release.json` in the same folder:

```
cp /wiki/content/.sweep-held.json /wiki/content/.sweep-release.json
```

The next compile removes those of the named pages that are still held candidates (any other page goes through the guard as usual, so
one more dropped page does not make the release miss) and deletes the release, whatever remains. One release covers every step that is
held at that moment, and the steps that run after it in the same compile (what a large removal takes with it, such as the source
pages nobody names any more). A release is ignored after 7 days. The state files (`.sweep-held.json`, `.sweep-release.json`,
`.sweep-spent.json` with the 24-hour counts, `.sweep-outbox.json`) are gitignored; a missing or corrupt `.sweep-spent.json` counts as
nothing spent, which is one compile's limit at most.

### What deletes rows of `sources` (the proof does not depend on it)

Erase through the contract (`docker/workbench/src/contracts/repo/lifecycle.ts`) writes a tombstone and then deletes. The owner and
report-isolation paths (`init-inlet-owner.sql`, `init-personal-reports-private.sql`, `init-private-report-claims.sql`,
`init-report-isolation.sql`) delete `sources` rows with a plain `DELETE ... WHERE id = ANY(...)`; no tombstone was seen near them.
The wiki's role cannot read `source_tombstones`, so the proof above is a lookup of the source itself.
