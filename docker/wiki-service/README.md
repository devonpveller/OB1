# wiki-service

The compiler of the wiki vault (`wiki-service.mjs`). Settings: the header of `wiki-service.mjs` and `docker/docker-compose.yml`.

## You got a notice "The wiki is holding back ..."

Nothing is lost while it waits; you can wait. If you did not expect it, do nothing. If you are sure those pages should go, run this on
the computer that runs the wiki (it copies one file inside the running container):

```
docker exec openbrain-wiki cp /wiki/content/.sweep-state.json /wiki/content/.sweep-release.json
```

The wiki removes the pages the notice named at its **next run**; a run starts when something changes in the wiki, not on a timer. It
removes only pages you were told about. If more is held back after that, you get a new notice: run the command again.

## The clean-up guard (rw-wiki-sweep-guard)

A compile removes pages (file and row) that its lists no longer name: `entity` pages, notebook `hubs`, `leaves` (source pages that no
page names). An empty or short answer used to read as "keep nothing" and deleted them all. `lib/sweep-guard.mjs` decides, per step:

* **Proven** (`lib/sweep-proof.mjs`): a page that names a source shown to be GONE is removed at once, with no limit, never held. Gone
  is proven by one lookup that asks for the missing ids together with control ids from this compile's own list; an answer without
  every control, an error, a malformed answer or an empty list prove nothing. Only strictly valid uuids are asked. A failed lookup
  leaves the compile unfinished (the watch asks again). A page that names none has no proof. Thoughts have no proof (a shared
  thought is only a compile dossier and is never linked, `init-inlet-stamp.sql`, `init-graph.sql`): thought leaves and pages that
  name only thoughts go as before.
* **Ordinary**: held, whole, when the list it keeps by is empty, or when it plus what the step removed in the last 24 hours is more
  than max(50, min(10% of the kind, `WIKI_SWEEP_MAX_PAGES`)); else removed and counted. Default 250: the live clean-ups removed 2 to 57
  pages (about 60,000 entity pages, 14,000 source pages), so 250 is far above a normal day and a wrong answer costs at most 250 pages
  written again. Hubs: 50.
* **Held** means: nothing of it is deleted, the compile is not ok, and the person is told once (below).
* Pages that name sources the lookup could not find stay and are named in a notice (`standing`).
* Hidden-source withdrawals never pass through the guard.

**One state file, one atomic write** (`.sweep-state.json`, flushed): holds, notices that wait, removals still to be told, 24-hour
counts. **No record, no delete**: what a decision must leave behind is written first; if that fails nothing is deleted in the step, the
compile ends unfinished and tries again, and a hold is told directly. A notice leaves the file only when the database said yes (a
refusal, an unreachable door or a bare 404 keep it); every compile and the start of the service deliver what waits. A large removal on
proof (more than the limit in one compile) is told from a record written before the delete, so a failed or killed compile still tells
it ("The wiki removed N pages because the sources they name are no longer in the database ..."). A damaged file: bad entries are
skipped; an unparsable one counts as empty (the hold and its notice come back).

**"Told" carries what was told.** `held[step].told` holds the names, reason and number of the hold whose notice the database
confirmed. The command copies the state file; a page is released only if it is in the copy AND in the told set AND the copy carries the
same told notice (a copy older than the newest notice releases nothing). Every other page is judged by the normal rules, whatever the
copy says; an empty list is still held. A used release uses up its told pages. The person is told again when nothing was told, the
reason changed, the untold part is larger than the limit, or something is held in the compile that used a release; not for a few pages
of daily drift, and not once per compile for the same hold.

**Known limits.** The last source of all has no control row: entity pages need one release, source pages a second. A role that cannot
see part of the sources looks like erasure; the "sources gone" notice is the sign. A row cap on the REST door below 80 ids (none is set)
would make a cut answer look like erasure; not detected.

**Deletes of `sources` rows:** the contract erase writes a tombstone (`lifecycle.ts`); the owner and report paths (`init-inlet-owner.sql`,
`init-personal-reports-private.sql`, `init-private-report-claims.sql`, `init-report-isolation.sql`) do not. The wiki's role cannot read
`source_tombstones`, so the proof is a lookup of the source itself.
