// The kept search box (rwr-r3-memory, R3): the pieces every search or filter box draws around useKeptQuery - the input with its x, the one
// line that says what is kept, and the recent searches offered as chips once the box is cleared (Search.dc.html, "Normal (last query kept)"
// and "Cleared (recent searches)"). The text and the chips are the person's own and live in memory and on the server, never in the browser.
import { useId } from "react";
import { getLockedDocument } from "../../lib/state";
import { MAX_LEN, keptLine, type Kept } from "../../lib/kept-query";

// the line under the box, and (cleared only) "Recent here:" with a chip for each recent search
export function KeptLine<T>({ kept, testid = "kept", onPick }: { kept: Kept<T>; testid?: string; onPick?: (q: string) => void }) {
  const doc = getLockedDocument();
  return (
    <div className="kq-line" data-testid={testid + "-row"}>
      <span className="meta" data-testid={testid + "-line"}>{keptLine(kept, kept.slot === "general" ? null : doc?.title ?? "your document")}</span>
      {kept.cleared && kept.recent.length > 0 && (
        <span className="kq-recent">
          <span className="meta">Recent here:</span>
          {kept.recent.map((q) => (
            <button key={q} type="button" className="kq-chip" onClick={() => { kept.pickRecent(q); onPick?.(q); }} data-testid={testid + "-chip"}>{q}</button>
          ))}
        </span>
      )}
    </div>
  );
}

// The x: shown while the box holds text; empties the box, keeps the chips
export function KeptClear<T>({ kept, testid = "kept", onClear }: { kept: Kept<T>; testid?: string; onClear?: () => void }) {
  if (kept.text === "") return null;
  return <button type="button" className="kq-x" onClick={() => { kept.clear(); onClear?.(); }} aria-label="Clear the search" data-testid={testid + "-x"}>{"\u00d7"}</button>;
}

// The bare box the artboards draw (Documents "Filter by title", Research "Find a run"): one input, no visible label, no x, no kept line. The query is still kept
// (and its recent ones), shown at once and kept after it rests; the artboards draw nothing more.
export function KeptField<T>({ kept, ariaLabel, placeholder, className, testid }: { kept: Kept<T>; ariaLabel: string; placeholder: string; className?: string; testid: string }) {
  return (
    <input type="text" className={"kq-field" + (className ? " " + className : "")} aria-label={ariaLabel} placeholder={placeholder} value={kept.text} maxLength={MAX_LEN}
      autoComplete="off" spellCheck={false} onChange={(e) => kept.setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); kept.submit(); } }}
      onBlur={kept.submit} data-testid={testid} />
  );
}

// A whole box: label, input, x and the kept line (the screens that draw their own input use KeptLine and KeptClear directly)
export function KeptBox<T>({ kept, label, placeholder, testid = "kept", inputTestid }: { kept: Kept<T>; label: string; placeholder?: string; testid?: string; inputTestid?: string }) {
  const id = useId();
  return (
    <div className="kq-box">
      <label htmlFor={id} className="meta">{label}</label>
      <div className="kq-row">
        <input id={id} type="text" className="kq-input" value={kept.text} maxLength={MAX_LEN} autoComplete="off" spellCheck={false} placeholder={placeholder}
          onChange={(e) => kept.setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); kept.submit(); } }} onBlur={kept.submit} data-testid={inputTestid ?? testid + "-input"} />
        <KeptClear kept={kept} testid={testid} />
      </div>
      <KeptLine kept={kept} testid={testid} />
    </div>
  );
}
