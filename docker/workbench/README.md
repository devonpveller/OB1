# openbrain-workbench

The browser-facing read/write API behind the Quartz viewer — the backend half
of the "Quartz as Open Brain workbench" plan
([quartz-4-expansion-plan.md](../../../documentation/implementation-guide/expand-quartz-4/quartz-4-expansion-plan.md)).
Deno + Hono, internal `PORT=8000`.

## Why it exists

A static Quartz page can't write Postgres. This service is the thin write-API
the in-Quartz client components (`NotebookPage.inline.ts`, `SourceEditor`,
`ImportDropzone`, the grounding badge, …) call via same-origin `fetch`. It is
kept **off** the MCP server + cloud-gateway (8-tool contract) so the
multipart/upload/auth surface stays isolated.

## How it's reached (§2.3)

```
browser ──fetch('/workbench/…')──> openbrain-wiki-viewer (its /workbench/* forwarder;
                                   later behind Traefik + Authentik forward-auth)
                                   ──> openbrain-workbench:8000 + X-Brain-Key (the door key)
```

- The forwarder preserves the `/workbench` prefix, so routes are mounted prefix-inclusive
  (`/workbench/notebooks`, …).
- The viewer **injects** the key server-side (G7) — the browser never holds it. `requireKey`
  (src/middleware/auth.ts) checks it; the service is never host-published except an optional
  `127.0.0.1` debug port. The viewer is the only browser door: the portal Caddy's own
  `handle /workbench/*` route (Authelia, `WORKBENCH_KEY` injected) was removed in rw-identity-harden.

## Architecture (G9)

Hono **sub-routers per resource** over a thin **service → repository** layering:

```
src/
  main.ts             app wiring + auth gate + router mounts
  config.ts           env → config (one place)
  middleware/auth.ts  X-Brain-Key gate (G7)
  db/pool.ts          deno-postgres pool + withTransaction (G8, atomic writes)
  db/rest.ts          PostgREST read client (reads only)
  types.ts            shared schema-mirrored types (P0.7)
  routes/health.ts    P0 skeleton
  routes/<resource>   added per phase (notebooks P2, notes P3, sources P4,
                      import P5, grounding P6)
```

- **Writes** (multi-row logical units: import = source + chunks + links) go
  through `withTransaction` so a mid-sequence failure can't half-write (G8).
- **Reads** may use PostgREST (`db/rest.ts`).
- Path/asset normalization (no `../` escape) lives in ONE shared validator
  (added with the notes/import routes), never per-handler.

## Networks

`obnet` (PostgREST) + `llm-net` (embeddings; the export gate's vision pass, P6b - the LiteLLM alias only) + `app-net` (portal-Caddy name
resolution — required, §2.3) + `search-gw-net` (= `ai-stack_default`: the `vpn` proxy the
export's resolver goes out through, research-workbench P6a; and `search-gateway:8080`'s `POST /v1/fetch`,
the only path by which the workbench fetches a user-supplied URL, rw-workbench-fetch-posture).

## Env

`PORT`, `WORKBENCH_KEY` (= the `MCP_ACCESS_KEY` value), `DB_*`, the sign-in's `WORKSPACE_FORWARD_AUTH_*`,
`WORKSPACE_DOOR_KEY`, `WORKSPACE_SERVICE_KEYS`, `WORKSPACE_IDENTITY_HEADER` (see "Sign-in (Authentik forward-auth)" below),
`OPEN_BRAIN_URL`, `EMBEDDING_*`, `EXTRACT_URL`, `WIKI_GIT_DIR`, `WIKI_OUT_DIR`,
`WIKI_ASSETS_DIR`, `CONTRACT_MOUNTS_ROOT` (default `/mounts`: where named mounts such as
`podcast-archive` live), `CONTRACT_STREAM_POLL_MS` (default `1000`).
The export's resolver (P6a): `OPENALEX_API_KEY`, `CROSSREF_MAILTO` (both blank = off), `FETCH_PROXY_URL`
(blank = refused, never direct); `RESOLVER_OPENALEX_BASE` / `RESOLVER_CROSSREF_BASE` / `RESOLVER_TIMEOUT_MS`
exist for the disposable test run's stub only.
The fetchers of a user-supplied URL (rw-workbench-fetch-posture) - the URL import (`POST /workbench/import`
with a `url`), the source re-fetch (`POST /workbench/sources/:id/refetch`) and a held link's replace
(`POST /workbench/documents/user-sources/:id/replace`) - each make ONE call to the search gate's
`POST <WORKBENCH_GATE_URL>/v1/fetch {url}` with `Authorization: Bearer <WORKBENCH_GATE_KEY>`
(`src/fetch-gate/client.ts`). `WORKBENCH_GATE_URL` defaults to `http://search-gateway:8080`;
`WORKBENCH_GATE_KEY` is the workbench's per-caller key, the same value as the line `workbench=<key>` in the
gate's `search/secrets/gate/caller_keys`; `WORKBENCH_GATE_TIMEOUT_MS` (default 90000: the gate's 20 s fetch +
60 s intake budget) is optional. **Until the gate is deployed and the key is set, all three answer 503**
(`fetch gate not configured`, or `fetch gate unavailable` / `fetch gate refused the workbench's key`) and
fetch nothing: there is no direct mode, so the first rebuild of this image after rw-workbench-fetch-posture
turns them off until the gate deploy. A refusal from the gate is answered with its reason unchanged
(422 refused / withheld, 502 error) and nothing is stored.
The export's verification gate (P6b): `EXPORT_VISION_URL` (default `http://llama-cpp:8080/v1`, the LiteLLM
alias - any other host is refused), `EXPORT_VISION_KEY` (the export's OWN LiteLLM virtual key) and
`EXPORT_VISION_MODEL` (both blank = no vision pass), `EXPORT_VISION_TIMEOUT_MS` (120 s), `EXPORT_GATE_DPI`
(72), `EXPORT_GATE_TIMEOUT_MS` (120 s), `EXPORT_GATE_PYTHON` (`/opt/export-gate/bin/python`).
The room's scoped chat (rw-p8a3-room): `WORKBENCH_CHAT_URL` (default `http://llama-cpp:8080/v1`, the LiteLLM
alias - any other host is refused), `WORKBENCH_CHAT_KEY` (the chat's OWN LiteLLM virtual key, `workbench-chat`;
compose reads `OB_WORKBENCH_CHAT_LLM_KEY`), `WORKBENCH_CHAT_MODEL` (either blank = chat off: a chat message is
refused with one fixed message and nothing is written), `WORKBENCH_CHAT_TIMEOUT_MS` (120 s).

## Sign-in (Authentik forward-auth) (rw-identity, rw-identity2)

Shipped **inert**: with no `WORKSPACE_FORWARD_AUTH_*` set there is no sign-in, and the workspace is the
one `WORKSPACE_DEFAULT_SUB` user exactly as before. Configured, **Authentik alone signs users in and
out**: the operator's Traefik guards the research front end with Authentik's forward-auth middleware
(a *proxy provider*), so the sign-in, its session, MFA and the sign-out are Authentik's. The
workbench has no login, callback, logout, session or cookie of its own. On every request Traefik lets
through, Authentik's outpost hands Traefik the signed-in user's ID token as `X-authentik-jwt`; Traefik
copies it onto the request, the viewer's `/workbench` forwarder passes it on unchanged, and the
workbench verifies it **on every request** (`src/identity/forward_auth.ts`, with `jose`):

- **HS256 only, keyed by the proxy provider's client secret.** Authentik gives a proxy provider no
  signing key (checked in Authentik 2026.8.5: `ProxyProvider.set_oauth_defaults()` clears it on every
  save), so the token is HS256 with the provider's client secret and its JWKS is empty.
  `WORKSPACE_FORWARD_AUTH_CLIENT_SECRET` is that secret - in `OB1/docker/.env` only, never logged.
  Every other algorithm is refused before a signature is computed: `alg: none`, RS256/ES256/PS256
  (so also an RS256 header signed with the secret - the key confusion), HS384/HS512.
- **Claims:** `iss` = `WORKSPACE_FORWARD_AUTH_ISSUER` exactly, `aud` = `WORKSPACE_FORWARD_AUTH_CLIENT_ID`
  (the proxy provider's client id), `exp` required (30 s clock skew), `iat` required and not in the
  future, `sub` usable (never `service:` / `system:` / `anonymous:`). A request without a valid token
  is 401 on every user route; only `GET /workbench/auth/me` and health stay open.
- **The unsigned headers count for nothing.** `X-authentik-uid`, `-username`, `-groups`, `-email` and
  the rest are never read: identity and groups come from the verified token alone.
- **Admin** = `WORKSPACE_FORWARD_AUTH_ADMIN_GROUP` in the token's `groups`, read on every request. An
  admin removed from that group in Authentik stops being an admin on the first request whose token
  says so, and an impersonation they started ends then (recorded). **How long that takes is bounded by
  the proxy provider's *Token validity*:** the outpost keeps the claims of the ID token it got at
  sign-in until that token expires, so a removed admin keeps the old groups for at most that long. Keep
  it short (e.g. `minutes=10`), or end the user's sessions in Authentik when removing an admin.

| Route | What |
|---|---|
| `GET /workbench/auth/me` | who the request is, `mode` (`forward-auth` / `header` / `default`), `logout` = the sign-out URL (the workspace asks before it renders) |
| `POST /workbench/auth/impersonate {sub, reason}` / `.../impersonate/end` | admins only; a reason first (>= 8 letters or digits by Unicode category; nothing else counts) |
| `GET /workbench/auth/users`, `GET /workbench/auth/audit?actor&subject&action&since&limit` | admins only: whom to impersonate (users seen signed in); the audit log |

- **Identity.** `subject_sub` = the token's `sub`, `actor_sub` = the same user, except while an admin
  impersonates: then `subject_sub` is the user and `actor_sub` the admin, a banner shows it on every
  screen, and the switch plus **every request** made during it are written to `admin_audit` (actor,
  subject, reason, method, route, time) **before** the request runs - a request that cannot be
  recorded is refused (503). The impersonation is its own short-lived row keyed by the admin's subject
  (`workspace_impersonation`; it ends by itself after `WORKSPACE_IMPERSONATION_MINUTES`, default 60,
  recorded: rw-identity-harden sweeps expired ones every 30 s and on every admin request, whether or
  not that admin returns, and an end and its `admin_audit` row are one transaction). `admin_audit` is append-only: a trigger refuses UPDATE, DELETE and TRUNCATE for every
  role; the workbench's role has SELECT + INSERT only.
- **Sign out** is a link to Authentik's outpost sign-out, `WORKSPACE_FORWARD_AUTH_SIGN_OUT_URL`
  (blank = `/outpost.goauthentik.io/sign_out` on the same host, which is where Authentik serves it in
  single-application forward-auth mode).
- **Keys.** With sign-in on, `WORKSPACE_DOOR_KEY` is REQUIRED and must differ from `WORKBENCH_KEY`:
  the viewer's `/workbench` forwarder injects it for browsers (a request with it and no valid token
  gets 401); `WORKBENCH_KEY` (= `MCP_ACCESS_KEY`, what openbrain-mcp's contract tools and
  openbrain-wiki send) becomes the internal service `service:internal`, which reads shared knowledge
  but has no user front end (403 on `/workbench/documents`, `/workbench/workspace`, the admin routes).
  `WORKSPACE_SERVICE_KEYS=name=key;...` adds named services.
- **One path for the seam and the router (rw-identity2 round 6).** A `/workbench` path that further
  decoding could reshape - an encoded `%`, `/`, `\` or `.` (`%25 %2F %5C %2E`), a backslash, an
  empty, `.` or `..` segment - is answered 400 before any sign-in decision, with or without sign-in.
  rw-identity3: the seam reads the RAW request target exactly as Hono's router does (from the first
  `/` to `?`/`#`, never `new URL()`, which resolves dot segments first), a raw `;` is 400 too, and
  that one path is what the scope checks, the audit `route` and owner-scope judge.
  rw-identity-harden: a request whose `Host` (or an absolute-form target's authority) is not
  `host[:port]` - a `/`, `?`, `#`, `@`, white space or a non-numeric port, which would move where the
  router's path and query begin - is 400 before any decision too; owner-scope reads the query with
  Hono's own parse (`c.req.queries()`, as every handler does), and the audit `route` records the path
  and query as Hono reads them. A target outside `/workbench/*` never meets the seam, and no route
  matches it (404), bar the internal `/health` and `/openapi.json` (N10).
- **Only the exact open routes skip sign-in.** Without a valid token a browser reaches
  `/workbench/health` and `/workbench/auth/me` and nothing else - no prefix: `/workbench/health/<x>`
  and `/workbench/auth/me/<x>` get the full identity decision (401), so a route added under either
  later is not open by accident.
- **Errors and refusals.** An error no route answers itself is 500 `{"error":"internal"}`, except a write whose outcome is unknown (a database time-out, a lost connection: it may or may not have been saved), which is 503 with a sentence that says so - never the
  request URL, an exception message or a stack (those go to the log). A refusal a client can repeat
  at will (a refused token, `X-authentik-*` while sign-in is off) is logged the first time per reason;
  the rest of that minute is one counted line (`... N more in the last 60 s`), so a probe cannot
  flood the log and none is dropped unseen.
- **Forward-auth headers while sign-in is off = 503.** With `WORKSPACE_FORWARD_AUTH_*` blank, a
  request carrying `X-authentik-jwt` or any `X-authentik-*` header is refused 503 ("forward-auth
  is not configured") - an edge doing forward-auth in front of an unconfigured workbench would
  otherwise have every user served as `WORKSPACE_DEFAULT_SUB`.
- **The identity header cannot stand in for a sign-in.** While forward-auth is configured
  `WORKSPACE_IDENTITY_HEADER` is ignored entirely. Without sign-in it is P2b's hook, and then this
  **edge-strip rule** applies: every door in front of the workbench MUST remove any client-sent copy
  of that header (and of `WORKSPACE_IDENTITY_NAME_HEADER`) and set it itself, or any client can claim
  any subject. The viewer's forwarder drops both from every client request; a Traefik router that
  sets the header needs a headers middleware that first deletes it (`customRequestHeaders:
  {<header>: ""}`), as does any other proxy.
- **Doors.** With sign-in on, browsers must reach the workbench only through Traefik -> the viewer
  (`WIKI_VIEWER_ALLOWED_HOSTS` / `_ORIGINS` = the edge's public name). The portal Caddy's former
  `handle /workbench/*` route (it injected `MCP_ACCESS_KEY`, which with sign-in on is the internal
  service) is gone (rw-identity-harden), so nothing else forwards a browser to `/workbench`.
- **What another user (or an agent key) reads of a job** (round 4): an ALLOW-LIST - status, queue
  position, and of the result only the grounded report (synthesis, when the run found something), its
  cited sources (title, url), claims (id, text), outcome and report type; tree and events: ids, kinds,
  steps, status, time. The original prompt and everything derived from it (needs, follow-up queries,
  gaps, the failure notice, progress messages, errors, event payloads) are the owner's only - in the
  research service's reads and the workbench's session views alike. With sign-in on and
  `WORKSPACE_DEFAULT_SUB` blank, every admin read of the job views is audited.
- **Acting on a job** (round 5): steering or cancelling a research job is its owner's alone - the user
  its prompt belongs to (through Open WebUI's or the workspace's key naming them), or the service that
  started it, or (no recorded owner) WORKSPACE_DEFAULT_SUB; anyone else gets 404, as for a missing job.
  Shared knowledge never receives the verbatim prompt: the curator files the derived question (the
  planner's needs) and no span of 5+ prompt words in needs, follow-ups or prose.
- **Egress.** None: the token is verified with the configured secret, no call is made. (The in-app
  OIDC client's discovery / keys / token calls are gone.)
- **Storage.** `init-identity.sql` (slot 290): `workspace_users`, `workspace_impersonation`,
  `admin_audit`. Revert: `revert-identity.sql` (discards the audit log - export it).

### Deploy: what the operator creates (nothing here builds Authentik or Traefik)

**Authentik** (2026.8; Applications -> *Create with provider*):
1. Provider type **Proxy Provider**, mode **Forward auth (single application)**; *External host*
   `https://<the research front end's public name>`; authorization flow (implicit or explicit
   consent); **Token validity** short (e.g. `minutes=10`: it bounds how long a removed admin keeps the
   admin group, above). Under *Advanced protocol settings* the subject mode must be the **same as
   Open WebUI's provider** (default *Based on the User's hashed ID*) - otherwise one person has two
   subjects and research started from Open WebUI lands under a subject the workspace never sees.
   Copy the provider's **Client ID** (= `WORKSPACE_FORWARD_AUTH_CLIENT_ID`) and **Client Secret**
   (= `WORKSPACE_FORWARD_AUTH_CLIENT_SECRET`).
2. The application: name `Research workspace`, slug e.g. `research-workspace`; bind the users or group
   allowed in. The issuer is `https://<authentik>/application/o/<slug>/` (exactly, trailing slash) =
   `WORKSPACE_FORWARD_AUTH_ISSUER`. It must equal the token's `iss`, which Authentik builds from the
   host the outpost reaches it on: if sign-in fails with `forward-auth token refused: ... (iss)` in the
   workbench log, set the issuer to that host's form.
3. Add the application to an outpost (the embedded outpost is fine).
4. Directory -> Groups: the group (e.g. `research-admins`) whose members may impersonate =
   `WORKSPACE_FORWARD_AUTH_ADMIN_GROUP`.

**Traefik** (the dynamic config the operator keeps; the shape of Authentik's own Traefik example):

```yaml
http:
  middlewares:
    strip-identity:            # FIRST: no client may send its own identity headers
      headers:
        customRequestHeaders:
          X-authentik-jwt: ""
          X-authentik-username: ""
          X-authentik-groups: ""
          X-authentik-entitlements: ""
          X-authentik-email: ""
          X-authentik-name: ""
          X-authentik-uid: ""
          X-authentik-meta-jwks: ""
          X-authentik-meta-outpost: ""
          X-authentik-meta-provider: ""
          X-authentik-meta-app: ""
          X-authentik-meta-version: ""
          # and WORKSPACE_IDENTITY_HEADER / _NAME_HEADER if ever set
    authentik:
      forwardAuth:
        address: http://<outpost>:9000/outpost.goauthentik.io/auth/traefik
        trustForwardHeader: true
        authResponseHeaders:   # X-authentik-jwt is the one the workbench reads
          - X-authentik-jwt
          - X-authentik-username
          - X-authentik-groups
          - X-authentik-uid
  routers:
    research:
      rule: "Host(`<public name>`)"
      middlewares: [strip-identity, authentik]
      service: research-viewer      # the viewer (the plane's one front-end port), never the workbench
    research-outpost:               # the outpost's own paths: its callback and /outpost.goauthentik.io/sign_out
      rule: "Host(`<public name>`) && PathPrefix(`/outpost.goauthentik.io/`)"
      priority: 15
      service: authentik-outpost
  services:
    research-viewer:
      loadBalancer: { servers: [ { url: "http://<WIKI_VIEWER_LAN_IP>:<viewer port>" } ] }
```

The router covers the whole host - `/workbench` and the viewer pages that serve the workspace.
`authResponseHeaders` makes Traefik replace each listed header with the outpost's value; the
`strip-identity` middleware additionally deletes every client-sent `X-authentik-*` header before the
check, so a header the outpost does not answer with can never be a client's. The viewer is reached
on its plane's opt-in `<SERVICE>_LAN_IP` binding (blank as shipped = not published); never `0.0.0.0`;
this change publishes nothing new.

**`OB1/docker/.env`:** `WORKSPACE_FORWARD_AUTH_ISSUER`, `_CLIENT_ID`, `_CLIENT_SECRET` (together),
`_ADMIN_GROUP`, optional `_SIGN_OUT_URL` (blank = `/outpost.goauthentik.io/sign_out`) and
`WORKSPACE_IMPERSONATION_MINUTES`; `WORKSPACE_DOOR_KEY` (>= 16 chars, not `MCP_ACCESS_KEY`);
`WIKI_VIEWER_ALLOWED_HOSTS` / `_ORIGINS` = the public name. Any retired `WORKSPACE_OIDC_*` /
`WORKSPACE_SESSION_HOURS` value makes the workbench refuse to start - delete them.

**Verify:** through the edge, `/workbench/auth/me` = `mode: forward-auth, signed_in: true` with your
subject; direct to the viewer without Traefik = `signed_in: false`; Sign out lands on Authentik.

The lab: `contract-test/run-identity-tests.ps1` - a lab signer stands in for the outpost (the tests
mint HS256 tokens with a run-made secret: two users, two more for the sweep, admins; the real research
service image); no provider, no TLS, nothing published.

## The intake and queue panel (research-workbench P5a, rw-p5a-intake)

`/workbench/intake` serves the workspace's Intake panel: every import, add, chunking, extraction and entity
job as one job shape (`kind`, `id`, `status`, `state`, `detail.phase`, `detail.actions`, `detail.primary`), each a
state machine with ONE primary action (cancel while it waits, retry once it failed or was cancelled, open once
it ended well). Source: `src/intake/`.

| Route | What |
|---|---|
| `GET /workbench/intake/jobs?kinds=import,add,chunk,extract,entity&state=&limit=` | the panel's list |
| `GET /workbench/intake/jobs/:kind/:id` | one job; another user's is 404 |
| `POST /workbench/intake/jobs/:kind/:id/retry`, `/cancel` | its actions (409 when the phase offers neither) |
| `POST /workbench/intake/add` | a user add: JSON `{url, refinery_id \| path, content_type?}` or multipart with `file` |
| `GET /workbench/intake/content-types` | the declared three: web page, PDF, YouTube transcript |

The queues: `import` and `add` are `import_jobs` (`mode`), `chunk` the sources the chunk worker has not chunked
(`md5(content)` vs `metadata.chunked_hash`; a cancel stamps it, a retry clears the stamp), `extract` the
`source_extraction_queue` and `entity` the `entity_extraction_queue` (a cancel sets `cancelled`, which the entity
worker never claims; a retry sets `pending` with a fresh attempt count). No worker changed.

**The one add path.** The panel's general add (the title bar's "+": it names an existing refinery, the route
answers 400 with the user's refineries when none is named) and its contextual add (from a refinery: its id;
from a document: its path, whose refinery it is) and the Open WebUI inlet are the same route. A link is fetched
ONLY by the research service's proxy-bound fetch: ONE `POST <RESEARCH_URL>/intake/fetch {url}` with
`RESEARCH_WORKSPACE_KEY` (`src/intake/research_fetch.ts`; blank = a link add answers 503 and fetches nothing). A
PDF (fetched or added as a file) and a saved page go through `openbrain-extract`. The source lands HELD in the
refinery through `addHeld` - never admitted to `sources` on arrival, never a watch proposal (P5b's). A file's
bytes are kept in `import_job_payloads` until the job ends well, so a failed one is retried without re-sending it.

**Whose (07-MULTI-USER).** An import or add is its subject's (`import_jobs.owner_sub`, from the identity seam);
a job made before rw-p5a-intake, a source no import made, and every thought (the entity queue) belong to
`WORKSPACE_DEFAULT_SUB` (with sign-in and no default: an admin who is not impersonating, audited). `jobs()`'s
import rows and `GET /workbench/jobs[/:id]` follow the same rule.

**The OWUI inlet.** Open WebUI's own key in `WORKSPACE_SERVICE_KEYS` (`owui=<key>`) - and no other key - may
send `x-on-behalf-of: <Authentik subject>` on `POST /workbench/intake/add` and `GET /workbench/intake/jobs/add/:id`;
the request is then that user's (actor `service:owui`, origin `owui`). Anywhere else, or from any other key, the
header is 403. The OWUI tool is `frontend/owui/tools/research_intake.py`.

Deploy: `psql -f init-intake-queue.sql` BEFORE the new image (revert: `revert-intake-queue.sql`);
`RESEARCH_WORKSPACE_KEY` set (already, if the documents API's research client is on) and the research service
image with `POST /intake/fetch`; for the OWUI inlet, `owui=<key>` in `WORKSPACE_SERVICE_KEYS` and that key in the
tool's `service_key` valve.

### Import batches (rwr-import-batch-api, slot 794)

Many links or many files at once, landing in the person's **Library only** (no refinery, no document) with an explicit **who
sees it** (`src/batch/`, routes in `src/contracts/routes/import_batch.ts`). User-only (a service key gets 403); no MCP tool.
Another person's batch is 404 `no such batch`, exactly as a missing one.

| Route | What |
|---|---|
| `POST /workbench/intake/batch` | `{text, who_sees}`: one link to a line. A blank line is nothing; a line that is not a link is **left out** with its reason; a repeat in the paste, or a page already imported (shared, in the caller's Library, in one of the caller's ideas), is **skipped** with the existing copy linked; every other line is one import job. At most 100 links. `who_sees` is `only_me` or `everyone` and is never defaulted (400). 202 |
| `POST /workbench/intake/batch/files` | multipart: `who_sees` and one part named `files` for each file. Each file is type-checked on its own (a PDF or a saved web page): a refused file is left out with its reason and does not fail the rest. At most 20 files, 25 MiB each, 32 MiB in all (the route is on `middleware/body_limit.ts`'s upload list and the viewer's). 202 |
| `GET /workbench/intake/batches` | the caller's batches, each with its totals |
| `GET /workbench/intake/batches/{id}` | one batch: every item (its job, where it landed, the copy it was skipped for) and the totals |

A batch job is an `import_jobs` row (`mode add`, `batch_id` set, no refinery, no document), so the intake panel lists, cancels and retries
it (once) like any add; a retry is handed on to the batch runner (`src/batch/runner.ts`). A link is fetched through the search gate's
`/v1/fetch` (`WORKBENCH_GATE_URL`, `WORKBENCH_GATE_KEY`, the import route's own client) and nowhere else: not the research service's proxy
fetch, not direct (a test stubs `fetch` and fails if any request goes elsewhere; a static test finds no `fetch(` in `src/batch/`). The landing
follows who sees it: **only me** keeps the page in `library_private_items` for its owner (a table no shared reader, view or function reads; a
tombstoned address is refused as a held add is); **everyone** passes the same admission gate a research source passes before anything is
shared (the contract's admission call, then the D15 score against its floor; a gate that cannot answer refuses) and lands as a shared source
as the file import does. Slot 794 (`init-import-batch.sql`, `revert-import-batch.sql`, `check-import-batch.sql`): `import_batches`,
`import_batch_items`, `library_private_items` (RLS forced, `ob_workbench` alone) and `import_jobs.batch_id`. Lab: `contract-test/run-import-batch-tests.ps1`;
mutants: `contract-test/import-batch-mutants.txt`, `run-import-batch-mutants.ps1`.

**A place for a batch (item `rw-imports-any-place`, no migration).** `batch`, `batch/files` and an upload session's finish also take `refinery_id` (one of the
caller's ideas) or `path` (one of their documents), whatever `who_sees` is; a request without them does what it always did. A job with a place keeps
`batch_id` empty (`import_jobs_batch_landing_check`) and is found through `import_batch_items.job_id`. Everyone and passed: the shared library AND a source
there; Everyone and not passed, or Only me: held there for the person alone. A document whose idea does not exist yet gets it inside the import, once, under
a lock on its listing row (`preparedRefinery`, `src/documents/refinery.ts`, which the document's own start uses too), and only when the text is ready to be
stored, so a failed import leaves none. A finished job carries `little_text_chars` when under `LITTLE_TEXT_CHARS` characters could be read
(`src/intake/little_text.ts`; an extracted PDF's page marks do not count). A held source keeps the person's choice as
`metadata.who_sees` (`only_me` or `everyone`; the latest one; absent = never asked, to be read as `only_me`). Whatever it says, a held
source stays its owner's: no research run moves one into the shared library (the operator, 2026-12-28; `integrations/research-service/harness.ts`). Lab: `contract-test/run-any-place-tests.ps1` (`-AllLabMutants`:
`any-place-mutants.json`).
Once a job has shared its item (`import_batch_items.landed_kind = 'shared'`, written in the sharing transaction) every later failure of that job says it is in
the shared library and could not be added to the place; Retry then only tries the adding, and refuses if the shared source was retracted since
(`src/batch/after_share.ts`). `POST /workbench/intake/batch/check` answers, before a paste is sent, which of its links the shared library or the CALLER's own
items already have; it never answers about another person's item. `skip_known` on `batch` leaves those out.

#### What an import turned into and what it connected to (rwr-import-joinup; no migration)

`GET /workbench/intake/outcomes/jobs/{id}` and `GET /workbench/intake/outcomes/batches/{id}` (`src/outcome/`, routes in
`src/contracts/routes/import_outcome.ts`). User-only (`USER_ONLY`; a service key gets 403); no MCP tool; read-only. **Nothing is cached or stored**:
every figure is counted from the rows the pipeline wrote, at the moment of the read, so a changed row changes the next answer and there is nothing
to go stale (that is why the item adds no migration). Passages = `source_chunks` (shared) or `held_source_chunks` (held); claims = distinct active
`claim_sources` `states` edges of the source that the caller may see (`claimVisibleTo`, not a hidden synthesis); topics and names = `source_entities`
by entity type (topic, concept, theme are topics; every other type is a name); matched = those entities that another active shared source also
carries; other copies = the caller's own items and held sources and the active shared sources with the same address (or the same exact text).
A figure the pipeline writes no row for is `null` (an item kept as Only me is kept as text: no passages, claims, topics or names), never 0. The
quality bar is the item's decision (slot 799). Batch totals are the items' own counts added up.

Connections: an item kept as Only me, or held in an idea, connects **only to the owner's own** private items and held sources (words they share:
`src/outcome/logic.ts`, `MIN_SHARED_TERMS` / `MIN_SHARED_SHARE`); a shared item connects **only to active shared sources** (at least
`MIN_SHARED_ENTITIES` topics or names in common), never to any private item, the owner's included. Gaps: for an add into a document, the owner's open
or researching gaps of THAT document (the add's `doc_path`, or the document of the refinery it joined) whose every significant word the text carries.

Cost of a batch read (rwr-joinup-batch-speed): the owner's newest `MAX_PRIVATE_CANDIDATES + 1` other private texts (each cut to `MAX_TEXT_CHARS`) are read ONCE per batch read
(`Reads`, `candidates()` in `repo.ts`) and each is turned into words once, the first time a line needs it; a line drops itself from them. A 100-line Only-me batch
against 200+ big private items costs about 6 MB read and 300 word counts (it was ~400 MB and ~20,000, ~13 s of CPU on the event loop). The per-job read uses the
same code with its own `Reads`, so the two answers cannot drift; the response shape is unchanged (no contract change). Bounds are pinned in `outcome_test.ts`
(host) and lab case OJ7 (`BATCH_MS`, `BATCH_CHARS`).

Reader rule: only the person themselves (`readsOwn`: the subject is the actor, not impersonating, not a service, anonymous or on-behalf caller). Another
person's job or batch, a missing one, a malformed id and an administrator acting as the person all answer the one 404 `no such import`. Lab:
`contract-test/run-import-outcome-tests.ps1` (cases OJ0-OJ7 in `src/outcome/outcome_integration_test.ts`, a sign-in workbench for the act-as case,
Dredd over both routes); unit mutants `contract-test/outcome-mutants.json` + `run-outcome-mutants.py`, lab mutants `run-import-outcome-tests.ps1 -Mutant <name>`.

#### File score (rw-import-file-score, slot 799)

A file has no address, so the D15 address score cannot judge it. For a file added to **Everyone** the research service's
`POST /research/credibility/file-score` (`integrations/research-service/file-score.ts`) scores its **own content** (readable text,
structure, DOI/arXiv identifiers, references, type) against registry data (`credibility_terms.file_score`, `file_score_floor`: weights,
band edges, uplift, floor, version; the floor is never below the strictest link admission floor) and runs the research untrusted-text
screen (`injection.ts`) **fail-closed**. The workbench reads it over HTTP (`src/batch/file_score.ts`, `RESEARCH_SCORER_URL/KEY`) and
`fileVerdict` turns the answer into one outcome; anything it does not trust (unreachable, unavailable, non-finite, no floor, unknown
version, a screen that errored) is "not scored": nothing is kept or shared. **At or above the floor, clean, and matching no other
person's private or held text** (`library_text_matches_other_owner`, one boolean, `ob_workbench` only): shared. **Below the floor, or
equal to another person's private text, or flagged by the safety screen** (a match and a flag get one answer, `kept_checks`, with no score): **kept as Only me**. A file under the floor keeps the score and factors on the item
(`decision`, visible to its owner alone). An unreadable file, or one whose screen or score could not be run, is not ingested. For a file kept private,
`POST /workbench/intake/batches/{id}/items/{n}/rescore {reason}` has the scorer re-judge it with the uploader's reason in hand (only a reason
the content supports moves the score; 3 tries); at or above the floor it is promoted to the shared library. The link path is the D15 score
as before, except that a link under the floor is now kept as Only me instead of refused. Slot 799 (`init-file-score.sql`,
`revert-file-score.sql`, `check-file-score.sql`): registry rows, decision columns on `import_batch_items`, `norm_hash` and the promotion
marker on `library_private_items`, the match function. Deploy: back up, `psql -f init-file-score.sql`, `check-file-score.sql`, then the
research-service and workbench images.

#### Admin override request (rw-import-admin-override, slot 806)

A file kept as Only me for a **low score** (`reason_code kept_private`; never one kept after the checks, `kept_checks`) may be put to its
uploader by an **administrator**: `POST /workbench/auth/import-override {batch_id, position}` (`src/routes/auth.ts`; admin-only like
`/impersonate`: a non-admin user, the default subject, a header user and a service key get that route's refusal, anonymous 401; an admin who is
impersonating gets 409; the admin's own file is refused). It is a **request**: it writes only five columns of `import_batch_items`
(`override_requested_by/_at`, `override_requests`, `override_answer`, `override_answered_at`) and one `admin_audit` row (action `request`, route
`/workbench/auth/import-override`, in one transaction), and changes no score, floor, registry, screen result or file. At most 2 requests per item
(one more after a decline); a new upload is a new item. The **uploader** alone sees it, on that item (`override_request`: a fixed sentence, the title,
the file name and the whole text that would become findable; **never the administrator**) and answers with
`POST /workbench/intake/batches/{id}/items/{n}/override/accept|decline`. Accept re-runs the safety screen and the cross-owner match, then lands
that one item through the same shared landing as a re-judged file with `reason_code override` (score, floor, version and factors untouched,
requester and both times kept); a flagged file, another person's text, an empty file and a request that is not pending are **one** 409 answer (no
tell). Decline leaves it Only me. An admin acting as the uploader cannot answer (403). Both answers are audited (actor = subject = the uploader).
Another person's batch answers as a missing one (404). Slot 806 (`init-import-override.sql`, `revert-import-override.sql`,
`check-import-override.sql`): the five columns, the request CHECK and the `override` reason code; the revert drops them and turns an
override-shared item back into `cleared`. Deploy: back up, `psql -f init-import-override.sql`, `check-import-override.sql`, then the workbench image.
Tests: `src/batch/override_test.ts` (unit), `override_integration_test.ts` (`run-import-batch-tests.ps1` step 5e).


### Upload sessions (rwr-upload-sessions, slot 610)

A file above the add's own 25 MB goes up in pieces (`src/uploads/`, routes in `src/contracts/routes/uploads.ts`; the app's
client is `workbench-app/src/lib/uploads.ts`). User-only (a service key gets 403); another person's upload is 404 `no such
upload`, exactly as a missing one.

| Route | What |
|---|---|
| `POST /workbench/contract/uploads` | start: `{filename, size, sha256}`; 413 over `UPLOAD_MAX_FILE_BYTES` (500 MB), 409 when the caller's unfinished uploads would pass `UPLOAD_MAX_UNFINISHED_BYTES` (1 GB) |
| `GET /workbench/contract/uploads` | the caller's uploads, `unfinished_bytes` and the limits |
| `GET /workbench/contract/uploads/{id}` | status: `received`, `next_offset` (where to resume), `missing`, `reason` |
| `PUT /workbench/contract/uploads/{id}/pieces?offset=N` | one piece, raw bytes (`application/octet-stream`), at most `UPLOAD_MAX_PIECE_BYTES` (16 MB; the app sends 8 MB); an overlap is 409, a piece outside the file 416; the same offset and length again replaces it |
| `POST /workbench/contract/uploads/{id}/finish` | `{refinery_id \| path, content_type?}`: missing bytes 409 (stays open); size or sha256 mismatch or a damaged piece 422 (fails, pieces removed); else ONE add job (202), whose file the add reads from the session |
| `DELETE /workbench/contract/uploads/{id}` | cancel: the upload and its pieces are removed |

The bytes are files on the workbench's own volume `openbrain-uploads` (`UPLOAD_DIR=/uploads`), never in the database and
never served by any route; the rows (`upload_sessions`, `upload_session_pieces`) are readable by `ob_workbench` alone. A
finished upload's file is removed once its source is held; an upload untouched for `UPLOAD_ABANDON_HOURS` (24) is removed
with its pieces by the sweep (every `UPLOAD_SWEEP_MS`, 10 min), as is any folder on the volume that is no upload's.
Pieces still arriving are bounded (rw-upload-inflight-cap): at most `UPLOAD_MAX_INFLIGHT_SESSION` (2) per upload and `UPLOAD_MAX_INFLIGHT_PERSON` (4) per person, the
extra one refused 409 "a piece is arriving already" before any byte is written; stored plus arriving bytes may not pass the unfinished limit plus one
piece; a piece's body has `UPLOAD_PIECE_READ_MS` (120000) in all, then it is cut off (400) and its temporary file removed. A piece sent without a length (chunked) is buffered whole before the route runs, so for those the same limit is kept in `body_limit.ts`: `UPLOAD_MAX_INFLIGHT_PERSON` per person and `UPLOAD_MAX_CHUNKED_PIECES` (16) in the whole workbench as a backstop on memory; the viewer's forwarder passes a piece's `content-length` so real pieces are not chunked. The counters are in memory.
Built on rw-body-size-stall and rw-upload-store-offthread: the piece route is on `middleware/body_limit.ts`'s route list
(`UPLOAD_PIECE_ROUTES`: a piece has its own cap, `UPLOAD_MAX_PIECE_BYTES`, for `application/octet-stream` on that route only; the
owner scope's exemption and the forwarder's upload path are checked against the same list), and the join and sha256 of the pieces
at the finish run in a worker (`src/uploads/assemble_*.ts`), as an upload's save does (`util/upload_store*.ts`), so a bystander is
not held while a large file is joined (lab case U10 measures it). A piece is written to the volume as it streams in (async file
writes, nothing on the request thread beyond the byte copy).
"Unfinished" means what is parked on the volume: open and finishing uploads, and finished ones whose add job has not held its
source (their verified file waits for the add's retry until it is held or the 24 h sweep removes it). A finish whose add cannot
be written ends the upload FAILED (file removed, quota freed). A refused piece's body is read (bounded) and dropped before the
answer, so a client reads the status and reason, not a reset. The piece cap is PUT only, on the exact lower-case path.
Lab: `contract-test/run-uploads-tests.ps1`; no-lease unit check over a throwaway `--network none` Postgres with the real slot:
`contract-test/run-uploads-db-unit.ps1`. Deploy: `psql -f init-upload-sessions.sql` (after 480) BEFORE the new workbench
image, then `check-upload-sessions.sql`; the viewer and the app image carry the forwarder's piece cap. Revert: the previous
images, then `revert-upload-sessions.sql`.

## The retrieval contract (research-workbench P0)

`src/contracts/` is the typed retrieval contract every panel and MCP client reads the
knowledge base through. Zod 4 schemas registered as `@hono/zod-openapi` routes, so the routes
ARE the document: `GET /openapi.json` (bare path, internal) and `GET /workbench/openapi.json`
(behind the key gate) serve it; `src/contracts/generated/` holds the committed copy, the
generated TypeScript types and the MCP tool manifest. Routes live under
`/workbench/contract/*`; the eleven pre-contract routers are untouched.

- **The API owns record states.** Every record carries `state` (a key of the `record_states`
  registry) and `state_detail`. Sources carry their D5 lifecycle (`held | active | suppressed
  | unlinked | erased`); `evidence_only=true` omits everything that is not evidence.
- **Expansion by registration (D18).** Every enumerated kind is a registry row
  (`contract_registries` / `contract_registry_entries`, plus `content_types`); schemas type them
  as strings annotated `x-registry`. The conformance test fails on any `enum`, `const`,
  `anyOf`, `allOf` or `oneOf` in the document.
- **Reads only over MCP (D14).** openbrain-mcp registers every operation marked `x-mcp-tool`
  from `../../integrations/kubernetes-deployment/contract-tools.json` and calls these routes.
  Writes (suppress, sever, erase, admission, held sources, hidden set, settings) are HTTP only.
- **Storage** is `../init-research-contract.sql` (initdb slot 230; revert:
  `../revert-research-contract.sql`).
- **Notices**: `THIRD-PARTY-NOTICES.md` (D9 rule 5), checked at every image build.

```
deno task contract:gen      # regenerate openapi.json, types.ts, mcp-tools.json (+ the MCP copy)
deno task contract:check    # fail when any generated artifact is stale
deno test --allow-net --allow-env --allow-read src/     # unit + document tests (DB tests skip)
powershell -NoProfile -File contract-test/run-contract-tests.ps1 -Subnet <x.y.z.0/24>   # disposable DB + Dredd
powershell -NoProfile -File contract-test/evidence-gate.test.ps1   # the run's evidence gate, no Docker
```

`-Subnet` is required (a subnet outside 192.168.0.0/16 for the run's internal network). The run
stages its logs and publishes them into `-Evidence` only after the live-data guard passed for
every capture, redacted (`contract-test/evidence-gate.ps1`).

The legacy purge (`DELETE /workbench/sources/:id { confirm: true, reason_type, note? }`) is the
contract's D5 suppress: `reason_type` (a key of the `erasure_reasons` registry) is required, it
records a `suppressed` trail event, re-scores the source's claims, and `POST
/workbench/sources/:id/restore` reverses it until a gated erase.

The integration test (`src/contracts/integration_test.ts`) runs only against the disposable
database `contract-test/run-contract-tests.ps1` creates; it suppresses, severs and erases rows.

## Running sessions (research-workbench P4b)

**A person's own text is looked at before it becomes internet searches** (rw-research-text-check, `src/textcheck/`). Three doors
send one: `POST /workbench/documents/research`, `POST /workbench/contract/gaps/research` and `POST .../sessions/{id}/steer`. Each
request carries `review: { state }`: `checked` (the server looks again with its fixed rules and refuses what it finds),
`shown` (the person confirmed exactly these words) or, for a steer typed by hand, `typed`. Without it nothing starts (409
`text_not_reviewed`). `POST /workbench/text-check` answers where the private details are; it starts and stores nothing. What is
looked for, and what is not, is `src/textcheck/contract.ts`; it does not find everything. A new door takes a `Reviewed`
(`textcheck/rule.ts`), which only that rule makes.
The same research asked for again (the same person, place and words) while its run waits or works, or within 15 minutes of its start,
answers that run with `repeated: running | done` (`again_in_s`: from when it would start anew) and starts nothing; after a failed or stopped run, or later, it starts a new one.

`GET /workbench/contract/sessions` lists every running research session as one card of one shape,
whatever started it (D17): origin badge, link back to the inlet where the job carries a reference
(OWUI chat under `WORKSPACE_OWUI_BASE_URL`, shipped blank = no link; the workspace document; an idea's
refinery room; a manual job its own session; Mattermost and notebook: badge only), phase, current
artifact, waiting-on, the next steering point and the branch tree. `POST .../sessions/{id}/steer`
(with `contract` = narrow, `add_source` = add a source) and `.../cancel` go to the research service's
P4a door under `RESEARCH_WORKSPACE_KEY`, naming the seam's subject, actor and admin flag; only a
steering stage is a steering point (a due-process step is 409). Who may act: a user's job its owner;
a service's job an admin (in single-user mode `WORKSPACE_DEFAULT_SUB` counts as admin).
`.../sessions/{id}/flow` is the per-source flow with each stage's trail. The session stream adds an
`event: card` while anything in the tree is open. Another user's card carries no original prompt, inlet,
branch text, step id or per-source flow (07-MULTI-USER). Code: `src/sessions/`,
`src/contracts/routes/sessions.ts`; lab: `contract-test/run-sessions-tests.ps1`.

## References as first-class records (research-workbench P2a)

A reference is held once, in `reference_records` (`../init-references.sql`, initdb slot 240;
revert: `../revert-references.sql`, before P0's revert): the source pointer, anchor selectors
(text quote with prefix/suffix, text position, and page+quad for the content types the
`reference_selector_kinds` registry names), provenance (`user | assistant`), the pinned revision
and chunk, and a state. Notes and user documents hold its id (`reference_holders`), never a copy.
A database trigger refuses any reference without a quote, so the rule holds for every writer.

- `GET /workbench/contract/references/{id}` answers a reference record (kind `reference`, read at
  its pin) as well as a source; `POST .../references` places one, pinned at the source's current
  revision; `GET .../holders/{kind}/references?ref=` lists a holder's references by id, body-less.
- `POST .../diff-check` takes reference ids, a holder, or P0's bare pins; it returns ids,
  revisions and states only - the re-anchoring (`strpos` over the current chunks) runs inside the
  database and no chunk text crosses the wire.
- Legacy notes (`notes/`): `note-refs` and `export` read the records. The migration is
  `deno run --allow-net --allow-env --allow-read src/contracts/migrate-references.ts [--dry-run]`
  inside the container after the SQL; a note whose references the legacy reader listed
  differently is refused (exit 1) and nothing is written for it. After the migration the
  frontmatter `sources:` list is no longer read; added references live in the record.

```
powershell -NoProfile -File contract-test/run-references-tests.ps1 -Subnet <x.y.z.0/24>   # disposable P2a run (same -Subnet / evidence gate as P0)
```

## The trust panels' reads (research-workbench P3b)

The workspace's claims ledger, coverage and source quality panels read the contract (`src/contracts/routes/trust.ts`,
`repo/trust.ts`; wiring over what P3a and P4a record, nothing is scored here):

- `claims()` carries per claim `verdict` (the entailment verdict on the line it was filed from, joined by CLAIM ID:
  the latest research job whose curator filing answer `result.curator.claims.filed[]` names the claim, its
  `result.line_credibility[]` entry under the curator's dedup key; null = not judged, and always null under a
  metadata filter - research_jobs carry no metadata), `corroborations` (claim_confidence's count) and
  `contradicted_by_newer` (an active newer claim or a non-suppressed newer source contradicts it).
- `GET /workbench/contract/reports/{id}/credibility` - the report credibility roll-up (`research_jobs.metrics.credibility`)
  with the claim-kind weights it used; shared. A report with none answers `recorded: false` and says so.
- `GET /workbench/contract/sessions/{id}/coverage` and `GET /workbench/contract/documents/coverage?path=` - needs by
  status (counted, never a percent), the topic estimate beside the anchor, the hubs (the P2b hub-context computation),
  the roll-up; the signed-in user's own sessions and documents only (anyone else: 404).
- The export of a research report's page (`content/source/<synthesis id>.md`) carries a `## Report credibility`
  section at its head (`exportWithRollup`, wired in `routes/export.ts`).

```
powershell -NoProfile -File contract-test/run-trust-tests.ps1 -Subnet <x.y.z.0/24> [-Red]   # disposable P3b run + the isolation sweep
```

## Export with resolved references (research-workbench P6a)

`GET /workbench/export?path=<vault .md>&format=<key>&style=<key>[&wrap=none][&mode=copy]` renders a page with its
numbered references through pandoc 3.11 `--citeproc` and a CSL style; a PDF is typeset by Typst
0.15.1 (main face Noto Serif CJK SC, so CJK text renders). `GET /workbench/export/about` is the
attribution: the CSL project (https://citationstyles.org/), every style with its authors, pandoc's
GPL source offer.

- **Registries, not lists** (`init-export.sql`): `export_formats` (pdf, docx, md, txt - each entry
  carries pandoc's output format, the PDF engine and the page), `citation_styles` (ieee - the default,
  numbered - elsevier-vancouver, apa; each the upstream CSL file in `csl/`, unmodified, with its
  sha256 and author listing) and `reference_identifier_kinds` (doi, arxiv, pubmed, pmc, openalex:
  the pattern, the URL rules, the OpenAlex/Crossref templates). A new format, style or identifier
  kind is a row (plus its `.csl` file); no code switches on a key.
- **Resolution**: each numbered reference's source identifier (declared metadata, then its URL) is
  resolved once through the keyed OpenAlex API, Crossref's polite pool as the fallback, through the
  egress proxy (`src/export/resolver.ts`), and the CSL-JSON is cached on the reference record at its
  pinned revision (`reference_resolutions`), so later exports are deterministic offline. A source
  without an identifier is cited as the page it is. Shipped inert: no key and no mailto, no resolver.
- **Hard failure**: a dead identifier, the resolver off, a malformed identifier, a citation of a
  source that does not exist or is suppressed - the export answers 422 naming every such reference;
  nothing is rendered as text. Good resolutions of a refused export stay cached (a retry asks only
  for what failed). **Copy page** (`mode=copy`, plain text) is not an export: it never calls the
  resolver and prints an unresolved reference marked `UNRESOLVED (<reason>)` (no suppressed title).
- **The resolver's door** (`send()`): only the configured OpenAlex/Crossref origins, the key on every
  OpenAlex request and the mailto on every Crossref one, checked before sending; redirects are never
  followed (a 3xx fails the reference); a record carrying the key, the mailto or a URL with a query
  is refused; a transport failure shows a reason code (`egress: network error|timeout`), and its
  detail goes to the workbench log with the secrets masked.
- **What a note cannot do**: its title prints literally (`@`, `#set`, `$x$`, a backslash are text),
  a stray `@` never becomes a citation, raw HTML / raw TeX / `{=format}` blocks are not passed
  through (dropped from the MD, DOCX and PDF), a `javascript:` or `data:` link keeps only its text.
  A style is hashed when it is USED (a modified or missing file, or one that is a symlink or lies
  outside the style directory, answers 503 `style-integrity`); a character no installed face covers
  refuses the PDF before Typst runs (422 `glyphs`; emoji render with Noto Color Emoji).
- **The note is parsed, not pattern-matched** (rw-p6a-resolve attempt 3, `src/export/markdown.ts`):
  micromark (MIT) parses the body into a syntax tree; links, images and references with a target
  other than http(s)/mailto/relative lose the target, raw HTML and every attribute block go, text is
  written back escaped, an unsafe-scheme string in text reads `javascript[:]`. The glyph check reads
  the parsed text (code, fences, math, alt text, titles, references). The parse runs in a worker pool
  (`src/export/prepare_worker.ts`, `EXPORT_PARSE_WORKERS`, `EXPORT_PARSE_TIMEOUT_MS` 15 s).
- **Limits before pandoc** (422 `too-complex`, naming the limit): the note's size
  (`EXPORT_MAX_NOTE_BYTES`, 1 MB), bracket nesting (32), tree depth (64), list depth (16),
  emphasis delimiters and brackets per paragraph (1000 each), the parser's time; pandoc runs with
  `+RTS -N1 -M2g`, a CPU limit (prlimit) and a wall clock (`EXPORT_PANDOC_TIMEOUT_MS`, 60 s) after
  which it is killed with its children.
- **Every output is verified before it is served** (`src/export/verify.ts`, `pdf_read.ts`): the MD
  re-parsed (no unsafe target, raw node, attribute block, fenced div with attributes, raw TeX)
  and then read back by pandoc (next point), the
  DOCX unzipped (external relationships and HYPERLINK fields http(s)/mailto, no fetching field), the
  PDF parsed (URI actions http(s)/mailto, no other action, no .notdef box drawn), and every format's
  text searched for unsafe-scheme strings and the configured key or mailto (tags stripped,
  invisible characters removed): 503 `output-verification` or `credential`, never a 200. Only the
  writers this verifies (pdf through Typst, docx, markdown, plain) can be registered formats
  (503 `format` otherwise).
- **What a served MD promises** (rw-md-fence-linebreaks, `pandoc_read.ts`, `pandoc_tree.ts`): the bytes to be
  served are read by four of pandoc 3.11's readers, `markdown`, `commonmark_x`, `commonmark` and `gfm`, and none
  of them finds raw HTML or another raw block, an attribute outside a short list, or a link or image target the
  export does not allow. A reader that fails, is late or answers something unreadable refuses the export (503
  `output-verification` or `verification-budget`). The whole reading has 45 s per export (`READ_LIMIT_MS`),
  beside the credential check's 15 s. Not promised: other pandoc dialects (`markdown_strict`,
  `markdown_phpextra`, `markdown_github`) and other tools; that a page made from the file loads no remote
  http(s) image; what a program that draws formulas (MathJax, KaTeX) makes of a formula's commands.
- **The credential check's cost is bounded per process** (rw-p6a-followups, `src/export/judge_pool.ts`):
  every text an output's check judges (the MD and TXT included) is judged in a worker, never on the
  request thread; one export's check runs at a time (`VERIFY_SLOTS` 1) over one pool of at most
  `VERIFY_WORKERS` (min(8, cores - 1)) workers, and an export waits for its turn without spending its
  15 s budget (`verification-busy` 503 after `VERIFY_WAIT_MS`, 300 s). An MD export takes a turn
  even when no key or mailto is configured, because pandoc's reading runs in it; the other formats then take none.
  Peak memory of one 400 KB note's
  check: +1.17 GB for the DOCX, +1.02 GB for the PDF; concurrent exports of it peak at about the same.
  A 422 reference field that could not be judged is withheld as "could not be judged", not as carrying
  the credential. The runtime image carries no `*_test.ts` and no test oracle (`credentials_oracle.ts`);
  the test stage runs them and the build gates on it.
- **D9**: pandoc runs as a separate process over files (markdown, a JSON metadata file, a CSL-JSON
  bibliography file and the verified style in, the document out), Typst as its child; no Lua/JSON filter, no AST round trip (a finished MD export is read back by pandoc's own `markdown`, `commonmark_x`, `commonmark` and `gfm` readers and their parsed form checked before it is served: `pandoc_read.ts`, `pandoc_tree.ts`; it goes one way, out). The citekey grammar and
  CSL clean-up are ported from manubot 859dd15 (BSD-2-Clause-Patent), not run. WeasyPrint, the
  former PDF engine, is gone from the runtime image; it lives only in the image's `parity` stage,
  which renders the parity fixture through both engines (`src/export/parity_fixture.ts`).

```
powershell -NoProfile -File contract-test/run-export-tests.ps1 [-Subnet a.b.c.0/24]   # disposable P6a run (stub APIs)
```

## The export verification gate (research-workbench P6b)

A PDF export (`export_formats` row with `definition.gate: true`) is checked after it renders and BEFORE
it is served (`src/export/gate.ts`); a blocked export never leaves the workbench.

1. **Rasterise** - `pdftoppm` (poppler-utils, GPL) as a separate, unmodified program over files: one PNG
   per page. Not renderable = blocked (`unrenderable`).
2. **Structure** - `gate/structure.py` in its own Python process (`/opt/export-gate`: pikepdf MPL-2.0 and
   pdfplumber MIT, pinned by hash in `gate/requirements.txt`): fonts embedded (`font-not-embedded`), no
   glyph outside the page box (`clipped`) or the format's text area (`overflow`: a clipped or over-wide
   table), no glyphs drawn over each other (`overlapping-text`), at most 500 pages (`too-many-pages`).
3. **References - ADVISORY** (operator decision 2026-10-31, "simpler check + advisory") - the file's reference
   list against the references the export numbered: the same entries in the style's order (numbered styles by
   label, author-date by entry), each entry compared as a SKELETON with the entry citeproc renders for it
   (`src/export/biborder.ts` bibliographyEntries): NFKC, case-folded, Unicode letters and digits only (every
   hyphen variant, format character, punctuation and space dropped); equal for left-to-right text, an equal
   character multiset when the entry holds Hebrew or Arabic (the PDF's text is in visual order). A mismatch
   does NOT block: the PDF is served, the run records a `reference-mismatch` warning, the response carries
   `x-export-reference-parity: mismatch`, and the Export panel shows "reference list may differ from the panel".
   The reference panel (`GET /workbench/documents/references[?style=]`) lists one entry per source in the
   style's order, titled as the export prints it.
4. **Required sections** - registry `export_required_sections` (`init-export-gate.sql`): a research report
   (`content_type: research_synthesis`) must carry the "Report credibility" roll-up with its claim-kind
   weights (`required-section-missing`). The row, not code, names the heading P3b writes.
5. **Vision** - `src/export/vision.ts`: the page images (at most 20 per call) to a vision model through
   LiteLLM ONLY (`EXPORT_VISION_URL` must be the `llama-cpp` alias; an `*-upstream` or other host is
   `vision-misrouted`) under the export's own key (a key equal to another the workbench holds is
   `vision-key-shared`), answering `{blocking_findings, warnings}` in a strict JSON schema. Shipped inert
   (blank key or model: warning `vision-not-configured`); configured, it fails closed (`vision-unavailable`,
   `vision-unreadable`).

Every gated export is recorded for the caller's subject (`export_runs`): passed = the file is served
with `x-export-id` and kept (warnings - the advisory reference parity among them - recorded on the run);
blocked (layout, a required section, vision) = 422 `layout-gate` with the findings and warnings, no file.
`GET /workbench/exports[?path=]`, `GET /workbench/exports/:id` and `GET /workbench/exports/:id/file` read
the CALLER's runs only (owner_sub in SQL; another user's id is 404). The workspace's **Export** panel
lists my documents and my runs, exports the open document and shows a blocked export's findings.

```
powershell -NoProfile -File contract-test/run-export-gate-tests.ps1 -Subnet a.b.c.0/24 [-Red]   # disposable P6b run (vision stand-in)
```

## The research room and its scoped chat (rw-p8a3-room)

Chat IS the room (operator 2026-11-01): one per-user room store, `workspace_rooms` + `workspace_room_entries`
(`init-rooms.sql`, slot 340; revert `revert-rooms.sql`). A room is the conversation record of an idea (its
refinery; one room per idea, its owner's) or of a research session (shared knowledge: each user keeps their
own room on it). Routes, all for the identity seam's subject (another user's room is 404):
`GET /workbench/rooms`, `POST /workbench/rooms` `{subject_kind: idea|session, subject_id}` (201 made / 200
already there), `GET /workbench/rooms/:id` (subject - a session's card with its origin badge and link back,
a Mattermost thread's permalink included - the chat scope, the draft, whether chat is on, the transcript),
`PUT /workbench/rooms/:id/scope` `{enabled, sources[]}` and `POST /workbench/rooms/:id/chat` `{text}`.

- **Scope**: off = the whole knowledge database (active sources); on = only the listed sources; **on and
  empty = no context at all** (not even the question's embedding is asked for).
- **The refinery chat** (an idea's room) adds the refinery's held sources and leaves out the refinery's
  hidden sources (`refinery_hidden`, node kind `source` - the research service's rule for a refinery
  session); a hide narrows nothing outside that refinery.
- **Inference** goes to the LiteLLM alias only, under `WORKBENCH_CHAT_KEY`; the question and the answer are
  written together, the answer with the source ids and chunk indexes it was given (never their text). A
  gateway failure is a fixed 502 `chat-unavailable` (its text is logged, never answered).
- **Mattermost** is never read or written from here; a thread that started a session is that session's
  inlet. `idea_room(idea)` gives the idea's room for a dossier delivered into it (entry kind `dossier`);
  the accreting draft is the room's `draft` field.

Lab: `contract-test/run-room-tests.ps1 -Subnet <x.y.z.0/24>` (a stub gateway named `llama-cpp`, chat on /
off / misrouted, the two-user sweep).

## The ideas panel and the refinery view (rw-p8a4-ideas)

Idea edit, research now and promote are **owner-checked SQL functions** (`init-idea-functions.sql`, slot 370;
revert `revert-idea-functions.sql`) that BOTH this workbench and openbrain-mcp's `update_idea` / `research_idea`
/ `promote_idea` call: `idea_edit(idea, owner, actor, summary, title, embedding, thought)`, `idea_research(idea,
owner, actor)`, `idea_promote(idea, owner, actor, document_path)`. Another owner's idea answers `not_found`
(404 here), an archived refinery `archived` (409). The database refuses an app role (`service_role`,
`ob_app_memory`) that writes `ideas.title / summary / current_revision`, a revision after the first, or a move to
`promoted` itself (`trg_ideas_write_guard`): an edit that bypasses the functions, or a promotion the refinery
performs on its own, cannot happen.

| route | what |
|---|---|
| `POST /workbench/ideas/:id/edit` `{summary, title?}` | a new revision through `idea_edit()` (no thought row: an idea is private); identical text = `unchanged` |
| `POST /workbench/ideas/:id/research-now` | `idea_research()` (202 + the queued request's `request_id`: a private hand-back; slot 580 makes no job until the research service forms a de-personalised question); `/workbench/idea-schedule/research-now/:id` is the same call (200, `{queued, request_id}`) |
| `PUT /workbench/ideas/:id/draft` `{text}` | the accreting draft - a field on the idea's one room (`workspace_rooms.draft`) |
| `POST /workbench/documents/seed` `{idea_id}` | `create document` (P2b's seed): seeds the refinery's ONE document, then `idea_promote()` with its path |
| `POST /workbench/contract/podcasts/requests` `{..., refinery_id?}` | a podcast engaged from inside a refinery is its member (`refinery_engage()`) |

The contract's `ideas()` gains `last_session_at`, `dossier_at`, `resurfaced_at`; `idea(id)` gives `room` (the idea's
one workspace room; `thread_root` is its Mattermost inlet), `draft` (the room's field), `refinery.members.chats`,
`refinery.archived`, and per user source its `corroboration` (held: `not_run`; folded: the corroboration from the
refinery's own sources) and `found_via` (what the admission trail admitted through it). The idea refinery service
delivers each dossier into the idea's room (`idea_deliver_dossier()`, one entry per research job; an archived
idea gets nothing and no notification) and nowhere else: rw-idea-privacy stopped the post to the shared Mattermost
channel (no owner-to-Mattermost mapping exists). Slot 380 (`init-idea-privacy.sql`, revert `revert-idea-privacy.sql`)
moved the thoughts the idea doors wrote before slot 370 out of the shared corpus into `idea_thought_archive` (no app
role reads it), their revisions made private, and withholds the idea's presentation in the wiki - its leaf and every
page linking it (`idea_wiki_archive`; the next entity compile rebuilds a general linking page without the idea), with
a `wiki_pages` guard that refuses the leaf and the link (never shared wording); lab step [5j]. The wiki writer
(`recipes/_shared/wiki-pages.mjs`) learns a row a database guard withheld and leaves its file out.
Workspace panels: `ideas` (by state, archived in its own list), `idea` (the idea view = the refinery view) and
`refinery-graph` (its context graph, hide / unhide). Lab: `run-workspace-tests.ps1 -Subnet <x.y.z.0/24>` [5h], or
`-IdeasOnly` for [5h] + the two-user sweep; `-Red -IdeasOnly -BaseSha <sha>` stages the base's chain too.

**An idea's research report is private (rw-report-isolation, slot 390).** A research job run for an idea (the database's
rule, `research_job_report_owner(job)`: the idea's branch, its refinery, a revision stamped with the job, or the root
of its tree - never the job's text or its caller-named inlet) files its final report into `research_private_reports`,
never a shared `sources` row; the claims drawn from it stay shared knowledge (`synthesis_id` NULL) and the owner's link
back is `research_private_report_claims`. `idea(id)` gives the owner `report` (the latest one: text, prose, claim
count) and lists its claims in `produced.claims`; nothing else reads the table. `FOREIGN_JOB` applies the same rule,
so such a job's result is redacted for anyone but the idea's owner. The private row is one per (research key, owner,
idea): two users' alike ideas share a key, never a row. The move withholds every wiki page showing a moved report (its
leaf, a page linking it) and a guard on `wiki_pages` keeps the viewer's reconcile and the compile from writing one back.
A thread an idea job's filing named or described (the base's curator) is re-described from its remaining shared sources
only (a minted one also renamed and relabelled), its embedding cleared for `backfill-thread-embeddings.ts`.
Revert: `revert-report-isolation.sql`.

**The claims drawn from a private report are private too (rw-private-report-claims, slot 570; operator 2026-11-21).**
Slot 570 reverses 390's "the claims stay shared": a claim a private report links (whatever made the report private - the
rule keys on the report, not the job kind) moves into its owner's store, PD1's `inlet_private_claims` with its edges in
`inlet_private_claim_sources` - the one private-claim representation, read by nothing shared, so every shared read
(contract claims / search / neighbours / timeline / quality / dependence / chunk context / references, the wiki compile,
the research service's reuse and the MCP tools over them) excludes it by construction. A claim a shared synthesis also
filed stays shared ("mixed"); one with no single owner (an ownerless report, two owners) is withheld. The shared rows that
named a moved claim are archived and fixed: its edges, the contradicts edges onto shared claims, job results' claim lists
(and `claims_reused`), wiki pages carrying its text (withheld and guarded), and a private run's corroboration lines
(neutral keyed text; a guard on `source_corroborations`). `idea(id)` lists the owner's private claims through
`private_report_claims_of_idea(idea, sub)` (owner-checked; read on its own and fail-closed, so the dossier still answers
when slot 570 is absent or reverted). A guard refuses linking a shared claim to a private report. Round 2: the gap work
of a shared tree (gap / inter-hub branch questions, steers, gap events, the tree report) loses the claim's text and a
guard keeps new gap work from carrying it; the wiki match is normalised (case, whitespace, citation markers, emphasis);
the slot's functions are granted to `service_role` (so `ob_app_memory` reaches them whenever it is created) and refuse
any caller but the `ob_app_memory` login or a superuser session outside a PostgREST request; a live apply refuses
without `ob_app_memory`. A shared synthesis that restated a private-report claim stays shared (operator decision;
`count-private-report-claim-reuse.sql` counts them, read-only). Check: `check-private-report-claims.sql`; lab: `contract-test/run-private-report-claims-lab.ps1`; revert:
`revert-private-report-claims.sql` (first, before 480 / 470 / 440 / 390).

**Slot 575 narrows 570's note exemption and adds the fragment rule (rw-570-hub-note-scope; a forward slot, 570 as it ran).**
A wiki page of class `note` is a person's note when its slug is under `notes/` or it is a structured note
(`content/notebooks/<nb>/<note>`, written by `POST /workbench/notes` with its writer as the author): judged by its writer's
own claims only (A1), so an existing AI note carrying another user's sentence is kept, served and not counted. The
notebook's hub (`content/notebooks/<nb>/<nb>`) and the notebooks index keep the shared rule: withheld when they carry any
private-report claim's text, and the rows 570 skipped are withheld. A structured note quoting its writer's own
private-report sentence is refused (422, nothing written). A shared claim that a synthesis 570
moved had filed, holding a fragment of a claim that synthesis restated, moves to that claim's owner (or is withheld), with
any shared claim carrying the fragment's sentence. 570's gap guard treats a NULL kind as a non-matching kind. The check
and count scripts judge the same way. Check: `check-private-report-claims-scope.sql`; lab:
`contract-test/run-private-report-claims-scope-lab.ps1` (database only); revert: `revert-private-report-claims-scope.sql`
FIRST, then 570's. Re-run 575 after any 570 re-run. Deploy order: 575 BEFORE the new workbench image (without 575's
`private_report_claims_note_refused` the image's `POST /workbench/notes` fails closed with 503); on a 575 revert, put the
previous workbench image back first (the same 503 otherwise).

**Slot 660 keeps a withheld two-owner claim its owners' own sentence (rw-withheld-owner-view; a forward slot on 570).**
A claim 570 withheld because two users' private reports both hold it is in nobody's store, so 570's author-only check
(`private_report_claims_own_text_shows`, asked by the wiki guard and by 575's `private_report_claims_note_refused`) refused
neither owner. 660 has it read the subject's store and the withheld claims one of the subject's OWN private reports links
(`private_report_claims_withheld_of`, granted to nobody; 570 keeps a withheld claim's links): each owner's note quoting it is
refused (a structured note 422; a `notes/...` row refused by the guard), a third user's note saves exactly as a sentence
nobody holds would. A withheld claim no valid owner's report links refuses nobody. No row moves and no table is locked; no
image change. Check: `check-private-report-claims-withheld.sql`; tests: `src/inlet/private_report_claims_withheld_test.ts`,
`contract-test/run-private-report-claims-withheld-unit.ps1` (stub schema, `--network none`, no lease) and
`contract-test/run-private-report-claims-withheld-lab.ps1` (the chain, the HTTP door, the live-size rehearsal); revert:
`revert-private-report-claims-withheld.sql` FIRST, then 575's, then 570's. Re-run 660 after any 570 re-run.

**Slot 665 lists a withheld claim in its owners' claim lists (rw-claims-list-withheld; a forward slot on 570 and 660; lands after 660).**
`private_report_claims_of_idea` (the dossier's owner read, `src/contracts/repo/ideas.ts`) listed only the owner's store, so a
two-owner withheld sentence vanished from each owner's list while their report text still showed it, which told the owner that
another valid user holds it. 665 UNIONs in `private_report_claims_withheld_of(sub)` for the subject's own reports of the requested
idea, with the archived claim's confidence (570 archives the shared claim whole), so a withheld row has the same fields and the
same kind of value as a one-owner row and nothing marks it. A third user, and the owner asking for another user's idea, see
nothing of it. 570's grants, owner, SECURITY DEFINER and search_path are kept; no row moves and no table is locked; no image
change. Check: `check-private-report-claims-withheld-list.sql`; tests: `contract-test/run-private-report-claims-withheld-list-unit.ps1`
(stub schema, `--network none`, no lease) and `contract-test/run-private-report-claims-withheld-list-lab.ps1` (the chain); revert:
`revert-private-report-claims-withheld-list.sql` FIRST, then 660's. Re-run 665 after any 570 or 660 re-run.

**Existing personal data is its owner's, and private (rw-inlet-owner, plan 08 PD1, slot 440, after 430).** `init-inlet-owner.sql`
(run with `-v owner_sub=<WORKSPACE_DEFAULT_SUB>`; the subject is recorded once in `inlet_owner`) gives every thought an
owner (`thoughts.user_id`; only that column changes), moves the email-body sources (url mail.google.com) and the podcast
transcripts out of `sources` into `inlet_private_sources` (chunks: `inlet_private_source_chunks`) and the claims drawn
ONLY from them into `inlet_private_claims` (a claim also grounded on a shared source stays shared and loses only the
private link, kept in `inlet_private_claim_links`). Every research job is stripped, whoever owns it (a service-owned
digest job is read in full by everyone): a seeded tree (a job seeded with an email body, and its branches) gets a neutral
question, anchor, topic and prompt; result arrays, events (payload, trail) and seeds lose every entry naming a moved
source or a private claim, and Gmail URLs become `private-email`. The shared rows lose `gmail_id` / `gmail_thread_id` /
`gmail_labels` and Gmail URLs. Every wiki page presenting a private thought or a moved source (leaf, any link form - 430's
case-insensitive, %2F-decoded helper - or entity evidence) is withheld behind `trg_inlet_owner_wiki_guard`, which also
refuses a withheld page's text coming back nearly whole at any slug (half of its 8-word windows), marks every row it
withholds for the writer (430's `wiki_guard_mark_withheld`) and refuses a note with 430's one message. Every changed or
moved row is archived first (`inlet_owner_archive`, one batch per run; no app role reads it or the private stores).
Re-runnable: a run picks up what arrived unowned since. No 440 function executes for PostgREST's anon role
(service_role), anon, authenticated or PUBLIC. Readers: the entity-wiki compile reads shared thoughts only (`user_id`
NULL) and never builds a page from typed edges alone; wiki-service's manifest counts shared thought links only;
`match_thoughts` takes `filter.owner_scope` (`shared` or a subject) or `ob.user_id`; openbrain-mcp's thought tools read
shared rows plus the lane's subject (`thought-owner.ts`); `GET /workbench/sources/:id` gives a moved source to its owner
only (`inlet_private_source(id, sub)`, EXECUTE for ob_app_memory alone); the gmail prune deletes by owner through the view
`inlet_owner_mail` (owned by its own role, the only reader of the owner record). Lab step [5r].
Revert: `revert-inlet-owner.sql` (byte-identical; order 440, 430, 390, 380).

## The Settings panel and the settings store (rw-settings-store, plan 08 PD3)

`init-settings.sql` (slot 400; revert `revert-settings.sql`, which discards every user's settings) adds the
registry `settings_keys` (per key: tier `user` | `admin`, type, the code default, the env variable the reading
service falls back to, which service reads it, validation, editable) and the user tier `user_settings` (one row per
`owner_sub` + key, versioned). The ADMIN tier is the existing global store `contract_settings` (slot 230):
`podcast.archive_destination` is registered as an admin key whose writes go through that store's own validation.
A key of type `secret`, or one named like a credential, is refused by the table itself; a credential-shaped text
value is refused by the validation - no secret is stored here until PD4/PD5 add an encrypted store.

Services read a setting through ONE function, `public.setting_get(owner, key)`: the owner's row for a user key, the
shared row for an admin key, else NULL - and NULL means the service keeps its env value / code default, so nothing
changes until a value is stored. Readers today: the idea refinery (each idea owner's `refinery.dormancy_days` on
every pass, `refinery.resurface_max_dist` on every dossier, `refinery.brainstorm` on every brainstorm reply), the
digest (`digest.window_hours` of `DIGEST_OWNER_SUB` on every digest) and the podcast (`podcast.team` of
`PODCAST_OWNER_SUB` on every episode). `digest.send_time` and the research tuning (`research.*`, `curator.*`) are
listed read-only.

| route | what |
|---|---|
| `GET /workbench/settings` | my settings (the user tier, the seam's subject only) and `admin` (whether I see the Admin section) |
| `PUT /workbench/settings/:key` `{value, version?}` | set one of mine; an admin key is 403, a read-only key 409, a value the registry refuses 400, a stale `version` 409 |
| `DELETE /workbench/settings/:key[?version=N]` | mine back to the default. With `?version=N` it is a versioned delete: a stale N is 409, a malformed one 400. A delete is itself a version (a tombstone keeps the key's version number, so versions never go back and the next `PUT` sends that version) |
| `GET /workbench/settings/admin` | admins only: the shared settings, research tuning among them (read-only) |
| `PUT` / `DELETE /workbench/settings/admin/:key` | admins only: an editable shared setting |

No route names an owner: one user's value is never readable or writable by another. The admin decision is the
contract store's `settingsAdmin` (a signed-in member of `WORKSPACE_FORWARD_AUTH_ADMIN_GROUP`; with sign-in not
configured - the single-user mode as shipped - the default subject `WORKSPACE_DEFAULT_SUB` itself; never a service
or another header user). Settings is a user front end: a service key gets 403 (`USER_ONLY`). Lab:
`run-workspace-tests.ps1 -Subnet <x.y.z.0/24>` [5j]-[5m] (+ the e2e's ST1 and B's settings in the sweep), or
`-SettingsOnly` for those and the sweep; `-Red -SettingsOnly -BaseSha <sha>` stages the base's chain too.

### The per-user UI state keys (rwr-ui-state-keys, slot 490)

`init-ui-state.sql` (slot 490; revert `revert-ui-state.sql`) keeps four things with the account instead of the browser, as user-tier keys
of the store above: `ui.locked_document`, `ui.last_document` (a `documents/` path), `ui.start_screen` (an enum) and `library.recent` (the
Recently viewed list: the new `ref_list` type, at most 24 `{kind, id[, locked]}` items). They go in a new settings section `ui` and hold identifiers
and a screen name, never document text; they are read and written only through `/workbench/settings/:key` for the seam's subject. The slot also adds
`public.user_setting_tombstones` and `user_setting_clear()` (the versioned DELETE above), serialises `user_setting_set()` per (owner, key) with an advisory
lock, and REPLACES slot 400's `setting_problem` and `user_setting_set`. Order: forward = slot 400, a fresh DB backup, `init-ui-state.sql`, then the new
workbench image; re-run it after ANY re-run of slot 400 (400's text puts the old functions back: ref_list refused, and a versioned write of a once-deleted
key is a 409 until 490 runs). Rollback = the previous workbench image FIRST (the new one reads the tombstone table), then `revert-ui-state.sql`, then, if ever,
`revert-settings.sql`. Lab: `run-workspace-tests.ps1` step `[5j2]` (the integration test over the real workbench and database: two identities, stale
version, validation, the database guard, a trashed document) and `[5m2]` (the slot's init / revert cycle); both run under `-SettingsOnly`.

### The kept search queries (rwr-r3-memory, slot 808)

`init-kept-queries.sql` (slot 808; revert `revert-kept-queries.sql`, read-only check `check-kept-queries.sql`) keeps the last query and the recent
queries of every search or filter box with the account, never in the browser: seven user-tier keys in section `ui`, tag `only_you`, one per box
(`ui.kept_query.ctrl_k`, `.library`, `.documents`, `.podcasts`, `.imports`, `.shifting`, `.runs`), of the new `kept_query` type. A value is
`{"slots": {"general": {"q": "<last>", "recent": ["<older>", ...]}, "documents/<path>": {...}}}`: a slot is the LOCKED document's path, else
`general`; at most 4 slots, 5 recent queries a slot, 80 characters a query (the largest valid value is far under slot 400's 4096). Typed text, so
owner-only like every user key (a read of anyone else's row is a missing row), never in a log or the admin audit, a credential-shaped or invisible
query refused (400, the message never repeats the text), an empty `q` allowed (the x keeps the recent chips). RESULTS ARE NEVER STORED (no
text, id or count): the app fetches them again and keeps them in memory only. `setting_problem()` gains one branch (slot 700's text otherwise) and
there is one new function, `kept_query_problem()`; re-run the slot after any re-run of 400, 490 or 700. Rollback = the previous workbench-app
image FIRST, then `revert-kept-queries.sql` BEFORE `revert-appearance.sql`. **The scope word (rwr-search-scope, V9; slot 808 edited in place, no new slot):** the Ctrl K key's row lists `"scopes": ["document", "library", "library+mine"]` and `kept_query_problem()` then lets a slot carry ONE more field, `s`, one of those words (the Ctrl K chip last chosen in that slot; a box whose row lists no scopes, i.e. every other box, refuses an `s`); an unknown word, a non-string or any other extra key is a 400 that never repeats the word, and a value from before (no `s`) still reads and opens on the default. Live: re-run `init-kept-queries.sql` (idempotent) before the new workbench-app image. Revert of the scope alone: `revert-kept-queries-scope.sql` (strips every stored `s` with version + 1, puts the previous validator and Ctrl K row back; schema-dump compared in the lab against `contract-test/kept-queries-pre-scope.sql`). Lab: `contract-test/run-kept-queries-tests.ps1` (the integration test
`src/settings/kept_queries_integration_test.ts` K1-K9 over the real workbench and database with three identities, the planted-marker scan of the
logs and a data dump, and the slot's init x2 / revert x2 / init cycle compared with the chain without it; `-Red`, `-WbMount`, `-InitOverride` for
the mutants in `contract-test/kept-queries-mutants.json`).

### The Documents sort (rwr-docs-fid, slot 813)

`init-documents-sort.sql` (slot 813; revert `revert-documents-sort.sql`, read-only check `check-documents-sort.sql`) adds ONE user-tier key,
`ui.documents_sort` (enum `edited` | `title` | `folder`, section `ui`, tag `only_you`, unset = edited), so the Documents list's "Sort by" survives a
reload and follows the person to any browser. It adds a row and nothing else: no route, no type, no function, no schema change (slot 400's generic
enum branch judges it). The app does not list it in Settings. Forward: after 400 + 490 + 550, a fresh DB backup, `psql -f` BEFORE the new
workbench-app image. Rollback: the previous workbench-app image FIRST, then `revert-documents-sort.sql` (deletes the key, every stored value and
its tombstones). Lab: `contract-test/run-documents-sort-tests.ps1` (database only: the chain with and without 813, the check red then green,
two people, a stale version, init x2 / revert x2 / init compared with the chain without it; `-InitOverride` / `-RevertOverride` run a mutant).

### The tag on every settings key (rwr-settings-shell, slot 550)

`init-settings-tags.sql` (slot 550; revert `revert-settings-tags.sql`) adds `settings_keys.tag`: who can see a key's value - `only_you`, `on_server`
or `admin_all` (the new app's Settings screen draws it beside every setting). `cloud` ("Sent to a cloud provider") is refused by the column's CHECK on every key
until phase 9 widens it. The column is nullable on purpose (slots 400 and 490 insert keys with ON CONFLICT DO UPDATE, which a NOT NULL column would refuse
on a re-run); a key without a tag is what the catalog test (`settings_tags_integration_test.ts` T1) fails on, and the routes then report `tag: null`, which the
screen shows as "No tag", never a guess. A later slot that adds a key sets its tag in its INSERT. Slots 400 and 490 are untouched. Routes: every setting the
user and admin doors send now carries `tag`; and an admin key reached through the USER door (`PUT/DELETE /workbench/settings/:key`) answers a non-admin exactly as
a key that does not exist (404), so trying names teaches nothing (an admin is still told where to go: 403). Order: forward = slots 400 + 490, a fresh DB backup,
`init-settings-tags.sql`, then the new workbench image (it selects the column); rollback = the previous image FIRST, then `revert-settings-tags.sql`, before
`revert-ui-state.sql` / `revert-settings.sql`. Lab: `run-workspace-tests.ps1` step `[5j3]` (the tag catalog, the wire for a non-admin, two identities) and `[5m3]`
(the slot's init / revert cycle); `[5n]` and `[5m]` revert it before 490 and put it back after.

### Labels, units and limits in words (rwr-set-labels-api, slot 811)

`init-settings-labels.sql` (slot 811; revert `revert-settings-labels.sql`; check `check-settings-labels.sql`) makes the settings registry say what the screen shows.
`settings_keys` gains `unit` ("pages", "minutes", "items"), `unit_divisor` (a stored number is divided by it to show it in that unit: wall time is stored in ms, shown in
minutes, 60000) and `retired` (not listed, not writable; stored values stay for the services that read them). `validation.labels` is the words for each value (an enum
token, or a special number: dormancy 0 = "Never"); `validation.options` is the only numbers a choice accepts (Recently viewed 5/8/10/15). Every row of `GET /workbench/settings`
and `/admin` now also carries `unit`, `unit_divisor` and `limits` (the limits as one phrase: "3 to 30 minutes"). Every number key has a unit, every enum token has words, no
label or help names an env variable, a plan or a cron (`settings_labels_integration_test.ts` walks the registry). A refused value says the limits in words, whoever writes it
(`setting_limits_problem`, a trigger on `user_settings` and one on `contract_settings`): "must be 5, 8, 10 or 15 items (24 items is not allowed)". It does NOT replace
`setting_problem()`. Decisions D4 (Recently viewed default 8, options 5/8/10/15), D5 (how far out 1 or 2), D7 (dormancy 0 = never, new `research.strictness`);
`podcast.team` and `digest.send_time` retired; `podcast.default_format` carries `validation.picker`. A stored value outside the new options moves to the nearest option (the
lower on a tie: 24 -> 15, 12 -> 10, 3 steps -> 2) and the old value is kept for the revert. Order: fresh DB backup, the new idea-refinery image (it reads dormancy 0 as never),
`init-settings-labels.sql` (after 730 and 750), `check-settings-labels.sql`, then the workbench image; rollback = the previous workbench image FIRST, then the revert.
Re-run slot 811 after any re-run of 400, 700, 720, 730 or 750 (their upserts put the old text back).

### Defaults and the admin research limits (rwr-settings-defaults, slot 730)

`init-settings-defaults.sql` (slot 730; revert `revert-settings-defaults.sql`; check `check-settings-defaults.sql`) adds eight user keys (`research.default_depth`,
`research.ask_over_fetch`, `library.how_far_out`, `library.recent_size`, `library.clear_on_signout`, `library.hidden_suggestions`, `podcast.default_format`,
`podcast.episode_minutes`), a **user ceiling** (`settings_user_ceilings`: `research.ask_over_fetch` may not exceed the admin's pages-per-run limit; a trigger on
`user_settings` refuses it and names the ceiling; the user list carries the ceiling NUMBER and its phrase, never the admin key), **fixed ranges** on the thirteen
admin research / curator keys (`settings_keys.validation` min / max, enforced by a trigger on `contract_settings` whoever writes) and **presets**
(`settings_limit_groups` / `_presets` / `_preset_values`: run size small / standard / large, judgement strict / standard / open, curator careful / standard / broad).
The admin keys stay `editable = false`, so the per-key admin PUT stays closed: the only way in is `PUT /workbench/settings/admin/limits/:group {preset}` (body `{preset}`
and nothing else), which calls `settings_limits_apply(actor, group, preset)` - one transaction, every value re-judged against its range, EXECUTE for `ob_workbench` alone.
`DELETE .../limits/:group` takes the group's values away (the services use their env values again); `GET .../limits` lists the groups and the preset in force
(`custom` when the stored values match none; nothing is rewritten); `GET .../limits/log` is the **append-only `settings_admin_audit` log** (who, what, old value, new
value, the preset), written by a trigger on `contract_settings` so a change by any route or by psql is logged. Every one of these routes answers a non-admin exactly as
`/admin/<anything>` does (403, the same words). Services read a limit through `public.setting_get(NULL, key)`: openbrain-research (`limits.ts`: the nine research keys, and the
start door's ceilings) and the curator (`limits.ts`: its four keys); NULL keeps the env value. Order: forward = a fresh DB backup, `init-settings-defaults.sql` (after slots 400,
480, 490, 550), then the new workbench image, then (a gated deploy) the research and curator images; rollback = the previous images FIRST, then `revert-settings-defaults.sql`
(discards the audit log and the stored limits). Lab: `run-workspace-tests.ps1` `[5j4]` (the integration test: presets table-driven, ranges, audit log, non-admin, ceiling, two users) and
`[5m4]` (init x2 / revert x2 / init, the catalog byte-for-byte); `[5n]` and `[5m]` revert it before 550 and put it back after.

### The Library time strip's remembered span (rwr-lib-timeline, slot 807)

`init-timeline-span.sql` (slot 807; revert `revert-timeline-span.sql`; read-only check `check-timeline-span.sql`) adds ONE user-tier key, `library.timeline_span` (section `ui`, tag `only_you`, string, at most 64 characters, default `this_week`): the span the Library time strip shows, so it opens on it in any browser. The value is `this_week`, `this_month` or `custom:YYYY-MM-DD..YYYY-MM-DD`, optionally followed by `;hidden` (the strip is collapsed). It holds dates and a preset name, never text. The registry's string rules judge every write through `PUT /workbench/settings/library.timeline_span`; a trigger on `user_settings` (`trg_timeline_span_guard`, function `timeline_span_problem`) applies the span's own shape to ANY writer: a reversed range, an impossible day, a year outside 2000-2100 or an unknown preset is refused with SQLSTATE 22023 (the route answers 400 with the message). No route, table or type is added and `setting_problem()` is not replaced, so 807 does not depend on re-running 490 or 700. The key sits in section `ui`, which slot 490 owns: revert 807 BEFORE `revert-ui-state.sql` (the lab's [5m] / [5n] chains do). Forward: after 400, 490, 550 and a fresh backup, `psql -f` BEFORE the new workbench-app image (without the key the strip works and says it cannot keep the span). Lab: `contract-test/run-timeline-span-tests.ps1` (T1-T9 over a real workbench as two identities, then init x2, revert x2, forward: the schema and registry rows equal the chain without 807 after a revert, and the revert leaves no row, trigger or function behind).

### The shared Discover topics list (rw-discover-topics-speed, rw-discover-follow-r2)

`GET contract/library/topics` answers from ONE shared list per workbench process (`contracts/logic/topics_cache.ts`), at most `WORKBENCH_TOPICS_MAX_AGE_MS` old (300 000 ms = 5 minutes by default; the knob is not in any compose file yet, so a deployment runs the default). Each process holds its own list: a second replica would refresh once per replica, and a hide made through one replica would clear only that replica's list; the other would show it until the 5-minute backstop. A hide, cut-loose, erase, restore or tombstone lift made through the workbench clears the list of the process that handled it once the write has settled, whether it succeeded or failed (a commit that landed while the reply was lost still hides the source, so the clear also runs on the error path). A database read that hangs past its time limit (10 s) is abandoned, and what happens next depends on where it hangs. If the pool has already handed it a connection (a half-open one that never answers), that connection is dropped (`contracts/db.ts` `poolDb(pool, signal)`: the connection is closed, its slot goes back to the pool after at most a second even if the close stalls, the pool reconnects it when it hands it out next (if the close is still stalled after that second the pool can hand the client out half-closed, and the next borrower may get one connection error), and the abandoned transaction sends nothing more), the read rejects at once, and the next read starts one new read. If the pool has not handed a connection over yet (a connect to a paused or unreachable database), the read stays pending until it does: its slot stays marked, so no second read starts (not from a read, a background tick or a change), reads that need a fresh list fail at once with a "still pending" error, and the topics list holds ONE pool connection however long the database hangs. When that connect arrives, its connection is closed unused and the next read starts a new one. A connect that the pool never returns keeps the slot until the pool gives up or the process restarts.

## My private material (rw-owner-private-view, plan 08 PD-PV, slot 480)

The owner's own private material, which slot 440 moved out of the shared tables: their private claims, the shared
claims carrying their private link (beside those claims' shared sources), search over their moved email bodies and
podcast transcripts (text, or semantic over the kept chunk embeddings - only the QUERY is embedded), and their research
jobs seeded with private material with the original question (through PD1's `inlet_private_job`).

- Routes: `GET /workbench/contract/private/{claims, claims/{id}, sources, jobs, jobs/{id}}` (src/contracts/routes/private.ts).
  No `x-mcp-tool`: no MCP tool. `USER_ONLY`: a service key gets 403. Every answer is `Cache-Control: no-store, private`.
- Who: the identity seam's subject only, when eligible (src/identity/private_view.ts). Sign-in on: a signed-in user
  acting as themselves (an impersonating admin, an on-behalf caller, a service: the empty answer). Sign-in off (as
  shipped): the default identity `WORKSPACE_DEFAULT_SUB` - every request through the door is that user, which is why
  `auth/me` says `private_views: "default-identity"` and the workbench logs it at start-up. Run
  `check-multiuser-ready.ps1` before anyone else is given access.
- The database: the workbench logs in as `ob_workbench` (slot 480; a member of `ob_app_memory`), the ONLY role that may
  run the owner-scoped reads and PD1's two reads. `OB_WORKBENCH_DB_PASSWORD` in `OB1/docker/.env`. Re-run
  `init-owner-private-view.sql` after any 440 re-run; `check-owner-private-view-deploy.ps1` reports drift (read-only).
- Semantic search uses `PRIVATE_EMBEDDING_API_KEY` = `OB_WORKBENCH_EMBED_LLM_KEY` (the workbench-embed virtual key, no
  fallback to the MCP key); blank = 503 "search is not available" and no embedding call.
- The panel "My private material" keeps what it shows in its own state (nothing in localStorage) and has no cite,
  insert or share action.

## Cast editing: presenters, voices, teams, formats (rwr-cast-edit-api, slot 560)

A person's podcast cast, written through the contract: `GET|POST /workbench/contract/cast/{voices, presenters, teams, formats}`,
`GET|PATCH|DELETE .../{kind}/{id}` and `POST .../{presenters, teams, formats}/{id}/copy`, `GET .../{presenters, teams, formats}/{id}/share-preview` (src/contracts/routes/cast.ts; the
rules in repo/cast.ts). No `x-mcp-tool`; `USER_ONLY` (a service key gets 403; openbrain-podcast reads the model through its
own REST door).

- New presenter fields: role, focus, stance, tone, speaking style, system prompt (`system_prompt_mode` built | own), notes
  (the owner's own: never shown to anyone else, never copied) and grounded-in links (`{kind: source | topic, ref}`; a source
  is a shared source or one of the caller's own private sources). A team: up to 25 presenters in speaking order plus the
  user's seat (`user_seat`, 26 seats at most). A format: `kind`, `use_for`, `is_default` (one per owner). Every kind is a
  registry (`podcast_format_kinds`, `podcast_format_uses`, `podcast_prompt_modes`, `podcast_grounding_kinds`).
- Who: the identity seam's subject. Another user's unshared row is "no such ..." (the same 404 as a missing id, in every
  read, write and reference). Sharing (Q12): one shared pool every account sees (`scope=shared`); someone else's shared row
  is read-only (403) and `.../copy` makes the caller's own copy (`copied_from`). A row is made private; sharing is its own step (the operator's rule of 2026-11-22: a share first shows what it shares): `GET .../share-preview` lists what every account would see, what blocks it and what never is shared, and `PATCH {shared: true, share_digest}` (nothing else in the body) confirms exactly that; a missing or stale digest is 409. A presenter that links a private source
  cannot be shared until the link is removed (409 naming it); a team is shared only with every member shared, a format
  only with its team shared.
- Deletes: a presenter in a team, a voice voicing a presenter, a team with formats, episodes or render requests are
  refused (409, naming them to the owner), so existing episodes keep their cast.
- The renderer (recipes/daily-digest src/podcast presenters.ts castBlock, presenter-store.ts) reads the new fields where set
  and ignores them where not: the cast block of a team with none set is byte-identical to before (cast-fields.test.ts, the
  golden script captured before the change); on a database without slot 560 the store reads the old columns.
- Not here: a per-presenter model route. Choosing a model per task is phase J (models, keys, egress), operator-gated; the
  voice link's TTS route and the format's script route stay LiteLLM model names (a URL is refused).
- Slot 560 (`init-cast.sql`): live order = a fresh DB backup, `psql -f init-cast.sql`, then the new workbench and
  openbrain-podcast images; rollback = the previous images first, then `revert-cast.sql` (the schema dump afterwards is
  byte-identical to the one before; it discards the new fields' values). `check-cast.sql` is the read-only check. Lab:
  `contract-test/run-cast-tests.ps1` (two identities C1-C12, the marker sweep, the 560 round trip, Dredd over the cast routes).

## Lab throughput: the contract-test runners (rw-lab-throughput)

The disposable lab runners under `contract-test/` share `contract-test/lab-throughput.ps1`. Wired today:
`run-docs-lifecycle-tests.ps1`, `run-identity-tests.ps1`, `run-panels-tests.ps1`, `run-room-tests.ps1`,
`run-sessions-tests.ps1`, `run-trust-tests.ps1` and `run-workspace-tests.ps1`. The other runners keep their own builds
until they adopt it; a new runner should start from `run-docs-lifecycle-tests.ps1`.

- **The unit gate.** `WORKBENCH_TEST_GATE` defaults to `full`: the in-build `deno test` runs exactly as before, the
  image gets the label `ai-stack.lab.gate=full` and the marker `/app/.test-gate-passed`. `skipped` skips the gate. It is
  for a red-base or mutant image ONLY: the image gets the label `ai-stack.lab.gate=skipped` and the marker
  `/app/.test-gate-skipped`. Any other value fails the build. Three things refuse a skipped image. A runner refuses
  `-SkipGate` on a green or landing run, and `Assert-LabGreenImage` refuses a skipped image before a green or landing
  run uses it. The lab shim refuses any `:local` tag. `scripts/stack/ob1-deploy.ps1` refuses a skipped image after
  its build, before anything starts.
- **`-WbMount 'src/<path>=<host file>'`** mounts one mutated source file, read-only, over the lab workbench's copy. A
  mutant run then needs no build, because it reuses the green image of the same tree. The file must exist in the tree,
  must not be a test, and must differ from the original.
- **Image reuse.** Builds are tagged `<repo>:wt-tree-<tree12>-<args12>` and labelled `ai-stack.lab.tree` (the full OB1
  tree hash) and `ai-stack.lab.args` (the build-args digest). A later run on the same tree with the same arguments
  reuses the tag after checking both labels. A tag whose labels differ is rebuilt, never used. A dirty build context
  is never keyed: it builds under `:wt-<id>` as before, and so does `-NoReuse`.
- **The DB template.** The staged initdb chain is replayed once into a volume `ob1-dbtpl-<pin12>-<digest12>`. The
  volume is labelled with the OB1 pin and the chain digest, which covers the file names, their contents and the
  postgres image. Each lab clones that volume (`-NoDbTemplate` replays the chain instead). A label mismatch, or a
  missing READY marker, forces a rebuild. The lab's own slot, revert and round-trip steps run on the clone as before.
  `lab-dbtemplate.test.ps1` proves a clone's schema dump byte-identical to a replayed one.
- **The sweep, once per landing.** Developer, mutant and red runs skip the isolation sweep by default, and each says so
  on its `RUN MODE` line. `-Landing` always sweeps and refuses `-NoSweep`, `-Red`, `-Mutant`, `-WbMount` and
  `-SkipGate`. `-Sweep` opts a developer run in.
- **The build lease.** Every image build holds one slot of the ai-stack harness `build` class (`lease.ps1 -Class
  build`, 2 slots). If both are taken it waits, polling once a minute. `OB1_LAB_BUILD_LEASE=off` skips the lease. A lab
  test on prebuilt images takes `lease.ps1 -Class plane` (5 slots).
- **The cache.** Reuse tags and templates stay between runs on purpose. `contract-test/lab-cache.ps1` lists them, and
  `-Prune [-OlderThanHours N | -All]` removes them; the next run rebuilds what it needs.
- **Proofs.** `lab-throughput.test.ps1` is hermetic (no docker). `lab-image-reuse.test.ps1` and
  `lab-dbtemplate.test.ps1` use docker, with `--network none` only and labelled resources.
