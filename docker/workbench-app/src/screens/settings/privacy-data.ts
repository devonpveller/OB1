// Settings > Privacy defaults (rwr-set-account-privacy): the words of the privacy stance, and what each one rests on.
// Principle (operator, 2026-12-22): on this screen a false promise is worse than a missing one. A sentence is here only when a TEST of the behaviour
// (a server test that exists and runs, an app test, or a configuration check the drift test parses) backs it, and a sentence that depends on a setting
// (sign-in) either follows that setting (`Mode`) or names the condition. test/settings-privacy-drift.test.ts verifies every proof below: the named
// test is declared in the named file, the named check holds its assertion, each configuration holds in the compose files. All the text of the
// pane is in this file, in one place: change a sentence here, and the test that pins the exact words (test/settings-account-privacy.test.tsx) and the
// findings table change with it.
export type Mode = "on" | "off" | "header" | "unknown"; // workbench sign-in, from GET /auth/me (the Account pane's read): on; off (one default identity); off with a header naming the person; not readable
export type Proof =
  | { kind: "deno"; file: string; name: string }     // `Deno.test(<name>` is declared in this file (relative to OB1/docker; "root:" = the repo root)
  | { kind: "py"; file: string; name: string }       // `def <name>(` is declared in this file
  | { kind: "sql"; file: string; has: string }       // a read-only SQL check script that holds this assertion text
  | { kind: "text"; file: string; has: string }      // a configuration file that holds this exact line
  | { kind: "vitest"; file: string; name: string }   // `it("<name>` or `describe("<name>` in an app test file ("app:" = relative to the app)
  | { kind: "env"; file: string; service: string; key: string; equals: string }       // a compose service's environment value, parsed
  | { kind: "net"; file: string; name: string }                                       // a top-level network declared `internal: true`
  | { kind: "svcnets"; file: string; service: string; only: string[] }                // a service's networks are exactly these
  | { kind: "absent"; dir: string; pattern: string; except: string[]; only?: string }; // no source file under `dir` (whose name matches `only`, outside `except`) matches this pattern: "no screen does X", "no model call here"

const DEC = "workbench/src/identity/identity_integration_test.ts";
const C1: Proof = { kind: "deno", file: DEC, name: "C1 two signed-in users: each sees only their own documents; shared knowledge alike" };
const C3: Proof = { kind: "deno", file: DEC, name: "C3 an admin impersonates only after a reason; subject = the user, actor = the admin; every request audited; retrievable; append-only" };
const C5: Proof = { kind: "deno", file: DEC, name: "C5 a workbench with no WORKSPACE_FORWARD_AUTH_* behaves as before: one default identity, no sign-in" };
const OWNER_VIEW: Proof[] = [
  { kind: "deno", file: "workbench/src/inlet/owner_private_view_integration_test.ts", name: "2.1-2.4 B gets nothing of A's - lists, ids, words, subject hints - and sees B's own rows" },
  { kind: "deno", file: "workbench/src/inlet/owner_private_view_integration_test.ts", name: "2.5 C (an admin, not the owner) gets nothing of A's; C impersonating A gets the same as B, every request audited (D2)" },
];
const SIGNIN_OFF_VIEW: Proof = { kind: "deno", file: "workbench/src/inlet/owner_private_view_integration_test.ts", name: "9.1a-d sign-in off: the default identity is A and sees A's rows; a subject hint changes nothing; a header identity gets the empty shape" };
// "A private run of an idea": the report of an idea's private run is its owner's alone. Proven by tests that run the REAL rule, not an answer made up for it:
//  1. the research service's own boundary (boundary.ts), the database faked as that service's tests do: an idea that cannot pass the check is queued as a private ("personal") run;
//  2. the database function that decides who may read a report (research_job_report_owner, slots 390/420/796), in a lab database carrying the whole initdb chain:
//     a personal run's report names its owner; a derived run's names nobody (shared); an idea's own job names the idea's owner.
// The e2e files run only against a lab database (runners: run-boundary-e2e.ps1, run-boundary-ideas-lab.ps1, run-personal-reports-lab.ps1); the drift test proves they exist as
// named, the findings record when each was run.
const PRIVATE_RUN: Proof[] = [
  { kind: "deno", file: "root:OB1/integrations/research-service/boundary-ideas.test.ts", name: "drain, HOSTILE model, no link (rw-idea-topics-first): no topic passes -> the PRIVATE run, in one transaction; NO derived job; nothing of the idea in the verdict or the log" },
  { kind: "deno", file: "root:OB1/integrations/research-service/boundary-ideas.e2e.test.ts", name: "D. the drain, the owner's review, run privately, the delivery - and THE SWEEP (hostile proposer, markers in every field)" },
  { kind: "deno", file: "root:OB1/integrations/research-service/personal-reports.e2e.test.ts", name: "ruled: P1-P4 a personal run's report is its owner's alone (rule, reads, the curator's hand-off); a direct run's stays shared" },
  { kind: "deno", file: "root:OB1/integrations/research-service/boundary.e2e.test.ts", name: "B. a derived job idea_revisions points at has no report owner; an unclassified idea job keeps its private report" },
];
const COMPOSE = "docker-compose.yml";
const GW_INTERNAL: Proof[] = [
  { kind: "net", file: "root:docker-compose.yml", name: "llm-net" },
  { kind: "net", file: "root:inference/docker-compose.yml", name: "llm-backend-net" },
  { kind: "svcnets", file: "root:inference/compose/gateway.yml", service: "llm-gateway", only: ["llm-net", "llm-backend-net"] },
];
const CHAT = "workbench/src/rooms/chat_test.ts";
const CHAT_HOST: Proof = { kind: "deno", file: CHAT, name: "R5 chat config: any host but the gateway alias is refused - an upstream, an IP, another service, credentials" };
const CHAT_ALIAS: Proof = { kind: "deno", file: CHAT, name: "R5 chat config: on = the LiteLLM alias http://llama-cpp:8080/v1 by default" };
const CHAT_SENDS: Proof = { kind: "deno", file: CHAT, name: "R5 chat request: POST <alias>/chat/completions, the chat's own bearer, no redirect, the context in the system turn" };
const CTX_EMBEDS: Proof = { kind: "deno", file: CHAT, name: "related items are found by the search model: the question goes to the embedder and the vector it returns is what the database is asked with" };
// the words that betray a model or network call in server code (spelled in two parts: the app's own scan for network calls in app sources reads this file too)
const NO_MODEL_CALL = "fe" + "tch\\(|embed|llama|chatCall|openai|completion";
const RS = "root:OB1/integrations/research-service/";
const ATTENTION = "workbench/src/contracts/attention_test.ts";

// a text with line breaks ("\n") is shown as separate lines (a list for a screen reader): no cell is a paragraph of more than about 40 words
export type Sentence = { id: string; text: string | Record<Mode, string>; proof: Proof[] };
const S = (id: string, text: Sentence["text"], proof: Proof[]): Sentence => ({ id, text, proof });

// "Items that are yours" is said four ways: what holds depends on sign-in.
const YOURS = "Items that are yours: your documents, what you bring in from your own accounts, and research from an idea that ran privately.";
export const CARDS: { id: "private" | "shared" | "cloud"; tag: "only_you" | "on_server" | "cloud"; title: string; s: Sentence }[] = [
  { id: "private", tag: "only_you", title: "Private", s: S("card-private", {
    on: `${YOURS}\nOther signed-in people are not shown them. An admin can act as you after giving a reason, and each request made that way is logged.`,
    off: `${YOURS}\nWorkbench sign-in is off, so everyone who opens this workbench is treated as the same person and sees the same things.`,
    header: `${YOURS}\nWorkbench sign-in is off and who you are comes from a header set in front of the workbench, so whether other people are shown them depends on that.`,
    unknown: `${YOURS}\nWhether other people are shown them depends on sign-in, and whether it is on could not be read here.`,
  }, [C1, C3, C5, ...OWNER_VIEW, SIGNIN_OFF_VIEW, ...PRIVATE_RUN]) },
  { id: "shared", tag: "on_server", title: "Shared", s: S("card-shared",
    "Knowledge everyone who uses this workbench can read, such as research results from shared runs and the shared claims in the Library. Research from an idea that ran privately is not part of it.",
    [C1, ...PRIVATE_RUN]) },
  { id: "cloud", tag: "cloud", title: "Can reach a cloud provider", s: S("card-cloud",
    "Items marked for the cloud can be read by cloud tools connected to this server, such as Claude Code or ChatGPT.\nWorkbench items without that mark are not given to them.\nNo screen in this workbench lets you set that mark yet.\nThe workbench's own models are reached through one door on this server, the model gateway. It has no route to the internet.",
    [
      { kind: "py", file: "root:openbrain-gateway/test_openbrain_gateway_contract_tools.py", name: "test_a_contract_call_carries_the_forced_cloud_filter" },
      { kind: "py", file: "root:openbrain-gateway/test_openbrain_gateway_contract_tools.py", name: "test_every_cloud_door_contract_tool_carries_metadata_filter" },
      { kind: "py", file: "root:openbrain-gateway/test_openbrain_gateway_contract_tools.py", name: "test_contract_tools_can_be_switched_off" },
      { kind: "env", file: COMPOSE, service: "openbrain-ops-gateway", key: "GATEWAY_CONTRACT_TOOLS", equals: "" }, // the second door serves no workbench items
      { kind: "absent", dir: "app:src", pattern: "share[-_]preview|share_digest", except: ["screens/settings/"] }, // no screen calls the share step that sets the mark
      ...GW_INTERNAL, CHAT_ALIAS,
    ]) },
];

export const STANCE: { where: string; uses: Sentence; priv: Sentence | Sentence[] }[] = [
  { where: "Chat",
    uses: S("chat-uses", "A model on this server; the chat refuses any other address.", [CHAT_HOST, CHAT_ALIAS, ...GW_INTERNAL]),
    priv: S("chat-priv", "The text of a chat, private or not, is sent to that model. Finding related items uses the search model below.", [CHAT_HOST, CHAT_SENDS, CTX_EMBEDS]) },
  { where: "Research",
    uses: S("research-uses", "Models on this server for planning and writing. Web searches and page visits go out through this server's own search service and a VPN, unless whoever runs this server has changed that.", [
      { kind: "env", file: COMPOSE, service: "openbrain-research", key: "CHAT_API_BASE", equals: "http://llama-cpp:8080/v1" },
      { kind: "env", file: COMPOSE, service: "openbrain-research", key: "SEARCH_API_BASE", equals: "${RESEARCH_SEARCH_API_BASE:-http://gateway:8080}" },
      { kind: "env", file: COMPOSE, service: "openbrain-research", key: "FETCH_PROXY_URL", equals: "${RESEARCH_FETCH_PROXY_URL:-http://vpn:8888}" },
      { kind: "text", file: "root:search/searxng/settings.yml", has: "      - http://vpn:8888" }, // the search service's own engine queries leave through the VPN proxy
      ...GW_INTERNAL,
    ]),
    // Said on the cautious side: where a rule has exceptions, a line states the case in which an exception can only be better for the person.
    // rw-research-text-check will change the second line (what is checked); each line is its own sentence so it can be replaced alone.
    priv: [
      S("research-priv-public", "Treat what you send as public. It can become searches on the internet, and links in it can be opened.", [
        { kind: "deno", file: RS + "harness-query.test.ts", name: "the model decomposes the question: its own queries are searched" },
        { kind: "deno", file: RS + "harness-query.test.ts", name: "the model cannot decompose the question: the first words of the selected text are searched on the web" },
        { kind: "deno", file: RS + "boundary-topics.test.ts", name: "topics first, WITH a public link: the link-title template is kept (first), topics fill the rest up to the cap" },
        { kind: "deno", file: RS + "boundary-ideas.test.ts", name: "drain, HOSTILE proposer, a public link: the template decides; the derived insert carries NO marker in any column" },
      ]),
      S("research-priv-checked", "Start research and Ideas first check the question for names, email addresses, phone numbers and the like. Other text you send to research is not checked.", [
        { kind: "deno", file: RS + "boundary-topics.test.ts", name: "topicGate REFUSES: sentences, 4-grams of the note, names, emails, phones, addresses, handles, URL paths, numbers, deny tokens, invented words" },
        { kind: "deno", file: RS + "boundary-topics.test.ts", name: "step 2: a model question that fails the gate falls back to the frame question about the topic (still gated)" },
        { kind: "deno", file: RS + "boundary-ideas.test.ts", name: "drain, HOSTILE model, no link (rw-idea-topics-first): no topic passes -> the PRIVATE run, in one transaction; NO derived job; nothing of the idea in the verdict or the log" },
        { kind: "vitest", file: "app:test/doc-editor.test.tsx", name: "is off with nothing selected; with a selection it queues the document's own research route with the selected words" },
      ]),
      S("research-priv-report", "Expect everyone who uses this workbench to be able to read the report. A private run of an idea is the exception.", PRIVATE_RUN),
    ] },
  { where: "Podcasts",
    uses: S("podcasts-uses", "Scripts are written by a model on this server.", [
      { kind: "env", file: "docker-compose.scheduled.yml", service: "openbrain-podcast", key: "CHAT_API_BASE", equals: "http://llama-cpp:8080/v1" }, ...GW_INTERNAL,
    ]),
    priv: S("podcasts-priv", "Not covered on this page yet.", []) },
  { where: "Search (embeddings)",
    uses: S("embed-uses", "To find related items, text is turned into numbers by a model on this server.", [
      { kind: "env", file: COMPOSE, service: "openbrain-workbench", key: "EMBEDDING_API_BASE", equals: "http://llama-cpp-embed:8080/v1" }, ...GW_INTERNAL,
    ]),
    priv: S("embed-priv", {
      on: "With sign-in on, searches over your own items are scoped to you.",
      off: "Sign-in is off, so searches are not scoped by person.",
      header: "Sign-in is off and who you are comes from a header, so whether searches are scoped to you depends on that.",
      unknown: "Whether searches are scoped to you depends on sign-in, which could not be read here.",
    }, [OWNER_VIEW[0], C1, C5, SIGNIN_OFF_VIEW]) },
  { where: "Insights",
    uses: S("insights-uses", "Worked out on this server from what you do and keep in the workbench, and from the shared library.", [
      { kind: "deno", file: "workbench/src/contracts/insights_test.ts", name: "I2: points are recomputable from the counts: the weights are fixed and every kind has one" },
      { kind: "deno", file: "workbench/src/contracts/insights_test.ts", name: "I5: every statement over the attention tables is for the caller's own rows" },
      { kind: "deno", file: "workbench/src/contracts/insights_integration_test.ts", name: "N1: every number traces to event rows: points and per-kind counts recomputed from the rows match" },
      { kind: "deno", file: "workbench/src/contracts/insights_integration_test.ts", name: "N10: the library in numbers: the caller's own counts, the same shared totals for both" },
    ]),
    priv: S("insights-priv", "No model is used for it.", [
      { kind: "deno", file: ATTENTION, name: "A11: no model-call code reads the attention tables (static check over ALL of OB1 wh" },
      { kind: "deno", file: ATTENTION, name: "A11b: the scan finds a planted reader in ANOTHER OB1 service, and skips tests and l" },
      // the rest of what Insights reads: no model call, no network call, no embedding in the modules it is made of (the header of insights_b.ts says "no model, no write, no free text")
      { kind: "absent", dir: "workbench/src/contracts", pattern: NO_MODEL_CALL, except: [], only: "^(insights|insights_b|attention|research_runs|library|inlets|scope|db|registry)\\.ts$" },
    ]) },
];

// The row after the table. It is a statement about how the stack is wired, not a setting: nothing here can be switched, and it says so (no lock, no "always").
export const WIRED = {
  label: "The models are behind the model gateway on this server",
  s: S("wired-help", "The models this workbench uses are reached through the model gateway on this server, which has no route to the internet.\nThis is how the stack is wired, not a setting you can change.", [...GW_INTERNAL, CHAT_ALIAS]),
  chip: "Not a setting",
};

export const YOUR_DATA = {
  label: "Your data",
  s: S("your-data", "Your data lists the kinds of thing an export holds and your past exports, and lets you make a copy. It does not list each item, and not all of your data is included yet.", [
    { kind: "vitest", file: "app:test/your-data.test.tsx", name: "lists the kinds it holds today and says more is coming, so 'all of mine' is not overstated" },
  ]),
  link: "Open Your data",
};

/** every sentence of the pane, for the drift test and the exact-words test */
export function allSentences(): Sentence[] {
  return [...CARDS.map((c) => c.s), ...STANCE.flatMap((r) => [r.uses, ...(Array.isArray(r.priv) ? r.priv : [r.priv])]), WIRED.s, YOUR_DATA.s];
}
export const textOf = (s: Sentence, m: Mode): string => (typeof s.text === "string" ? s.text : s.text[m]);

// Every place that sends text to the research service from this workbench's screens, and what happens to it (the rule the Research row states). A new
// caller (a screen's call to a research route) fails the drift test until it is added here AND the Research row says what happens to its text.
export const RESEARCH_SCREEN_CALLERS: { file: string; route: string; how: "checked" | "as-is" | "no text" }[] = [
  { file: "screens/research-start/start-data.ts", route: "/workbench/research", how: "checked" },        // Start research: the request boundary forms the question; the preview shows it
  { file: "screens/ideas/ideas-data.ts", route: "research-now", how: "checked" },                        // an idea: the research service forms the question from the idea (gated)
  { file: "screens/document-editor/editor-data.ts", route: "/workbench/documents/research", how: "as-is" }, // selected text
  { file: "screens/document-editor/coverage-data.ts", route: "/workbench/contract/gaps/research", how: "as-is" }, // the ticked gaps
  { file: "screens/research/runs-data.ts", route: "/steer", how: "as-is" },                             // steer a run, a follow-up, "Use this: steer" in a chat
  { file: "screens/research/runs-data.ts", route: "/workbench/contract/research/runs", how: "no text" }, // the base of the run routes below (reads, and the paths of the calls below)
  { file: "screens/research/runs-data.ts", route: "/cancel", how: "no text" },
  { file: "screens/research/runs-data.ts", route: "/archive", how: "no text" },
  { file: "screens/research/runs-data.ts", route: "/unarchive", how: "no text" },
  { file: "screens/research/runs-data.ts", route: "/document", how: "no text" },
  { file: "screens/research-start/start-data.ts", route: "/workbench/research/preview", how: "no text" }, // forms the question to show; starts nothing
];
// Files that hold the research service's address (RESEARCH_URL): the code that can call it at all. Besides the workbench's own routes behind the screens above
// these are Open WebUI's Deep Research tool, the agent organisation's grounding, the idea refinery and the daily digest / podcast. The Research row speaks of
// what you send "from here"; the others are in the findings.
export const RESEARCH_SERVER_CALLERS = [
  "OB1/docker/workbench/src/contracts/repo/research_start.ts", "OB1/docker/workbench/src/contracts/routes/sessions.ts", "OB1/docker/workbench/src/documents/clients.ts",
  "OB1/docker/workbench/src/documents/refinery.ts", "OB1/docker/workbench/src/ideas/review.ts", "OB1/docker/workbench/src/intake/pipeline.ts",
  "OB1/docker/workbench/src/intake/research_fetch.ts", "OB1/docker/workbench/src/intake/routes.ts", "OB1/docker/workbench/src/sessions/client.ts",
  "OB1/integrations/openbrain-idea-refinery/index.ts", "OB1/integrations/openbrain-idea-refinery/lab/refinery-gap.lab.ts",
  "OB1/recipes/daily-digest/link-enrich.ts", "OB1/recipes/daily-digest/podcast-server.ts", "OB1/recipes/daily-digest/src/enrich/research-client.ts",
  "agent-org/agent-bridge/app/config.py", "agent-org/agent-bridge/app/modules/grounding.py", "agent-org/agent-bridge/app/orchestrator.py",
  "frontend/owui/tools/deep_research.py",
];
