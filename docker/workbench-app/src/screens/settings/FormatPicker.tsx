// Settings: "Starting format for a new episode" (rwr-set-pickers-r2, podcast.default_format; validation.picker = "podcast_format").
// The choices are the person's OWN formats (Cast and voices, scope=mine), each with its cast: a format is a cast plus its briefing, so the
// row says who speaks. Never free text. ItemPicker is the one picker for LIBRARY items (it asks the library search); a person's few formats
// are a fixed set, so they are a radio group in a list that scrolls (the artboard draws a vertical radio list), never a select. No search box
// here: the settings screen holds no list-search component (test/settings.test.tsx), and the library search is ItemPicker's alone.
// The stored value is a format's id (a name also counts: the server accepts either); one that matches no format of the person's still shows,
// as itself with "not in the list", and can be changed. Nothing is written to storage and no format name goes to the page title.
import { useEffect, useId, useMemo, useState } from "react";
import { Link } from "../../shell/Link";
import { readFormats, readTeams, FORMAT_KINDS, type Format, type Team } from "../voices/voices-data";
import { sameWho, type Who } from "./settings-data";

type Mode = { s: "loading" } | { s: "failed" } | { s: "ok"; formats: Format[]; teams: Team[] };

export function FormatPicker({ value, labelledBy, disabled, who, onPick }: {
  value: string | null; labelledBy: string; disabled: boolean; who: () => Who; onPick: (id: string) => void;
}) {
  const id = useId();
  const [mode, setMode] = useState<Mode>({ s: "loading" });
  const [turn, setTurn] = useState(0);

  useEffect(() => {
    let live = true;
    const w = who();
    setMode({ s: "loading" });
    Promise.all([readFormats(), readTeams()]).then(
      ([f, t]) => { if (live && sameWho(w, who())) setMode({ s: "ok", formats: f.rows, teams: t.rows }); },
      () => { if (live && sameWho(w, who())) setMode({ s: "failed" }); },
    );
    return () => { live = false; };
  }, [turn]); // eslint-disable-line react-hooks/exhaustive-deps

  const rows = useMemo(() => {
    if (mode.s !== "ok") return [];
    return mode.formats.map((f) => {
      const team = mode.teams.find((t) => t.id === f.teamId);
      const cast = team ? team.members.map((m) => m.name).filter(Boolean) : [];
      const kind = FORMAT_KINDS.find((k) => k.key === f.kind)?.label ?? "";
      return { f, cast, kind };
    });
  }, [mode]);

  if (mode.s === "loading") return <p className="meta" role="status" data-testid="format-loading">Loading your formats...</p>;
  if (mode.s === "failed") return <p className="meta" role="alert" data-testid="format-failed">Could not read your formats. <button type="button" onClick={() => setTurn((n) => n + 1)}>Try again</button></p>;
  if (rows.length === 0) {
    return (
      <p className="meta" data-testid="format-none">
        You have no formats yet. A format is a cast plus its briefing: <Link to="/cast">make one in Cast and voices</Link>.
      </p>
    );
  }
  const shown = rows;
  const mine = value === null ? null : rows.find(({ f }) => f.id === value || f.name === value) ?? null;
  const unknown = value !== null && value !== "" && !mine;
  return (
    <div className="fmt-pick" data-testid="format-picker">
      <div role="radiogroup" aria-labelledby={labelledBy} className="fmt-list" data-testid="control">
        {unknown && (
          <label className="fmt-o on" data-testid="format-unknown">
            <input type="radio" name={id} checked readOnly disabled={disabled} />
            <span className="fmt-name">{value}</span>
            <span className="meta">Not in the list of your formats. Pick one to change it.</span>
          </label>
        )}
        {shown.map(({ f, cast, kind }) => {
          const on = mine?.f.id === f.id;
          return (
            <label key={f.id} className={"fmt-o" + (on ? " on" : "")} data-testid={"format-" + f.id}>
              <input type="radio" name={id} checked={on} disabled={disabled} onChange={() => onPick(f.id)} />
              <span className="fmt-name">{f.name}</span>
              <span className="meta">{[kind, cast.length ? "Cast: " + cast.join(", ") : "No cast yet"].filter(Boolean).join(" · ")}</span>
            </label>
          );
        })}
      </div>
    </div>
  );
}
