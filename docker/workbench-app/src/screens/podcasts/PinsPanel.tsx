// The pins of the episode that is playing, in the rail of Now playing (rwr-pod-pins-ui): "Pin this moment" (the big button), the pins of this episode by moment
// with ONE control per pin ("Play 12:40"; "Pause" while that moment plays, the row tinted), and the hook the chapter strip reads for its markers. The list is
// the caller's OWN pins (GET /podcasts/{id}/pins): another person's pin on a shared episode is not in it. There is no "More" menu and no delete on a row:
// the canvas draws one control per pin.
//
// Every read is for the episode the PLAYER holds and the person the page showed when it began: an answer that arrives late (another episode, another person,
// a reset) is dropped, and the list is read again when a pin was made or its note changed.
import { useEffect, useRef, useState } from "react";
import { FailureCard, words } from "../../components/failure";
import { playEpisode, togglePlay, usePlayer } from "../../lib/player";
import { useToast } from "../../shell/Toast";
import { lineAt, segmentOfLine, type Script } from "./now-data";
import { pinThisMoment } from "./pin-actions";
import { activePinId, readEpisodePins } from "./pins-data";
import { usePinBusy, usePinsVersion } from "./pins-store";
import { lengthText, type Pin } from "./podcasts-data";

export type PinsRead = { id: string; session: number; state: "loading" | "failed" } | { id: string; session: number; state: "ok"; pins: Pin[] };

/** The caller's own pins on the episode the player holds. [read, reload]. Read again for every fresh load of the player (`session`: the same episode played
 *  again by the next person is a new read) and whenever a pin was made or changed; reads are ordered (see below): an older answer is kept when no newer one was
 *  applied, and an answer for another episode or session is dropped (a reset or a different person closes the player, which moves the session). */
export function usePins(episodeId: string | null, session: number): [PinsRead | null, () => void] {
  const [r, setR] = useState<PinsRead | null>(null);
  const [tick, setTick] = useState(0);
  const version = usePinsVersion();
  // Ordered reads (rwr-list-reload-r2, as useList): every read takes the next number; a success is kept when it is above the last APPLIED one and still belongs to
  // this episode and session, a failure only when it is the latest read (and never over a list that is on screen). A different episode or session, and an
  // unmount, take every number issued so far.
  const seq = useRef(0), applied = useRef(0), scope = useRef(""), mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const key = episodeId ? `${episodeId}|${session}` : "";
    if (key !== scope.current) { scope.current = key; applied.current = seq.current; }
    if (!episodeId) { setR(null); return; }
    const mine = ++seq.current;
    setR((cur) => (cur && cur.id === episodeId && cur.session === session && cur.state === "ok" ? cur : { id: episodeId, session, state: "loading" })); // a re-read keeps what is on screen
    readEpisodePins(episodeId).then(
      (pins) => { if (mounted.current && scope.current === key && mine > applied.current) { applied.current = mine; setR({ id: episodeId, session, state: "ok", pins }); } },
      () => { if (mounted.current && scope.current === key && mine === seq.current && mine > applied.current) setR((cur) => (cur && cur.id === episodeId && cur.session === session && cur.state === "ok" ? cur : { id: episodeId, session, state: "failed" })); },
    );
  }, [episodeId, session, tick, version]);
  return [r, () => setTick((n) => n + 1)];
}

/** What was being said at a moment: "Power draw: the start of the line" (text only; null when the script has no line times). */
export function saidAt(script: Script | null, position: number): string | null {
  if (!script || !script.lineSeeking) return null;
  const i = lineAt(script.lines, position);
  if (i === null) return null;
  const chapter = script.segments[segmentOfLine(script, i)]?.title ?? "";
  const t = script.lines[i].text.replace(/\s+/g, " ").trim();
  const said = t.length > 52 ? t.slice(0, 52) + "…" : t;
  return chapter ? `${chapter}: ${said}` : said;
}

export function PinThisButton({ subject }: { subject: string | null }) {
  const p = usePlayer();
  const busy = usePinBusy();
  const toast = useToast();
  return (
    <>
      <button type="button" className="np-pin" data-testid="np-pin" aria-busy={busy} disabled={!p.id || p.status === "error" || busy || !subject} onClick={() => void pinThisMoment(subject, toast)}>Pin this moment</button>
      <span className="meta">Saves the time and where it was said. Big on purpose, so it works at a glance.</span>
    </>
  );
}

export function EpisodePins({ read, reload, script, title }: { read: PinsRead | null; reload: () => void; script: Script | null; title: string | null }) {
  const player = usePlayer();
  const pins = read && read.id === player.id && read.session === player.session && read.state === "ok" ? read.pins : null;
  const failed = !!read && read.id === player.id && read.session === player.session && read.state === "failed";
  const on = pins && player.id ? activePinId(pins, player.id, player) : null;
  return (
    <div className="np-pins" data-testid="np-pins">
      <span className="np-lab" data-testid="np-pins-head">Pins in this episode{pins ? ` · ${pins.length}` : ""}</span>
      <span className="meta np-pins-hint">Play jumps to the moment. Its links are in Drawn from, above.</span>
      {failed && (
        <FailureCard testid="np-pins-failed" what={words("The pins for this episode could not be loaded.")} fixable={false}
          next={words("Your pins are kept. Retry asks again.")} onRetry={async () => { reload(); }} />
      )}
      {!pins && !failed && <span className="meta" role="status">Loading your pins...</span>}
      {pins && pins.length === 0 && <span className="meta" data-testid="np-pins-empty">No pins here yet.</span>}
      {pins && pins.length > 0 && (
        <ul className="plain np-pin-list">
          {pins.map((x) => {
            const isOn = on === x.id;
            const said = saidAt(script, x.position);
            return (
              <li key={x.id} className={"np-pin-row" + (isOn ? " on" : "")} data-testid="np-pin-row" data-id={x.id}>
                <button type="button" className="btn xs pri np-pin-play" aria-pressed={isOn} data-testid="np-pin-play"
                  onClick={() => (isOn ? togglePlay() : playEpisode(x.episodeId, title, { at: x.position, seconds: x.episodeSeconds }))}>{isOn ? "Pause" : `Play ${lengthText(x.position) || "0:00"}`}</button>
                <span className="np-pin-text">
                  {said && <span className="np-pin-said" data-testid="np-pin-said">{said}</span>}
                  <span className="meta np-pin-note" data-testid="np-pin-note">{x.note ? `Note: ${x.note}` : "no note"}</span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
