# openbrain-research — the shared research harness

The Research Engine's front half (P3/P4). **One harness, many thin inlets.**
Inlets (OWUI tool, autonomous agents, Open Notebook) only submit a query, poll,
and render — all the harness logic lives here, and grounding is enforced (nothing
ungrounded is stored or reused; a premature stop degrades to honest `[GAP]`s,
never fabrication).

Full design: [`../../../documentation/implementation-guide/research-engine-for-OB/`](../../../documentation/implementation-guide/research-engine-for-OB/)
(GROUNDING-MODEL.md = governing rubric, PLAN-research-engine.md, TASKS-research-engine.md).

## What it does (per run)

1. **reuse** — recall grounded+fresh claims from the OB KB (`retrieveRelevantClaims`); OD-5 `decideReuse` keeps the ones safe to reuse as-is.
2. **plan** — decompose the question into needs; **coverage** check → which needs are gaps.
3. **admit** (research-workbench P3a, D15) — every search hit is scored BEFORE fetch on what resolves about it (`admission.ts`: its family - `scholarly` when a DOI/PMID/PMCID/arXiv id resolves via `scholarly.ts`, else `general` - and that family's signals, × the weight row for the run's claim kind, `credibility.ts`). Below the kind's admission floor it is a **lead**: fetched only to read its links, never staged; a link that clears the floor is admitted and, if a line citing it is later `supports`, carries `found_via`. Every judged hit is on the admission trail (`research_admission_trail`).
3b. **stage** (gaps only, P3) — SearXNG search → **per-page** fetch+extract (NOT SmolCrawl; that's the separate whole-domain mode) → dedup vs OB (`find_or_create_source`) → into the `sessions` candidate pool. A URL already fresh in OB is reused, not re-fetched (P3.3).
4. **synthesize** — verbatim, with `[SOURCED]/[INFERRED]/[UNCERTAIN]/[GAP]` + `[Source N]` tags.
4b. **entail** (P3a, D10) — every cited line is judged against the text of the sources it cites (`entailment.ts`): one verdict per line, `supports | partial | unsupported` (the `entailment_verdicts` registry); `partial` lowers the tag to `[UNCERTAIN]`, `unsupported` makes the line a `[GAP]` (fail-closed: no verdict = `unsupported`). The footer prints how many lines were demoted and the report credibility roll-up. Replaces the Skeptic (archived, `archive/skeptic/`).
5. **enforce + curate** — cited-only sources (§6.3); delegate to **openbrain-curator** (OD-2), which stores the synthesis verbatim and writes grounded claim→source edges (P2). Honest gaps on backstop (OD-6).
6. **metric** — `claims_reused / claims_freshly_gathered / gap_ratio` per run (`research_run_metrics` view) — the compounding-reuse proof; since P3a also `entailment` (lines, demoted, per verdict), `credibility` (the report roll-up with the model version) and `admission` (judged / admitted / leads / lead paths / held folded) in `research_jobs.metrics`.
7. **credibility records** (P3a) — after the curator files the sources: `sources.metadata.credibility` (family, signals, score, rolling total, reasons, model version) and `.scholarly`, a `source_credibility_history` row, the entailment-gated `source_corroborations`, the trail. On a refinery job (`research_jobs.refinery_id`) the **fold** runs: a held source that clears its floor AND is `supports`-cited moves into `sources` with its uuid; otherwise it stays held (refinery-only, kept out of the curator's copy); a tombstoned one goes through the workbench's D5 admission gate.
8. **the re-score gate** — `claim_confidence_d15` (SQL twin of the model) and the `credibility_before_after` view exist, but the claim trigger keeps the old model until `rescore-gate.ts` finds the operator's confirmation of the current view digest in the findings sink and the DB records it (`credibility_apply_d15_trigger`, refuses otherwise).

## Files

| File | Role |
|------|------|
| `index.ts` | config + real seams (llama-cpp, SearXNG, fetch, curator) + HTTP/job layer |
| `harness.ts` | `runResearch` — the testable orchestration (no server); injected seams |
| `llm.ts` | the chat seam: overload vs upstream-DOWN retry budgets, the process-wide model-down latch, the probe (`llm.test.ts`) |
| `jobs.ts` | job queue: caller deadlines, cancel, model-down pause, the Dispatcher (`jobs.test.ts`; real SQL in `failfast.e2e.test.ts`) |
| `kb.ts` | DB-backed claim retrieval + source staging (integration-tested) |
| `lib.ts` | pure helpers: HTML→text, OD-5 reuse decision, OD-6 backstop, citations |
| `contract.ts` | the per-job contract (`options.contract`): source classes (`advisories`, `academic`, `vendor-psirt`, `software-docs`), allow/deny entries as `host`, `*.suffix` or `host/path/prefix`, budget, red lines; `harness.ts` `withContract` + `runResearch` enforce it on search hits, fetches (final url after redirects), seeds (deny), KB recall and reused claims, recording every drop in `result.contract_drops` (`contract.test.ts`, `harness-contract.test.ts`) |
| `urlnorm.ts` | the one URL normaliser for source-trust checks (ported from agent-bridge; parity corpus `fixtures/url-normalise-corpus.json`, `urlnorm.test.ts`) |
| `credibility.ts` | the D15 model: families, weight table by claim kind × family (fails loud), paper score, corroboration, the filed-claim and report credibility - built from the registries (`credibility.test.ts`) |
| `claim-list.ts`, `claim-edges.ts` | byte-identical copies of the research curator's: the claim list the curator files from a package and its tag -> edge rule. The report scores exactly the claims of the package it hands the curator (`harness.ts` `scoreCuratorPackage`); the figure is over those filed claims only, and `metrics.credibility.judged_not_filed` counts the judged lines that file none (`claim-list.test.ts`, `claim-edges.test.ts` holds the identity, `credibility-attempt6.e2e.test.ts`) |
| `admission.ts` | the pre-ingestion stage of the admission chokepoint: assess a hit, leads, final scores (`admission.test.ts`) |
| `scholarly.ts` | identifiers + the keyed OpenAlex / Crossref-fallback resolver, only through the egress proxy (`scholarly.test.ts`) |
| `entailment.ts` | the per-claim entailment stage (D10), fixture layer `fixtures/entailment/` (`entailment.test.ts`) |
| `rescore-gate.ts` | operator tool: re-score the store only on a confirmation recorded in the findings sink (`rescore-gate.test.ts`) |
| `record-entailment.ts` | operator/tester tool: re-record the entailment fixture layer from the real judge via LiteLLM |
| `run-credibility-e2e.ps1` | the disposable run: image build with its test gate (and a negative control), the SQL twin + gate + fold on a throwaway DB, the workbench quality(id) |
| `lib.test.ts` | 9 pure-logic unit tests (`deno test --allow-net lib.test.ts`) |
| `orchestrator.test.ts` | end-to-end vs the real schema with mocked seams (`deno run --allow-net --allow-env orchestrator.test.ts`, DB on a docker network) |

## API contract (the inlet surface)

Async job + poll (OD-3). All endpoints except `/health` require `x-brain-key`.

```
POST /research
  body:  { "query": "...", "origin": "owui|agent|notebook", "thread_id"?: "<uuid>",
           "deadline_at"?: "<ISO-8601 date-time WITH a zone, e.g. 2026-10-13T12:00:00Z>",
           "options"?: { "confidence_floor"?: 0.5 } }
  -> 202 { "job_id": "<uuid>", "status": "queued", "deadline_at"?: "<ISO>" }
  -> 400 on any other deadline_at (numbers, zone-less times and bare dates are refused)

GET  /research/jobs/:id
  -> { id, status: queued|running|done|error|cancelled, progress:{phase,message,code?}, result, metrics, error,
       model: { state: up|down, since, reason: <fixed code>|null, last_check } }
     result: { synthesis, needs[], gaps[], cited_sources[], reuse_claims[], thread_id, reuse_ratio, backstop }

POST /research/jobs/:id/cancel   body? { "reason": "..." }
  -> 200 { status: "cancelled" }   (was queued: it will never run)
  -> 202 { status: "cancelling" }  (was running: aborted at once, ends `cancelled`)
  -> 409 { status: "running", filing: true }  (the curator is already filing it: the job
         ends with its REAL outcome - done, or the curator's error - never "cancelled")
  -> 200 { status: <terminal>, note: "already terminal" } | 404

GET  /research/jobs/:id/stream   -> SSE: one `data:` event per poll until terminal
GET  /health                     -> { ok, db, model, reports, answers }   (`ok` is DB-only)
```

### The intake fetch (research-workbench P5a, rw-p5a-intake)

`POST /intake/fetch {url, content_type?}` - the workspace's caller key only (origin `workspace`; 403 for any other
caller) - fetches ONE link a user added, for the workbench's one add path (the intake panel's adds and the Open
WebUI inlet), through this service's `FETCH_PROXY_URL` client (`proxiedFetch`, the page fetcher's egress). The
target is judged before any byte leaves (http/https, no credentials, no loopback / private / link-local / CGNAT /
reserved address, no internal-looking name); redirects are followed by hand, every hop judged (max 5). It answers
`{ok, content_type, title, text | bytes_b64, final_url, redirects, egress}` for a web page (`web_article`), a PDF
(`pdf`: the bytes, which the workbench extracts) or a YouTube video (`youtube_transcript`: the watch page's caption
track), or a fixed code (`refused_target`, `unsupported_type`, `type_mismatch`, `too_large`, `no_transcript`,
`empty_extract`, `upstream_status`, `network`, `timeout`, `too_many_redirects`, `lookup_failed`) - never the page's own text.
`INTAKE_FETCH_TIMEOUT_MS` (30000) and `INTAKE_FETCH_MAX_BYTES` (20 MiB) bound it. Nothing is stored here.

**The name lookup (rw-link-lookup-repair).** Before a link is opened - an added link, a digest article, an idea's
evidence, a run-time re-check - its name is looked up by DNS-over-HTTPS, every request through the same proxy-bound
fetch (nothing goes out any other way). `INTAKE_DOH_URLS` (compose: `RESEARCH_INTAKE_DOH_URLS`) is an ORDERED list of
https URLs, default `https://cloudflare-dns.com/dns-query,https://dns.mullvad.net/dns-query`. The next service is asked
only when the one before gave no usable answer (a timeout, a connection error, a status other than 200, an unreadable
reply, SERVFAIL). A valid answer is final and is never asked again elsewhere: addresses, any non-public address among
them, an empty answer, "no such name". The whole lookup stays within 8 seconds (the time left is divided among the
services still to ask); A and AAAA are asked in parallel. A name with any non-public address is refused, and when no
service answers the link is not opened - and that is its own outcome, not "not public": the intake fetch answers
`lookup_failed` (503), the boundary refuses a digest article as `link_lookup_failed` (`link_not_public` stays for a
judged answer), and the gate record counts them (`lookup_failed`). The service keeps no verdict on the link, so a later try asks again (the digest's gap dive of the same night does, and may succeed); the digest's mail says only what is known when it counts: that the links could not be checked when the digest tried them, and that the person can open or add the ones still wanted. The old `INTAKE_DOH_URL` is not read (ignored with a start-up warning); entries other than `https://` are dropped. The
service logs at most one line a minute for it, with no name in it.

**The academic class (P5a).** A job whose contract names `sources.classes: ["academic"]` allows PubMed / NCBI
(`ncbi.nlm.nih.gov`, `pubmed.gov`) besides the class's earlier domains, and its searches ask the search gateway
for `categories=general,science` - the category the scholarly engines answer (search/searxng/settings.yml).

### Deadlines, cancel, and the model-down signal (2026-10-13)

- **Caller deadline.** A job still `queued` past `deadline_at` is never started: it
  ends `cancelled`, `progress.code = "deadline"`. A job still `running` at it is
  aborted (in-flight model request included) and ends the same way - unless filing to
  the curator has started: that is the point of no return, and the job records what
  really happened.
- **Upstream down is not backpressure.** A 500/502/503 whose body says the model
  cannot be reached - matched against bodies captured through the real llm-queue +
  LiteLLM chain (`fixtures/gateway-bodies.ts`: name resolution, "All connection attempts
  failed", LiteLLM's "Connection error." when llm-queue is gone) - or an unreachable
  gateway, gets `CHAT_DOWN_BUDGET_MS` (3 min), not the 25-minute `CHAT_RETRY_BUDGET_MS`
  that 429s and ambiguous 502s (reset / timeout: "llm-queue: .") keep. The fail-open
  screens (`detectInjection`, `isRelevant`) get no shortcut: they fail open only once
  the model is LATCHED down (and the job is then paused, never filed). Every attempt
  is bounded by `CHAT_FETCH_TIMEOUT_MS` (45 min).
- **Model down = PAUSE.** After that budget a process-wide latch is set: every later
  call fails at once, the job is requeued (`status: "queued"`,
  `progress.code = "model_down"`), and nothing is claimed while it holds. One probe
  (`RESEARCH_MODEL_PROBE_MS`, 60 s; bounded by `RESEARCH_MODEL_PROBE_TIMEOUT_MS`)
  re-checks the model; on success the queue resumes FIFO at the normal concurrency.
  A job paused more than `RESEARCH_MAX_MODEL_DOWN_REQUEUES` (6) times ends `error`,
  `error` starting `model_down:`. A paused job whose deadline passes ends `cancelled`
  with `progress.model_down = true`. A job is never filed from a run the model went
  down under.
- **How a caller reads it:** `isModelDown(job)` in
  `recipes/daily-digest/src/enrich/research-client.ts` (any of: `progress.code ===
  "model_down"`, `progress.model_down === true`, `model.state === "down"`, `error`
  starting `model_down:`). `model.reason` is a fixed code (`upstream_unresolvable`,
  `upstream_refused`, `queue_unreachable`, `gateway_unreachable`,
  `model_unreachable`), never gateway text.

### A finished research always ends with a readable report, or says it could not be written (rw-report-never-empty)

The rule everything below is built on, so that a run never ends worse than on the base follows from the structure
(`report-text.ts` `askWithExtraTries`):

1. **Errors are the base's business.** The FIRST answer of a step (the topic, article or preliminary findings, the second
   synthesis, the report) is the call the base made, made the same way. If it is an error (500, 503, 429, 400, 401, an input too long,
   a cut or unreadable body, a model outage, a time-out) it leaves untouched: no try of ours, at any step. The report step swallows it
   as it always did ("report rendering skipped") and the run finishes without a report, as on the base, but now SAYS so: the notice below,
   the record with the reason, the count. The findings steps raise it, as on the base.
2. **A retry is a pure extra.** Only an EMPTY first answer is asked again, at most twice more (the last at the `:nothink` alias,
   which on this gateway's model since 2026-12-21 is the LOWEST reasoning effort, `reasoning_effort: low`, not none: its
   reasoning cannot be switched off, and the plain id runs at its default `xhigh`; inference/README.md and the llama-swap config
   document no other switch). The outcome the base would have had is held first (the report: the notice and the findings; the
   preliminary findings and the second synthesis: what the run goes on with). Whatever happens in a retry (an error, an outage, too
   slow, no time) ends the retries and returns the held outcome; nothing of it reaches the job layer: the retry is marked `extra`, so
   an outage it meets is told to NOBODY (no latch, no probe, no pause of its run, no failing of another run's call): the next
   ordinary call finds out by itself, as on the base. Only a person's stop goes through.
3. **No retries for a caller that set a deadline** (the digest reads the findings; a report retry can only cost it). Without
   one, the retries of a STEP share one clock, `REPORT_RETRY_BUDGET_MS` (15 minutes per step; a run has three such steps at most, so up
   to 45 minutes in all), each held to what is left, and a retry starts only if a try as long as the first fits.

"Empty" is drawn once, in `llm.ts` `hasReadableText`: after the reasoning is taken out (think and thinking blocks; text before a bare
closing tag only if readable text follows it), a letter or a digit in any script must remain. Invisible characters, a lone rule, an
empty code fence, a lone `#`, a bare `</think>`, a reasoning-only answer, one cut off by the length limit with nothing written, and a
200 with an error object or stop reason `error` are empty; a refusal, a repeated prompt, a cut sentence and a good report followed by
a stray tag are text. JSON calls keep `{}` and `[]` as real answers.

If no REPORT text comes the run still finishes with its findings, and the report text is the notice, then the findings:

    **The readable report could not be written. The findings follow.**

The same text reaches the chat message, `result.prose`, the stored report (`sources.metadata.prose_synthesis`) and the workbench.
If the MAIN findings step stays empty after its tries the run ends `error` (and the chat is told it FAILED): `the model wrote no text for
the findings after N tries (reason); the pages gathered were kept as the run's sources, but no findings, claims or report were
written`; counted in `/health` `reports.findings_missing`. `result.report_trace` holds the record (state `missing`,
`written_after_retry` or `rewritten`, the reason of the last empty answer, `stopped: no_time_left`, the stop reason, each try, the added
time); absent when the first answer had text. `GET /health` shows `reports` and `answers` (empty answers by reason, every answer by
stop reason).

Writing the report again for a finished run, from its stored findings and with no search: `rewrite-report.ts`, run by the operator
inside the container (`docker exec openbrain-research deno run --allow-net --allow-env rewrite-report.ts <job-id> [--apply]`; without
`--apply` it only previews). It refuses a run that has a report of any length, and its writes carry that condition themselves (exit 2
also when a report arrived in between). It asks and files under the question the run itself used (a steered branch's includes the
origin question: `tree.ts` `steeredQuery`), and withholds from the shared copy, with the same function the filing uses, that
question's words and, for a steered branch, the words of every question and every topic its tree has on record (the run asked with the
topic of the moment it started, which is one of them). The filed copy is written only if no run that FILED later shares it and it is not hidden; otherwise the step says so
and leaves it. There is no "question not on record" case: the shared copy always withholds the words of every question and topic the tree has
on record (the run asked with the topic of the moment it started, which is always one of them), joined into one text. It prints sizes and states, never the report.

**Settings.** The 15-minute retry budget is FIXED at 15 minutes per step: the variable `REPORT_RETRY_BUDGET_MS` exists in the code but the compose file does not set
it, so changing it needs a compose edit (and a redeploy). No other new setting.

**The injection screen while the model answers empty.** An empty answer is a screen error, no longer "clean". Ordinary pages and repo files are read as before (the
lane fails open; the guard text in the prompt still applies); uploaded files were already "not clean" on an empty answer; community pages (forums) are refused
(reason `detect-error-fail-closed`) where an empty answer used to count as clean. If the model answers empty for hours, forum pages are left out of the runs of those
hours and other pages are still read.

### Job trees (research-workbench P4a)

- `POST /research` and the steer below take an optional `request_ref` (32 to 64 hex characters the caller makes for one start,
  `start-ref.ts`): the same start sent again while that run waits or works, or within 15 minutes of its start when it ended well, answers
  that job or branch (`repeated: true`, `status`, `again_in_s`: from when the same words start a new run) and writes nothing; after a failed or cancelled run it starts a new one. It is kept
  in `research_jobs.options`; without it nothing changes. Every answer to a start with a reference names the time as `once_for_s`.
- `POST /research/jobs/:id/steer` `{step_id, text, contract?, context_snapshot?}` -> 201: a child job
  rooted at the named stage step (`s1`, `s2`, ... from the job's stage events), queued in the
  research-branch lane while the parent keeps running (its status is untouched). The child's anchor
  is the parent's `query`; its contract is the parent's narrowed by the request (a widening is 400).
  The steer record keeps the tree's topic estimate and the anchor it was made against.
- `GET /research/jobs/:id/tree` -> branches, steers, the cumulative report (headed by the topic
  estimate, the prompt shown as origin) and one `exploratory` learning record per branch.
- `GET /research/jobs/:id/events?after=<id>` -> the tree's typed events: `stage` (kind
  `steering|due_process`, step id), `source` (with its admission `trail`), `gap` (D15: a recalled
  claim below its kind's threshold), `interhub_gap` (D1: a thin link between claim-graph
  neighbourhoods), `human_steer`, `branch_open|close`, `topic`.
- Order of claims: a human steer's branch, then main lines, then gap work (D3). Concurrency is
  llm-queue's research-branch lane read back from `/observe/queue/estimate` (no
  `RESEARCH_MAX_CONCURRENCY`). Branch jobs use `RESEARCH_BRANCH_LLM_KEY` (operator-provisioned
  LiteLLM virtual key, `metadata.lane=research-branch`). Lab test: `run-trees-e2e.ps1`.
- Who may steer or cancel (rw-identity round 5; P4b, operator 2026-10-30): a user's job its owner
  only; a job a service started (owner `service:<caller>`, e.g. agent-org) its service AND an admin;
  a job with no recorded owner `WORKSPACE_DEFAULT_SUB`. Anyone else: 404. Only the workspace's own key
  may say who acted (`x-actor-sub`) and that the actor is an admin (`x-actor-admin: 1`), and only with
  `x-on-behalf-of`; any other key naming either is 403 (`viewer.ts` `actorOf`). Every steer records
  `research_steers.actor_sub` (a gap / inter-hub branch: `system:research`). A steer may carry
  `seed_sources` (`[{url, title, content}]`, 1-5): the branch is seeded with them (add-source).

### The request boundary (research-workbench rw-boundary-core, plan 09 PD0a)

Research formed from a person's private data (an idea, an email, a brainstorm reply) reaches the shared
store only as a de-personalised request. Callers do not put such text into `POST /research`:

- `POST /research/derived` `{item: {kind, id, revision?, owner_sub, fields, links, identity?}, purpose, deliver?}`
  (any caller key) -> `202 {job_id}` | `200 {refused, handback_id}`. `kind`: idea, gmail, google_activity,
  brainstorm, document, chat; `purpose`: idea-research, digest-article, digest-gap, brainstorm-gap. The item's
  text is transient (the local model reads it to PROPOSE questions, on the research key, tagged
  `request-boundary`); the pure gate (`boundary-gate.ts`) DECIDES: only tokens of the frame vocabulary, the
  checked-in lexicon (`boundary-lexicon.ts`, SCOWL 2020.12.07 sizes 10-50, hashed) and the public pages it
  fetched anonymously; never an identity or id-shaped token, a number not on a page, or a 4-word copy of a
  personal field. The title template of a fetched page is the fallback; an article takes the template only.
  `seed_sources`, `callback`, `inlet_ref`, `on_behalf_of`, `query`, `options` are refused (400): the job carries
  only canonical public links (`options.public_links`), which the service fetches itself when it runs it.
- `boundary.ts` `insertDerivedJob` is the only writer of `research_jobs.request_kind = 'derived'` (slot 420's
  guard refuses a derived job with an inlet ref, a refinery, seed content, a callback, an on-behalf subject or a
  prompt row); the private hand-back (`research_handbacks`, owner-only, forced RLS, no app grant) records who it
  was for and where the result goes, through the `handback_*` SECURITY DEFINER functions.
- `request_kind` on every other job: `direct` (Open WebUI on behalf of a user; the workspace's key), `service` (a
  `RESEARCH_SERVICE_CALLERS` name: only these keep the `service:` prompt exemption in the readers), else
  `unclassified` (the shared key above all). A non-derived job's curator copy (synthesis, claim) carries no 5-word
  span of its prompt (R7). Lab: `run-boundary-e2e.ps1`.

### Community source classes (rwr-research-sources, slot 750)
The community classes (forums, Q&A, social, code discussion, self-published) are the `source_classes` registry, owner-only (psql). `source_class_of(url, domain)` in SQL and `source-class.ts` are twins held to `fixtures/source-class-cases.json`. A registry entry of kind `credible` (`credible-exceptions`, order 0, slot 760) names credible hosts that override the community heuristics (weforum.org matches the forum host rule); the `/u/` and `/c/` path rule applies only on the known community hosts of `community-user-paths`, not on any site. To add a credible host, add a pattern to `credible-exceptions` (owner-only, same lock and off-hours rule as any registry edit) and add a row to the case table. A community claim never carries the credible rating, and a community contradiction does not cap a claim that has credible support (the edge stays).
**Editing the registry stalls source writes.** Each insert, update or delete of a class re-classifies every source (about 22 s at live size) under `EXCLUSIVE` on `sources`, so source writes, claim-edge inserts and row-locking reads (`SELECT ... FOR UPDATE`) wait (plain reads do not), and any writer with a short `statement_timeout` or `lock_timeout` (the workbench sets one on some transactions) fails instead of waiting. An edit also re-scores the affected claims. The curator must be stopped for an edit: a filing can deadlock with it and lose that run's claims (residual R4a). Edit the registry off-hours, or with the research, curator and workbench writers stopped. After an edit, check `SELECT public.source_community_drift()` = 0 and that a new pattern also compiles in JavaScript (the SQL check is POSIX only).

## Inlets

- **OWUI** → [`smolcrawl/deep_research_thin_client.py`](../../../smolcrawl/deep_research_thin_client.py) (P5). Replaces the heavy in-tool harness once this service is deployed + reachable from OWUI.
- **Autonomous agent** (P6.1) → same contract:
  ```bash
  job=$(curl -s -XPOST $RESEARCH/research -H "x-brain-key: $KEY" \
        -d '{"query":"...","origin":"agent"}' | jq -r .job_id)
  curl -s $RESEARCH/research/jobs/$job -H "x-brain-key: $KEY" | jq .result.synthesis
  ```
- **Open Notebook** (P6.2) → same `/research` API, retiring ON's redundant research code. **Gated**: whether ON survives vs the Quartz workbench is an open decision (see memory `quartz-workbench-retire-on`); whichever inlet survives consumes this service rather than re-implementing it.

## Getting the answer back

A research run routinely outlasts the request that submitted it, so the API is
submit-then-collect. Two ways to collect:

| | Poll | Callback |
|---|---|---|
| How | `GET /research/jobs/:id` until terminal | pass `callback: {chat_id, message_id}` on submit |
| Caller must | stay alive for the whole run | nothing -- fire and forget |
| Good for | scripts, agents, anything not in a chat | Open WebUI chats |

The callback POSTs the rendered report to Open WebUI's
`/api/v1/chats/:chat/messages/:msg/event` as an appending `message` event. Open
WebUI persists that write regardless of whether a browser is attached, so the
report lands in the transcript even if the tab was closed an hour earlier.

**The report is delivered by writing the chat object, not through the event API.**
Open WebUI documents `POST /chats/:id/messages/:msgId/event` for exactly this and
it does persist -- but only into the message's legacy `content` string. A 0.11
assistant message also carries `output`, an array of structured blocks
(reasoning / message / function_call), and that is what the interface renders.
No endpoint can write `output`. So an event-API delivery lands in the database,
in `chat_message`, and in the chat API response, and still shows a blank chat
before and after a reload. Synthetic test messages have no `output`, which is
why this passed smoke tests and failed the first real run. `deliverReport()`
therefore reads the chat, appends to `content` AND pushes a rendered block onto
`output`, and writes it back; `merge_history` merges per message id, so other
messages are untouched. It re-reads to confirm rather than trusting the 200.

**It then posts the content again as `chat:message:delta`.**
Open WebUI names this event differently on each side and does not alias them:
the backend persists only `message`/`replace`, while the frontend renders only
`chat:message`/`chat:message:delta`. Sending just `message` therefore produced a
report that was durable but invisible to a tab already sitting on the page --
the operator got the notification toast and an apparently unchanged chat, with
the report visible only after a reload. The delta does not persist (verified
against the live instance), so the pair cannot double-append. Drop the second
call if a future Open WebUI aliases the two names.

Two deliberate constraints:

- **The caller names the message, not the host.** `OWUI_BASE_URL`/`OWUI_API_KEY`
  are service-side env. A caller-supplied callback URL would turn every enqueue
  right into an SSRF primitive that leaks the key with it.
- **The job row is committed before the announce.** A failed announce degrades to
  "retrievable by poll"; the reverse order could show a chat a report the job then
  failed to record. `callback_armed` in the 202 response tells the client whether
  an announcement is actually coming -- if false, poll.

## Deploy notes (operator)

- 3-place change done: compose (`openbrain-research`, loopback **8818**, obnet+llm-net), recovery (`emergency-recovery.ps1` inventory), stack-map.
- **Schema**: needs `init-claims.sql` (P1) + `init-research-jobs.sql` (P4) applied to the live DB first (G10).
- **Search seam (cross-stack)**: the SearXNG gateway lives in the MAIN stack. Set `RESEARCH_SEARCH_API_BASE` to a URL reachable from obnet/llm-net (or attach this service to the gateway's network). If search is unreachable the harness degrades to honest gaps — it never fabricates.
- **Async chat callback (cross-stack)**: set `RESEARCH_OWUI_API_KEY` in
  **`OB1/docker/.env`** -- the env file this compose project actually resolves
  against (same file as `MCP_ACCESS_KEY`), NOT the main stack `.env`. Putting it
  in the main `.env` resolves to empty, which reads as `callback_armed: false`
  and silently keeps every client on the polling path. The value is an Open WebUI
  API key (Settings -> Account -> API keys). The key
  must belong to the chat's owner, or to an admin -- Open WebUI's event endpoint
  authorises on `chat.user_id == user.id or user.role == "admin"`.
  `RESEARCH_OWUI_BASE_URL` defaults to `http://openwebui:8080`, reachable because
  both containers sit on `ai-stack_default`. Leave the key empty and the service
  answers `callback_armed: false`, which makes every client fall back to polling --
  the callback is an optimisation, never a dependency.
- Build/run: `docker compose -f OB1/docker/docker-compose.yml up -d --build openbrain-research`.
