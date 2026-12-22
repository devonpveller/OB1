// Settings > Privacy defaults (rwr-set-account-privacy): the privacy stance and what is fixed about it. Read-only on purpose: the server stores no
// "new personal items are..." or "keep my private notes out of shared wiki pages" setting (the registry holds none), so those two controls are not drawn
// (findings: named, with the keys they would need). What is here is true of the system as it runs; privacy-data.ts says what backs each line.
import { Link } from "../../shell/Link";
import { CARDS, LOCKED, STANCE } from "./privacy-data";

const Lock = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" focusable="false"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 018 0v3" /></svg>
);

export function Privacy() {
  return (
    <div data-testid="privacy">
      <div className="pbox" data-testid="stance-box" role="region" aria-labelledby="stance-h">
        <h3 id="stance-h">Our privacy stance: local first</h3>
        <p className="meta pbox-lead">Everything runs on this server. A cloud tool only ever reads items marked for the cloud, never your private or shared workbench material.</p>
        <div className="grid3">
          {CARDS.map((c) => (
            <div className="cell" key={c.id} data-testid={"stance-card-" + c.id}>
              <div className="cell-h"><span className={"tag tag-" + c.tag}>{c.title}</span></div>
              <div className="cell-t">{c.text}</div>
            </div>
          ))}
        </div>
        <div className="tbl-wrap">
          <table className="tbl" data-testid="stance-table">
            <thead><tr><th scope="col">Where</th><th scope="col">What it uses</th><th scope="col">With private items</th></tr></thead>
            <tbody>
              {STANCE.map((r) => (
                <tr key={r.where} data-testid={"stance-row-" + r.where}>
                  <th scope="row" className="tbl-where">{r.where}</th><td data-label="What it uses">{r.uses}</td><td className="meta" data-label="With private items">{r.priv}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {([LOCKED.local, LOCKED.question] as const).map((l, i) => (
        <div className="srow acct-row" key={l.label} data-testid={i === 0 ? "locked-local" : "locked-question"}>
          <div className="s-main">
            <span className="s-head"><span className="s-label" id={"lk" + i}>{l.label}</span>{i === 0 && <><span className="tag tag-only_you">Only you</span><span className="tag tag-on_server">Stays on this server</span></>}</span>
            <p className="meta">{l.help}</p>
          </div>
          <div className="s-side"><span className="plock" role="note" aria-labelledby={"lk" + i} data-testid="lock-chip"><Lock /> {l.value}</span></div>
        </div>
      ))}
      <div className="srow acct-row" data-testid="private-items">
        <div className="s-main">
          <span className="s-head"><span className="s-label">Your private items</span><span className="tag tag-only_you">Only you</span></span>
          <p className="meta">What is private to you is listed in Your data, where you can also take a copy.</p>
        </div>
        <div className="s-side"><Link to="/your-data" className="btn sm" data-testid="see-your-data">See them in Your data</Link></div>
      </div>
    </div>
  );
}
