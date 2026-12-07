// The emitters' two hooks (rwr-attention-emitters): a screen that shows something a person opened and read calls
//   useTrackOpen(topicId("source", id))      once when the thing is shown (pass null while it is loading, missing or failed)
//   useTrackMinutes(topicId("source", id))   one "minutes" event per full minute the thing stays open AND the tab is visible
// The argument is an opaque id from topicId(); a title, a name or typed text is refused by track() and by the static call-site test.
// Neither hook blocks, throws or retries; both write nothing to the browser; both go quiet at unmount (no minute after the screen
// is gone) and when the person on the page changes (the screen is keyed by the person and remounts).
import { useEffect } from "react";
import { attentionSubject, track } from "./attention";

const TICK_MS = 1000;
const MINUTE_S = 60;

export function useTrackOpen(topic: string | null) {
  useEffect(() => {
    if (topic === null) return;
    track(topic, "open", 1, attentionSubject());
  }, [topic]);
}

export function useTrackMinutes(topic: string | null) {
  useEffect(() => {
    if (topic === null) return;
    const as = attentionSubject();
    let seen = 0;
    const t = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return; // a hidden tab does not count
      seen += 1;
      if (seen >= MINUTE_S) { seen = 0; track(topic, "minutes", 1, as); }
    }, TICK_MS);
    return () => clearInterval(t);
  }, [topic]);
}
