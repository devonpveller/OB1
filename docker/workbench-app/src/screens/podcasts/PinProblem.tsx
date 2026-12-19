// A failed pin as the shared R4 card (rwr-pod-pins-ui): what happened, can you fix it (no: nothing in Settings changes it), what happens next, Retry when a second
// try can differ, Show details. The sentences are the app's own (words("...")); the server's text is never shown. It shows wherever the player is drawn (the
// Listen card, the rail of Now playing) while the failed moment's episode is the one loaded, so a pin made from the mini player on any screen can be retried.
import { FailureCard, words } from "../../components/failure";
import { usePlayer } from "../../lib/player";
import { useToast } from "../../shell/Toast";
import { pinThisMoment } from "./pin-actions";
import { dismissPinProblem, usePinProblem, type PinProblem } from "./pins-store";

const two = (n: number) => String(n).padStart(2, "0");
// the one thing the card may print about a failure, in a line shape the allow-list knows
function details(p: PinProblem): string[] {
  if (p.kind !== "failed") return [];
  const d = new Date();
  const clock = `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
  return [p.status !== null && p.status >= 400 && p.status <= 599 ? `${clock}  the server answered with status ${p.status}` : `${clock}  the connection dropped`];
}

export function PinProblemCard({ subject }: { subject: string | null }) {
  const problem = usePinProblem();
  const player = usePlayer();
  const toast = useToast();
  if (!problem || problem.episodeId !== player.id) return null;
  const again = async () => { await pinThisMoment(subject, toast, { episodeId: problem.episodeId, at: problem.at, knownLength: problem.knownLength }); };
  const common = { testid: "pin-problem", fixable: false as const, details: details(problem) };
  const card = (() => {
    switch (problem.kind) {
      case "past_end":
        return <FailureCard {...common} what={words("That moment is after the end of this episode.")} next={words("Nothing was saved. Move the playhead inside the episode and pin again.")} />;
      case "full":
        return <FailureCard {...common} what={words("This episode already has as many pins as one person can keep.")} next={words("Nothing was saved. Taking a pin away is not on this screen yet.")} />;
      case "gone":
        return <FailureCard {...common} what={words("This episode is not available any more, so nothing was pinned.")} next={words("Nothing was saved. Close the player and pick another episode.")} />;
      case "unconfirmed":
        return <FailureCard {...common} what={words("We could not confirm who is signed in, so nothing was changed.")} next={words("Nothing was saved. Retry checks again, then pins the moment you tapped.")} onRetry={again} />;
      default:
        return <FailureCard {...common} what={words("Could not pin this moment.")} next={words("Nothing was saved. Retry asks again; it pins the moment you tapped, not where the playhead is now.")} onRetry={again} />;
    }
  })();
  return (
    <div className="pp" data-testid="pin-problem-box">
      {card}
      <button type="button" className="btn xs" data-testid="pin-problem-dismiss" onClick={dismissPinProblem}>Dismiss</button>
    </div>
  );
}
