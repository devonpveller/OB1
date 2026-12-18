# workbench-app

The research workbench redesign's app (item `rwr-app-scaffold`): an empty but working frame in its own
image, `openbrain-workbench-app`. Later items fill it in. Not a stack service yet.

- `src/` Vite + React 19 (pins as the old workspace; no dockview): `lib/api.ts` (the ONE fetch door, same-origin
  `/workbench/*` only, with a request log), `lib/router.ts` (path router), `lib/theme.ts` + `theme/tokens.css`
  (light/dark tokens: `prefers-color-scheme` plus an explicit `data-theme` choice).
- `serve.mjs` serves the index (`no-cache`) for every app route, hashed `/assets/*` as immutable, `/__health`,
  and forwards `/workbench/*` with the door key injected server-side. Only content-hashed files are immutable
  (the notices file under `/assets` is `no-cache`). HTML carries a Content-Security-Policy (same-origin only,
  no inline script or style, no framing). The forwarder refuses (400) any path that does not stay under
  `/workbench/` (dot-segments in any encoding, backslash, control characters, case or `%77` spellings) and
  rewrites an absolute upstream `Location` to a relative one.
- The fetch door judges the RESOLVED URL (fetch strips tab/CR/LF before resolving dot-segments): control
  characters, space, backslash and dot-segments are refused, and `requestLog()` holds the resolved path.
- **Shared module:** the forwarder and the security headers are the wiki viewer's own
  `../wiki-viewer/lib/workbench-proxy.mjs` and `security-headers.mjs`, not copies. The image takes them through
  the named build context `viewerlib`:

      docker build --build-context viewerlib=OB1/docker/wiki-viewer/lib -t openbrain-workbench-app:<tag> OB1/docker/workbench-app

  The build stage also runs the viewer's own forwarder and header tests against those files. In the repo,
  `serve.mjs` and its tests resolve them from `../wiki-viewer/lib`.
- Forwarder env names are the viewer's (`WORKBENCH_URL`, `WORKBENCH_KEY` / `WORKSPACE_DOOR_KEY`,
  `WIKI_VIEWER_ALLOWED_HOSTS` - this service's own host name must be listed - and `WIKI_VIEWER_ALLOWED_ORIGINS`).
- Build gate (fails the image): `tsc`, `vitest`, `node scripts/notices.mjs --check`, `node --test`.
  Locally: `npm ci && npm run test && npm run test:serve && npm run notices:check`.

## The shell (item `rwr-shell-nav`)

- `src/routes.ts` is the route table the left menu and the router share. A screen that is not built yet shows
  "This screen is coming in phase N" (`shell/Placeholder.tsx`). A built screen is its entry's `screen` field
  (rwr-docs-list): `App.tsx` renders `screen` when there is one, else the placeholder, so adding a screen is ONE
  change in `routes.ts` (`screen: X` on its entry, plus the import); the menu and `App.tsx` do not change. Every
  screen gets `ScreenProps`: `{ route, params, subject, whoAnswered }` (`params` = the decoded `:name` segments,
  `routeParams()`). Tests that walk the placeholders skip entries with a `screen`. `/what-moved-where` is the
  static Overview.
- `shell/`: `TopBar` (Ctrl K search box, + Start research, avatar, locked-document chip), `Rail` (menu, counts,
  Last / Locked document slot), `SearchOverlay` (the Ctrl+K search, rwr-search: see "Ctrl+K search" below), `Banner` (default
  subject), and the components later screens use: `ForDocumentBar` (amber, with a way back), `TypedConfirm`,
  `Toast` (with Undo).
- `lib/shell-data.ts` reads who you are (`/workspace/whoami`, `/auth/me`) and the three menu counts (running
  sessions, intake jobs that offer a retry, cleanup sources + reopen candidates). Reads go through `lib/api.ts`
  with `cache: "no-store"`; nothing read is stored, cached or logged. The six reads are independent (each lands
  alone); the Research count is only the cards with `mine: true` (the sessions contract's server-computed owner
  flag: a global list holds other people's cards); a read that came back full shows `N+`; a different subject
  calls `resetState()`. The default-subject banner keys on the identity KIND (`/auth/me` `kind`, else
  `/workspace/whoami` `kind`), not the sign-in mode.
- `lib/state.ts` holds the locked and last document in memory (typed getters + subscribe). `rwr-ui-state-keys`
  replaces its body with the account's settings keys; the shell does not change.
- Tests: `npm test` (vitest incl. `test/contrast.test.ts`, AA for every token pair in light and dark) and the
  headless-Chromium e2e with axe in an isolated lab: `e2e/run-e2e.ps1 -Image openbrain-workbench-app:wt-<id>
  -AxeJs <axe.min.js>` (an `--internal` network, a stub workbench, no plane lease needed).

## Settings (item `rwr-settings-shell`)

- `src/screens/settings/`: `Settings.tsx` (the frame), `settings-data.ts` (reads, versioned writes, the legend) and `settings.css`. `App.tsx` mounts it for `/settings` (one line); nothing else of the shell changed.
- The frame: the privacy stance (no word about cloud until the cloud items land), the tags legend (Only you / Stays on this server / Sent to a cloud provider / Admin changes it for everyone), a section list (Yours, and Admin only when the SERVER says `admin: true`), and one row per setting: label, help, its tag (the registry row's `tag`, slot 550; a row without one says "No tag"), a control that saves as you go ("Saved"), and "Back to default". The app's own state keys (locked / last document, Recently viewed) are not offered as a form.
- Reads: `GET /workbench/settings` (the caller's own user tier + `admin`), and only when that says admin, `GET /workbench/settings/admin`. A non-admin's page never requests the shared tier and the server would refuse it (403); nothing is hidden by CSS. Writes: `PUT /workbench/settings/:key {value, version}` (a stale version is refused 409 and the latest is shown), `DELETE ...?version=N` for Back to default. Nothing is kept in the browser.
- Show suggestions (rwr-suggest-key, V9): the settings key `library.show_suggestions` (slot 815: boolean, default true, tag only_you, position 135, section ui; `init-` / `check-` / `revert-show-suggestions.sql`, DB lab `workbench/contract-test/run-show-suggestions-tests.ps1`, whose `-Mutant drop-boolean` must come out red). It is an ordinary registry row, so Settings > Library draws it with the generic boolean switch ("Show suggestions", its help, "Using the default: on"); there is no key-specific code. Insights reads it (`readSuggestionsOn` in `insights-b-data.ts`): false hides Next to your interests and Edges warming up entirely and reads neither. Kept on the server, nothing in the browser. A switch (every `Field` save) is judged for the person who clicked: the screen's turn, `stateEpoch()` and the subject are captured at the click and checked again against the server's own whoami before the write is sent, and again before the answer changes anything (`checkSignedIn` in `settings-data.ts`); a failed whoami is "could not confirm who is signed in", nothing sent. Tests: `test/suggestions-switch.test.tsx` over the shared `e2e/library-fake.mjs` (its `SUGGEST_ROW` and boolean refusals mirror the migration; `setNoSuggestKey` is a server without slot 815).
- Tests: `test/settings.test.tsx` (vitest) and `e2e/settings.e2e.mjs` (headless Chromium, `e2e/run-settings-e2e.ps1`, subnet 10.250.96.0/24): the wire for a non-admin, a value saved in one tab shown in a fresh one, two people, a stale save, axe light and dark.

### Defaults and the research limits (item `rwr-settings-defaults`)

- Sections of Yours: Research defaults (`research.*`), My ideas, Library (`library.*`, drawn as its own section whatever the registry's section says; hidden suggestions show a count and "Show them again", never the items) and the podcast keys. A key with a ceiling shows "Highest allowed: N" and the field refuses a value above it before sending, with the server's words (`numberProblem`).
- Admin only, "Research and curator limits": `LimitsPanel` - each group a set of radio presets (no number, text or select input), "In force: <preset>" (or a custom setting), "Use the server's own values", and "Who changed what" (the append-only log). Every answer is guarded by the person epoch.
- The Start research dialog reads `research.default_depth` (offered first, never replacing a depth you chose) and `research.ask_over_fetch` (when the preview's page budget is above it the note names both numbers and the button reads "Start anyway").
- Tests: `test/settings-defaults.test.tsx`; the e2e `e2e/settings.e2e.mjs` covers the ceiling, presets, the log, 400 px.

## Home (item `rwr-home`)

- `src/screens/home/`: `Home.tsx` (the ask box and six cards) and `home-data.ts` (one read per card, its own loading/failed/ok state, a Try again). `App.tsx` mounts it for `/`; nothing else of the shell changed.
- Every read goes through `lib/api.ts`: `contract/documents`, `contract/sessions?state=recent&limit=200` (own cards only: `mine`, the server's owner flag; a full page is shown as capped), `contract/podcasts` + `contract/podcasts/requests`, `contract/ideas`, `contract/library/recent` and `contract/library/waiting-claims` (the two shared-library reads added for Home; exact server totals) for the two library cards, and `contract/search` for the ask box, which does not search itself: it shows the shared picker's read-only results view (`PickerResults` from `components/picker`, the same hook, query shape and hit mapping as the picker, `limit=10`). A 200 that is not the expected JSON (an expired sign-in or proxy page) is a failed search, shown as such, never "nothing matches". Known behaviour: Ask stays enabled while a search runs; a new Ask replaces the running one (its answer is dropped), but the earlier request is not aborted, so fast repeated Asks run several searches at once. Phase 0: a search, results listed on Home; phase 4 makes it a library-wide ask.
- Fidelity to the canvas (item `rwr-home-fid`, Main.dc.html state Default): the box label tells Ask (answers from the library) from Start research (looks further, takes longer); Ask is the one primary button, Start research sits left of it; the "Looks in" chip is "Everything I can see" and removable (memory only; without it Ask is off and says so, restoring is one click); "+ New document" is in the Continue writing header; the two Review links read "Review new sources" and "Review claims with one source" and open `/library?added=week` and `/library?backing=one-source`. The Library does not read those two parameters until its Discover tab exists (`rwr-lib-discover`): today they open the Library as it is. R1: no card has a button below its rows.
- Nothing is stored: no storage, cookie, cache or console call (a vitest source scan holds it). Tests: `test/home.test.tsx`; `e2e/home.e2e.mjs` with `e2e/home.stub.mjs` via `e2e/run-home-e2e.ps1` (same method as `run-e2e.ps1`).

## The item picker (`rwr-picker`)

`src/components/picker/` is THE picker: one searchable, filterable, single- or multi-select list for choosing
library items (kind / type / state / topic / date / quality / private filters with live counts, sort, a selected tray
that survives filtering, a private tag on every private row, keyboard use, a `scope` prop). Screens import it only from
`components/picker` (`ItemPicker`, or `PickerResults`, its read-only results view for a screen that opens hits instead of
picking them, e.g. Home's ask box; it draws the private marker itself, beside the row the screen renders); the Ctrl+K overlay is built on the same `useLibrarySearch` and `model.ts`. Only the
picker's own files may import the search exports (`SEARCH_ALLOW`).
`test/picker-single.test.ts` fails if a second picker or list-search component appears. It asks the contract search
route through `lib/api.ts` only, caches nothing and writes nothing to the browser.

- Tests: `npx vitest run` (unit + component + two-identity), and the headless-Chromium e2e with axe on an `--internal`
  network: build with `--build-arg PICKER_HARNESS=1` (adds the dev-only `/picker-harness.html`; the default image has
  none) then `test/e2e/run-picker-lab.ps1`.

## Ideas (`rwr-ideas`)

`src/screens/ideas/`: the person's own ideas by state (New, Refining, Has a document, Parked, Archived), one open: its
wording, where it came from and when, what belongs to it, how it changed (each revision, with the run started from that
wording by id), and Research this idea / Create or Open its document / Revise / Archive or Reopen. Every idea says
"private to you". Reads: `contract/ideas`, `contract/ideas/{id}`, `ideas/{id}/research`. Writes: `ideas/{id}/research-now`
(the idea's own research through the request boundary; the screen never opens Start research or posts to
`/workbench/research`), `ideas/{id}/edit`, `ideas/{id}/archive` and `/reopen` (rwr-idea-archive-api), `documents/seed`.
Discuss it and Refine it in chat are not shown until their screens exist. The screen lives under a key made of the last
known subject (a different person on the page drops everything of the first one); an idea's text is never put in the page
title, a URL, a toast or browser storage. `e2e/ideas-fake.mjs` is the one fake back end for the vitest suite and the lab
(`e2e/run-ideas-e2e.ps1`: image, stub, headless Chrome and axe on an `--internal` network).
## Documents (item `rwr-docs-list`)

- `src/screens/documents/`: `Documents.tsx` (screen 2: folders with counts, + Folder, + New document, the table,
  Active / Archived / Trash, Open, Archive, Unarchive, Move to trash, Restore, Delete forever and Empty the trash
  behind the shared `shell/TypedConfirm` with the word `DELETE` and a Lost / Stays summary, the Undo toast),
  `DocumentScreen.tsx` (the `/documents/d/:ref (an opaque id; the old /documents/<path> address is replaced by it with replaceState)` frame rwr-doc-editor fills in: active and archived documents open
  read-only, archived with Unarchive; a trashed one does not open and offers Restore; someone else's or a missing
  one is the same sentence), `docs-data.ts` (every read and write, through `lib/api.ts`).
- Routes used: `contract/documents?limit=500`, `documents/folders`, `POST documents`, `documents/folders`,
  `archive`, `unarchive`, `trash`, `restore`, `delete-forever` and `empty-trash` (`confirm: true`), `state`, `file`.
- rwr-docs-fid (the canvas, Documents.dc.html v95): a tick box on every row and a select-all, the action bar above the list ("n selected",
  Move to folder..., Archive, Move to trash on the ticked rows, Active only), the Move to folder chooser (a radio per folder, Unfiled, New
  folder...; `POST documents/move { from, to_folder }` per row, `POST documents/folders` first for a new one), a row's own Move..., dragging a
  row onto a folder of the panel, the sort "Edited / Title / Folder" (kept for the person in `ui.documents_sort`, slot 813: a sort is read once
  and written once per pick, versioned; nothing in the browser), "Empty the trash..." in the tab bar, the title as the ONLY open control (the
  Open button is gone), Move to trash quieter than Archive, and the undo line (Undo, a "What's shifting" link to /removals, OK) in place of the
  toasts. The line and the selection are the screen's own state, so they go with the person (the screen is keyed by the subject). Fix round 1: the list waits at most `SORT_WAIT.ms` (3 s) for the kept sort and then shows in Edited order (a late answer still applies); a ticked path that left the list is forgotten; the chooser closes with the last tick; the typed confirmation's cancel reads "Keep them" (`TypedConfirm` takes an optional `cancelLabel`, default "Cancel").
  The trash's "goes by itself in N days" is 30 days (Q9) from the listing's date, which the trash move sets.
- The menu's Last / Locked document follows a document that is archived, unarchived or restored (its path
  changes); a trash move or a delete clears it, and Undo puts it back.
- Tests: `test/documents.test.tsx` and `e2e/docs.e2e.mjs` (`e2e/run-docs-e2e.ps1`), both against ONE fake documents
  back end, `e2e/docs-fake.mjs` (the server's own isolation is its lab's: `run-docs-lifecycle-tests.ps1`).

## The document screen (item `rwr-doc-editor`)

`/documents/d/:ref` for an active document is the writing surface: `src/screens/document-editor/` (`DocEditor`, `InThisDoc`,
`SourceDrawer`, `editor-data`) on the CodeMirror editor in `src/editor/` (restored from the old workspace app, last tree
`99cc465^`). It edits the file's body (the front matter is kept verbatim), autosaves after a pause, makes a version on Save /
Ctrl+S / Close (the indicator `vN` counts the history, `v30+` at the route's cap), sends the file's hash with every save and
answers a 409 with a message and BOTH texts kept, opens a citation `[n]` in a side drawer (the pinned words, the pinned
revision, the cited chunk), locks / unlocks / swaps the document through the ui-state keys, queues "Research this" through
`POST /workbench/documents/research`, and shows the seven "In this doc" tabs as placeholders (`InThisDoc.tsx` `DOC_TABS`: a later
item sets one tab's `panel`). Saves are sent only for the person who opened the document (`isSamePerson`). Nothing is kept in the
browser. `src/lib/grammar.ts` is a byte-identical twin of `workbench/src/documents/grammar.ts`:
`node scripts/grammar-twin.mjs` checks it, and the lab runner `run-workspace-tests.ps1` step `[5c]` does too. The CodeMirror
`<style>` element runs under a per-response CSP nonce (`serve.mjs`). E2E: `e2e/run-editor-e2e.ps1` (subnet 10.250.103.0/24).

## Imports (item `rwr-imports`)

`src/screens/imports/` (`Imports.tsx`, `imports-data.ts`, `imports.css`): screen 14 on today's intake routes
(`/workbench/intake/jobs`, `.../jobs/:kind/:id/retry|cancel`, `.../add`), plus the contract's documents and ideas reads
for "where it lands". Listed: what / status / from / who sees it / when; "This week" counts and the four filters are
counted from the person's own jobs read. A failed item shows the server's recorded reason; Try again is offered once
(`attempts` starts at 1; the screen offers it while it is below 2, the server itself would allow more). Held adds are
shown as "Only you" (a held source is private to its refinery until admitted); the older import route lands in the shared
library. One link or file lands in a chosen document or idea (the existing add route); a file is checked up front against the intake route's own limit (25 MB, `FILE_LIMIT_BYTES`, read from the route's source by `test/imports-drift.test.ts`); the forwarder already passes `intake/add` as an upload path (rwr-intake-upload-cap), so the route's check is the real limit and the screen shows any refusal's reason.
The Connected inlets panel lists the person's own connections (kind and when) from `GET /workbench/contract/inlets/connections` (rwr-imports-server-api, slot 600) and says plainly when a read fails. A retry the server refuses (a second one, 409) shows the server's reason; the screen also never offers it.
Tests: `test/imports.test.tsx` (vitest against `e2e/imports-fake.mjs`, a fake of the real routes that the e2e stub shares),
`test/imports-drift.test.ts` (the fake against the server's source), `e2e/imports.e2e.mjs` run by `e2e/run-imports-e2e.ps1`
(lab subnet 10.250.113.0/24).


**What it turned into (item `rwr-import-joinup`).** A finished job's Details panel reads `GET /workbench/intake/outcomes/jobs/{id}` (and its batch's
`/outcomes/batches/{id}`) for the one open job: passages, claims, topics, names, matches and other copies (the server's row counts at the moment of the
read; a dash where the pipeline writes no such row, never a zero), the quality bar sentence with its score and floor, and what it connected to (the gaps
of the target document it speaks to; for an item kept as Only me only your own private items). A read is used only by the card that asked (a changed job
or an unmounted card drops it; the whole body is keyed by the person). Only a 400, 404 or 409 body is shown; a 403 and any 5xx get fixed sentences
(`outcomeProblem`); a 200 of the wrong shape is a failed read. Nothing is stored in the browser. Tests: `test/imports-joinup.test.tsx`; mutants:
`e2e/joinup-mutants.json` with `scripts/run-joinup-mutants.py`.

## Flag for cleanup (item `rwr-flag-buttons`)

`src/components/flag/` is THE flag button: `<FlagForCleanup item from subject what/>` (`item` = `{kind: source|claim|reference, id}`,
`from` = where it is flagged from, `{kind: document, ref: <vault path>}` or `{kind: source, ref: <source id>}`, `subject` = who is signed
in). It opens a small dialog (one per open of the page, never modal) that says **Nothing changes until it is decided** (and that only the
flagger and admins see the flag), offers exactly four reasons as radio buttons (Wrong claim, Low quality, Duplicate, Other: the keys of
the `flag_reasons` registry; the mockup's Outdated and Broken link need two registry rows, a migration this item does not make) and an
optional note (2000 characters, no control characters), then `POST /workbench/contract/flags`. A flag changes nothing about the item, so
the done state is a line that links to Cleanup, kept in memory for that person, item and document until the page is left (closing and
reopening the drawer shows it; no second flag); the toast names no title, note or id.

- Mounted today in the citation drawer of the writing surface (`SourceDrawer`: "Flag this reference" for a `[n]` citation, "Flag this
  source" for its source; a held source is not in the shared library and offers nothing). A claim view and the Source screen (Library,
  phase 2) mount the same component. `flag-data.ts` also holds what Cleanup > Flagged by you needs: `readMyFlags()` (the caller's own list,
  never `scope=all`) and `flagBackLink(from)` (a document by its opaque id, a source as `/library?source=<id>`).
- The dialog, its draft and an answer still in flight belong to one person and one item: the state epoch (a different person on the page,
  the shell calls `resetState()`) or a different item or origin remounts it, and the request is sent only if `whoami` still names the person
  who opened it. Every refusal is one fixed sentence (a missing item and another person's are the same); the server's text is never shown.
- Tests: `test/flag-buttons.test.tsx` and `e2e/flags.e2e.mjs` (`e2e/run-flags-e2e.ps1`, a free 10.250.9x.0/24 given as -Octet), both against ONE pair of
  fakes, `e2e/flags-fake.mjs` (the flags routes and repo code) and `e2e/docs-fake.mjs`.
- `/flag-harness.html` (dev-only, built only with `--build-arg FLAG_HARNESS=1`; the default image has none) lists the caller's own flags with the
  link `flagBackLink` builds, as Cleanup > Flagged by you will; the e2e follows one. `e2e/run-flags-e2e.ps1 -Owner <id>` sets the harness owner label.
- A document in a folder with a space or `& , ' ( ) #` in its name can be flagged from like any other (`rw-doc-path-spaces`): the route reads `from.ref`
  whole. A refusal of the origin shows one sentence that names the document, not the reason or the note.

## Removals and trail (item `rwr-removals`)

- `src/screens/removals/`: `Removals.tsx` (the two tabs), `removals-data.ts` (every read and action, each to a route that already exists), `lost-stays.ts` (the "what is lost / what stays" text and the typed words). `routes.ts` gives `/removals` its `screen` (`RemovalsScreen`); nothing else of the shell changed.
- **Removed tab:** sources by stage (hidden, cut loose) with by / why / depended on it, erased sources with their marker, connections cut, trashed and archived documents, archived ideas. **Show it again** (`POST sources/:id/restore`, `documents/restore`, `documents/unarchive`, `ideas/:id/reopen` by the idea's id, so an idea with no document reopens too; reopening an idea leaves no Trail line until the follow-up server item lands (operator exception, 2026-11-25)), **Lift the marker** (`POST contract/cleanup/tombstones/:id/lift`, only for who erased it or an admin: the screen asks `contract/tombstones/:id` `may_lift`), **Erase for good** (`POST contract/cleanup/sources/:id/erase`, typed `ERASE`, offered only when the list says `erase_allowed`), **Delete forever** (`POST documents/delete-forever`, typed `DELETE`, a trashed document only).
- **Trail tab:** read only (no button, no text input; three radio-button filters, no <select>); one destructive confirmation is open at a time, the other destructive buttons are off while it is. The put-back lines of documents (restored, unarchived) are shown; a Hidden line is derived from the source's state now, so it goes when the source is shown again. Source lines are the shared trail (`contract/trail`); document lines are the caller's own (`documents/trail`). "You" is answered from the caller's own action log (`contract/cleanup/actions`): a shared line never names a person, so anyone else reads "Someone else".
- Mapping the plan left open: "cut connections" = the trail's `severed` lines; "lift the marker" = lift the tombstone an erase leaves.
- No count of a dependence kind a person can own (document links, references, reports) is shown; the row says only that something in private work still holds the source.
- Tests: `test/removals.test.tsx`; `e2e/removals.e2e.mjs` with `e2e/removals.stub.mjs` via `e2e/run-removals-e2e.ps1` (same method as `run-e2e.ps1`). Both fakes copy the real routes' trail shapes (a lifted line has no tombstone_id column; restore clears the suppressed line and the restored line has no title; the document put-back lines are written), each with the server line cited.

## Cleanup (item `rwr-cleanup`)

- `src/screens/cleanup/`: `Cleanup.tsx` (four tabs, the cards, Review one at a time, Apply to all), `cleanup-data.ts` (every read and action), `cleanup.css`. Mounted at `/cleanup` by one `screen:` in `routes.ts`.
- **Tabs:** Suggestions (empty until `rwr-cleanup-scan`: `readSuggestions()` returns nothing and asks the server for nothing), Flagged by you (the caller's OWN open flags, never `scope=all`; take a flag back), Ready to erase (sources the server's `erase_allowed` gate offers; Erase for good with a typed word, or Apply to all), Worth reopening (reopen candidates; Reopen = lift the marker, only for the person who erased it).
- **Each card** says why it is here, what it affects, a preview and the reason kept. **Apply to all** sends ONE `process-all` with ONE reason for the whole batch and says so (before, in the panel, and in the result). **Review one at a time** walks a queue fixed at its start, records each decision (an action actually sent) and ends with a summary; a step that fails is not counted as decided.
- **Not again for this** (`POST contract/cleanup/dismissals`, slot 710 `cleanup_dismissals`, per person, read only through the identity seam) hides a reopen candidate for that person only and survives a reload; the toast offers Undo (`DELETE .../dismissals/<id>`). A suggestion is dismissed with kind `suggestion` once the scan item lands.
- **Reasons** for a flag are read from the server's `flag_reasons` registry (`GET contract/registries/flag_reasons`): no list of them in the app, so the six of `rwr-flag-reasons-six` show with no change here. A key the registry did not list reads as words; anything that is not a plain key reads "Another reason" and is never shown raw.
- Rules kept (each has a test): a typed word is per target; one destructive confirmation open at a time, the others off; a write is sent only while the person who opened it is still signed in; one action per target at a time; a change of person drops every dialog, draft, review and toast; links back are `flagBackLink` (opaque id), never a path; no title in a toast, the page title or the browser's storage.
- Tests: `test/cleanup.test.tsx` over `e2e/cleanup-fake.mjs` (with `flags-fake.mjs` and `docs-fake.mjs`); `e2e/cleanup.e2e.mjs` with `e2e/cleanup.stub.mjs` via `e2e/run-cleanup-e2e.ps1 -Octet <free /24>` (headless Chromium, axe light and dark, 400 px overflow). Server: `docker/workbench/src/contracts/dismissals_test.ts` (unit), `dismissals_integration_test.ts` and `contract-test/run-dismissals-tests.ps1` (DB lab; needs a lease).

## Library shell (item `rwr-lib-shell`)

- `src/screens/library/`: `Library.tsx` (the four tabs, the Recently viewed strip, a source or claim as its own tab), `library-data.ts` (the reads and the one write), `library.css` (every rule under `.library`). `src/lib/recent.ts` holds the strip's rules as pure functions and the in-memory title store. `routes.ts` gives `/library`, `/library/for-document`, `/library/saved` and `/library/insights` the screen; an item is `/library?source=<id>` or `?claim=<id>` (the form the flag buttons' back link already uses).
- Discover, For my document, Saved and Insights are other items: each says plainly it is not built yet (with its phase) and has nothing to press. **Save all** is off with that reason until Saved exists.
- **Kept queries (rwr-r3-memory, R3).** Every search or filter box keeps its last query and recent ones on the server, per slot (the locked document, else
  "general"): `lib/kept-query.ts` (`useKeptQuery(box)`) over the seven `ui.kept_query.*` keys, drawn by `components/kept/KeptBox.tsx` (the kept line, the x
  that keeps the chips, the recent chips shown once the box is cleared). Boxes today: Ctrl K, the Library's Only-me source search, Documents (Filter by
  title), Podcasts, Imports (Find an import), Research (Find a run); What's shifting adopts `useKeptQuery("shifting")` when its screen lands. Queries and
  results are NEVER in localStorage / sessionStorage; results are not stored anywhere (re-fetched; cached in memory only for a hook given a `fetcher`);
  `resetState()` (a person change, sign-out) and each screen's `syncKeptSubject()` drop the in-memory copy and every queued write. **The scope (rwr-search-scope, V9):** Ctrl K also keeps the scope chip last chosen, as one more field `s` of the slot (`keepScope` / `keptScopeOf`, the hook's `scope` / `setScope`), through the same queued, versioned write; the overlay opens on the slot's kept scope (default as before when there is none), replacing the memory-only `lastScope`. Every queued write re-checks the page generation, the state epoch AND the subject before EACH request (`still()` in `push`); a read that began before a local change never overwrites it (`edits`).
- **The strip** is the account's `library.recent` key (identifiers `{kind, id[, locked]}` only, newest first), kept through `lib/state.ts`: it follows the person to any browser and nothing is in browser storage. It shows the last 8 UNLOCKED chips plus any locked ones (at most 16 locked, so 8 + 16 = the registry's 24). The 9th opened evicts the oldest unlocked chip; a locked chip is never evicted and never closed in bulk. An item already in the strip keeps its place. Close one / left / right / others / all: the bulk ones ask first, the confirmation is keyed to its target and every other destructive button is off while it is open.
- **A chip's title is never stored.** It is the title a search hit carried when the person opened the item, kept in memory for the person on the page (`titles` in `lib/recent.ts`, cleared when the person changes, never in the page title). The states of the strip's sources come from ONE `contract/source-states` request; a hidden, cut-loose, erased or no-longer-available source shows that state and not its title; a failed check shows "unknown". A held source is absent from that answer, so it reads as "no longer available" even for its owner (until the one-source read exists).
- **Claims.** There is no read of one claim by id yet, and the shared search does not filter a claim drawn from someone's private report, so a claim enters the strip, and is offered for citing, only when this page read it for this person. Home's search results open a source as a tab; a claim hit still opens the Library.
- **Add all** posts each citable chip (an active source, a claim this page read) to the locked document's to-place list (`contract/documents/pending-refs`, `added_from: library`); with no locked document it asks which one through the shared picker (`onlyKinds={["document"]}` over the caller's own live documents) and locks nothing. 409 "already waiting" is counted, not repeated; every chip that was not added is listed with its reason.
- Subject change without a reload: the screen is keyed by the signed-in subject, so every dialog, confirmation, result and title of the previous person is gone.
- Sends nothing to any model. Tests: `test/library.test.tsx` and `test/recent.test.ts` and `test/library-css-scope.test.ts`; `e2e/library.e2e.mjs` with `e2e/library.stub.mjs` via `e2e/run-library-e2e.ps1 -Octet <free /24>`. Both drive `e2e/library-fake.mjs` (settings keys, source-states, search, the to-place queue, each copying the real route with its source named in the file's header) over `e2e/docs-fake.mjs`.
## The one-source screen (item `rwr-source`)

- `src/screens/source/`: `SourceView.tsx` (the screen), `source-data.ts` (the reads), `source-model.ts` (the pure rules) and `source.css` (every rule under `.library .source`). It is what the Library's source tab shows (`/library?source=<id>`, optionally `&from=<library|search|home|document|research|source>`): `Library.tsx` keeps the tab, the strip and the add flow and renders `SourceView` in the item card for a source; a claim's tab is still the phase-2 placeholder. No new route.
- **Reads** (all through `lib/api.ts`): `contract/sources/<id>/reader` (the text in chunks, the sections, the claims placed in them), `contract/references/<id>` (type, site), `contract/sources/<id>/quality`, `documents/citations?source_id=` (used in) and `contract/neighbours?id=content/source/<id>&depth=1` (connections, topics). Nothing is sent to a model; nothing is stored in the browser; nothing of a source is in the page title.
- **Claims.** The database stores no span, so the reader derives them. A claim whose own words are in a chunk verbatim carries a span and is underlined exactly there; a claim placed only by word overlap carries none and gets a marker on its chunk (the per-chunk degrade the anchor allows - the screen says which case holds, in `underline-note`); a claim found in no chunk is listed under "Claims not found in this text". Clicking any of them opens the claim view ("In its sources' own words"): the claim, how this source stands to it, and the words.
- **Cite exactly the part you mean.** A chunk's text is the source text with each paragraph break turned into a space, and a cite is placed only if its words are a substring of the source. So every cite is cut from the source's OWN text (`GET /workbench/sources/<id>`, read only for a shared source that is shown), never from a chunk: `sectionCites` parses the headings the way the server does and the reader's section list must agree with them name for name; section i is the i-th heading (two sections can share a name; a heading can be a prefix of another). A section cite is the opening sentence of its first body line (the heading itself when no body line comes before the next heading), shown before it is added; a selection must be found word for word in the text (else refused in words) and inside ONE chunk. Words that occur more than once in the source are said so: the queue pins the first occurrence (it passes no `near_chunk`; a server follow-up). A cite goes to the locked document's to-place list with its section and quote (`added_from: source`), or asks which document. If the text cannot be read nothing is cited blind (Try again).
- **Privacy.** The reader answers ONE 404 for a missing, erased, held or another person's private source, so the page says one thing for all of them. A private (inlet) source is read by the reader alone (no other route is asked about it) and offers no cite, second-source search or share; it is not put in Recently viewed. A hidden or cut-loose source shows its state and reason, never its text, title or claims. "Used in" is the caller's own documents (the server's answer); a connection to a source that is not active is shown by its state, never its title.
- **Find a second source** opens `/research/start?source=<id>`: the Start research dialog reads the title of an ACTIVE shared source and prefills a question once (never over words already typed); any other source prefills nothing and says so. The button shows only because `lib/features.ts` `startResearchBuilt` is true, and a test holds that flag to the route table.
- **Claims** are counted once: the reader answers one row per edge and one claim can state AND corroborate, so rows of one claim id are merged and both relations are said.
- Tests: `test/source-model.test.ts`, `test/source-cites.test.ts` (the section-cite property over fuzzed texts, with the real chunker), `test/source.test.tsx` and `test/start-from-source.test.tsx` (vitest, over the shared fake `e2e/library-fake.mjs`), `test/source-drift.test.ts` (the fake's derivations against the server's own files), `test/source-css-scope.test.ts`; `e2e/source.e2e.mjs` with `e2e/source.stub.mjs` via `e2e/run-source-e2e.ps1 -Octet <free /24>` (same method as the library's).

## Cast and voices (item `rwr-voices`)

- `src/screens/voices/`: `Voices.tsx` (the screen: Presenters / Teams / Formats, each a list and an editor), `voices-data.ts` (reads, writes, the sample) and `voices.css` (every rule under `.voices`). `routes.ts` mounts it at `/cast` ("Cast and voices", in the menu after Podcasts); nothing else of the shell changed beyond the menu list in its tests.
- Mine only: every list asks `scope=mine`; the shared pool, sharing, Generate and the audition are other items. Every field shown is one the server stores (`schemas/cast.ts`): no model route (phase J), no pitch control (a note says it is not available on the voice engine), and "Grounded in" is shown read-only and says the show does not use the links yet. The Untested marker is shown on every presenter because nothing can clear it before the audition item. Notes are the owner's own and the show does not read them: "Add notes to the profile" moves them into the backstory draft, saved only on Save.
- Voice: a radio list of the Kokoro voices (a voice a presenter already has that is not in the list stays a choice) and a speed of 0.5 to 2. A voice link only one presenter uses is edited in place; one that other presenters share is split (a new link for this presenter), so the others keep their voice. A new presenter gets its own link first, and a failed presenter removes it again.
- Play sample: `POST /workbench/contract/cast/voices/{id}/sample` (the workbench; owner-scoped; one fixed sentence; `audio/wav`, never cached). The workbench asks `openbrain-podcast` (`POST /sample`, the render hand-off's address and key), which voices the sentence through LiteLLM with its own `PODCAST_TTS_KEY`; no TTS key or address is in the workbench or the app, and `lib/api.ts` refuses anything that is not `/workbench/*`. An unsaved voice cannot be sampled ("Save to hear"). The page's CSP gained `media-src 'self' blob:` for the played blob. Blank `WORKBENCH_PODCAST_RENDER_URL` = samples are off (503, said in a sentence).
- Destructive actions: a typed confirmation keyed to its row (`data-target`); while it is open Delete and New are off, and moving to another row drops it. Deleting a presenter also removes its own voice link unless another presenter uses it.
- Tests: `test/voices.test.tsx` (vitest, the fake in `e2e/voices-fake.mjs`), `test/voices-drift.test.ts` (the fake against the server source), `test/voices-css-scope.test.ts`, and `e2e/voices.e2e.mjs` (headless Chromium: `e2e/run-voices-e2e.ps1`, subnet 10.250.96.0/24): own rows only, edits stored, a real sample played, two identities, a person switch, 400 px with nothing overflowing inside main, axe light and dark.

## Saved (rwr-saved)

- The Library's **Saved** tab (`/library/saved`) is the person's own reading list (unread first, with the unread count) and favourites grouped by topic (a source's tags, a claim's thread; an item with none is last under No topic). Routes: `GET/POST contract/saved`, `GET contract/saved/favourites-by-topic`, `GET contract/saved/of-item`, `PATCH/DELETE contract/saved/<id>` (slot 791 `saved_items`; a reference to the item, never a copy of any of its words; per person, every read keyed by the identity seam; another person's id is the same 404 as a missing one).
- A saved item never drops off: nothing trims the list. A source that was later hidden, cut loose or erased stays listed and shows its state and the reason, not its title. Take off Saved asks first, keyed to the row it names. The page keys everything by the signed-in person, so a different person on the page gets a clean tree.
- `SaveButtons` (`src/components/saved/`) is the star and Save for reading, mounted on the Library's source and claim tab, on the source and reference in the citation drawer, and beside source and claim hits of the Home ask box (`PickerResults` `extra`). The Ctrl+K overlay (rwr-search) mounts the same component. Library's Save all saves every source and claim in Recently viewed for reading.
- Tests: `test/saved.test.tsx`, `test/saved-css-scope.test.ts` over `e2e/saved-fake.mjs`; `e2e/saved.e2e.mjs` with `e2e/saved.stub.mjs` via `e2e/run-saved-e2e.ps1 -Octet <free /24>` (headless Chromium, axe light and dark, 400 px overflow). Server: `docker/workbench/src/contracts/saved_test.ts` (unit), `saved_integration_test.ts` and `contract-test/run-saved-tests.ps1` (DB lab; needs a lease).

## Ctrl+K search (rwr-search)

- Ctrl+K (or Cmd+K, or the top-bar search box) opens `src/shell/SearchOverlay.tsx` over any screen. It draws no list of its own: it mounts the one `ItemPicker` (multi mode, `embedded`) and adds the frame. Scope chips: the locked document's topics (the default when one is locked; the topics are the document's coverage hubs, by name), the whole library, the library and my thoughts. A thought (`GET contract/own-thoughts/search`, only ever the signed-in person's own, marked "private to you") is searched for, shown and counted in the last scope ONLY: `model.ts` `inScope` drops it from every other scope at every moment, even while an earlier answer is still on screen. The person's own documents are searched in every scope (`ownSearch`, the documents list).
- What the locked document already holds (its references and its to-place list) is hidden, in one line with a count and a "show" control. Keys: arrows move, Space ticks the row the arrows moved to (a space typed into the box is still a space until an arrow key is pressed), Enter opens the row on its own screen (a source or claim in the Library, a document in the editor, a topic page in the Library; a thought opens nothing), Ctrl+Enter adds the ticked ones, Esc closes. Close gives focus and scroll back to where they were; a different person on the page closes it and drops everything it held.
- **Add all to references** puts every ticked source and claim in the locked document's to-place list (one `POST contract/documents/pending-refs` each; a document or thought in the tray is named as not added; with no document locked it says so and sends nothing). **Save for reading** saves the ticked sources and claims to the person's own reading list (`saved_items`). Nothing is sent to a model, nothing is cached, nothing is stored in the browser.
- Tests: `test/search.test.tsx` (vitest, one describe per acceptance line, two identities over the shared fakes incl. `e2e/thoughts-fake.mjs`), `e2e/search.e2e.mjs` (headless Chromium, `e2e/run-search-e2e.ps1`, stub `e2e/search.stub.mjs`: real key events, scroll and focus given back, two identities, axe light and dark, 400 px), `scripts/search-mutants.mjs` (13 one-line mutants, each must turn the vitest file red). The server side of the two-identity check is `docker/workbench/src/contracts/search_overlay_integration_test.ts` (`contract-test/run-search-overlay-tests.ps1`: the three reads over a real database, with three mutants).

## Your data (rwr-data-export)

- **Your data** (`/your-data`, Housekeeping) lets a person export their own data as a zip (the kinds it holds today are listed on the screen, with a plain note that more follow; it does not claim to be everything): choose what to include (all of mine / only what is private / only what I added that is shared) and what it is made of (Markdown and JSON, or references only as CSL JSON), press Make my export, watch it being made (the page looks again every two seconds while one is waiting), and download it when it is ready. A notification (the bell) says when it is ready. The choices are radio groups (no drop-down).
- Routes: `GET/POST contract/data-exports`, `GET contract/data-exports/<id>`, `GET contract/data-exports/<id>/file` (slot 793 `data_export_jobs` / `data_export_files`). Only the person themselves reads, makes or downloads an export: another person's id, an admin who is not the owner and an expired file are all the same 404 as a missing one. The file is deleted after seven days (`DATA_EXPORT_TTL_DAYS`); the line stays as expired. One export at a time per person.
- Nothing of an export (id, name, size) is kept in the browser or the page title; a failure shows a fixed sentence, never the server's. The page keys everything by the signed-in person, so a different person on the page gets a clean tree. Tests: `test/your-data.test.tsx` (shared fake `e2e/export-fake.mjs`) and `e2e/your-data.e2e.mjs` (`run-your-data-e2e.ps1`).

## Chat (item `rwr-chat`)

- `src/screens/chat/`: `Chat.tsx` (the screen), `chat-data.ts` (the reads and writes, the header wording) and `chat.css` (every rule under `.chat`). `routes.ts` mounts it for `/chat` (the last placeholder in the table is gone). `/chat?room=<id>` opens a chat; `/chat?about=<kind>:<id>` (or `about=library`) opens or creates the caller's chat on that subject, then the address names the chat. No server route is added: the screen uses the rooms routes of `rwr-chat-subjects-api` (`GET/POST /workbench/rooms`, `GET /workbench/rooms/:id`, `POST /workbench/rooms/:id/chat`).
- **The list** shows the caller's chats only (the server decides). Each row says its kind (Library, Document, Idea, Research run, Source, Choice) at once and its title once the chat has been read (the list route carries no title; a chat whose subject has gone says "No longer available" and still names its kind). **The header** names the subject, what it can see, where its citations go (`citations_go_to`), a way back, and **Change what it is about**, which opens or reuses the caller's chat on another subject (a chat's subject is fixed on the server; the old chat stays in the list).
- **Answers** show their citations as `[n]` markers and a list (a shared source by title, read from `GET /workbench/sources/:id`; a document, a private source, a thought, a held source or a choice by a fixed word, never a title).
- **Answer actions**, each one existing route: Add to references (per cited shared source) `POST contract/documents/pending-refs` to the locked document, or, with none locked, the shared picker asks which document BEFORE anything is sent; Add both sources (two cited sources; "Add all N sources" for more) the same route once per source; Use this: steer (research-run and choice chats) `GET contract/research/runs/:id` for the run's steering point, then `POST contract/sessions/:id/steer`; Save as a revision of the idea (idea chats only, after a confirmation keyed to that answer) `POST ideas/:id/edit`. A private cite is never offered for a document.
- **Search results mode** (a switch beside the box): the box runs the library search (`contract/search`, the shared picker's hook) and lists the hits plus the caller's own documents that match; it asks no model and writes no chat entry. A source hit and a document hit each offer "Chat about this ...".
- **Refusals:** a 404 or 403 on a chat is ONE message ("not available to you"), never an empty chat; a 404 on a question likewise. Chat off, a private context with a non-local model, an archived idea and an unreachable model each have their own fixed words (the server's text is never shown). Under act-as the server may refuse a document or choice chat; the screen shows that as a refusal.
- **Identity:** the screen lives under a key made of the last known subject; a different person drops the list, the open chat, every title, the draft, the picker and the statuses, and the previous person's `?room=` address. Nothing is kept in the browser and the page title never names a chat.
- Tests: `test/chat.test.tsx` and `test/chat-css-scope.test.ts` over `e2e/chat-fake.mjs` (the fake composes the other screens' fakes for the routes an action calls); `e2e/chat.e2e.mjs` with `e2e/chat.stub.mjs` via `e2e/run-chat-e2e.ps1 -Image openbrain-workbench-app:wt-<id> -AxeJs <axe.min.js> -Subnet <free /24>` (headless Chromium, axe light and dark, 400 px, a live person switch).

## The Library time strip (rwr-lib-timeline)

- ONE slim strip (no card) under the Library's tabs and above every list, on Discover, For my document, Saved and Insights (not on Only me or an opened source). It says what its time means on the tab (**When it joined**, **When you saved it**, **Attention in this period**), draws thin relative-activity bars with a *now* line, and offers the segmented control **This week** (default, 7 days) / **This month** (30 days) / **Custom...** (a calendar range: From / To, quick picks Last 3 months / Last year / All time, Cancel / Apply, `Custom: 10 Oct-4 Dec`) and **Hide** (a one-line chip). Code: `src/components/timeline/TimeStrip.tsx`, `src/lib/timeline.ts` (the arithmetic), `src/lib/timeline-span.ts` (the account), `src/lib/timeline-feeds.ts` (where each tab's per-day counts come from).
- Real pointer events: drag across the bars to select a range (a shaded band with two handles), click a bar for its day, drag a handle to resize, drag the band to move it, double-click / the x on the band / the x on the chip / Escape to clear. The arrow keys do the same from the keyboard (an arrow picks the last day, arrows move the band, Shift-arrow widens it). The selected range filters the list; it is never stored.
- The **span** (not the range) is remembered per person on the server: one user-tier settings key, `library.timeline_span` (slot 807, `OB1/docker/init-timeline-span.sql`), written through `PUT /workbench/settings/library.timeline_span` with its version (a second browser that wrote first is a 409: the page reads the account again and writes the person's choice on top, and says so). The browser keeps nothing. Without the key (slot 807 not applied) the strip works and says it cannot keep the span. Settings does not offer the key as a form (`isAppState`).
- Per tab: **Saved** counts saves per day from each row's `created_at` and the list shows only what was saved on the days selected ("N hidden by the time filter - show all"); **Insights** reads `GET /workbench/contract/attention/insights/days?from=&to=` (rwr-ins-api-a; at most 400 days; attention off or paused: it says so and draws nothing); **Discover** (rwr-lib-discover-fid) reads `GET /workbench/contract/library/joined-days?from=&to=` (the shared library's active sources and claims per UTC day of `created_at`; at most 400 days) for the bars, and inside a neighbourhood reads `GET /workbench/contract/library/joined?ids=` (at most 200 ids a read, in batches) to date each source page: with a range set only the sources that joined in it are listed and drawn, and "N hidden by the time filter" counts the rest (a source with no shared date is one of them; a topic page is structure and stays; the map's bubbles are not filtered). Discover also reads `?added=week` (`library/recent?days=7`) and `?backing=one-source` (`library/waiting-claims`), the two filters Home's Review links open. **For my document** has no per-item join date read yet: the strip says so (`FeedView` in `lib/timeline-feeds.ts`).
- A failed read says what happened with Retry and Show details (the request and its HTTP status, never the server's own text). Tests: `test/timeline.test.tsx`, `test/timeline-css-scope.test.ts`; e2e `e2e/timeline.e2e.mjs` over `e2e/timeline.stub.mjs` (`run-timeline-e2e.ps1`).

## The R4 failure card and the Settings fix link (rwr-fix-link)

- **`FailureCard`** (`src/components/failure/`, import from `components/failure`): every failure says **What happened** and **Can you fix it?**. Fixable: `fixable` + `fixes={[{ label, to }]}` (at least one; `to` is an in-app path, built with `settingsHref({ pane, row, from })`), Retry (`onRetry`), Show details (`details`). Not fixable: `fixable={false}` + `next` ("What happens next"), never a fix link (the type refuses one, and the card drops one passed anyway). A screen adopts it by replacing its own failure markup with the card; nothing else changes. `what`, `next`, `fixableNote`, `retryLabel` and fix labels are `Words`: made only by `words("literal")` or a `wordsTable` lookup (a server string does not type-check, tsc gates the image build); a service's text goes only into `details`. `next` is required; fixability follows the fix links that survive validation (none left = the not-fixable branch). `onRetry` must return a Promise; the button unlocks when it settles or after `retryTimeoutMs` (30 s) and the card says so.
- **Show details** passes every line through the allow-list in `failure-data.ts` (`DETAIL_LINES`): a line is shown whole or left out and counted ("N lines were left out"); no redaction. Adding a shape is a reviewed change there plus a case in `test/fixlink.test.tsx`.
- **Retry** fires once per attempt: the button locks at the click ("Retrying...") and unlocks when the promise settles, resolved or rejected, or after the timeout.
- **Fix link address** `/settings?pane=<section id>&row=<setting key>&from=<screen slug>` (`lib/fixlink.ts`): only identifiers (section ids such as `user-digest`, registry keys, a slug from `FROM_SCREENS`), never a title; anything else is dropped, not echoed. The banner reads "Opened from <screen>", names the row by its label from the server, and offers Back to that screen and **Clear highlight** (drops the query). A row that is not on the pane, or a pane that is not available to the person (an admin pane for a person), lands on the pane with a plain note and **Dismiss**.
- Settings' own failed read is the first user of the card (not fixable here; Retry reads again).
- Lab: `e2e/run-fixlink-e2e.ps1` (`fixlink.stub.mjs`, `fixlink.e2e.mjs`), same shape as the Settings lab.

## Podcasts, Listen (item `rwr-pod-listen`, V8)

- `src/screens/podcasts/Podcasts.tsx`: ONE timeline, newest first with date separators, of what can be heard and what is waited for. Tabs All / Radios / Episodes / In progress / Failed / Pinned with counts; Mine / Shared is a label on each row. The player and the status cards (Live now, In progress, Failed) are above the timeline in the DOM; the side panel ("Open Studio") comes first in the DOM and sits to the right of the list on a wide screen. Studio is a link (`/podcasts?make=1`) to the Make dialog until `rwr-pod-studio-ui`.
- In progress rows: the step sentence, a bar and "Ready in about N min" come from `GET /podcasts/requests` (`stage_step`, `progress`, `ready_in_min`, `kind_line`; rwr-pod-progress-api). `mapProgress` picks the sentence by step from a literal table, so no text the service wrote reaches the page; an unknown stage reads "Working on it" with no bar or estimate; a kind line outside the server's two shapes is "New episode". No estimate yet is said so, never guessed.
- Pins (rwr-pod-pins-api): the pin icon and count on an episode, and the Pinned tab, come from `GET /podcast-pins?limit=500` (the caller's own pins, each with its episode's title and length). Reads only here; making a pin is the player's item.
- The chosen tab is kept on the server, per person: the settings key `ui.podcasts_tab` (slot 814: enum all | radios | episodes | progress | failed | pinned, tag only_you, position 67; `init-` / `check-` / `revert-podcasts-tab.sql`, DB lab `workbench/contract-test/run-podcasts-tab-tests.ps1`). Read with the settings list, written with `PUT /workbench/settings/ui.podcasts_tab {value, version}`; a stale version (409) is read again once. Under act-as it behaves like `ui.start_screen` (an ordinary setting). The Settings screen does not list it (`isAppState`). Nothing about the tab is in the browser.
- Writes that follow an await (Retry; the tab) capture `stateEpoch()` and the signed-in subject at the click and check BOTH again before each write (`isSamePerson`); a different person on the page gets none of it (`test/podcasts-listen.test.tsx`). `whoIsSignedIn` tells "a different person" (stop silently) from "could not check" (whoami failed: nothing is written, and the row says so in a literal sentence: "We could not confirm who is signed in, so nothing was changed."; for the tab, "... so your tab was not kept."); the button stays usable and the server words are never shown. `whoIsSignedIn` tells "a different person" (stop silently) from "could not check" (whoami failed: nothing is written, and the row says so in a literal sentence: "We could not confirm who is signed in, so nothing was changed."; for the tab, "... so your tab was not kept."); the button stays usable and the server's words are never shown.
- Radios have no backing yet: the Radios tab is a plain empty state; radio rows (Edit, Steer, Pause/Resume, Episodes, the schedule line) belong to the Studio items.
- Lab: `e2e/run-podcasts-e2e.ps1` (the stub holds alice's and bob's episodes, an episode in progress and pins).

## Sign out (rwr-signout-button)

- A Sign out button in the top bar, shown only when `GET /auth/me` returned a web logout address. With `library.clear_on_signout` on it first clears Recently viewed on the server (versioned DELETE of `library.recent`, bounded to 5 s, while the session still exists), then sends the browser to the logout address. A clear that fails or hangs still signs the person out and says so in one plain sentence (no server text). The epoch and the person are captured at the click and checked again before the write and before leaving (`clearForSignOut` in `src/lib/state.ts`, `src/shell/SignOut.tsx`); a different person means nothing is written and nobody is signed out. The in-memory `pendingClear` stays as the fallback for a sign-out that did not go through this button. Undo on a Saved toast after a sign-out says "You are signed out, so nothing was undone".
- Tests: `test/signout.test.tsx`, the Undo cases in `test/saved-fid.test.tsx`; `e2e/signout.e2e.mjs` with `e2e/signout.stub.mjs` via `e2e/run-signout-e2e.ps1` (same method as `run-library-e2e.ps1`).

## Podcasts, the player and Now playing (item `rwr-pod-player`, V10)

- `src/lib/player.ts` is the app-wide player store; `src/shell/PlayerHost.tsx` draws the ONE `<audio>` element, in the shell above the router (a child of `.frame`, outside `main`), so an episode keeps playing across screens. It has no browser controls: `src/shell/MiniPlayer.tsx` (top bar: play / pause, the title that opens Now playing, elapsed / total, a hairline; at 700 px and narrower only the button) and `src/screens/podcasts/PlayerCard.tsx` (the Listen view's card) draw them. The audio is the audio route (`/workbench/contract/podcasts/<id>/audio`), so a seek is a byte range (HTTP 206). Nothing the player holds is kept in the browser or put in the page title or the address.
- The player belongs to the person: it closes when a DIFFERENT known person is on the page (`setPlayerSubject`, called by the shell, with or without the shell's reset; a missing who-am-I answer is ignored, as the toast layer does) and when the per-person state is reset (the state epoch moved). A failed load is the R4 card (`AudioFailed`): what happened, can you fix it (no), what happens next, Retry (loads the same episode again from where it was), Show details; the mini player says so and offers Try again.
- `?view=now` is Podcasts > Now playing (`NowPlaying.tsx`, `now-data.ts`): the transcript from `GET /podcasts/{id}/script` (rwr-pod-script-api; the script of the episode the PLAYER holds, an answer that arrives late for another episode, another person or after a reset is dropped); a rail first in the DOM (controls, chapter strip, "Drawn from, at this moment"), the narrow hideable timeline strip (its banner names the chosen tab), and the transcript box. Follow playback keeps the current line in view inside the box (`scrollIntoBox`; the page is never scrolled); a wheel / touch / PageUp-PageDown-Home-End turns it off and shows "Back to now". A click on a line (or Prev / Next line, or a chapter button) seeks and plays. An episode with no line times shows its text and a note; no sentence of the server's (`note`) is printed. Each segment's `drawn_from` is already resolved for the caller by the server; the app shows at most ONE generic line ("Something you can't open") and never opens a kind it does not know.
- Fake back end: `e2e/podcasts-fake.mjs` answers the script as the server does (same door as the audio; every reference resolved for the CALLER: `seed.script`, `seed.thing`; hooks `fail-script`, `fail-audio`); `test/podcasts-drift.test.ts` holds it to `logic/pod_script.ts`. Tests: `test/player-store.test.tsx`, `test/podcasts-player.test.tsx`; lab: `e2e/podcasts.e2e.mjs` section 2b.
- Pins: see the next section (rwr-pod-pins-ui).

## Podcasts, pins (item `rwr-pod-pins-ui`, V10; built on rwr-pod-player)

- `pin-actions.tsx` `pinThisMoment` is the one action behind the rail's "Pin this moment" and the mini player's Pin: it pins the moment of the TAP, one at a time, after `whoIsSignedIn`; the state epoch AND the page's person (`getPlayerSubject`) are checked again before the write and before anything is shown (a different person gets no write, no toast, no card). The answer is a toast "Pinned at 12:40" with "Add a note" (`PinToast.tsx`, through the toast layer's optional `content`): a field of at most 500 characters, Save (a second guarded write, PATCH `{note}`), "Note saved.". `pins-data.ts` calls `POST /podcasts/{id}/pins`, `GET /podcasts/{id}/pins` (the caller's OWN pins by moment) and `PATCH /podcast-pins/{id}`; a status picks one of the app's own sentences, no server text is shown.
- A failed pin is the R4 card (`PinProblem.tsx`: Retry where a second try can differ, Show details with an allow-listed line, Dismiss) wherever the player is drawn while that episode is loaded, and a toast with Retry; the store (`pins-store.ts`) holds a moment and an episode id only and is emptied when the player closes.
- `PinsPanel.tsx`: `usePins` (late answers for another episode, another person or after a reset are dropped), the rail's "Pins in this episode . N" list (ONE control per pin, no More: "Play 12:40", "Pause" while that moment plays, the row tinted, the note and "Chapter: start of the line" as text), and the amber markers on the chapter strip (`NowPlaying.tsx`). A pin "plays" for `PIN_WINDOW_S` (10 s) after the playhead reaches it (`activePinId`: the later pin that has begun when windows overlap). The Pinned tab's Play seeks to the moment and opens Now playing, as the canvas says.
- Fake back end: `e2e/podcasts-fake.mjs` answers the three pin routes with the server's rules (the pinner's own, an episode the pinner can open now, one 404, 400 past the end, 409 at 500, the note trimmed, at most 500; hook `fail-pin-write`); `test/podcasts-drift.test.ts` holds it to `routes/pod_pins.ts`, `logic/pod_pins.ts`, `repo/pod_pins.ts`. Tests: `test/podcasts-pins.test.tsx`; lab: `e2e/podcasts.e2e.mjs` section 2c. Not here: editing or removing a pin (the canvas draws one control per pin and no More).
