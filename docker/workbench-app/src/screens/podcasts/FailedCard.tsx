// rwr-pod-failed: one failed episode as the shared R4 card (components/failure). Three branches, each with its own literal sentences
// (words("...")): a class is picked here from the server's class code; no text the server wrote is ever a sentence of the card.
import { FailureCard, words } from "../../components/failure";
import { detailLines, FIX_TO, teamFix } from "./failed-data";
import type { RenderRequest } from "./podcasts-data";

export function FailedCard({ r, onRetry }: { r: RenderRequest; onRetry: () => Promise<unknown> }) {
  const f = r.failure ?? { cls: "server" as const, step: null };
  const details = detailLines(f, r.updatedAt, r.error);
  if (f.cls === "team") {
    return (
      <FailureCard what={words("The team for this episode is not available to you, or it does not have the presenters the script needs.")}
        fixable fixableNote={words("Yes: check the team's presenters in Cast and voices.")} fixes={[{ label: words("Check the team in Cast and voices"), to: teamFix(r.teamId) }]}
        next={words("Nothing happens until you check that the team has the presenters the script names. Then Retry queues it again.")}
        onRetry={onRetry} details={details} />
    );
  }
  if (f.cls === "team_gone") {
    // a request keeps the team it was made with and nothing in Cast and voices can change it: no fix link and NO Retry (it would fail the same way)
    return (
      <FailureCard what={words("The episode was asked for with a team that is not yours.")} fixable={false}
        next={words("Retry would fail the same way, because a request keeps its team. Make the episode again with one of your teams.")} details={details} />
    );
  }
  if (f.cls === "sections") {
    return (
      <FailureCard what={words("The episode had too many sections to make in one go.")}
        fixable fixableNote={words("Yes: use fewer sections, or trim what goes in.")} fixes={[{ label: words("Choose fewer sections"), to: FIX_TO.sections }]}
        next={words("Nothing happens until you choose fewer sections. Then make the episode again.")}
        onRetry={onRetry} details={details} />
    );
  }
  return (
    <FailureCard what={words("The episode did not finish because something went wrong on the server.")}
      fixable={false}
      next={words("Nothing is retried on its own yet. Retry queues it again; if it fails again, tell an administrator.")}
      onRetry={onRetry} details={details} />
  );
}
