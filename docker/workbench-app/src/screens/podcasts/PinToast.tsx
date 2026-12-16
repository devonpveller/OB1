// The body of the toast after a pin (rwr-pod-pins-ui): "Pinned at 12:40", "Add a note" (a field of at most 500 characters and Save), and the dismiss
// button the toast layer draws. Saving is a write that follows an await, so it is guarded like the pin: the epoch and the person are checked again before
// it, and a failure says so in the app's own words and keeps what was typed. The note is drawn as text only.
import { useEffect, useRef, useState } from "react";
import { stateEpoch } from "../../lib/state";
import { getPlayerSubject } from "../../lib/player";
import { editPinNote, NOTE_MAX } from "./pins-data";
import { pinsChanged } from "./pins-store";
import { lengthText, UNCONFIRMED, whoIsSignedIn, type Pin } from "./podcasts-data";

const NOTE_FAILED = {
  gone: "That pin is not there any more. Nothing was changed.",
  bad: "Check the note (at most 500 characters) and try again. Nothing was changed.",
  failed: "Could not save the note. Nothing was changed. Try again.",
} as const;

export function PinToast({ pin, subject, dismiss }: { pin: Pin; subject: string; dismiss: () => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [msg, setMsg] = useState<string | null>(null);
  const live = useRef(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => { live.current = true; return () => { live.current = false; if (timer.current) clearTimeout(timer.current); }; }, []);

  async function save() {
    const note = text.trim();
    if (!note || state === "saving") return;
    setState("saving"); setMsg(null);
    const epoch = stateEpoch();
    const same = () => live.current && epoch === stateEpoch() && (getPlayerSubject() === null || getPlayerSubject() === subject);
    const who = await whoIsSignedIn(subject);
    if (!same() || who === "other") { setState("idle"); return; } // a different person: nothing is sent (and nothing is said)
    if (who === "unknown") { setState("idle"); setMsg(UNCONFIRMED); return; }
    const out = await editPinNote(pin.id, note);
    if (!same()) return;
    if (!out.ok) { setState("idle"); setMsg(NOTE_FAILED[out.kind]); return; }
    setState("saved");
    pinsChanged();
    timer.current = setTimeout(dismiss, 1500);
  }

  return (
    <span className="pt" data-testid="pin-toast">
      <span className="pt-row">
        <span>Pinned at {lengthText(pin.position) || "0:00"}</span>
        {state !== "saved" && <button type="button" data-testid="pin-add-note" aria-expanded={open} onClick={() => setOpen((o) => !o)}>Add a note</button>}
        {state === "saved" && <span className="pt-ok" role="status" data-testid="pin-note-saved">Note saved.</span>}
      </span>
      {open && state !== "saved" && (
        <span className="pt-row">
          <input type="text" aria-label="Note for this pin" placeholder="What do you want to remember?" value={text} maxLength={NOTE_MAX} autoComplete="off" autoFocus data-testid="pin-note-input"
            onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void save(); } }} />
          <button type="button" data-testid="pin-note-save" disabled={!text.trim() || state === "saving"} aria-busy={state === "saving"} onClick={() => void save()}>{state === "saving" ? "Saving..." : "Save note"}</button>
        </span>
      )}
      {msg && <span className="pt-err" role="alert" data-testid="pin-note-error">{msg}</span>}
    </span>
  );
}
