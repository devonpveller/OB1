// ChoiceMenu: the app's menu for a CLOSED list the screen already holds (rwr-voices-pickers-r2). A button that opens a short panel with the
// choices (grouped, each with a note), a filter box when there are many, and a plain "nothing matches" line.
//
// WHEN TO USE WHICH
//   - ChoiceMenu   : a fixed or already-loaded list of words: languages, voices, speaking styles, models, counts, a person's own few teams. The
//                    list is in memory; filtering is a text match. Fewer than about five choices that all fit on one line are better as a
//                    Segmented set (components/Segmented.tsx), which is one joined group of radios.
//   - ItemPicker   : choosing LIBRARY items (sources, claims, topic pages, documents, thoughts): it asks the library search, filters and sorts
//                    the answer, and keeps a tray. test/picker-single.test.ts allows exactly one list search; this component never asks the
//                    library search and uses none of the picker's roles (it is a named group of buttons with aria-pressed, not a listbox).
// Any screen may use ChoiceMenu: it imports only choice-controls.css, whose every rule starts with .cc (the root class it draws).
//
// `custom` turns the filter box into "type your own or search for an existing one": typing filters the list and, when what was typed is not
// already a row, a last line "Add <typed>" adds it (Enter in the box does the same). The screen's `validate` says why a typed value is refused
// (empty, a duplicate in another letter case, too long, not allowed); the reason is shown under the box instead of the Add line.
// Keyboard: Down / Up on the button opens it (on the chosen row); in the panel Up / Down / Home / End move between rows, Enter or Space picks,
// Esc closes and returns to the button, Tab leaves and closes. Each row is a button with aria-pressed (the chosen one), one tab stop.
// Spoken: the button is "<label>: <chosen text>" (it contains its visible text); the panel is a named group; the filter box is named; a
// visible status line says how many rows match, or that nothing does, or what Enter will add (role=status, announced as it changes).
// A saved value that is not one of the choices is the first row ("Saved value") and the button's text, so it is kept as it is.
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import "./choice-controls.css";

// the one normal form text is compared in (filtering, exact match): a no-break space is a space, runs of white space are one, composed and decomposed
// letters are the same, case does not matter. Both sides always go through it, so a stored text with a no-break space is found by a typed plain space.
export const norm = (t: string): string => t.replace(/ /g, " ").replace(/\s+/g, " ").trim().normalize("NFC").toLowerCase();

export type MenuChoice = { v: string; text: string; note?: string; group?: string };
export type MenuCustom = {
  /** why this typed text cannot be added (null = it can) */
  validate: (typed: string) => string | null;
  /** the words of the last line, given the typed text */
  addText?: (typed: string) => string;
};

export function ChoiceMenu({ label, value, choices, onPick, disabled = false, testId, triggerText, placeholder = "Choose...", oddText, filterFrom = 8, groupOdd = "Saved value", noMatch = "Nothing matches.", custom, filterHint = "Type to filter", menuWidth }: {
  /** the spoken name of the button (the field's name) */
  label: string;
  value: string;
  choices: MenuChoice[];
  /** called with the chosen row's `v`, or (with `custom`) with the typed text when it is added */
  onPick: (v: string) => void;
  disabled?: boolean;
  testId?: string;
  /** the button always says this (an "add" menu: "+ Add a focus"), whatever is chosen */
  triggerText?: string;
  placeholder?: string;
  /** how a saved value outside the choices reads (default: the value as it is) */
  oddText?: (v: string) => string;
  /** the filter box appears from this many choices (always, with `custom`) */
  filterFrom?: number;
  groupOdd?: string;
  noMatch?: string;
  custom?: MenuCustom;
  filterHint?: string;
  /** the panel's content width in px (the canvas: 300, and 240 for an "add" menu); default 300 */
  menuWidth?: number;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const filterBox = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const odd = triggerText === undefined && value !== "" && !choices.some((c) => c.v === value);
  const all = useMemo<MenuChoice[]>(
    () => (odd ? [{ v: value, text: oddText ? oddText(value) : value, note: "not in the list", group: groupOdd }, ...choices] : choices),
    [odd, value, choices, oddText, groupOdd],
  );
  const shown = useMemo(() => {
    const t = norm(q);
    return t === "" ? all : all.filter((c) => norm(c.text).includes(t) || norm(c.note ?? "").includes(t) || norm(c.v).includes(t));
  }, [all, q]);
  const chosen = all.find((c) => c.v === value);
  const hasFilter = !!custom || all.length >= filterFrom;
  const shownText = triggerText ?? (chosen ? chosen.text : placeholder);
  const typed = q.trim();
  // with `custom`: the typed text, unless it is exactly a row already (then Enter picks that row)
  const exact = typed === "" ? undefined : all.find((c) => norm(c.text) === norm(typed) || norm(c.v) === norm(typed));
  const reason = custom && typed !== "" && !exact ? custom.validate(typed) : null;
  const canAdd = !!custom && typed !== "" && !exact && reason === null;
  const rowCount = shown.length + (canAdd ? 1 : 0);

  const itemsRef = useRef<(HTMLButtonElement | null)[]>([]);
  const focusRow = (i: number) => { setAt(i); requestAnimationFrame(() => itemsRef.current[i]?.focus()); };
  const close = (back: boolean) => { setOpen(false); setQ(""); if (back) btn.current?.focus(); };
  const openIt = () => {
    if (disabled) return;
    const i = Math.max(0, shown.findIndex((c) => c.v === value));
    setOpen(true); setAt(i);
    requestAnimationFrame(() => { (hasFilter ? filterBox.current : itemsRef.current[i])?.focus(); });
  };
  // the panel opens under its button; when that would run past the right edge of the window (a window between phone and desktop width), it is moved
  // left by exactly the overflow, and again whenever the window is resized while it is open. At phone width it is in the flow and is left alone.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const p = panel.current; if (!p) return;
      p.style.marginLeft = "";
      if (getComputedStyle(p).position !== "absolute") return;
      const r = p.getBoundingClientRect(), vw = document.documentElement.clientWidth;
      const over = r.right - (vw - 8);
      if (over > 0) p.style.marginLeft = -Math.min(over, Math.max(0, r.left - 8)) + "px";
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open, menuWidth]);
  // a click or focus outside closes the panel (the person went elsewhere): focus stays where they put it
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (root.current && !root.current.contains(e.target as Node)) { setOpen(false); setQ(""); } };
    document.addEventListener("mousedown", away); document.addEventListener("focusin", away);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("focusin", away); };
  }, [open]);
  // the panel closes when the control goes off (the screen is waiting for a write)
  useEffect(() => { if (disabled && open) { setOpen(false); setQ(""); } }, [disabled, open]);

  const pick = (c: MenuChoice) => { onPick(c.v); close(true); };
  const add = () => { if (!canAdd) return; onPick(typed); close(true); };
  const onKeys = (e: KeyboardEvent) => {
    // Escape (and Enter) that an input method sends while it is composing belongs to the composition: it must not close the menu or drop the text
    const composing = (e.nativeEvent as unknown as { isComposing?: boolean }).isComposing || (e.nativeEvent as unknown as { keyCode?: number }).keyCode === 229;
    if (e.key === "Escape") { if (composing) return; e.preventDefault(); e.stopPropagation(); close(true); return; }
    if (e.key === "Tab") { close(false); return; }
    const inBox = (e.target as HTMLElement) === filterBox.current;
    if (e.key === "Enter" && inBox) {
      // Enter that only confirms an input method's composition (Japanese, Chinese, Korean) is not "add": it must not add a half-typed text
      if ((e.nativeEvent as unknown as { isComposing?: boolean }).isComposing || (e.nativeEvent as unknown as { keyCode?: number }).keyCode === 229) return;
      e.preventDefault();
      if (custom) { if (exact) pick(exact); else add(); }
      else if (shown.length === 1) pick(shown[0]);
      return;
    }
    const n = rowCount;
    if (n === 0) return;
    const from = inBox ? -1 : at;
    if (e.key === "ArrowDown") { e.preventDefault(); focusRow(Math.min(n - 1, from + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); if (from <= 0 && hasFilter) { setAt(0); filterBox.current?.focus(); } else focusRow(Math.max(0, from - 1)); }
    else if (e.key === "Home" && !inBox) { e.preventDefault(); focusRow(0); }
    else if (e.key === "End" && !inBox) { e.preventDefault(); focusRow(n - 1); }
  };

  // what the status line says (announced as it changes)
  const status = typed === "" ? "" : canAdd ? `${shown.length === 0 ? "Nothing matches. " : `${shown.length} ${shown.length === 1 ? "match" : "matches"}. `}Press Enter to add it.`
    : reason ? "" : shown.length === 0 ? noMatch : `${shown.length} ${shown.length === 1 ? "match" : "matches"}.`;

  let lastGroup: string | undefined;
  return (
    <div className="ctl choice cc" ref={root}>
      <button type="button" ref={btn} className="dd" data-testid={testId} aria-haspopup="true" aria-expanded={open} aria-controls={open ? panelId : undefined} disabled={disabled}
        aria-label={`${label}: ${shownText}`}
        onClick={() => (open ? close(false) : openIt())}
        onKeyDown={(e) => { if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); openIt(); } }}>
        <span className="dd-t">{shownText}</span><span className="caret" aria-hidden="true">{"▼"}</span>
      </button>
      {open && (
        <div className="menu" ref={panel} id={panelId} style={menuWidth ? { width: menuWidth } : undefined} role="group" aria-label={`${label} choices`} data-testid="choice-panel" onKeyDown={onKeys}>
          {hasFilter && (
            <input ref={filterBox} type="text" className="menu-q" aria-label={custom ? `${filterHint} (${label})` : `Filter ${label}`} placeholder={filterHint} value={q} data-testid="choice-filter"
              autoComplete="off" onChange={(e) => { setQ(e.target.value); setAt(0); }} />
          )}
          {status !== "" && <p className="meta menu-count" role="status" data-testid={shown.length === 0 && !canAdd ? "choice-none" : "choice-count"}>{status}</p>}
          {reason && <p className="menu-reason" role="status" data-testid="choice-reason">{reason}</p>}
          {shown.length === 0 && typed === "" && <p className="meta menu-none" role="status" data-testid="choice-none">{noMatch}</p>}
          {shown.map((c, i) => {
            const head = c.group !== undefined && c.group !== lastGroup ? c.group : null;
            lastGroup = c.group;
            const on = c.v === value && triggerText === undefined;
            return (
              <div key={c.v + ":" + i} className="menu-row">
                {head !== null && <div className="mh" data-testid="choice-head">{head}</div>}
                <button type="button" ref={(el) => { itemsRef.current[i] = el; }} className={"mi" + (on ? " mion" : "")} aria-pressed={triggerText === undefined ? on : undefined}
                  tabIndex={i === at ? 0 : -1} data-testid="choice" data-v={c.v} onClick={() => pick(c)}>
                  <span className="mi-t">{c.text}</span>{c.note && <span className="meta mi-n">{c.note}</span>}
                </button>
              </div>
            );
          })}
          {canAdd && (
            <button type="button" ref={(el) => { itemsRef.current[shown.length] = el; }} className="mi mi-add" tabIndex={shown.length === at ? 0 : -1} data-testid="choice-add" onClick={add}>
              <span className="mi-t">{custom!.addText ? custom!.addText(typed) : `Add “${typed}”`}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
