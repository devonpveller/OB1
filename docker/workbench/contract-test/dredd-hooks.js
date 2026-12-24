// Dredd hooks for the retrieval contract (rw-p0-contract).
//
// 1. Only the SUCCESS example of an operation is exercisable from its example request: the
//    documented 400/404/409/422/500 shapes cannot be produced by the same request, so those
//    transactions are skipped (the Deno integration test exercises the refusals).
// 2. The calls whose backing lands in a later phase document a typed 501 not_implemented as
//    their only response; those ARE checked ("a 404 or an unschema'd stub FAILS").
// 3. The session stream is text/event-stream, which Dredd compares byte for byte with the
//    example; the live body carries real timestamps, the recorded example normalised ones, so
//    the timestamps are normalised the same way before validation. Nothing else is touched.
const hooks = require('hooks');

const ISO = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})/g;

// 4. P4b (rw-p4b-sessions): steer and cancel act through the research service, which the Dredd lab
//    does not run; contract-test/run-sessions-tests.ps1 exercises them against the real one.
const NEEDS_RESEARCH = /\/sessions\/\{id\}\/(steer|cancel)/;
// 5. rw-p8a2-cleanup: the cleanup view's WRITES (sever / erase / process-all / lift) act on the same fixture
//    rows as the D5 single-source examples (sever 44444444, erase 33333333), so whichever ran second would 409;
//    src/contracts/cleanup_integration_test.ts exercises them on rows of its own (run-workspace-tests.ps1 [5a2]).
//    One read is skipped too: GET /cleanup/actions/{id} is a per-user row the fixture does not seed (by id it
//    is the caller's own or 404). The other cleanup READS are checked here.
const CLEANUP_WRITE = /\/cleanup\/(sources\/\{id\}\/(sever|erase)|process-all|tombstones\/\{id\}\/lift|actions\/\{id\})/;

// 7. rwr-flags-api: a flag by id is a per-user row the fixture does not seed (the caller's own or 404); GET/PATCH /flags/{id}
//    are exercised by src/contracts/flags_integration_test.ts (run-flags-tests.ps1). Create and list are checked here.
const FLAG_BY_ID = /\/flags\/\{id\}/;
// rw-flag-once: POST /flags documents two answers, 201 (new) and 200 (the person's own open flag was there before). Dredd sends the same
// example body for each; the 200 one can only be true after the 201 one, so it is not a Dredd transaction: flag_once_integration_test.ts F9/F10 run it.
const isFlagAlready = (t) => !!(t && t.request && t.request.method === 'POST' && /\/workbench\/contract\/flags$/.test(String(t.request.uri || '')) &&
  String(t.expected && t.expected.statusCode) === '200');
// 8. rwr-cleanup: a dismissal by id is a per-user row the fixture does not seed (the caller's own or 404); DELETE
//    /cleanup/dismissals/{id} is exercised by src/contracts/dismissals_integration_test.ts. List and create are checked here.
const DISMISSAL_BY_ID = /\/cleanup\/dismissals\/\{id\}/;
// 8b. rwr-cleanup-scan (slot 802): a suggestion by id is a per-user row the fixture does not seed (the caller's own or 404);
//    GET /cleanup/suggestions/{id} is exercised by src/contracts/suggestions_integration_test.ts (run-cleanup-scan-tests.ps1). The list and
//    Scan again are checked here.
const SUGGESTION_BY_ID = /\/cleanup\/suggestions\/\{id\}/;
// 10. rwr-saved (slot 791): PATCH and DELETE /saved/{id} act on a saved row by id - a per-user row the fixture does not seed (the
//    caller's own or 404); src/contracts/saved_integration_test.ts exercises both. The list, favourites-by-topic, of-item and the save are checked here.
const SAVED_BY_ID = /\/saved\/\{id\}/;

// 11. rwr-data-export (slot 793): GET /data-exports/{id} and /data-exports/{id}/file act on one export job by id - a per-user row (and a zip) the
//    fixture does not seed (the caller's own or 404); src/contracts/data_export_integration_test.ts exercises both. The list and the ask are checked here.
const EXPORT_BY_ID = /\/data-exports\/\{id\}/;

// 9. rwr-doc-toplace-api (slot 630): DELETE /documents/pending-refs/{id} and POST .../{id}/place act on a queue row by id - a
//    per-user row the fixture does not seed (the caller's own or 404). The integration test (src/contracts/toplace_integration_test.ts,
//    run-toplace-tests.ps1) exercises both; the list and the add are checked here (the add names the fixture document).
const PENDING_BY_ID = /\/documents\/pending-refs\/\{id\}/;

// 6. rw-inlet-stamp (slot 470): the podcast model's fixtures belong to a real-shaped lab subject, lab-podcaster-0001 (an
//    owner is never the literal 'operator'); its operations are called as that subject through the seam's test
//    identity header (the lab workbench runs with WORKSPACE_IDENTITY_HEADER=X-Test-Sub).
// 7. rwr-research-start-api: POST /workbench/research and /research/preview act through the research service's request
//    boundary (the Dredd lab runs none); src/contracts/research_start_test.ts (fakes) and the research service's
//    start.e2e.test.ts (the real door over a lab database) exercise them.
// round 2 (tester attempt 1): exactly these two operations - POST of the two paths, matched on the request itself,
// never a future /workbench/research/... route (run-contract-tests.ps1 counts the same two in $hookSkipped)
const RESEARCH_START_URI = /^\/workbench\/research(\/preview)?(\?|$)/;
const isResearchStart = (t) => !!(t && t.request && String(t.request.method || '').toUpperCase() === 'POST' &&
  RESEARCH_START_URI.test(String(t.request.uri || '')));

// 9. rwr-doc-gaps-api (slot 650): a gap is a per-user row on the caller's own document, and 'research these' acts through the
//    research service (the Dredd lab runs none and the fixtures own no document of the Dredd identity). Only the list GET is
//    checked here; create, by-id GET/PATCH/DELETE and research are exercised by src/contracts/gaps_integration_test.ts
//    (run-gaps-tests.ps1). run-contract-tests.ps1 counts the same five skipped operations.
const GAPS_URI = /\/workbench\/contract\/gaps(\/|\?|$)/;
const GAPS_LIST = /\/workbench\/contract\/gaps(\?[^/]*)?$/;
const isGapSkipped = (t) => !!(t && t.request && GAPS_URI.test(String(t.request.uri || '')) &&
  !(String(t.request.method || '').toUpperCase() === 'GET' && GAPS_LIST.test(String(t.request.uri || ''))));

const PODCAST_MODEL = /\/(podcasts|presenters|teams|podcast-pins)(\/|$| )/;

// 8. rwr-cast-edit-api (slot 560): the cast routes' fixtures (schemas/cast.ts CX) belong to their own lab subject,
//    lab-caster-0001 (lab-caster-0002 owns the shared pool's rows the copy examples use); every /cast/ operation is
//    called as lab-caster-0001. Every one of them is checked (none is skipped): the DELETE examples remove *-del rows.
const CAST = /\/workbench\/contract\/cast\//;
// rwr-voices: the voice sample (POST /cast/voices/{id}/sample) answers a WAV that openbrain-podcast voices. Only a lab that runs the podcast
// stand-in (run-cast-tests.ps1: contract-test/stub-podcast.ts, DREDD_SAMPLE=1) checks it; every other lab has no podcast service, the route
// answers its documented 503 there, and the hooks skip it (run-contract-tests.ps1 counts that one operation in $hookSkipped).
const isSampleSkipped = (t) => process.env.DREDD_SAMPLE !== '1' && /\/cast\/voices\/\{id\}\/sample/.test(String((t && t.name) || ''));

// 7. rw-owner-private-view (slot 480): the owner's private views answer the signed-in owner only (or the configured
//    default identity while sign-in is off). The Dredd workbench has neither (no WORKSPACE_DEFAULT_SUB), so the three
//    list / search ops are checked on their (empty) 200 shape here, and the two by-id reads - an owner's row or the
//    unknown-id 404 - are skipped, like the per-user cleanup action above. run-workspace-tests.ps1 [5s]
//    (src/inlet/owner_private_view_integration_test.ts) exercises them as the owner, as other users and per identity mode.
const PRIVATE_BY_ID = /\/private\/(claims|jobs)\/\{id\}/;

// 8. rwr-podcast-audio-api: the episode audio's 206 example is the first 4 bytes of the fixture file; its request
//    asks for exactly those (the 200 transaction asks for none and gets the whole file).
const AUDIO = /\/podcasts\/\{id\}\/audio/;

// 8. rwr-idea-archive-api: archive / reopen act on an idea of the caller's own; the fixture idea bbbbbbbb-...-bbb4 is owned
//    by the lab subject lab-ideas-0001 (fixtures.sql), so these two are called as that subject; they run in document
//    order (archive, then reopen), which leaves the idea as it was.
const IDEA_REST = /\/ideas\/\{id\}\/(archive|reopen)/;

// 9. rwr-research-runs (slot 640): the runs routes act on a run of the caller's own; the fixture run f6100000-...-0001 is owned by
//    the lab subject lab-runs-0001 (fixtures.sql), so every /research/runs operation is called as that subject (archive, then
//    unarchive, in document order, leaves the run as it was). The report-as-document write is skipped: it writes a vault file the
//    Dredd lab does not mount; src/contracts/research_runs_integration_test.ts (run-research-runs-tests.ps1) exercises it.
const RUNS = /\/research\/runs/;
const RUN_DOCUMENT = /\/research\/runs\/\{id\}\/document/;

// 9. rw-settings-registry-tier: the OpenAPI examples for GET and PUT /settings/{key} show a user-tier key (the document is public and the
//    registry hides admin-tier entries from a person who is not an admin); the Dredd lab's settings registry holds only the fixture
//    key, so these two transactions are pointed back at it, and the PUT carries a destination that key accepts.
const SETTING_SHOWN = '/settings/refinery.dormancy_days';
const SETTING_FIXTURE = '/settings/podcast.archive_destination';

// 10. rwr-upload-sessions (slot 610): every upload operation is CHECKED here (fix round 2, D9: the first two rounds skipped the
//    by-id ones and the step passed with 0 transactions run). An upload by id is a per-user row the fixture does not seed, so the
//    hook below SEEDS one through the real API as the transaction's own caller and points the transaction at it: status and
//    cancel get an open upload, the piece gets an open upload and a PDF-shaped body, the finish gets a complete one and a refinery
//    of the caller's. A seed that fails FAILS its transaction (transaction.fail), it is never skipped. The non-2xx documented
//    shapes of these operations stay skipped (a request cannot make them; uploads_integration_test.ts refuses each).
const UPLOAD_EXAMPLE_ID = '5e1d0c00-0000-4000-8000-000000000001';
const UPLOAD_OP = /^\/workbench\/contract\/uploads\/\{id\}(\/(pieces|finish))? > /;

// 11. rwr-import-batch-api (slot 794): every batch operation is CHECKED. The by-id read needs a batch of the transaction's own caller, so the
//    hook below SEEDS one through the real API and points the transaction at it (a failed seed FAILS the transaction, it is never skipped);
//    the files route's multipart body is built here (Dredd has no multipart example to send). The non-2xx documented shapes stay skipped
//    (a request cannot make them; src/batch/import_batch_integration_test.ts refuses each).
const BATCH_EXAMPLE_ID = '5e1d0c00-0000-4000-8000-0000000000a1';
const BATCH_BY_ID = /^\/workbench\/intake\/batches\/\{id\} > /;
const BATCH_FILES = /^\/workbench\/intake\/batch\/files > /;
// rwr-import-joinup: the two outcome reads (GET /workbench/intake/outcomes/jobs/{id} and /batches/{id}) need a batch and a job of the transaction's own
// caller: the hook SEEDS one through the real API (a failed seed FAILS the transaction, never skips it) and points the path at it. A queued job's outcome
// is a real answer (landed none, no figure, no connection); the figures are counted from rows by outcome_integration_test.ts.
const OUTCOME_JOB_EXAMPLE_ID = '5e1d0c00-0000-4000-8000-0000000000b1';
const OUTCOME_JOB = /^\/workbench\/intake\/outcomes\/jobs\/\{id\} > /;
const OUTCOME_BATCH = /^\/workbench\/intake\/outcomes\/batches\/\{id\} > /;
// rw-import-file-score: the rescore needs a FILE kept as Only me (an Everyone file the lab's file-score stub scores 0.2), seeded the same way
const BATCH_RESCORE = /^\/workbench\/intake\/batches\/\{id\}\/items\/\{position\}\/rescore > /;
// rw-import-admin-override (slot 806): the uploader's accept and decline need a file kept as Only me WITH an administrator's request waiting. The
// request is an admin act (a signed-in administrator), so it is only seedable against a SIGN-IN workbench: the hooks mint the lab's HS256 tokens
// (DREDD_FA_SECRET / _ISSUER / _CLIENT, set by run-import-batch-tests.ps1 step 5e2 alone). Without them (the contract lab's header-mode workbench has
// no administrator) the two transactions are SKIPPED, never faked.
const BATCH_OVERRIDE = /^\/workbench\/intake\/batches\/\{id\}\/items\/\{position\}\/override\/(accept|decline) > /;
const b64u = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function mintToken(sub, name, groups) {
  const nowS = Math.floor(Date.now() / 1000);
  const data = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' })) + '.' + b64u(JSON.stringify({ iss: process.env.DREDD_FA_ISSUER, aud: process.env.DREDD_FA_CLIENT, sub, iat: nowS, exp: nowS + 3600, name, preferred_username: sub, email: sub + '@lab.invalid', groups }));
  return data + '.' + b64u(require('crypto').createHmac('sha256', process.env.DREDD_FA_SECRET).update(data).digest());
}

const headerOf = (t, n) => {
  const h = (t.request && t.request.headers) || {};
  const k = Object.keys(h).find((x) => x.toLowerCase() === n.toLowerCase());
  return k ? h[k] : undefined;
};
async function seedCall(t, method, path, body) {
  const origin = `${t.protocol || 'http:'}//${t.host}${t.port ? ':' + t.port : ''}`;
  const headers = { 'x-brain-key': headerOf(t, 'x-brain-key') || '' };
  const sub = headerOf(t, 'x-test-sub');
  if (sub) headers['x-test-sub'] = sub;
  if (typeof body === 'string') headers['content-type'] = 'application/octet-stream';
  else if (body !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(body); }
  const r = await fetch(origin + path, { method, headers, body });
  const text = await r.text();
  let json = {};
  try { json = JSON.parse(text); } catch (e) { /* not json */ }
  return { status: r.status, json, text };
}
// a PDF-shaped file of n ASCII bytes (the intake takes a PDF)
const seedPdf = (n) => '%PDF-1.4' + String.fromCharCode(10) + 'x'.repeat(n - 9);
const seedSha = (s) => require('crypto').createHash('sha256').update(s, 'latin1').digest('hex');
async function seedUpload(t, bytes) {
  const r = await seedCall(t, 'POST', '/workbench/contract/uploads', { filename: 'dredd-seed.pdf', size: bytes.length, sha256: seedSha(bytes) });
  if (r.status !== 201) throw new Error(`seed: start answered ${r.status}: ${r.text.slice(0, 200)}`);
  return r.json.id;
}
async function seedRefinery(t) {
  const made = await seedCall(t, 'POST', '/workbench/documents', { title: `dredd uploads ${Date.now()}` });
  if (made.status !== 201) throw new Error(`seed: document answered ${made.status}: ${made.text.slice(0, 200)}`);
  const path = made.json.path;
  const prop = await seedCall(t, 'POST', '/workbench/documents/property', { path, key: 'idea', value: 'dredd upload idea' });
  if (prop.status >= 300) throw new Error(`seed: property answered ${prop.status}: ${prop.text.slice(0, 200)}`);
  const st = await seedCall(t, 'POST', '/workbench/documents/refinery/start', { path });
  if (st.status >= 300) throw new Error(`seed: refinery start answered ${st.status}: ${st.text.slice(0, 200)}`);
  const s = await seedCall(t, 'GET', `/workbench/documents/state?path=${encodeURIComponent(path)}`);
  if (!(s.json.refinery && s.json.refinery.id)) throw new Error(`seed: no refinery in the document state: ${s.text.slice(0, 200)}`);
  return s.json.refinery.id;
}
async function seedUploadTransaction(t) {
  const name = String(t.name || '');
  const bytes = seedPdf(1024);
  const id = await seedUpload(t, bytes);
  if (/\/pieces > /.test(name)) {
    t.request.body = bytes;
    t.request.headers['Content-Type'] = 'application/octet-stream';
  } else if (/\/finish > /.test(name)) {
    const put = await seedCall(t, 'PUT', `/workbench/contract/uploads/${id}/pieces?offset=0`, bytes);
    if (put.status !== 200) throw new Error(`seed: piece answered ${put.status}: ${put.text.slice(0, 200)}`);
    t.request.body = JSON.stringify({ refinery_id: await seedRefinery(t) });
  }
  t.fullPath = String(t.fullPath || '').replace(UPLOAD_EXAMPLE_ID, id);
  t.request.uri = String(t.request.uri || '').replace(UPLOAD_EXAMPLE_ID, id);
}

hooks.beforeEach((transaction, done) => {
  if (RUNS.test(String(transaction.name || '')) && transaction.request && transaction.request.headers) {
    transaction.request.headers['X-Test-Sub'] = 'lab-runs-0001';
  }
  if (transaction.request && String(transaction.request.uri || '').endsWith(SETTING_SHOWN)) {
    transaction.fullPath = String(transaction.fullPath || '').replace(SETTING_SHOWN, SETTING_FIXTURE);
    transaction.request.uri = String(transaction.request.uri).replace(SETTING_SHOWN, SETTING_FIXTURE);
    if (String(transaction.request.method || '').toUpperCase() === 'PUT') {
      transaction.request.body = JSON.stringify({ value: { path: '/mounts/podcast-archive/alt' }, by: 'dredd' });
    }
  }
  if (IDEA_REST.test(String(transaction.name || '')) && transaction.request && transaction.request.headers) {
    transaction.request.headers['X-Test-Sub'] = 'lab-ideas-0001';
  }
  if (PODCAST_MODEL.test(String(transaction.name || '')) && transaction.request && transaction.request.headers) {
    transaction.request.headers['X-Test-Sub'] = 'lab-podcaster-0001';
  }
  if (AUDIO.test(String(transaction.name || '')) && String(transaction.expected && transaction.expected.statusCode) === '206') {
    transaction.request.headers['Range'] = 'bytes=0-3';
  }
  if (CAST.test(String(transaction.name || '')) && transaction.request && transaction.request.headers) {
    transaction.request.headers['X-Test-Sub'] = 'lab-caster-0001';
  }
  const code = String(transaction.expected && transaction.expected.statusCode);
  transaction.skip = !(/^2\d\d$/.test(code) || code === '501') || NEEDS_RESEARCH.test(String(transaction.name || '')) || CLEANUP_WRITE.test(String(transaction.name || '')) || FLAG_BY_ID.test(String(transaction.name || '')) || isFlagAlready(transaction) || PENDING_BY_ID.test(String(transaction.name || '')) || DISMISSAL_BY_ID.test(String(transaction.name || '')) || SUGGESTION_BY_ID.test(String(transaction.name || '')) || SAVED_BY_ID.test(String(transaction.name || '')) || EXPORT_BY_ID.test(String(transaction.name || '')) || PRIVATE_BY_ID.test(String(transaction.name || '')) || RUN_DOCUMENT.test(String(transaction.name || '')) || isResearchStart(transaction) || isGapSkipped(transaction) || isSampleSkipped(transaction);
  done();
});

// V7 landing fix 6: Dredd applies `--only` AFTER the beforeEach hooks and AFTER its check of `transaction.fail` (build/TransactionRunner.js
// executeTransaction), so a seed that fails for a transaction `--only` leaves out is still reported as a failure of that transaction. The hooks run in
// Dredd's own process, so the names given with --only are in process.argv: a seed hook does nothing for a transaction that is not selected.
const ONLY_NAMES = (() => {
  const out = [];
  const a = process.argv;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--only' && i + 1 < a.length) out.push(a[i + 1]);
    else if (a[i].startsWith('--only=')) out.push(a[i].slice('--only='.length));
  }
  return out;
})();
const notSelected = (transaction) => ONLY_NAMES.length > 0 && !ONLY_NAMES.includes(String(transaction.name || ''));

// seeds the by-id upload transactions that run (2xx); after the skip rule above, so a skipped one is never seeded
hooks.beforeEach((transaction, done) => {
  if (transaction.skip || notSelected(transaction) || !UPLOAD_OP.test(String(transaction.name || ''))) return done();
  seedUploadTransaction(transaction).then(() => done(), (e) => { transaction.fail = String(e && e.message || e); done(); });
});

// rwr-pod-pins-api (slot 810): a pin is a per-user row, so PATCH and DELETE /podcast-pins/{id} are CHECKED on a pin the hook SEEDS through the real
// API as the transaction's own caller (lab-podcaster-0001, who owns the fixture episode) and points the transaction at; a seed that fails FAILS the
// transaction, it is never skipped. After the skip rule above, so a skipped one is never seeded.
const PIN_EXAMPLE_ID = '7a000000-0000-4000-8000-000000000001';
const PIN_OP = /^\/workbench\/contract\/podcast-pins\/\{id\} > /;
const PIN_EPISODE = 'e7000000-0000-4000-8000-000000000001';
hooks.beforeEach((transaction, done) => {
  if (transaction.skip || notSelected(transaction) || !PIN_OP.test(String(transaction.name || ''))) return done();
  seedCall(transaction, 'POST', `/workbench/contract/podcasts/${PIN_EPISODE}/pins`, { position: 1.5, note: 'dredd seed' }).then((r) => {
    if (r.status !== 201) throw new Error(`seed: pin answered ${r.status}: ${r.text.slice(0, 200)}`);
    transaction.fullPath = String(transaction.fullPath || '').replace(PIN_EXAMPLE_ID, r.json.id);
    transaction.request.uri = String(transaction.request.uri || '').replace(PIN_EXAMPLE_ID, r.json.id);
  }).then(() => done(), (e) => { transaction.fail = String(e && e.message || e); done(); });
});

// seeds the batch operations that run (2xx); after the skip rule above, so a skipped one is never seeded
hooks.beforeEach((transaction, done) => {
  const name = String(transaction.name || '');
  if (transaction.skip || notSelected(transaction)) return done();
  if (BATCH_FILES.test(name)) {
    const b = 'dreddbatchboundary';
    const crlf = String.fromCharCode(13, 10);
    transaction.request.headers['Content-Type'] = 'multipart/form-data; boundary=' + b;
    transaction.request.body = ['--' + b, 'Content-Disposition: form-data; name="who_sees"', '', 'only_me',
      '--' + b, 'Content-Disposition: form-data; name="files"; filename="dredd-batch.pdf"', 'Content-Type: application/pdf', '', seedPdf(64), '--' + b + '--', ''].join(crlf);
    return done();
  }
  if (BATCH_RESCORE.test(name)) {
    const origin = `${transaction.protocol || 'http:'}//${transaction.host}${transaction.port ? ':' + transaction.port : ''}`;
    const hdr = { 'x-brain-key': headerOf(transaction, 'x-brain-key') || '' };
    const sub = headerOf(transaction, 'x-test-sub');
    if (sub) hdr['x-test-sub'] = sub;
    (async () => {
      const fd = new FormData();
      fd.append('who_sees', 'everyone');
      fd.append('files', new Blob([seedPdf(64)], { type: 'application/pdf' }), 'dredd-score-' + Date.now() + '.pdf');
      const r = await fetch(origin + '/workbench/intake/batch/files', { method: 'POST', headers: hdr, body: fd });
      const j = await r.json();
      if (r.status !== 202) throw new Error(`seed: file batch answered ${r.status}`);
      let kept = false;
      for (let i = 0; i < 60 && !kept; i++) {
        const g = await (await fetch(origin + '/workbench/intake/batches/' + j.id, { headers: hdr })).json();
        const it = (g.items || [])[0];
        kept = !!(it && it.decision && it.decision.outcome === 'kept_private');
        if (!kept) await new Promise((ok) => setTimeout(ok, 1000));
      }
      if (!kept) throw new Error('seed: the file was not kept as Only me in time');
      transaction.fullPath = String(transaction.fullPath || '').replace(BATCH_EXAMPLE_ID, j.id).replace('/items/{position}/', '/items/1/').replace(/\/items\/1\/|\/items\/\d+\//, '/items/1/');
      transaction.request.uri = String(transaction.request.uri || '').replace(BATCH_EXAMPLE_ID, j.id);
    })().then(() => done(), (e) => { transaction.fail = String(e && e.message || e); done(); });
    return;
  }
  if (BATCH_OVERRIDE.test(name)) {
    if (!process.env.DREDD_FA_SECRET) { transaction.skip = true; return done(); }
    const origin = `${transaction.protocol || 'http:'}//${transaction.host}${transaction.port ? ':' + transaction.port : ''}`;
    const door = { 'x-brain-key': headerOf(transaction, 'x-brain-key') || '' };
    const tokA = mintToken('dredd-uploader-' + Date.now(), 'Dredd Uploader', []);
    const tokC = mintToken('dredd-admin-' + Date.now(), 'Dredd Admin', ['research-admins']);
    (async () => {
      const fd = new FormData();
      fd.append('who_sees', 'everyone');
      fd.append('files', new Blob([seedPdf(64)], { type: 'application/pdf' }), 'dredd-override-' + Date.now() + '.pdf');
      const r = await fetch(origin + '/workbench/intake/batch/files', { method: 'POST', headers: { ...door, 'x-authentik-jwt': tokA }, body: fd });
      const j = await r.json();
      if (r.status !== 202) throw new Error(`seed: file batch answered ${r.status}`);
      let kept = false;
      for (let i = 0; i < 60 && !kept; i++) {
        const g = await (await fetch(origin + '/workbench/intake/batches/' + j.id, { headers: { ...door, 'x-authentik-jwt': tokA } })).json();
        const it = (g.items || [])[0];
        kept = !!(it && it.decision && it.decision.outcome === 'kept_private');
        if (!kept) await new Promise((ok) => setTimeout(ok, 1000));
      }
      if (!kept) throw new Error('seed: the file was not kept as Only me in time');
      const ask = await fetch(origin + '/workbench/auth/import-override', { method: 'POST', headers: { ...door, 'x-authentik-jwt': tokC, 'content-type': 'application/json' }, body: JSON.stringify({ batch_id: j.id, position: 1 }) });
      if (ask.status !== 200) throw new Error(`seed: the administrator's request answered ${ask.status}`);
      transaction.request.headers['x-authentik-jwt'] = tokA;
      transaction.fullPath = String(transaction.fullPath || '').replace(BATCH_EXAMPLE_ID, j.id);
      transaction.request.uri = String(transaction.request.uri || '').replace(BATCH_EXAMPLE_ID, j.id);
    })().then(() => done(), (e) => { transaction.fail = String(e && e.message || e); done(); });
    return;
  }
  if (OUTCOME_JOB.test(name) || OUTCOME_BATCH.test(name)) {
    seedCall(transaction, 'POST', '/workbench/intake/batch', { text: 'https://example.org/dredd-outcome-seed' + String.fromCharCode(10) + 'not a link', who_sees: 'only_me' }).then((r) => {
      if (r.status !== 202) throw new Error(`seed: batch answered ${r.status}: ${r.text.slice(0, 200)}`);
      const job = (r.json.items || []).find((i) => i.job);
      if (!job) throw new Error('seed: the batch made no job');
      const swap = (t) => String(t || '').replace(OUTCOME_JOB.test(name) ? OUTCOME_JOB_EXAMPLE_ID : BATCH_EXAMPLE_ID, OUTCOME_JOB.test(name) ? job.job.id : r.json.id);
      transaction.fullPath = swap(transaction.fullPath);
      transaction.request.uri = swap(transaction.request.uri);
      done();
    }).catch((e) => { transaction.fail = String(e && e.message || e); done(); });
    return;
  }
  if (!BATCH_BY_ID.test(name)) return done();
  seedCall(transaction, 'POST', '/workbench/intake/batch', { text: 'https://example.org/dredd-batch-seed' + String.fromCharCode(10) + 'not a link', who_sees: 'only_me' }).then((r) => {
    if (r.status !== 202) throw new Error(`seed: batch answered ${r.status}: ${r.text.slice(0, 200)}`);
    transaction.fullPath = String(transaction.fullPath || '').replace(BATCH_EXAMPLE_ID, r.json.id);
    transaction.request.uri = String(transaction.request.uri || '').replace(BATCH_EXAMPLE_ID, r.json.id);
    done();
  }).catch((e) => { transaction.fail = String(e && e.message || e); done(); });
});

hooks.beforeEachValidation((transaction, done) => {
  const type = (transaction.real && transaction.real.headers && transaction.real.headers['content-type']) || '';
  if (type.indexOf('text/event-stream') === 0 && typeof transaction.real.body === 'string') {
    transaction.real.body = transaction.real.body.replace(ISO, '2026-10-17T12:00:00.000Z');
  }
  done();
});
