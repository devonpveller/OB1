// Settings > Podcasts and voices: the artboard's "Your cast" card (rwr-set-pickers-r2): the team the chosen (else the default) format uses, who is in
// it (name, role, focus, voice) and a link to Cast and voices. Reads the person's OWN presenters, teams and formats (scope=mine, through voices-data);
// nothing is stored in the browser and nothing here names a private title anywhere but on the page. A read for another person is dropped.
import { useEffect, useState } from "react";
import { Link } from "../../shell/Link";
import { readFormats, readPresenters, readTeams, type Format, type Presenter, type Team } from "../voices/voices-data";
import { sameWho, type Who } from "./settings-data";

type Mode = { s: "loading" } | { s: "failed" } | { s: "ok"; formats: Format[]; teams: Team[]; presenters: Presenter[] };

export function CastCard({ chosen, who }: { chosen: string | null; who: () => Who }) {
  const [mode, setMode] = useState<Mode>({ s: "loading" });
  useEffect(() => {
    let live = true;
    const w = who();
    Promise.all([readFormats(), readTeams(), readPresenters()]).then(
      ([f, t, p]) => { if (live && sameWho(w, who())) setMode({ s: "ok", formats: f.rows, teams: t.rows, presenters: p.rows }); },
      () => { if (live && sameWho(w, who())) setMode({ s: "failed" }); },
    );
    return () => { live = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (mode.s !== "ok") return null; // loading, or failed: the format picker below says so; the card is only extra words
  const fmt = (chosen ? mode.formats.find((f) => f.id === chosen || f.name === chosen) : undefined) ?? mode.formats.find((f) => f.isDefault);
  const team = fmt ? mode.teams.find((t) => t.id === fmt.teamId) : undefined;
  if (!fmt || !team) return null;
  const members = team.members.map((m) => mode.presenters.find((p) => p.id === m.presenterId) ?? null);
  return (
    <div className="cast-card" data-testid="cast-card">
      <div className="cast-head">
        <h3>Your cast</h3>
        <span className="meta">Team &ldquo;{team.name}&rdquo;, used by {chosen && mode.formats.some((f) => f.id === chosen || f.name === chosen) ? "your chosen format" : "your default format"}</span>
        <Link to="/cast" className="btn sm pri">Edit cast and voices</Link>
      </div>
      <p className="meta">In Cast and voices: your own presenters, the casts other people shared, and the defaults every new person starts with.</p>
      <div className="cast-grid">
        {members.map((p, i) => (
          <div className="cast-cell" key={team.members[i].presenterId + i} data-testid="cast-member">
            <div className="s-label">{p ? p.name : team.members[i].name}</div>
            {p && p.role && <div className="meta">{p.role}</div>}
            {p && p.focus && <div className="meta">{p.focus}</div>}
            {p && p.voice.voice && <div className="meta">Voice: {p.voice.voice}</div>}
          </div>
        ))}
      </div>
    </div>
  );
}
