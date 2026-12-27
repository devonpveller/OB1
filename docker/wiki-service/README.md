# wiki-service

The compiler of the wiki vault (`wiki-service.mjs`). Settings: the header of `wiki-service.mjs` and `docker/docker-compose.yml`.

## You got a notice "wiki clean-up held back"

If you did not cause such a large change yourself, do nothing. If you are sure those pages should go, run the command from the notice on
the computer that runs the wiki; `<id>` is the id in the notice:

```
docker exec openbrain-wiki node lib/release.mjs <id>
```

It works as written in PowerShell, cmd and Git Bash; the running wiki answers whether it noted it. The wiki then removes, once, the pages of that
notice that it has not needed since. It does so at a later run; a run comes when something changes in the wiki. If the database is still
wrong at that moment, good pages go too; the wiki writes missing pages again later, which can take long. Only the newest notice of each
kind of page has a working command.

A notice **without** a command means that a list was empty, or that sources could not be checked. Then there is nothing to run. If you
really removed the last one (every source, every entity, the only notebook), the pages go, or you are asked with a command, as soon as
there is one again.

## The clean-up guard (lib/sweep-guard.mjs)

A compile removes pages (file and row) that its lists no longer name: entity pages, notebook hubs, source pages that no page names. An
empty or short answer of the database used to delete them all. Now, per kind of page:

* **Proven** (`lib/sweep-proof.mjs`): a page that names a source shown to be GONE is removed at once, without a limit. Proof is one
  lookup that asks for the missing ids together with ids of this compile's own list; an answer without every one of those, an error or
  an empty list proves nothing. Thoughts have no proof: thought leaves, and pages that name only thoughts, go as before.
* **Held**, whole: when the list is empty; or when the number, plus what went in the last 24 hours, is more than
  max(50, min(10% of the kind, `WIKI_SWEEP_MAX_PAGES`)). Live clean-ups removed 2 to 57 pages, so the default 250 is far above a normal
  day. The compile is then not ok.
* **Ordinary**: the rest is removed and counted.
* Pages that name sources the list lacks, and that could not be proven gone, stay and are told (`standing`).
* Pages of hidden sources never pass through the guard.

A hold has an id, the names of its pages, and one notice, written once and never changed. It ends when nothing of it is held any more,
when it was released, or when it grew by more than the limit (then a new hold with a new notice takes its place); its id is then dead.
A page that a later list names again leaves the hold. More than `WIKI_SWEEP_MAX_PAGES` pages removed on proof within 24 hours are told too.

The running service keeps all this in memory; `.sweep-state.json` is its backup for the next start, saved after every change and before
anything is deleted. A save that fails is tried again at every step, and until it works no page goes, the compile is not ok, and a
notice says so (at most one a day). A notice waits until the database shows it. A file that cannot be parsed counts as empty: holds and
their notices are made anew.

**Known limits.** If a save fails, or a kill cuts it off, AND the service starts again before the next good save, what it learned in
between is lost: a page that was listed again can then be in an old hold once more. If a person releases a clean-up while the database is still wrong, good
pages go; the notice warns. When the last source is erased, no proof is possible: its text stays until there is a source again. A role
that cannot see part of the sources looks like erasure; the notice "wiki pages removed" is the sign. A row cap on the REST door below 80
(none is set) would too. While the file cannot be written, text of erased (not hidden) sources stays.

**Deploy:** the mounted `recipes/` first, then the image. This service does not start with older recipes (their notifier says yes also when
nobody took the notice); the log then says "NOT STARTED: the mounted recipes are older than this service". Update the checkout and start
it again. Going back means the image and the recipes together, or the image first. An older service runs with newer recipes.
