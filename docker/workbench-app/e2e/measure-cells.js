// The SAME measuring function, run on the canvas and on the build. Returns {cell: value}.
(() => {
  const P = ["font-size", "font-weight", "color", "background-color", "border-top-color", "border-top-width", "border-top-left-radius", "padding-top", "padding-left"];
  const isBuild = !!document.querySelector('[data-testid=voices]');
  const vis = (e) => e && e.getBoundingClientRect().width > 0;
  const q = (s, r = document) => [...r.querySelectorAll(s)].find(vis);
  const fs = [...document.querySelectorAll('.f')].filter(vis);
  const row = (l) => fs.find((x) => (x.querySelector('.fl')?.textContent || '').trim().startsWith(l));
  const out = {};
  const put = (n, e, extra = []) => {
    if (!e) { out[n] = 'ABSENT'; return; }
    const c = getComputedStyle(e), b = e.getBoundingClientRect();
    for (const p of P) out[n + ' ' + p] = c.getPropertyValue(p);
    out[n + ' height'] = Math.round(b.height * 10) / 10 + 'px';
    for (const x of extra) out[n + ' ' + x] = c.getPropertyValue(x);
  };
  const form = fs[0].parentElement;
  const h2 = form.querySelector('h2');
  put('heading', h2);
  out['heading line: texts'] = [...h2.parentElement.children].filter(vis).map((e) => e.textContent.trim()).join(' | ');
  const chip = q('.chip'); put('focus chip', chip, ['column-gap']); put('focus chip x', chip && chip.querySelector('button'));
  put('focus button', chip && row('Focus').querySelector('.dd'));
  put('menu button caret', q('.f .dd .caret'));
  put('kind or link tag', q('.gr .tag')); put('grounded row', q('.gr'), ['column-gap']);
  if (row('System prompt')) { const s = row('System prompt'); put('prompt line', s.querySelector('.meta')); put('prompt button', s.querySelector('.btn')); }
  if (row('Voice')) { const pv = [...row('Voice').querySelectorAll('.btn')].pop(); put('Preview', pv); const d = row('Voice').querySelector('.dd').getBoundingClientRect(), v = pv.getBoundingClientRect(); out['Preview gap from the menu button'] = Math.round(v.left - d.right) + 'px'; }
  const mem = [...document.querySelectorAll('.mem')].filter(vis).find((m) => !m.classList.contains('you'));
  if (mem) {
    put('member row', mem, ['column-gap']); put('member number', mem.children[0]); out['member number width'] = Math.round(mem.children[0].getBoundingClientRect().width) + 'px';
    put('member name', mem.children[1]); put('member tag', mem.querySelector('.tag')); const u = [...mem.querySelectorAll('.tag')].find((t) => t.textContent.trim() === 'Untested') || q('.mem .tag.t-on'); put('Untested tag', u);
    const bt = [...mem.querySelectorAll('button')]; put('arrow', bt[0]); out['gap between arrows'] = Math.round(bt[1].getBoundingClientRect().left - bt[0].getBoundingClientRect().right) + 'px';
    const ms = [...document.querySelectorAll('.mem')].filter(vis); if (ms.length > 1) out['space between member rows'] = Math.round(ms[1].getBoundingClientRect().top - ms[0].getBoundingClientRect().bottom) + 'px';
  }
  const cbs = [...document.querySelectorAll('.cb')].filter(vis); const on = (e) => (isBuild ? e.checked : e.classList.contains('cbon'));
  if (cbs.length) { put('box off', cbs.find((e) => !on(e))); put('box on', cbs.find(on)); const l = cbs[0].parentElement.querySelector('span'); put('box words', l); out['space between boxes'] = Math.round(cbs[1].getBoundingClientRect().top - cbs[0].getBoundingClientRect().bottom) + 'px'; }
  const btn = (re) => [...form.querySelectorAll('button')].filter(vis).find((b) => re.test(b.textContent.trim()));
  put('Save', btn(/^Save$/)); const del = btn(/^Delete presenter/); if (del) { put('Delete', del); out['Delete words'] = del.textContent.trim(); }
  const mk = btn(/^Make it my default/); if (mk) put('Make it my default', mk);
  const last = fs[fs.length - 1].getBoundingClientRect(), sv = btn(/^Save$/).getBoundingClientRect(); if (row('Use it for')) out['space from the last row to Save'] = Math.round(sv.top - last.bottom) + 'px';
  for (const l of ['Description', 'Kind', 'Team', 'Language', 'Use it for', 'Speed', 'Stance', 'Speaking style', 'Name']) { const r = row(l); if (r) { out['hint of ' + l] = (r.querySelector('.fh')?.textContent || '(none)').trim(); out['rule colour of ' + l] = getComputedStyle(r).borderBottomColor; } }
  const ot = [...document.querySelectorAll(isBuild ? '.seg-o:not(.on)' : '.sg:not(.sgon)')].find(vis); put('segment not chosen', ot); const o = q(isBuild ? '.seg-o.on' : '.sgon'); put('segment chosen', o);
  const seg = q('.seg'); if (seg) { const c = getComputedStyle(seg); out['segmented border colour'] = c.borderTopColor; }
  const a = q('.f textarea'); if (a) { out['text area colour'] = getComputedStyle(a).color; out['text area height'] = Math.round(a.getBoundingClientRect().height) + 'px'; out['text area width = control column'] = String(Math.abs(a.getBoundingClientRect().width - a.closest('.f').children[1].getBoundingClientRect().width) < 1.5); }
  out['row labels, in order'] = fs.map((x) => { const l = x.querySelector('.fl'); return (l.querySelector('.f-label') || l.firstChild)?.textContent.trim() || ''; }).filter(Boolean).join(' | ');
  return JSON.stringify(out);
})()
