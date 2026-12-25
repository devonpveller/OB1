// Settings > Attention (rwr-attention-api; Q7): tracking is off until you switch it on, and you are asked once, with a plain
// description of exactly what is counted, what is never kept, how it is used and that it is private to you. Then: Pause,
// switch off, per-topic "don't track", and Clear history (you type the phrase; it deletes for good). Every word of the
// description is the server's (the `notice` of GET contract/attention), shown as it is. Nothing is kept in the browser.
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../../lib/api";
import { isLost, LOST_UNSURE, readBack } from "../../lib/lost-answer";
import { guardedWrite, sameWho, type Who } from "./settings-data";
import { CLEAR_PHRASE, clearAttention, dontTrack, readAttention, setAttention, toSlug, trackAgain, type AttentionState } from "../../lib/attention";

type Mode = { s: "loading" } | { s: "failed" } | { s: "ok"; a: AttentionState };

const NOT_CONFIRMED_ATTENTION = "Could not confirm who is signed in. Nothing was changed.";
// after a LOST answer the panel is read again; whether the write landed or not, the panel then shows what is stored, so this is true in both
export const ATTENTION_LOST = "The answer did not come back. The panel now shows what is saved.";
// the write answered and was applied; only the re-read of the panel failed (the panel on screen is the one from before)
export const ATTENTION_REREAD_FAILED = "That was saved, but the panel could not be read again. Reload the page to see it.";
const plain = (e: unknown) => e instanceof ApiError && e.status === 400 ? "That was not accepted. Nothing was changed." : "That did not work. Nothing was changed.";

export function Attention({ epoch, who, onStale }: { epoch: () => number; who: () => Who; onStale: () => void }) {
  const [mode, setMode] = useState<Mode>({ s: "loading" });
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [topic, setTopic] = useState("");
  const [typed, setTyped] = useState("");
  const busyRef = useRef(false);

  const load = useCallback(() => {
    const mine = epoch();
    readAttention().then((a) => { if (mine === epoch()) setMode({ s: "ok", a }); }, () => { if (mine === epoch()) setMode({ s: "failed" }); });
  }, [epoch]);
  useEffect(() => { setMode({ s: "loading" }); load(); }, [load]);

  const act = async (run: () => Promise<string | void>) => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setMsg("");
    const w = who(); // the person who clicked (turn, state epoch, subject): whoami before the write, the page again after it and before the re-read
    try {
      const g = await guardedWrite(w, who, run);
      if (g.kind === "other") { onStale(); return; } // nothing of it is shown, and the page reads again for whoever is there
      if (g.kind === "unknown") { setMsg(NOT_CONFIRMED_ATTENTION); return; }
      const said = g.value;
      if (said) setMsg(said);
      try {
        const a = await readAttention();
        if (sameWho(w, who())) setMode({ s: "ok", a });
      } catch { if (sameWho(w, who())) setMsg(ATTENTION_REREAD_FAILED); }
    } catch (e) {
      if (isLost(e)) {
        // the answer was lost: read the panel again and say what that shows (the page's own words, never the server's)
        const got = await readBack((signal) => readAttention(signal));
        if (sameWho(w, who())) {
          if (got.ok) { setMode({ s: "ok", a: got.value }); setMsg(ATTENTION_LOST); } else setMsg(LOST_UNSURE);
        }
      } else if (sameWho(w, who())) setMsg(plain(e));
    } finally {
      busyRef.current = false; setBusy(false);
    }
  };

  if (mode.s === "loading") return <p className="meta" role="status" data-testid="attention-loading">Loading...</p>;
  if (mode.s === "failed") return <p className="meta" data-testid="attention-failed">Could not load this. <button type="button" onClick={() => { setMode({ s: "loading" }); load(); }}>Try again</button></p>;
  const a = mode.a;
  const slug = toSlug(topic);

  return (
    <div data-testid="attention">
      <div className="card" data-testid="attention-notice">
        <p>{a.notice.counted}</p>
        <p>{a.notice.never_kept}</p>
        <p>{a.notice.used_for}</p>
        <p>{a.notice.private}</p>
        <p className="meta">{a.notice.retention}</p>
        {a.notice.untracked && <p className="meta" data-testid="attention-notice-untracked">{a.notice.untracked}</p>}
      </div>

      {!a.asked ? (
        <div data-testid="attention-ask">
          <p><strong>Switch attention tracking on?</strong> It is off until you say yes. You are asked once.</p>
          <button type="button" data-testid="attention-yes" disabled={busy} onClick={() => act(() => setAttention("on").then(() => "Attention tracking is on."))}>Switch on</button>{" "}
          <button type="button" data-testid="attention-no" disabled={busy} onClick={() => act(() => setAttention("off").then(() => "Attention tracking stays off."))}>Keep it off</button>
        </div>
      ) : (
        <div data-testid="attention-controls">
          <p data-testid="attention-state">Attention tracking is <strong>{a.state === "on" ? "on" : a.state === "paused" ? "paused (nothing is being recorded)" : "off"}</strong>.</p>
          {a.state === "on" && <button type="button" data-testid="attention-pause" disabled={busy} onClick={() => act(() => setAttention("paused").then(() => "Paused."))}>Pause</button>}
          {a.state === "paused" && <button type="button" data-testid="attention-resume" disabled={busy} onClick={() => act(() => setAttention("on").then(() => "Resumed."))}>Resume</button>}
          {a.state === "off" && <button type="button" data-testid="attention-on" disabled={busy} onClick={() => act(() => setAttention("on").then(() => "Attention tracking is on."))}>Switch on</button>}
          {a.state !== "off" && <>{" "}<button type="button" data-testid="attention-off" disabled={busy} onClick={() => act(() => setAttention("off").then(() => "Attention tracking is off."))}>Switch off</button></>}
        </div>
      )}

      {a.asked && (
        <>
          <h3>Topics you do not track</h3>
          {a.untracked.length === 0 ? <p className="meta" data-testid="attention-untracked-none">None. Every topic is tracked while tracking is on.</p> : (
            <ul data-testid="attention-untracked">
              {a.untracked.map((t) => (
                <li key={t}><span>{t}</span>{" "}<button type="button" className="link" disabled={busy} onClick={() => act(() => trackAgain(t))}>Track again</button></li>
              ))}
            </ul>
          )}
          <label>Stop tracking a topic{" "}
            <input type="text" data-testid="attention-topic" value={topic} maxLength={80} onChange={(e) => setTopic(e.target.value)} />
          </label>{" "}
          <button type="button" data-testid="attention-untrack" disabled={busy || !slug} onClick={() => { const t = slug!; setTopic(""); void act(() => dontTrack(t)); }}>Do not track</button>

          <h3>Clear history</h3>
          <p>{a.rows === 0 ? "No events are held for you." : `${a.rows} event${a.rows === 1 ? " is" : "s are"} held for you.`} Clear history deletes all of them for good.</p>
          <label>Type "{CLEAR_PHRASE}" to confirm{" "}
            <input type="text" data-testid="attention-clear-typed" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
          </label>{" "}
          <button type="button" data-testid="attention-clear" disabled={busy || typed !== CLEAR_PHRASE} onClick={() => { setTyped(""); void act(() => clearAttention(CLEAR_PHRASE).then((n) => `Deleted ${n} event${n === 1 ? "" : "s"}.`)); }}>Clear history</button>
        </>
      )}
      <p className="meta" role="status" data-testid="attention-msg">{msg}</p>
    </div>
  );
}
