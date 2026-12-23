// "+ Capture an idea" (rwr-idea-capture-ui): the Capture panel of canvas v95 (Ideas.dc.html state "Capture an idea"). One textarea, the line that
// says the idea is private and research starts on the person's schedule, Save the idea and Cancel. The text typed lives in this component's
// memory only: never the page title, the address or the browser's storage. Escape and Cancel close it and keep nothing.
// Saving is the parent's job (it holds the person guard and the list); this panel shows what came back: a missing text says why next to the
// box, and a failure is the shared R4 FailureCard with the text still in the box.
import { useEffect, useId, useRef, useState } from "react";
import { FailureCard, words } from "../../components/failure";
import { MAX_CAPTURE } from "./ideas-data";

export type Failure = { kind: "person" | "out" | "refused" | "denied" | "server" | "network"; status?: number };
export type CaptureAnswer = { kind: "saved" | "dropped" } | Failure;

const failed = (a: CaptureAnswer): a is Failure => a.kind !== "saved" && a.kind !== "dropped";
const clock = () => new Date().toTimeString().slice(0, 8);
const detailsOf = (a: { kind: string; status?: number }): string[] =>
  a.kind === "network" ? [`${clock()}  the connection dropped`] : a.kind === "server" && a.status && a.status >= 400 && a.status < 600 ? [`${clock()}  the server answered with status ${a.status}`] : [];

export function CapturePanel({ onSave, onClose }: { onSave: (text: string) => Promise<CaptureAnswer>; onClose: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [empty, setEmpty] = useState(false);
  const [fail, setFail] = useState<Failure | null>(null);
  const live = useRef(true);
  const sending = useRef(false); // set synchronously: a second click in the same tick never sends a second write
  const ta = useRef<HTMLTextAreaElement>(null);
  const textRef = useRef("");
  const id = useId(), emptyId = id + "-empty", helpId = id + "-help";
  useEffect(() => { live.current = true; ta.current?.focus(); return () => { live.current = false; }; }, []);

  const submit = async (): Promise<void> => {
    if (sending.current) return;
    const t = textRef.current;
    if (!t.trim()) { setEmpty(true); ta.current?.focus(); return; }
    sending.current = true; setBusy(true); setFail(null);
    let a: CaptureAnswer;
    try { a = await onSave(t); } catch { a = { kind: "network" }; }
    sending.current = false;
    if (!live.current) return;
    setBusy(false);
    if (!failed(a)) return;
    setFail(a);
  };
  const close = () => onClose();
  const n = text.length;
  return (
    <form className="card capture" id="capture-panel" data-testid="capture-panel" aria-labelledby={id + "-lab"} noValidate
      onSubmit={(e) => { e.preventDefault(); void submit(); }}
      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); if (!sending.current) close(); } }}>
      <label className="lab" id={id + "-lab"} htmlFor={id}>Capture an idea</label>
      <textarea id={id} ref={ta} rows={2} value={text} maxLength={MAX_CAPTURE} placeholder="What is the idea? A sentence or two is enough." data-testid="capture-text"
        aria-invalid={empty || undefined} aria-describedby={helpId + (empty ? " " + emptyId : "")}
        onChange={(e) => { textRef.current = e.target.value; setText(e.target.value); if (empty) setEmpty(false); }} />
      {empty && <p className="note-err" id={emptyId} role="alert" data-testid="capture-empty">Write the idea first: an empty idea cannot be saved.</p>}
      <span className="meta" id={helpId}>The idea is private to you. Research on it starts on your schedule, not immediately.</span>
      {n > 0 && <span className="meta" data-testid="capture-count">{n.toLocaleString("en-US")} of {MAX_CAPTURE.toLocaleString("en-US")} characters{n >= MAX_CAPTURE ? ": that is the most an idea can hold." : "."}</span>}
      {fail && <CaptureFailure a={fail} onRetry={async () => { await submit(); }} />}
      <div className="capture-actions">
        <button type="submit" className="btn pri" disabled={busy} data-testid="capture-save">{busy ? "Saving..." : "Save the idea"}</button>
        <button type="button" className="btn" onClick={close} disabled={busy} data-testid="capture-cancel">Cancel</button>
      </div>
    </form>
  );
}

// Every failure the capture can end in, in the app's own words (the server's text never reaches the card: Show details takes only the allow-listed lines).
// Each case states its own "Can you fix it?" line (noFixLine): the card's default "No. This is on the server" is true only of a server fault.
function CaptureFailure({ a, onRetry }: { a: Failure; onRetry: () => Promise<unknown> }) {
  const common = { testid: "capture-failed", fixable: false as const, details: detailsOf(a), onRetry };
  switch (a.kind) {
    case "person":
      return <FailureCard {...common} what={words("The idea was not saved: you are now signed in as someone else.")}
        noFixLine={words("Yes. Reload the page, sign in as yourself and write the idea again.")}
        next={words("Nothing was written for anyone. Your words are still in the box, but they are not saved.")} />;
    case "out":
      return <FailureCard {...common} what={words("The idea was not saved: you are signed out.")}
        noFixLine={words("Yes. Sign in again, then press Retry or write the idea again.")}
        next={words("Nothing was saved and your words are still in the box.")} />;
    case "refused":
      return <FailureCard {...common} what={words("The idea was not saved: the server did not accept this text.")}
        noFixLine={words("Yes. Change the words and save again.")}
        next={words("Nothing was saved and your words are still in the box. Change them and save again.")} />;
    case "denied":
      return <FailureCard {...common} what={words("The idea was not saved: this sign-in is not allowed to write ideas.")}
        noFixLine={words("No. This is not caused by your words, so changing them will not help.")}
        next={words("Nothing was saved and your words are still in the box. An admin can see why this sign-in is refused.")} />;
    case "network":
      return <FailureCard {...common} what={words("The idea was not saved: the server did not answer.")}
        noFixLine={words("No. The connection to the server dropped; nothing in your settings changes that.")}
        next={words("Nothing was saved and your words are still in the box. Press Retry once the connection is back.")} />;
    default:
      return <FailureCard {...common} what={words("The idea was not saved: the server had a problem.")}
        next={words("Nothing was saved and your words are still in the box. Press Retry in a moment; an admin can see why if it keeps failing.")} />;
  }
}
