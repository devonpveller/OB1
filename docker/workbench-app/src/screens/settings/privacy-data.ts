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
  | { kind: "absent"; dir: string; pattern: string; except: string[] };               // no app source file (outside `except`) matches this pattern: "no screen does X"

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
const CHAT = "workbench/src/rooms/chat_test.ts";
const CHAT_HOST: Proof = { kind: "deno", file: CHAT, name: "R5 chat config: any host but the gateway alias is refused - an upstream, an IP, another service, credentials" };
const CHAT_ALIAS: Proof = { kind: "deno", file: CHAT, name: "R5 chat config: on = the LiteLLM alias http://llama-cpp:8080/v1 by default" };
const CHAT_SENDS: Proof = { kind: "deno", file: CHAT, name: "R5 chat request: POST <alias>/chat/completions, the chat's own bearer, no redirect, the context in the system turn" };
const CTX_EMBEDS: Proof = { kind: "deno", file: CHAT, name: "R2 an enabled-but-EMPTY source filter is no context: neither the embedder nor the database is asked" };
const RS = "root:OB1/integrations/research-service/";
const ATTENTION = "workbench/src/contracts/attention_test.ts";

export type Sentence = { id: string; text: string | Record<Mode, string>; proof: Proof[] };
const S = (id: string, text: Sentence["text"], proof: Proof[]): Sentence => ({ id, text, proof });

// "Items that are yours" is said four ways: what holds depends on sign-in.
const YOURS = "Items that are yours: your documents, what you bring in from your own accounts, and research from an idea that ran privately.";
export const CARDS: { id: "private" | "shared" | "cloud"; tag: "only_you" | "on_server" | "cloud"; title: string; s: Sentence }[] = [
  { id: "private", tag: "only_you", title: "Private", s: S("card-private", {
    on: `${YOURS} Other signed-in people are not shown them. An admin can act as you after giving a reason, and each request made that way is logged.`,
    off: `${YOURS} Workbench sign-in is off, so everyone who opens this workbench is treated as the same person and sees the same things.`,
    header: `${YOURS} Workbench sign-in is off and who you are comes from a header set in front of the workbench, so whether other people are shown them depends on that.`,
    unknown: `${YOURS} Whether other people are shown them depends on sign-in, and whether it is on could not be read here.`,
  }, [C1, C3, C5, OWNER_VIEW, PRIVATE_RUNS]) },
  { id: "shared", tag: "on_server", title: "Shared", s: S("card-shared",
    "Knowledge everyone who uses this workbench can read, such as research results from shared runs and the shared claims in the Library. Research you run privately is not part of it.",
    [C1, PRIVATE_RUNS]) },
  { id: "cloud", tag: "cloud", title: "Can reach a cloud provider", s: S("card-cloud",
    "Items marked for the cloud can be read by cloud tools connected to this server, such as Claude Code or ChatGPT. Workbench items without that mark are not given to them. No screen in this workbench lets you set that mark yet. The workbench's own models are reached through one door on this server, the model gateway. It has no route to the internet.",
    [
      { kind: "py", file: "root:openbrain-gateway/test_openbrain_gateway_contract_tools.py", name: "test_a_contract_call_carries_the_forced_cloud_filter" },
      { kind: "py", file: "root:openbrain-gateway/test_openbrain_gateway_contract_tools.py", name: "test_every_cloud_door_contract_tool_carries_metadata_filter" },
      { kind: "py", file: "root:openbrain-gateway/test_openbrain_gateway_contract_tools.py", name: "test_contract_tools_can_be_switched_off" },
      { kind: "env", file: COMPOSE, service: "openbrain-ops-gateway", key: "GATEWAY_CONTRACT_TOOLS", equals: "" }, // the second door serves no workbench items
      { kind: "deno", file: "workbench/src/contracts/episode_cloud_tag_test.ts", name: "C1 sharing tags every listed input cloud (the idea and its claims); before this item nothing was tagged" },
      { kind: "absent", dir: "app:src", pattern: "share[-_]preview|share_digest", except: ["screens/settings/"] }, // no screen calls the share step that sets the mark
      ...GW_INTERNAL, CHAT_ALIAS,
    ]) },
];

export const STANCE: { where: string; uses: Sentence; priv: Sentence }[] = [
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
    priv: S("research-priv", "Text you select and send with Research this becomes the research question. A model turns it into web searches; if that fails, its first words are searched as they are. Before research from an idea starts, its question is checked for names, email addresses, phone numbers, addresses and the like; only a question that passes is used, and its topic words can stay. If none passes, the research runs privately, without the web.", [
      { kind: "vitest", file: "app:test/doc-editor.test.tsx", name: "is off with nothing selected; with a selection it queues the document's own research route with the selected words" },
      { kind: "deno", file: RS + "harness-query.test.ts", name: "the model decomposes the question: its own queries are searched" },
      { kind: "deno", file: RS + "harness-query.test.ts", name: "the model cannot decompose the question: the first words of the selected text are searched on the web" },
      { kind: "deno", file: RS + "boundary-topics.test.ts", name: "topicGate REFUSES: sentences, 4-grams of the note, names, emails, phones, addresses, handles, URL paths, numbers, deny tokens, invented words" },
      { kind: "deno", file: RS + "boundary-topics.test.ts", name: "topicGate: the owner's own short topic phrases pass with the relaxation" },
      { kind: "deno", file: RS + "boundary-topics.test.ts", name: "step 2: a model question that fails the gate falls back to the frame question about the topic (still gated)" },
      { kind: "deno", file: RS + "boundary-ideas.test.ts", name: "drain, HOSTILE model, no link (rw-idea-topics-first): no topic passes -> the PRIVATE run, in one transaction; NO derived job; nothing of the idea in the ver" },
      { kind: "deno", file: RS + "boundary-ideas.test.ts", name: "drain, honest proposer: a public question is accepted; an edit during forming (settle=false) rolls the job back" },
    ]) },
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
    }, [{ kind: "sql", file: "check-own-thoughts-search.sql", has: "owner" }, C1, C5]) },
  { where: "Insights",
    uses: S("insights-uses", "Computed from how often you worked on a topic, and for how long.", [
      { kind: "deno", file: ATTENTION, name: "A9: the contract document carries the routes, kinds and states are registries, none" },
    ]),
    priv: S("insights-priv", "No code that calls a model reads those counts.", [
      { kind: "deno", file: ATTENTION, name: "A11: no model-call code reads the attention tables (static check over ALL of OB1 wh" },
      { kind: "deno", file: ATTENTION, name: "A11b: the scan finds a planted reader in ANOTHER OB1 service, and skips tests and l" },
    ]) },
];

// The row after the table. It is a statement about how the stack is wired, not a setting: nothing here can be switched, and it says so (no lock, no "always").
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
