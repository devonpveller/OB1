// The one audio element of the whole app (rwr-pod-player), mounted ABOVE the router in the shell so it is never torn down when the person moves
// between screens. It has no browser controls: the mini player (top bar) and the Podcasts screens draw the controls and read lib/player.ts.
import { useEffect, useRef } from "react";
import { audioEvents, registerAudio, watchEpoch } from "../lib/player";

export function PlayerHost() {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const a = ref.current;
    if (!a) return;
    const on: [string, () => void][] = Object.entries(audioEvents).map(([name, fn]) => [name, fn as () => void]);
    for (const [name, fn] of on) a.addEventListener(name, fn);
    registerAudio(a);
    const off = watchEpoch();
    return () => { off(); registerAudio(null); for (const [name, fn] of on) a.removeEventListener(name, fn); };
  }, []);
  return <audio ref={ref} preload="metadata" data-testid="audio" />;
}
