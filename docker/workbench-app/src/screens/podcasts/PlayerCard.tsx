// The player card of Podcasts > Listen (rwr-pod-player): what is playing, a play / pause button, the time, and a link to Now playing. It reads the
// app-wide player (lib/player.ts); the audio element is the shell's, so closing this card is "Close" (the episode is put away), never a pause by
// accident. A failed audio load is the shared R4 card (components/failure): what happened, whether the person can fix it (no: it is on the server
// or the episode is gone), what happens next, Retry and Show details. The words are the app's; no text of the server's reaches the card.
import { FailureCard, words } from "../../components/failure";
import { Link } from "../../shell/Link";
import { closePlayer, retryPlayer, togglePlay, usePlayer } from "../../lib/player";
import { NOW_HREF } from "./now-data";
import { PinProblemCard } from "./PinProblem";
import { lengthText } from "./podcasts-data";

/** The R4 card for a failed audio load. Retry asks for the same episode again from where it was; there is no fix link (nothing in Settings fixes it). */
export function AudioFailed({ testid = "audio-failed" }: { testid?: string }) {
  const { code } = usePlayer();
  const two = (n: number) => String(n).padStart(2, "0");
  const d = new Date();
  // the one thing the browser tells about a failed load that the card may print: the network dropped (a line shape the allow-list knows); nothing else is shown
  const details = code === 2 ? [`${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}  the connection dropped`] : [];
  return (
    <FailureCard
      testid={testid}
      what={words("The audio for this episode could not be loaded.")}
      fixable={false}
      next={words("Nothing changes by itself. Retry asks for the audio again; Close puts the player away.")}
      onRetry={async () => { retryPlayer(); }} details={details}
    />
  );
}

export function PlayerCard({ onClose, subject }: { onClose: () => void; subject: string | null }) {
  const p = usePlayer();
  if (!p.id) return null;
  const err = p.status === "error";
  const playing = p.status === "playing";
  return (
    <section className="card pc-player" aria-labelledby="pc-player-h" data-testid="player" data-status={p.status}>
      <h2 id="pc-player-h">Now playing</h2>
      {p.title && <p className="pc-title" data-testid="player-title">{p.title}</p>}
      {err ? <AudioFailed testid="player-failed" /> : (
        <div className="pc-player-row">
          <button type="button" className="btn pri sm" data-testid="player-toggle" aria-pressed={playing} onClick={togglePlay}>{playing ? "Pause" : "Play"}</button>
          <span className="meta pc-player-time" data-testid="player-time">{lengthText(p.time) || "0:00"}{p.duration ? ` / ${lengthText(p.duration)}` : ""}</span>
          {p.status === "loading" && <span className="meta" role="status">Loading...</span>}
        </div>
      )}
      <PinProblemCard subject={subject} />
      <div className="pc-player-row">
        <Link to={NOW_HREF} className="btn sm" data-testid="player-open">Open Now playing</Link>
        <button type="button" className="btn sm" data-testid="player-close" onClick={() => { closePlayer(); onClose(); }}>Close</button>
      </div>
    </section>
  );
}
