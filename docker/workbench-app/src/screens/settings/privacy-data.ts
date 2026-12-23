// Settings > Privacy defaults (rwr-set-account-privacy): the words of the privacy stance, and what each one rests on.
// Principle (operator, 2026-12-22): on this screen a false promise is worse than a missing one. A sentence is here only when a TEST of the behaviour
// (a server test that exists and runs, an app test, or a configuration check the drift test parses) backs it, and a sentence that depends on a setting
// (sign-in) either follows that setting (`Mode`) or names the condition. test/settings-privacy-drift.test.ts verifies every proof below: the named
// test is declared in the named file, the named SQL check holds its assertion, each configuration check holds in the compose files. All the text of the
// pane is in this file, in one place: change a sentence here, and the test that pins the exact words (test/settings-account-privacy.test.tsx) and the
// findings table change with it.
export type Mode = "on" | "off" | "unknown"; // is workbench sign-in on: read from GET /auth/me (the Account pane's read)
export type Proof =
  | { kind: "deno"; file: string; name: string }     // `Deno.test(<name>` is declared in this file (relative to OB1/docker, or "root:" = the repo root)
  | { kind: "py"; file: string; name: string }       // `def <name>(` is declared in this file
  | { kind: "sql"; file: string; has: string }       // a read-only SQL check script that holds this assertion text
  | { kind: "vitest"; file: string; name: string }   // `it("<name>` or `describe("<name>` in an app test file ("app:" = relative to the app)
  | { kind: "env"; file: string; service: string; key: string; equals: string }       // a compose service's environment value, parsed
  | { kind: "net"; file: string; name: string }                                       // a top-level network declared `internal: true`
  | { kind: "svcnets"; file: string; service: string; only: string[] };               // a service's networks are exactly these

const DEC = "workbench/src/identity/identity_integration_test.ts";
const C1: Proof = { kind: "deno", file: DEC, name: "C1 two signed-in users: each sees only their own documents; shared knowledge alike" };
const C3: Proof = { kind: "deno", file: DEC, name: "C3 an admin impersonates only after a reason; subject = the user, actor = the admin; every request audited; retrievable; append-only" };
const C5: Proof = { kind: "deno", file: DEC, name: "C5 a workbench with no WORKSPACE_FORWARD_AUTH_* behaves as before: one default identity, no sign-in" };
const OWNER_VIEW: Proof = { kind: "sql", file: "check-owner-private-view.sql", has: "owner" };
const PRIVATE_RUNS: Proof = { kind: "sql", file: "check-personal-reports-private.sql", has: "research_private_reports" };
const COMPOSE = "docker-compose.yml";
const GW_INTERNAL: Proof[] = [
  { kind: "net", file: "root:docker-compose.yml", name: "llm-net" },
  { kind: "net", file: "root:inference/docker-compose.yml", name: "llm-backend-net" },
  { kind: "svcnets", file: "root:inference/compose/gateway.yml", service: "llm-gateway", only: ["llm-net", "llm-backend-net"] },
];
const CHAT_HOST: Proof = { kind: "deno", file: "workbench/src/rooms/chat_test.ts", name: "R5 chat config: any host but the gateway alias is refused - an upstream, an IP, another service, credentials" };
const CHAT_SENDS: Proof = { kind: "deno", file: "workbench/src/rooms/chat_test.ts", name: "R5 chat request: POST <alias>/chat/completions, the chat's own bearer, no redirect, the context in the system turn" };
const CTX_EMBEDS: Proof = { kind: "deno", file: "workbench/src/rooms/chat_test.ts", name: "R2 an enabled-but-EMPTY source filter is no context: neither the embedder nor the database is asked" };
const CHAT_ALIAS: Proof = { kind: "deno", file: "workbench/src/rooms/chat_test.ts", name: "R5 chat config: on = the LiteLLM alias http://llama-cpp:8080/v1 by default" };

export type Sentence = { id: string; text: string | Record<Mode, string>; proof: Proof[] };
const S = (id: string, text: Sentence["text"], proof: Proof[]): Sentence => ({ id, text, proof });

// "Items that are yours" is said three ways: what holds depends on sign-in.
const YOURS = "Items that are yours: your documents, what you bring in from your own accounts, and research you run privately.";
export const CARDS: { id: "private" | "shared" | "cloud"; tag: "only_you" | "on_server" | "cloud"; title: string; s: Sentence }[] = [
  { id: "private", tag: "only_you", title: "Private", s: S("card-private", {
    on: `${YOURS} Other signed-in people are not shown them. An admin can act as you after giving a reason, and each request made that way is logged.`,
    off: `${YOURS} Workbench sign-in is off, so everyone who reaches the workbench is treated as the same person: nothing here is kept apart by person.`,
    unknown: `${YOURS} Whether other people are shown them depends on sign-in, and whether it is on could not be read here.`,
  }, [C1, C3, C5, OWNER_VIEW, PRIVATE_RUNS]) },
  { id: "shared", tag: "on_server", title: "Shared", s: S("card-shared",
    "Knowledge everyone who uses this workbench can read, such as research results from shared runs and the shared claims in the Library. Research you run privately is not part of it.",
    [C1, PRIVATE_RUNS]) },
  { id: "cloud", tag: "cloud", title: "Can reach a cloud provider", s: S("card-cloud",
    "Items marked for the cloud can be read by cloud tools such as Claude Code and ChatGPT through the cloud gateway, which puts that filter on every read. A second gateway gives Claude Code sessions agent memory. The models this workbench itself uses are reached through the model gateway on this server, the one door to the models; it has no route to the internet.",
    [
      { kind: "py", file: "root:openbrain-gateway/test_openbrain_gateway_contract_tools.py", name: "test_a_contract_call_carries_the_forced_cloud_filter" },
      { kind: "py", file: "root:openbrain-gateway/test_openbrain_gateway_contract_tools.py", name: "test_every_cloud_door_contract_tool_carries_metadata_filter" },
      { kind: "env", file: COMPOSE, service: "openbrain-ops-gateway", key: "GATEWAY_PROFILE", equals: "ops" },
      ...GW_INTERNAL, CHAT_ALIAS,
    ]) },
];

export const STANCE: { where: string; uses: Sentence; priv: Sentence }[] = [
  { where: "Chat",
    uses: S("chat-uses", "A model reached through the model gateway on this server; the chat refuses any other address.", [CHAT_HOST, CHAT_ALIAS, ...GW_INTERNAL]),
    priv: S("chat-priv", "The text of a chat, private or not, is sent to that model. Finding related items also uses the embedding model below.", [CHAT_HOST, CHAT_SENDS, CTX_EMBEDS]) },
  { where: "Research",
    uses: S("research-uses", "Models on this server for planning and writing. Web searches go through the private search gateway and pages are fetched through the VPN proxy, unless whoever runs this server has changed that.", [
      { kind: "env", file: COMPOSE, service: "openbrain-research", key: "CHAT_API_BASE", equals: "http://llama-cpp:8080/v1" },
      { kind: "env", file: COMPOSE, service: "openbrain-research", key: "SEARCH_API_BASE", equals: "${RESEARCH_SEARCH_API_BASE:-http://gateway:8080}" },
      { kind: "env", file: COMPOSE, service: "openbrain-research", key: "FETCH_PROXY_URL", equals: "${RESEARCH_FETCH_PROXY_URL:-http://vpn:8888}" },
    ]),
    priv: S("research-priv", "Text you select and send with Research this becomes the research question. A model turns it into web searches; if that fails, its first words are searched as they are. A question from an idea is de-personalised first but can keep topic words. When that cannot be done, the idea is researched privately, without the web.", [
      { kind: "vitest", file: "app:test/doc-editor.test.tsx", name: "is off with nothing selected; with a selection it queues the document's own research route with the selected words" },
      { kind: "deno", file: "root:OB1/integrations/research-service/harness-query.test.ts", name: "the model decomposes the question: its own queries are searched" },
      { kind: "deno", file: "root:OB1/integrations/research-service/boundary-topics.test.ts", name: "topicGate: the owner's own short topic phrases pass with the relaxation" },
      { kind: "deno", file: "root:OB1/integrations/research-service/harness-query.test.ts", name: "the model cannot decompose the question: the first words of the selected text are searched on the web" },
      { kind: "deno", file: "root:OB1/integrations/research-service/boundary-ideas.test.ts", name: "drain, HOSTILE model, no link (rw-idea-topics-first): no topic passes -> the PRIVATE run, in one transaction; NO derived job; nothing of the idea in the ver" },
      { kind: "deno", file: "root:OB1/integrations/research-service/boundary-ideas.test.ts", name: "drain, honest proposer: a public question is accepted; an edit during forming (settle=false) rolls the job back" },
    ]) },
  { where: "Podcasts",
    uses: S("podcasts-uses", "Scripts are written by models reached through the model gateway on this server.", [
      { kind: "env", file: "docker-compose.scheduled.yml", service: "openbrain-podcast", key: "CHAT_API_BASE", equals: "http://llama-cpp:8080/v1" }, ...GW_INTERNAL,
    ]),
    priv: S("podcasts-priv", "Not covered on this page yet.", []) },
  { where: "Embeddings and search",
    uses: S("embed-uses", "Embeddings come from the embedding model reached through the model gateway on this server.", [
      { kind: "env", file: COMPOSE, service: "openbrain-workbench", key: "EMBEDDING_API_BASE", equals: "http://llama-cpp-embed:8080/v1" }, ...GW_INTERNAL,
    ]),
    priv: S("embed-priv", {
      on: "With sign-in on, searches over your own items are scoped to you.",
      off: "Sign-in is off, so searches are not scoped by person.",
      unknown: "Whether searches are scoped to you depends on sign-in, which could not be read here.",
    }, [{ kind: "sql", file: "check-own-thoughts-search.sql", has: "owner" }, C1, C5]) },
  { where: "Insights",
    uses: S("insights-uses", "Computed from your activity counts.", [
      { kind: "deno", file: "workbench/src/contracts/attention_test.ts", name: "A11: no model-call code reads the attention tables (static check over ALL of OB1 wh" },
    ]),
    priv: S("insights-priv", "No code that calls a model reads those counts.", [
      { kind: "deno", file: "workbench/src/contracts/attention_test.ts", name: "A11: no model-call code reads the attention tables (static check over ALL of OB1 wh" },
      { kind: "deno", file: "workbench/src/contracts/attention_test.ts", name: "A11b: the scan finds a planted reader in ANOTHER OB1 service, and skips tests and l" },
    ]) },
];

// The row after the table. It is a statement about how the stack is wired, not a setting: nothing here can be switched, and it says so.
export const WIRED = {
  label: "The models are behind the model gateway on this server",
  s: S("wired-help", "The models this workbench uses are reached through the model gateway on this server, which has no route to the internet. This is how the stack is wired, not a setting you can change.", [...GW_INTERNAL, CHAT_ALIAS]),
  chip: "Not a setting",
};

export const YOUR_DATA = {
  label: "Your data",
  s: S("your-data", "Your data lists the kinds of thing an export holds and your past exports, and lets you make a copy. It does not list each item, and it is not everything of yours yet.", [
    { kind: "vitest", file: "app:test/your-data.test.tsx", name: "lists the kinds it holds today and says more is coming, so 'all of mine' is not overstated" },
  ]),
  link: "Open Your data",
};

export const LEAD = null; // no lead sentence: "Everything runs on this server" is false (sign-in, mail and the optional NAS copy are elsewhere)

/** every sentence of the pane, for the drift test and the exact-words test */
export function allSentences(): Sentence[] {
  return [...CARDS.map((c) => c.s), ...STANCE.flatMap((r) => [r.uses, r.priv]), WIRED.s, YOUR_DATA.s];
}
export const textOf = (s: Sentence, m: Mode): string => (typeof s.text === "string" ? s.text : s.text[m]);
