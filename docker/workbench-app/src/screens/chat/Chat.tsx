// Screen 6, Chat (rwr-chat): the person's chats, each saying what it is about; the open chat's header (what it is about, what it can
// see, where its citations go, the way back, change what it is about); the messages with their citations; the answer actions; and
// Search results mode (a search, no model call). Everything is for ONE known subject: the screen lives under a key made of the last
// known subject, so a different person on the page (an admin acting as someone, a sign-in change) drops the chat list, the open chat,
// every title read, the draft, the dialogs and the statuses at once, and reads again for the new person. A chat's subject and text are
// shown here and nowhere else: not in the page title, the URL, a toast or the browser's storage (the screen keeps nothing).
// A refusal (a chat that is missing, someone else's, or refused for this identity) is ONE message, never an empty chat.
import { useTextCheck } from "../../components/textcheck/TextCheck";
import { already, QUIET } from "../../components/textcheck/words";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link } from "../../shell/Link";
import { navigate, replaceUrl, useRoute } from "../../lib/router";
import { getLockedDocument, stateEpoch } from "../../lib/state";
import { ItemPicker, PickerResults, type PickerItem } from "../../components/picker";
import { titles } from "../../lib/recent";
import { itemUrl, searchMyDocuments } from "../library/library-data";
import { readIdeas, type IdeaRow } from "../ideas/ideas-data";
import { readRuns, type RunRow } from "../research/runs-data";
import {
  addable, addSources, ask, backTo, canSee, documentId, goesToText, isKind, KIND_WORD, LIST_CAP, MAX_QUESTION, openRoom, readRoom, readRooms,
  readSourceTitle, Refused, saveRevision, NoPoint, steer, steerPoint, steerProblem, type Cite, type Entry, type Kind, type Room, type RoomRow,
} from "./chat-data";
import "./chat.css";

type Load<T> = { state: "loading" } | { state: "failed" } | { state: "ok"; data: T };
type Say = { entry: string; text: string; tone: "ok" | "err" } | null;

const ASK_WHY: Record<string, string> = {
  refused: "This chat is not available to you.",
  off: "Chat is not switched on on this server, so nothing was asked.",
  "not-local": "This chat reads private items and the chat model is not local, so it was refused and nothing was sent.",
  archived: "This idea is archived, so it takes no new questions. Reopen it from the Ideas screen first.",
  unavailable: "The chat model did not answer. Your question was not kept. Try again.",
  bad: "That question could not be sent. Check it is not empty or too long.",
  failed: "The question could not be sent just now. Try again.",
};

export function Chat({ subject, whoAnswered, onRetry = () => window.location.reload() }: { subject: string | null; whoAnswered: boolean; onRetry?: () => void }) {
  const last = useRef<string | null>(null);
  if (subject) last.current = subject;
  const known = subject ?? last.current;
  // a DIFFERENT person than the one this screen was last drawn for: the previous person's ?room= address means nothing to them, so it is
  // dropped (no read of it, no refusal shown) instead of being read as theirs
  const seen = useRef<string | null>(null);
  const switched = seen.current !== null && known !== null && seen.current !== known;
  if (known) seen.current = known;
  if (!known) {
    return (
      <div className="screen chat" data-testid="chat">
        <h1 className="sr-only">Chat</h1>
        {whoAnswered
          ? <p className="meta" data-testid="chat-failed-who">Could not tell who you are, so nothing is shown. <button type="button" onClick={onRetry}>Try again</button></p>
          : <p className="meta" role="status" data-testid="chat-waiting">Checking who you are...</p>}
      </div>
    );
  }
  return <ChatScreen key={known} switched={switched} />;
}

const params = () => new URLSearchParams(window.location.search);

function ChatScreen({ switched }: { switched: boolean }) {
  useRoute(); // the address (?room=) is the state: a popstate re-renders this screen even when it is mounted without the shell
  const clean = useRef(!switched);
  useEffect(() => { if (switched) replaceUrl("/chat"); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!clean.current && window.location.search === "") clean.current = true;
  const [list, setList] = useState<Load<RoomRow[]>>({ state: "loading" });
  const [names, setNames] = useState<Record<string, { title: string; gone: boolean }>>({});
  const [open, setOpen] = useState<{ state: "none" } | { state: "loading" } | { state: "refused" } | { state: "failed" } | { state: "ok"; room: Room }>({ state: "none" });
  const [changing, setChanging] = useState(false);
  const live = useRef(true);
  const epoch = useRef(stateEpoch());
  const stale = () => !live.current || epoch.current !== stateEpoch();
  const search = typeof window === "undefined" ? "" : window.location.search;
  const roomId = clean.current ? params().get("room") : null;
  const about = clean.current ? params().get("about") : null;

  const loadList = useCallback(() => {
    readRooms().then(
      (rows) => { if (!stale()) setList({ state: "ok", data: rows }); },
      () => { if (!stale()) setList((l) => (l.state === "ok" ? l : { state: "failed" })); },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { live.current = true; loadList(); return () => { live.current = false; }; }, [loadList]);

  // each chat in the list says what it is about: the kind at once (it is in the list), the title once the chat has been read
  const rows = list.state === "ok" ? list.data : [];
  const rowsKey = rows.map((r) => r.id).join(",");
  useEffect(() => {
    const todo = rows.filter((r) => !names[r.id]).slice(0, LIST_CAP);
    let at = 0;
    const next = async () => {
      while (at < todo.length && !stale()) {
        const r = todo[at++];
        try {
          const room = await readRoom(r.id);
          if (!stale()) setNames((n) => ({ ...n, [r.id]: { title: room.subject.title, gone: room.subject.gone } }));
        } catch (e) {
          if (!stale()) setNames((n) => ({ ...n, [r.id]: { title: "", gone: e instanceof Refused } }));
        }
      }
    };
    void Promise.all([next(), next(), next()]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowsKey]);

  // ?about=<kind>:<id> (or "library") opens the caller's chat on that subject, then the address names the chat
  useEffect(() => {
    if (!about) return;
    const [k, ...rest] = about.split(":");
    const id = rest.join(":");
    if (!isKind(k) || (k !== "library" && !id)) { setOpen({ state: "refused" }); return; }
    setOpen({ state: "loading" });
    openRoom(k, k === "library" ? null : id).then(
      (rid) => { if (!stale()) { replaceUrl("/chat?room=" + encodeURIComponent(rid)); loadList(); } },
      (e) => { if (!stale()) setOpen({ state: e instanceof Refused ? "refused" : "failed" }); },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [about]);

  const loadRoom = useCallback((id: string) => {
    setOpen({ state: "loading" });
    readRoom(id).then(
      (room) => { if (!stale() && params().get("room") === id) { setOpen({ state: "ok", room }); setNames((n) => ({ ...n, [id]: { title: room.subject.title, gone: room.subject.gone } })); } },
      (e) => { if (!stale() && params().get("room") === id) setOpen({ state: e instanceof Refused ? "refused" : "failed" }); },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!roomId) { if (!about) setOpen({ state: "none" }); return; }
    loadRoom(roomId);
  }, [roomId, about, loadRoom, search]);

  const go = (id: string) => { setChanging(false); navigate("/chat?room=" + encodeURIComponent(id)); };
  const start = async (kind: Kind, id: string | null) => {
    setChanging(false);
    setOpen({ state: "loading" });
    try {
      const rid = await openRoom(kind, id);
      if (stale()) return;
      loadList();
      navigate("/chat?room=" + encodeURIComponent(rid));
    } catch (e) {
      if (!stale()) setOpen({ state: e instanceof Refused ? "refused" : "failed" });
    }
  };

  return (
    <div className="screen chat" data-testid="chat">
      <h1>Chat</h1>
      <p className="meta">Every chat is about something. Pick one, or start one about the library, a document, an idea, a research run or a source.</p>
      <div className="chat-grid">
        <aside className="card chat-list" aria-label="Your chats" data-testid="chat-list">
          <div className="chat-list-head">
            <h2>Your chats</h2>
            <button type="button" data-testid="new-chat" onClick={() => setChanging((c) => !c)} aria-expanded={changing}>New chat</button>
          </div>
          {list.state === "loading" && <p className="meta" role="status" data-testid="chat-loading">Loading...</p>}
          {list.state === "failed" && <p className="meta" data-testid="chat-list-failed">Could not read your chats. <button type="button" onClick={() => { setList({ state: "loading" }); loadList(); }}>Try again</button></p>}
          {list.state === "ok" && rows.length === 0 && <p className="empty" data-testid="chat-empty">You have no chats yet. Start one with New chat.</p>}
          {rows.length > 0 && (
            <ul className="plain" data-testid="chat-rows">
              {rows.map((r) => {
                const n = names[r.id];
                return (
                  <li key={r.id}>
                    <button type="button" className="chat-row" data-testid="chat-row" data-room={r.id} data-kind={r.kind} aria-current={roomId === r.id ? "true" : undefined} onClick={() => go(r.id)}>
                      <span className="chat-kind" data-testid="chat-row-kind">{KIND_WORD[r.kind]}</span>
                      <span className="chat-title" data-testid="chat-row-title">{n ? (n.gone ? "No longer available" : n.title || (r.kind === "library" ? "The library" : "")) : "..."}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>

        <section className="chat-main" aria-label="The open chat">
          {changing && <AboutPicker key="about" onStart={start} onCancel={() => setChanging(false)} />}
          {open.state === "none" && !changing && <p className="empty" data-testid="chat-none">Pick a chat on the left, or start a new one.</p>}
          {open.state === "loading" && <p className="meta" role="status" data-testid="chat-open-loading">Opening the chat...</p>}
          {open.state === "refused" && <p className="card refused" role="alert" data-testid="chat-refused">This chat is not available to you. It may have been removed, or it is not one you can open.</p>}
          {open.state === "failed" && <p className="meta" data-testid="chat-open-failed">Could not open the chat. <button type="button" onClick={() => roomId && loadRoom(roomId)}>Try again</button></p>}
          {open.state === "ok" && <OpenChat key={open.room.id} room={open.room} onChange={() => setChanging(true)} onAsked={loadList} onStart={start} />}
        </section>
      </div>
    </div>
  );
}

// ── change what it is about / start a chat ──
function AboutPicker({ onStart, onCancel }: { onStart: (k: Kind, id: string | null) => void; onCancel: () => void }) {
  const [which, setWhich] = useState<"" | "document" | "source" | "idea" | "run">("");
  const [ideas, setIdeas] = useState<Load<IdeaRow[]>>({ state: "loading" });
  const [runs, setRuns] = useState<Load<RunRow[]>>({ state: "loading" });
  const [problem, setProblem] = useState("");
  useEffect(() => {
    if (which === "idea") readIdeas().then((d) => setIdeas({ state: "ok", data: d }), () => setIdeas({ state: "failed" }));
    if (which === "run") readRuns().then((d) => setRuns({ state: "ok", data: d.runs }), () => setRuns({ state: "failed" }));
  }, [which]);
  const pickDoc = async (i: PickerItem) => {
    const id = await documentId(i.id);
    if (!id) { setProblem("That document could not be opened for a chat."); setWhich(""); return; }
    onStart("document", id);
  };
  return (
    <section className="card about" aria-label="What the chat is about" data-testid="about">
      <h2>What should the chat be about?</h2>
      <p className="meta">This opens a different chat. The one you have stays in your list.</p>
      <div className="about-kinds" role="group" aria-label="Subjects">
        <button type="button" data-testid="about-library" onClick={() => onStart("library", null)}>The library</button>
        <button type="button" data-testid="about-document" aria-pressed={which === "document"} onClick={() => setWhich("document")}>A document</button>
        <button type="button" data-testid="about-idea" aria-pressed={which === "idea"} onClick={() => setWhich("idea")}>An idea</button>
        <button type="button" data-testid="about-run" aria-pressed={which === "run"} onClick={() => setWhich("run")}>A research run</button>
        <button type="button" data-testid="about-source" aria-pressed={which === "source"} onClick={() => setWhich("source")}>A source</button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
      {problem && <p className="err" role="alert">{problem}</p>}
      {which === "idea" && (ideas.state === "loading" ? <p className="meta" role="status">Loading...</p> : ideas.state === "failed" ? <p className="err">Could not read your ideas.</p>
        : ideas.data.length === 0 ? <p className="empty">You have no ideas yet.</p>
          : <ul className="plain" data-testid="about-ideas">{ideas.data.map((i) => <li key={i.id}><button type="button" className="chat-row" data-testid="about-idea-row" onClick={() => onStart("idea", i.id)}><span className="chat-title">{i.title}</span></button></li>)}</ul>)}
      {which === "run" && (runs.state === "loading" ? <p className="meta" role="status">Loading...</p> : runs.state === "failed" ? <p className="err">Could not read your research runs.</p>
        : runs.data.length === 0 ? <p className="empty">You have no research runs yet.</p>
          : <ul className="plain" data-testid="about-runs">{runs.data.map((r) => <li key={r.id}><button type="button" className="chat-row" data-testid="about-run-row" onClick={() => onStart("session", r.id)}><span className="chat-title">{r.question || "A research run"}</span></button></li>)}</ul>)}
      {which === "document" && (
        <ItemPicker mode="single" title="Which document?" subtitle="The chat reads that document's text and its references, nothing else."
          scope={{ kind: "library+mine" }} onlyKinds={["document"]} mineSearch={searchMyDocuments} confirmLabel={() => "Chat about it"}
          onCancel={() => setWhich("")} onConfirm={(sel: PickerItem[]) => { if (sel[0]) void pickDoc(sel[0]); }} />
      )}
      {which === "source" && (
        <ItemPicker mode="single" title="Which source?" subtitle="The chat reads that one source, nothing else."
          scope={{ kind: "library" }} onlyKinds={["source"]} confirmLabel={() => "Chat about it"}
          onCancel={() => setWhich("")} onConfirm={(sel: PickerItem[]) => { if (sel[0]) onStart("source", sel[0].id); }} />
      )}
    </section>
  );
}

// ── the open chat ──
function citeLabel(c: Cite, titleOf: Record<string, string | null>): string {
  if (c.held) return "Your held source";
  switch (c.kind) {
    case "document": return "This document";
    case "private_source": return "Your private source";
    case "thought": return "Your thought";
    case "choice": return "The run's choice";
    default: return titleOf[c.sourceId] || "A source in the library";
  }
}

function Body({ text, entry, cites }: { text: string; entry: string; cites: Cite[] }) {
  const parts = text.split(/(\[\d{1,2}\])/);
  return (
    <p className="chat-text" data-testid="msg-text">
      {parts.map((p, i) => {
        const m = /^\[(\d{1,2})\]$/.exec(p);
        const n = m ? Number(m[1]) : 0;
        if (m && n >= 1 && n <= cites.length) {
          return <button type="button" key={i} className="cite-ref" aria-label={"Citation " + n} data-testid="cite-ref" onClick={() => document.getElementById(`cite-${entry}-${n}`)?.focus()}>[{n}]</button>;
        }
        return <span key={i}>{p}</span>;
      })}
    </p>
  );
}

type Mode = "ask" | "search";

function OpenChat({ room, onChange, onAsked, onStart }: { room: Room; onChange: () => void; onAsked: () => void; onStart: (k: Kind, id: string | null) => void }) {
  const [entries, setEntries] = useState<Entry[]>(room.entries);
  const [titleOf, setTitleOf] = useState<Record<string, string | null>>({});
  const [text, setText] = useState("");
  const [mode, setMode] = useState<Mode>("ask");
  const [asked, setAsked] = useState("");       // the search the Search results mode is showing
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState("");
  const [say, setSay] = useState<Say>(null);
  const [picking, setPicking] = useState<{ entry: string; ids: string[] } | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null); // the entry whose "Save as a revision" is awaiting its yes
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  const epoch = useRef(stateEpoch());
  const stale = () => !live.current || epoch.current !== stateEpoch();
  const uid = useId();
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  // the title of each shared source an answer cites (a citation's label); a private or held cite is never asked for
  const wanted = [...new Set(entries.flatMap((e) => e.cites.filter((c) => (c.kind === "source" || c.kind === "reference") && !c.private && c.sourceId).map((c) => c.sourceId)))].filter((id) => !(id in titleOf));
  const wantedKey = wanted.join(",");
  useEffect(() => {
    for (const id of wanted) {
      readSourceTitle(id).then((t) => { if (!stale()) setTitleOf((m) => ({ ...m, [id]: t })); });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantedKey]);

  const s = room.subject;
  const back = backTo(room);
  const subjectTitle = room.kind === "library" ? "The library" : s.gone ? "No longer available" : s.title || KIND_WORD[room.kind];
  const runId = room.kind === "session" || room.kind === "choice" ? (room.goesTo.id ?? s.id) : null;

  const send = async () => {
    const q = text.trim();
    if (!q) return;
    if (mode === "search") { setAsked(q); return; }
    if (sending) return;
    setSending(true); setProblem(""); setSay(null);
    const out = await ask(room.id, q);
    if (stale()) return;
    setSending(false);
    if (out.ok) { setEntries((l) => [...l, ...out.entries]); setText(""); onAsked(); }
    else setProblem(ASK_WHY[out.why] ?? ASK_WHY.failed);
  };

  // Add to references / Add both sources: the locked document, or - with none locked - ask which one BEFORE anything is sent
  const startAdd = (entry: string, ids: string[]) => {
    setSay(null);
    const locked = getLockedDocument();
    if (locked) void runAdd(entry, ids, locked.id, locked.title);
    else setPicking({ entry, ids });
  };
  const runAdd = async (entry: string, ids: string[], path: string, title: string) => {
    if (busy) return;
    setPicking(null); setBusy(true);
    const r = await addSources(path, ids);
    if (stale()) return;
    setBusy(false);
    const bits: string[] = [];
    if (r.added) bits.push(`${r.added} added to the To place list of ${title}`);
    if (r.already) bits.push(`${r.already} already there`);
    if (r.failed) bits.push(`${r.failed} could not be added`);
    if (r.stopped) bits.push("that document is not available");
    setSay({ entry, text: (bits.join("; ") || "Nothing was added") + ".", tone: r.added || r.already ? "ok" : "err" });
  };

  // rw-research-text-check: the answer is looked at before it becomes a steer; the window opens only when something private is found
  const steering = useRef("");
  const check = useTextCheck({
    place: "chat", scope: room.id,
    before: async () => { const p = await steerPoint(runId ?? ""); if (!p.ok) throw new NoPoint(p.why); },
    start: async ([words], review, signal) => {
      const p = await steerPoint(runId ?? ""); // asked again: the run may have moved on while the window was open
      if (!p.ok) throw new NoPoint(p.why);
      if (signal.aborted || stale()) throw new NoPoint("failed");
      return await steer(runId ?? "", p.stepId, words, review, signal);
    },
    started: ({ repeated }) => setSay({ entry: steering.current, tone: "ok", text: repeated ? already(repeated, "text") : "A steer from this answer was added to the run." }),
    explain: steerProblem,
    say: (text) => setSay(text ? { entry: steering.current, tone: "err", text } : null),
  });
  const useAsSteer = (e: Entry, from: HTMLElement) => {
    if (!runId || busy || check.busy) return;
    steering.current = e.id;
    check.go([e.body], from);
  };

  const saveAsRevision = async (e: Entry) => {
    if (busy) return;
    setConfirm(null); setSay(null); setBusy(true);
    const r = await saveRevision(s.id ?? "", e.body);
    if (stale()) return;
    setBusy(false);
    setSay({ entry: e.id, tone: r.ok ? "ok" : "err", text: r.message });
  };

  const nSearchLabel = mode === "search" ? "Search" : "Ask";
  const off = room.chat !== "on";

  return (
    <div className="chat-open" data-testid="chat-open" data-kind={room.kind}>
      {check.dialog}
      <header className="card chat-head" data-testid="chat-head">
        <h2 data-testid="chat-about"><span className="chat-kind" data-testid="head-kind">{KIND_WORD[room.kind]}</span> <span data-testid="head-title">{subjectTitle}</span></h2>
        {s.private && <p className="meta" data-testid="head-private">Private to you.</p>}
        <dl className="chat-facts">
          <dt>It can see</dt><dd data-testid="head-see">{canSee(room)}</dd>
          <dt>Citations go to</dt><dd data-testid="head-goes">{goesToText(room)}</dd>
        </dl>
        <div className="chat-head-actions">
          {back && <Link to={back.to} className="btn" data-testid="head-back">{back.label}</Link>}
          <button type="button" data-testid="change-about" onClick={onChange}>Change what it is about</button>
        </div>
      </header>

      {s.gone && <p className="note" role="status" data-testid="subject-gone">What this chat was about is no longer available. Earlier messages stay; new questions are refused.</p>}

      <ol className="chat-msgs" aria-label="Messages" data-testid="msgs">
        {entries.length === 0 && <li className="empty" data-testid="msgs-empty">Nothing asked yet.</li>}
        {entries.map((e) => (
          <li key={e.id} className={"msg " + e.kind} data-testid="msg" data-kind={e.kind} data-entry={e.id}>
            <h3 className="msg-who">{e.kind === "user" ? "You" : e.kind === "dossier" ? "Dossier" : "Answer"}</h3>
            {e.kind === "assistant" ? <Body text={e.body} entry={e.id} cites={e.cites} /> : <p className="chat-text" data-testid="msg-text">{e.body}</p>}
            {e.kind === "assistant" && e.local === "private-local" && <p className="meta" data-testid="msg-local">This answer used your private items and came from the local model.</p>}
            {e.kind === "assistant" && e.cites.length > 0 && (
              <ol className="cites" aria-label="Citations" data-testid="cites">
                {e.cites.map((c) => {
                  const addableHere = addable([c]).length === 1;
                  const label = citeLabel(c, titleOf);
                  return (
                    <li key={c.n} id={`cite-${e.id}-${c.n}`} tabIndex={-1} className="cite" data-testid="cite" data-source={c.sourceId} data-kind={c.kind}>
                      <span className="cite-n">[{c.n}]</span>{" "}
                      {addableHere ? <Link to={itemUrl("source", c.sourceId)} data-testid="cite-link">{label}</Link> : <span data-testid="cite-label">{label}</span>}
                      {c.private && <span className="meta"> (only you can see this)</span>}
                      {addableHere && <button type="button" data-testid="act-add" disabled={busy} aria-label={`Add to references, citation ${c.n}`} onClick={() => startAdd(e.id, [c.sourceId])}>Add to references</button>}
                    </li>
                  );
                })}
              </ol>
            )}
            {e.kind === "assistant" && (() => {
              const ids = addable(e.cites).map((c) => c.sourceId);
              return (
                <div className="msg-actions" role="group" aria-label="What to do with this answer" data-testid={"actions"}>
                  {ids.length >= 2 && <button type="button" data-testid="act-both" disabled={busy} onClick={() => startAdd(e.id, ids)}>{ids.length === 2 ? "Add both sources" : `Add all ${ids.length} sources`}</button>}
                  {runId && <button type="button" data-testid="act-steer" disabled={busy || check.busy} aria-describedby={uid + "q" + e.id} onClick={(ev) => useAsSteer(e, ev.currentTarget)}>Use this: steer</button>}
                  {room.kind === "idea" && <button type="button" data-testid="act-revision" disabled={busy} onClick={() => setConfirm(e.id)}>Save as a revision of the idea</button>}
                </div>
              );
            })()}
            {e.kind === "assistant" && runId && <p className="meta quiet-line" id={uid + "q" + e.id} data-testid="steer-quiet">{QUIET.chat}</p>}
            {e.kind === "assistant" && runId && steering.current === e.id && <p className="meta quiet-line">{check.working}</p>}
            {confirm === e.id && (
              <div key={"confirm-" + e.id} className="confirm" role="group" aria-label="Confirm the new revision" data-testid="confirm-revision" data-entry={e.id}>
                <p>This answer becomes the idea's next wording. Earlier runs stay with theirs.</p>
                <div className="confirm-actions">
                  <button type="button" className="danger" data-testid="confirm-yes" onClick={() => void saveAsRevision(e)}>Save as a revision</button>
                  <button type="button" data-testid="confirm-no" onClick={() => setConfirm(null)}>Cancel</button>
                </div>
              </div>
            )}
            <div role="status" aria-live="polite" data-testid={"say"}>{say && say.entry === e.id && <p className={say.tone === "err" ? "err" : "meta"} data-testid="say-text">{say.text}</p>}</div>
          </li>
        ))}
      </ol>

      {picking && (
        <ItemPicker mode="single" title="Which document?" subtitle="No document is locked, so nothing has been added yet. The cites go to that document's To place list."
          scope={{ kind: "library+mine" }} onlyKinds={["document"]} mineSearch={searchMyDocuments} confirmLabel={() => "Add here"}
          onCancel={() => setPicking(null)}
          onConfirm={(sel: PickerItem[]) => { const d = sel[0]; if (d) void runAdd(picking.entry, picking.ids, d.id, d.title); }} />
      )}

      <form className="card chat-compose" data-testid="compose" onSubmit={(ev) => { ev.preventDefault(); void send(); }}>
        <div className="chat-modes" role="group" aria-label="What the box does">
          <button type="button" data-testid="mode-ask" aria-pressed={mode === "ask"} onClick={() => setMode("ask")}>Ask</button>
          <button type="button" data-testid="mode-search" aria-pressed={mode === "search"} onClick={() => setMode("search")}>Search results</button>
        </div>
        <label htmlFor={uid + "-q"}>{mode === "ask" ? "Your question" : "What to search for"}</label>
        <textarea id={uid + "-q"} data-testid="compose-text" rows={3} maxLength={MAX_QUESTION} value={text} onChange={(ev) => setText(ev.target.value)}
          disabled={sending || (mode === "ask" && (off || s.gone))} aria-describedby={uid + "-hint"} />
        <p className="meta" id={uid + "-hint"} data-testid="compose-hint">
          {mode === "search"
            ? "Search results mode lists what the library holds on this. It does not ask the model and adds nothing to the chat."
            : off ? "Chat is not switched on on this server, so questions are refused."
              : s.gone ? "What this chat was about is gone, so new questions are refused."
                : "The model answers from what this chat can see and cites it."}
        </p>
        <div className="chat-send">
          <button type="submit" className="btn pri" data-testid="compose-send" disabled={sending || !text.trim() || (mode === "ask" && (off || s.gone))}>{sending ? "Asking" : nSearchLabel}</button>
        </div>
        <div role="status" aria-live="polite">{problem && <p className="err" data-testid="compose-problem">{problem}</p>}</div>
      </form>

      {mode === "search" && asked && (
        <section className="card" aria-label="Search results" data-testid="search-mode">
          <PickerResults key={asked} query={asked} limit={10} label={"Results for " + asked} testId="chat-search"
            open={(item, content) => item.kind === "source"
              ? <Link to={itemUrl("source", item.id)} className="row" data-testid="hit" onClick={() => titles.remember("source", item.id, item.title)}>{content}</Link>
              : <Link to="/library" className="row" data-testid="hit">{content}</Link>}
            extra={(i) => i.kind === "source" ? <button type="button" data-testid="hit-chat" onClick={() => onStart("source", i.id)}>Chat about this source</button> : null} />
          <MyDocuments key={"docs-" + asked} q={asked} onStart={onStart} />
        </section>
      )}
    </div>
  );
}

// your own documents that match the search (the shared search never returns a document): each can open a chat about it
function MyDocuments({ q, onStart }: { q: string; onStart: (k: Kind, id: string | null) => void }) {
  const [rows, setRows] = useState<PickerItem[] | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    searchMyDocuments(q, new AbortController().signal).then((r) => { if (live.current) setRows(r); }, () => { if (live.current) setRows([]); });
    return () => { live.current = false; };
  }, [q]);
  if (!rows || rows.length === 0) return null;
  const chat = async (path: string) => { const id = await documentId(path); if (id) onStart("document", id); };
  return (
    <div data-testid="search-docs">
      <h3>Your documents</h3>
      <ul className="plain">
        {rows.slice(0, 10).map((d) => <li key={d.id} className="doc-hit"><span className="chat-title" data-testid="doc-hit">{d.title}</span> <button type="button" data-testid="doc-hit-chat" onClick={() => void chat(d.id)}>Chat about this document</button></li>)}
      </ul>
    </div>
  );
}
