// A toast with Undo: a short message at the bottom that offers to take the action back. It is announced
// politely to a screen reader, stays 8 seconds (hovering or focusing it holds it, so a keyboard user has
// time), and Undo runs the caller's function once.
//
// A toast belongs to the person it was shown to: when the person on this page changes (shell-data calls
// resetState(), which bumps the state epoch - the whoami refresh, without a reload), EVERY toast is dropped at
// once, held or not, so no title of the previous person's stays on the next person's screen (rwr-docs-list r2).
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { stateEpoch, subscribeState } from "../lib/state";

// The person the toasts belong to (rwr-lib-saved-fid, review F1): the shell tells the toast layer who is signed in, and a CHANGE of person
// drops every toast at once, on its own, whether or not the shell also reset the state (an Undo must never outlive its person).
let toastSubject: string | null = null;
const subjectListeners = new Set<() => void>();
export function forgetToastSubject() { toastSubject = null; } // tests (and a fresh page) start with nobody known
// A missing subject (a who-am-I poll that failed or could not be read) is NOT a change of person and is ignored: the last KNOWN person is kept,
// and toasts drop only when it goes from one known person to a DIFFERENT known one. A real sign-out is not seen here (the shell reads it
// as the same missing answer); what it leaves behind cannot write, because every Undo checks who is signed in with the server before it sends.
export function setToastSubject(s: string | null | undefined) {
  if (typeof s !== "string" || s === "") return;
  const was = toastSubject;
  toastSubject = s;
  if (was !== null && was !== s) subjectListeners.forEach((f) => f());
}

export type ToastSpec = { message: string; undoLabel?: string; onUndo?: () => void; ms?: number; content?: (api: { dismiss: () => void }) => ReactNode }; // content: the toast's own body (rwr-pod-pins-ui: "Pinned at 12:40" and "Add a note") in place of the message line
type Item = ToastSpec & { id: number };
const Ctx = createContext<(t: ToastSpec) => void>(() => {});
export const useToast = () => useContext(Ctx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Item[]>([]);
  const seq = useRef(0);
  const dismiss = useCallback((id: number) => setItems((l) => l.filter((x) => x.id !== id)), []);
  const show = useCallback((t: ToastSpec) => setItems((l) => [...l, { ...t, id: ++seq.current }]), []);
  useEffect(() => {
    let epoch = stateEpoch();
    const off = subscribeState(() => {
      if (stateEpoch() !== epoch) { epoch = stateEpoch(); setItems([]); }
    });
    const onSubject = () => setItems([]); // a different person: nothing the last one was offered stays
    subjectListeners.add(onSubject);
    return () => { off(); subjectListeners.delete(onSubject); };
  }, []);
  return (
    <Ctx.Provider value={show}>
      {children}
      <div className="toasts" role="status" aria-live="polite" data-testid="toasts">
        {items.map((t) => <ToastView key={t.id} t={t} dismiss={dismiss} />)}
      </div>
    </Ctx.Provider>
  );
}

function ToastView({ t, dismiss }: { t: Item; dismiss: (id: number) => void }) {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (held) return;
    const h = setTimeout(() => dismiss(t.id), t.ms ?? 8000);
    return () => clearTimeout(h);
  }, [held, t.id, t.ms, dismiss]);
  return (
    <div className="toast" data-testid="toast" onMouseEnter={() => setHeld(true)} onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
      {t.content ? t.content({ dismiss: () => dismiss(t.id) }) : <span>{t.message}</span>}
      {t.onUndo && (
        <button type="button" className="toast-undo" data-testid="toast-undo"
          onClick={() => { const f = t.onUndo; dismiss(t.id); f?.(); }}>{t.undoLabel ?? "Undo"}</button>
      )}
      <button type="button" className="toast-x" aria-label="Dismiss" onClick={() => dismiss(t.id)}>x</button>
    </div>
  );
}
