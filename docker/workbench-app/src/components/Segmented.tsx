// A segmented control for a FIXED set of choices (rwr-voices-pickers-r2): one joined group of radios, drawn as the canvas's .seg. It is a
// native radio group underneath, so the arrow keys move within the set, the set is ONE tab stop, and each choice is spoken with the group's
// label. Never a native select element. A saved value that is not one of the choices is drawn as a choice of its own (checked, with a plain
// note) so opening and saving never changes or drops it; it stays until the person picks another.
// Any screen may use it: the styling is choice-controls.css, every rule of which starts with .cc (the root class this draws). Use Segmented for a
// few short choices (about five or fewer, one line); a longer or searchable list is a ChoiceMenu; library items are the ItemPicker.
import { useId } from "react";
import "./choice-controls.css";

export type SegChoice = { v: string; text: string; title?: string };

export function Segmented({ labelledBy, label, value, choices, onPick, disabled = false, testId, oddText, oddNote = "The saved value is not one of these. It stays as it is until you pick another." }: {
  /** the id of the visible label element (the spoken name of the group) */
  labelledBy?: string;
  /** the spoken name, when there is no visible label element */
  label?: string;
  /** what is stored ("" = nothing chosen) */
  value: string;
  choices: SegChoice[];
  onPick: (v: string) => void;
  disabled?: boolean;
  testId?: string;
  /** how a saved value outside the choices reads as a choice (default: the value as it is) */
  oddText?: (v: string) => string;
  oddNote?: string;
}) {
  const name = useId();
  const noteId = useId();
  const odd = value !== "" && !choices.some((c) => c.v === value);
  const all: (SegChoice & { odd?: boolean })[] = odd ? [...choices, { v: value, text: oddText ? oddText(value) : value, odd: true }] : choices;
  return (
    <div className="segwrap cc">
      <div role="radiogroup" aria-labelledby={labelledBy} aria-label={labelledBy ? undefined : label} aria-describedby={odd ? noteId : undefined} className="seg" data-testid={testId}>
        {all.map((c) => (
          <label key={(c.odd ? "odd:" : "") + c.v} className={"seg-o" + (value === c.v ? " on" : "") + (c.odd ? " odd" : "")} data-testid={c.odd ? "seg-odd" : undefined} title={(c as SegChoice).title}>
            <input type="radio" name={name} value={c.v} checked={value === c.v} disabled={disabled} onChange={() => onPick(c.v)} aria-label={c.odd ? `${c.text} (saved value, not in the list)` : undefined} />
            <span className="seg-t">{c.text}</span>
          </label>
        ))}
      </div>
      {odd && <span className="meta" id={noteId} data-testid="seg-odd-note">{oddNote}</span>}
    </div>
  );
}
