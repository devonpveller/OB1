// Settings > Privacy defaults (rwr-set-account-privacy): the privacy stance, and nothing the screen cannot back. Read-only: the server stores no
// "new personal items are..." or "keep my private notes out of shared wiki pages" setting, so those controls are not drawn. Every sentence comes from
// privacy-data.ts, which lists the test that backs it; the sentences that depend on sign-in follow it (use-sign-in.ts).
import { Link } from "../../shell/Link";
import { CARDS, STANCE, WIRED, YOUR_DATA, textOf, type Mode } from "./privacy-data";
import { useSignIn } from "./use-sign-in";

const Lock = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" focusable="false"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 018 0v3" /></svg>
);
export const CHECKING = "Checking whether sign-in is on...";

export function Privacy({ subject, epoch }: { subject: string | null; epoch: () => number }) {
  const sign = useSignIn(subject, epoch);
  const m: Mode | null = sign === "loading" ? null : sign;
  // while the sign-in read is out, a sentence that depends on it says so instead of guessing
  const say = (s: Parameters<typeof textOf>[0]) => (typeof s.text !== "string" && m === null ? CHECKING : textOf(s, m ?? "unknown"));
  return (
    <div data-testid="privacy" data-signin={sign}>
      <div className="pbox" data-testid="stance-box" role="region" aria-labelledby="stance-h">
        <h3 id="stance-h">Our privacy stance: local first</h3>
        <div className="grid3">
          {CARDS.map((c) => (
            <div className="cell" key={c.id} data-testid={"stance-card-" + c.id}>
              <div className="cell-h"><span className={"tag tag-" + c.tag}>{c.title}</span></div>
              <div className="cell-t">{say(c.s)}</div>
            </div>
          ))}
        </div>
        <div className="tbl-wrap">
          <table className="tbl" data-testid="stance-table">
            <thead><tr><th scope="col">Where</th><th scope="col">What it uses</th><th scope="col">With private items</th></tr></thead>
            <tbody>
              {STANCE.map((r) => (
                <tr key={r.where} data-testid={"stance-row-" + r.where}>
                  <th scope="row" className="tbl-where">{r.where}</th><td data-label="What it uses">{say(r.uses)}</td><td className="meta" data-label="With private items">{say(r.priv)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="srow acct-row" data-testid="locked-local">
        <div className="s-main">
          <span className="s-head"><span className="s-label" id="lk0">{WIRED.label}</span></span>
          <p className="meta">{textOf(WIRED.s, "on")}</p>
        </div>
        <div className="s-side"><span className="plock" role="note" aria-labelledby="lk0" data-testid="lock-chip"><Lock /> {WIRED.chip}</span></div>
      </div>
      <div className="srow acct-row" data-testid="private-items">
        <div className="s-main">
          <span className="s-head"><span className="s-label">{YOUR_DATA.label}</span></span>
          <p className="meta">{textOf(YOUR_DATA.s, "on")}</p>
        </div>
        <div className="s-side"><Link to="/your-data" className="btn sm" data-testid="see-your-data">{YOUR_DATA.link}</Link></div>
      </div>
    </div>
  );
}
