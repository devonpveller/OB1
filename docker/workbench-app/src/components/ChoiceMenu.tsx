// A menu for a FIXED set of choices (rwr-voices-pickers-r2): a button that opens a short panel with the choices (grouped, each with a
// note), a filter box when there are many, and a plain "nothing matches" line. It is for a closed list the screen already holds
// (languages, voices, speaking styles, models, segment counts); it never asks the library search and never draws a native select or
// datalist element. ItemPicker stays the one picker of LIBRARY items (test/picker-single.test.ts): this component uses none of its roles.
// Keyboard: Down / Up on the button opens it on the chosen row; Up / Down / Home / End move between rows; Enter or Space picks;
// Esc closes and returns to the button; Tab leaves and closes. Each row is a button with aria-pressed (the chosen one), one tab stop.
// A saved value that is not one of the choices is shown as the first row ("Saved value") and as the button's text, so it is kept as it is.
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";

export type MenuChoice = { v: string; text: string; note?: string; group?: string };

export function ChoiceMenu({ label, value, choices, onPick, disabled = false, testId, triggerText, placeholder = "Choose...", oddText, filterFrom = 8, groupOdd = "Saved value", noMatch = "Nothing matches." }: {
  /** the spoken name of the button (the field's name) */
  label: string;
  value: string;
  choices: MenuChoice[];
  onPick: (v: string) => void;
  disabled?: boolean;
  testId?: string;
  /** the button always says this (an "add" menu: "+ Add a focus"), whatever is chosen */
  triggerText?: string;
  placeholder?: string;
  /** how a saved value outside the choices reads (default: the value as it is) */
  oddText?: (v: string) => string;
  /** the filter box appears from this many choices */
  filterFrom?: number;
  groupOdd?: string;
  noMatch?: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const filterBox = useRef<HTMLInputElement>(null);
  const panelId = useId();
  const odd = triggerText === undefined && value !== "" && !choices.some((c) => c.v === value);
  const all = useMemo<MenuChoice[]>(
    () => (odd ? [{ v: value, text: oddText ? oddText(value) : value, note: "not in the list", group: groupOdd }, ...choices] : choices),
    [odd, value, choices, oddText, groupOdd],
  );
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return t === "" ? all : all.filter((c) => c.text.toLowerCase().includes(t) || (c.note ?? "").toLowerCase().includes(t) || c.v.toLowerCase().includes(t));
  }, [all, q]);
  const chosen = all.find((c) => c.v === value);
  const hasFilter = all.length >= filterFrom;
  // what the button says; its spoken name starts with the field's name and CONTAINS this text (label in name)
  const shownText = triggerText ?? (chosen ? chosen.text : placeholder);

  const itemsRef = useRef<(HTMLButtonElement | null)[]>([]);
  const focusRow = (i: number) => { setAt(i); requestAnimationFrame(() => itemsRef.current[i]?.focus()); };
  const close = (back: boolean) => { setOpen(false); setQ(""); if (back) btn.current?.focus(); };
  const openIt = () => {
    if (disabled) return;
    const i = Math.max(0, shown.findIndex((c) => c.v === value));
    setOpen(true); setAt(i);
    requestAnimationFrame(() => { (hasFilter ? filterBox.current : itemsRef.current[i])?.focus(); });
  };
  // a click or focus outside closes the panel (the person went elsewhere): focus stays where they put it
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (root.current && !root.current.contains(e.target as Node)) { setOpen(false); setQ(""); } };
    document.addEventListener("mousedown", away); document.addEventListener("focusin", away);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("focusin", away); };
  }, [open]);
  // the panel closes when the control goes off (the screen is waiting for a write)
  useEffect(() => { if (disabled && open) { setOpen(false); setQ(""); } }, [disabled, open]);

  const onKeys = (e: KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(true); return; }
    if (e.key === "Tab") { close(false); return; }
    const n = shown.length;
    if (n === 0) return;
    const inBox = (e.target as HTMLElement) === filterBox.current;
    const from = inBox ? -1 : at;
    if (e.key === "ArrowDown") { e.preventDefault(); focusRow(Math.min(n - 1, from + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); if (from <= 0 && hasFilter) { setAt(0); filterBox.current?.focus(); } else focusRow(Math.max(0, from - 1)); }
    else if (e.key === "Home" && !inBox) { e.preventDefault(); focusRow(0); }
    else if (e.key === "End" && !inBox) { e.preventDefault(); focusRow(n - 1); }
  };
  const pick = (c: MenuChoice) => { onPick(c.v); close(true); };

  let lastGroup: string | undefined;
  return (
    <div className="ctl choice" ref={root}>
      <button type="button" ref={btn} className="dd" data-testid={testId} aria-haspopup="true" aria-expanded={open} aria-controls={open ? panelId : undefined} disabled={disabled}
        aria-label={`${label}: ${shownText}`}
        onClick={() => (open ? close(false) : openIt())}
        onKeyDown={(e) => { if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); openIt(); } }}>
        <span className="dd-t">{shownText}</span><span className="caret" aria-hidden="true">{"▼"}</span>
      </button>
      {open && (
        <div className="menu" id={panelId} role="group" aria-label={`${label} choices`} data-testid="choice-panel" onKeyDown={onKeys}>
          {hasFilter && (
            <input ref={filterBox} type="text" className="menu-q" aria-label={`Filter ${label}`} placeholder="Type to filter" value={q} data-testid="choice-filter"
              onChange={(e) => { setQ(e.target.value); setAt(0); }} />
          )}
          {shown.length === 0 && <p className="meta menu-none" role="status" data-testid="choice-none">{noMatch}</p>}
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
        </div>
      )}
    </div>
  );
}
