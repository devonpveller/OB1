// Settings > Privacy defaults (rwr-set-account-privacy): the words of the privacy stance. Every sentence here says only what the system does
// as it runs, and each one lists what backs it (`proof`: a file, relative to OB1/docker or, when it starts with "root:", to the repo root, and a
// text that file must still hold). test/settings-privacy-drift.test.ts reads those files and fails when a sentence loses its proof, so the page
// cannot keep saying something the code stopped doing. The findings file records what was checked and when.
export type Proof = { file: string; has: string };
export type Card = { id: "private" | "shared" | "cloud"; tag: "only_you" | "on_server" | "cloud"; title: string; text: string; proof: Proof[] };
export type StanceRow = { where: string; uses: string; priv: string; proof: Proof[] };

export const CARDS: Card[] = [
  { id: "private", tag: "only_you", title: "Private",
    text: "What you bring in from your own accounts (mail, podcast transcripts, activity, chat history) and the claims made from them. In the workbench only you are shown them. An admin can act as you only after giving a reason, and every request made that way is logged. Only local models on this server read them.",
    proof: [
      { file: "workbench/src/routes/auth.ts", has: "admin_audit" },                       // the reason and the log (impersonate: store.audit before the switch)
      { file: "workbench/src/identity/store.ts", has: "startImpersonation" },
      { file: "workbench/src/middleware/identity.ts", has: "every request made while impersonating is written to admin_audit BEFORE it runs" },
      { file: "workbench/src/rooms/chat.ts", has: "CHAT_NOT_LOCAL" },                    // a private passage never goes to a model that is not local
    ] },
  { id: "shared", tag: "on_server", title: "Shared",
    text: "Research results, public sources and the claims in the Library. Everyone signed in to this workbench can see them. Shared is not the same as cloud: a cloud tool reads only items marked for the cloud.",
    proof: [
      { file: "workbench/src/middleware/identity.ts", has: "the knowledge database (what research produces)" },
      { file: "root:openbrain-gateway/app.py", has: "force-filtered to metadata.share == \"cloud\"" },
    ] },
  { id: "cloud", tag: "cloud", title: "Can reach a cloud provider",
    text: "Only items marked for the cloud, which cloud tools such as Claude Code and ChatGPT reach through one gateway that filters every read. Nothing in this workbench sends anything to a cloud model: its own models run on this server.",
    proof: [
      { file: "root:openbrain-gateway/app.py", has: "CLOUD services (Claude Code, ChatGPT, etc)" },
      { file: "root:POSTURE.md", has: "No component in this stack sends a prompt, a document or a memory to a model" },
      { file: "workbench/src/rooms/chat.ts", has: "locality: \"local\"" },
    ] },
];

export const STANCE: StanceRow[] = [
  { where: "Chat", uses: "A local model on this server, through the gateway under the chat\u2019s own key.", priv: "A chat that reads a private item is refused unless its model is local.",
    proof: [{ file: "workbench/src/rooms/chat.ts", has: "isPrivateContext(ctx) && cfg.locality !== \"local\"" }, { file: "workbench/src/rooms/chat.ts", has: "GATEWAY_HOSTS" }] },
  { where: "Research", uses: "Local models on this server; the web through the private search gateway.", priv: "Research started from one of your ideas sends out only a de-personalised question; your text never goes into it.",
    proof: [{ file: "docker-compose.yml", has: "CHAT_API_BASE: http://llama-cpp:8080/v1" }, { file: "docker-compose.yml", has: "SEARCH_API_BASE: ${RESEARCH_SEARCH_API_BASE:-http://gateway:8080}" }, { file: "init-boundary-ideas.sql", has: "an idea's research starts only from a de-personalised" }] },
  { where: "Podcasts", uses: "Scripts and voices are made on this server.", priv: "Episodes are scripted by a local model, whatever they are made from.",
    proof: [{ file: "docker-compose.scheduled.yml", has: "the script pass AND speech" }, { file: "docker-compose.scheduled.yml", has: "CHAT_API_BASE: http://llama-cpp:8080/v1" }] },
  { where: "Embeddings and search", uses: "Always the local embedding model on this server.", priv: "Your private items are read only through reads scoped to you; you find only your own.",
    proof: [{ file: "workbench/src/config.ts", has: "EMBEDDING_API_BASE\") || \"http://llama-cpp-embed:8080/v1\"" }, { file: "init-owner-private-view.sql", has: "ITS OWN owner column" }] },
  { where: "Insights", uses: "Computed on this server from your activity counts.", priv: "No model reads your activity counts, and they never leave this server.",
    proof: [{ file: "workbench/src/contracts/attention_scan.ts", has: "no model-call code reads the attention tables" }] },
];

// The two locked rows after the stance box. Neither can be changed: there is nothing to switch, and the page says so.
export const LOCKED = {
  local: { label: "Private knowledge is only processed by local models",
    help: "Your mail, transcripts, activity and chat history are read only by models on this server. A chat that reads a private item is refused when its model is not local.",
    value: "Always \u00B7 can\u2019t be turned off",
    proof: [{ file: "workbench/src/rooms/chat.ts", has: "CHAT_NOT_LOCAL" }] as Proof[] },
  question: { label: "Research started from one of your ideas shares only the question",
    help: "The research it produces is shared knowledge; the idea\u2019s text, your name and your ids never go into it.",
    value: "Always",
    proof: [{ file: "init-request-boundary.sql", has: "de-personalised request" }, { file: "init-boundary-ideas.sql", has: "The idea's text never reaches a shared row or the web" }] as Proof[] },
};
