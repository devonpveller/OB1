// The Podcasts screen as the shell mounts it for a test: the app's ONE audio element above it (PlayerHost) and the shell's own wiring of the signed-in
// person to the player (App.tsx: setPlayerSubject), so a test that renders only the screen still has a player and a person that closes it.
import { useEffect } from "react";
import { Podcasts } from "../src/screens/podcasts/Podcasts";
import { PlayerHost } from "../src/shell/PlayerHost";
import { setPlayerSubject } from "../src/lib/player";

export function WithPlayer(p: { subject: string | null; whoAnswered: boolean; onRetry?: () => void }) {
  useEffect(() => { setPlayerSubject(p.subject); }, [p.subject]);
  return <><PlayerHost /><Podcasts {...p} /></>;
}
