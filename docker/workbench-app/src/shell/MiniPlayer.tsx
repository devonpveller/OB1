// The mini player in the top bar (rwr-pod-player), canvas Podcasts.dc.html ".mp": the play / pause button, the episode's title (it opens Podcasts >
// Now playing), "elapsed / total", and a hairline for how far it has played. It shows only while an episode is loaded; the audio element itself
// is the host's (PlayerHost), so it keeps playing across screens. At 700 px and narrower only the button is left (CSS: .mp-t and .mp-time hide).
// Pin (rwr-pod-pins-ui) pins the moment the player is at and stays at 700 px. A failed load turns the button into "Try again" and the line under the title says so; the full card, with Show details, is on Podcasts.
import { retryPlayer, togglePlay, usePlayer } from "../lib/player";
import { pinThisMoment } from "../screens/podcasts/pin-actions";
import { usePinBusy } from "../screens/podcasts/pins-store";
import { NOW_HREF } from "../screens/podcasts/now-data";
import { lengthText } from "../screens/podcasts/podcasts-data";
import { Link } from "./Link";
import { useToast } from "./Toast";

export function MiniPlayer({ subject }: { subject: string | null }) {
  const p = usePlayer();
  const busy = usePinBusy();
  const toast = useToast();
  const active = p.id !== null;
  const err = p.status === "error";
  const playing = p.status === "playing";
  const pct = p.duration && p.duration > 0 ? Math.max(0, Math.min(100, Math.round((p.time / p.duration) * 100))) : 0;
  const label = err ? "Try again" : playing ? "Pause" : "Play";
  return (
    <div className="mp-slot" data-testid="mini-player-slot" role="group" aria-label="Now playing" hidden={!active}>
      {active && (
        <div className="mp" data-testid="mini-player" data-status={p.status}>
          <button type="button" className="mp-b" data-testid="mp-toggle" aria-label={label} title={label} onClick={() => (err ? retryPlayer() : togglePlay())}>
            {err ? (
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden="true"><path d="M4 12a8 8 0 1 0 3-6.2" /><path d="M4 4v5h5" /></svg>
            ) : playing ? (
              <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5" y="4" width="5" height="16" rx="1" /><rect x="14" y="4" width="5" height="16" rx="1" /></svg>
            ) : (
              <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4l13 8-13 8z" /></svg>
            )}
          </button>
          <Link to={NOW_HREF} className="mp-t" data-testid="mp-title" title="Open Now playing">
            <span className="mp-n">{p.title || "An episode"}</span>
            <span className="mp-s" data-testid="mp-state">{err ? "Could not load the audio" : playing ? "Playing" : p.status === "loading" ? "Loading" : "Paused"}</span>
          </Link>
          <span className="mp-time" data-testid="mp-time">{lengthText(p.time) || "0:00"}{p.duration ? ` / ${lengthText(p.duration)}` : ""}</span>
          <button type="button" className="mp-pin" data-testid="mp-pin" aria-label="Pin this moment" title="Pin this moment. A toast offers to add a note." aria-busy={busy} disabled={err || busy || !subject} onClick={() => void pinThisMoment(subject, toast)}>Pin</button>
          <span className="mp-bar" role="progressbar" aria-label="Played" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} data-testid="mp-bar"><span style={{ width: pct + "%" }} /></span>
        </div>
      )}
    </div>
  );
}
