// Tester's own second choice of cells (test 3): distances, menus open, the own-prompt state, the Saved line, type families. Same code on canvas and build.
(async () => {
  const B = !!document.querySelector('[data-testid=voices]'); const out = {}; const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const vis = (e) => e && e.getBoundingClientRect().width > 0; const all = (s, r = document) => [...r.querySelectorAll(s)].filter(vis);
  const box = (e) => e.getBoundingClientRect(); const R = (n) => Math.round(n) + 'px';
  const cs = (n, e, ps) => { if (!e) { out[n] = 'ABSENT'; return; } const c = getComputedStyle(e); for (const p of ps) out[n + ' ' + p] = p === 'font-family' ? (/mono/i.test(c.fontFamily) ? 'mono' : 'sans') : c.getPropertyValue(p); };
  const row = (l) => all('.f').find((x) => (x.querySelector('.fl')?.textContent || '').trim().startsWith(l));
  const form = all('.f')[0].parentElement, h2 = form.querySelector('h2');
  const line = all('.meta', form).find((e) => /^(In|Used by): /.test(e.textContent.trim()));
  cs('heading', h2, ['font-family', 'line-height', 'letter-spacing']);
  if (line) { cs('In / Used by line', line, ['font-size', 'color', 'line-height']); out['heading to its line'] = R(box(line).top - box(h2).bottom); }
  out['name row: label to box, centre to centre'] = R((box(row('Name').querySelector('input')).top + 16) - (box(row('Name').querySelector('.fl')).top + 16));
  for (const l of ['Name', 'Description', 'Personality', 'Backstory', 'Stance', 'Tone', 'Language', 'Speaking style', 'Team', 'Briefing', 'Model that writes the script', 'Kind']) { const r = row(l); if (!r) continue; const c = r.children[1]; out['row ' + l + ': control starts at'] = R(box(c).left - box(r).left); if (!/Backstory/.test(l)) out['row ' + l + ': height'] = R(box(r).height); }
  const h = row(line && /^In/.test(line.textContent) ? 'Personality' : 'Briefing'); if (h) { const fh = h.querySelector('.fh'), fl = h.querySelector('.fl'); out['hint: left edge with the label'] = R(box(fh).left - box(fl).left); cs('label', fl, ['font-family', 'line-height']); }
  const ta = all('.f textarea')[0]; cs('text area', ta, ['line-height', 'resize', 'font-family']); cs('name box', row('Name').querySelector('input'), ['font-family', 'font-size']);
  const dd = all('.f .dd')[0]; cs('menu button', dd, ['text-align', 'font-weight', 'box-shadow', 'cursor']);
  const chips = all('.chips')[0]; if (chips) { cs('focus chips', chips, ['column-gap', 'row-gap', 'flex-wrap']); }
  const btns = () => { const sv = all('button', form).find((b) => /^Save$/.test(b.textContent.trim())); return sv; };
  const sv = btns(), last = all('.f').pop(); cs('Save', sv, ['font-weight', 'cursor', 'line-height', 'font-family']);
  const mk = all('button', form).find((b) => /^Make it/.test(b.textContent.trim())); if (mk) { out['Save to Make it my default'] = R(box(mk).left - box(sv).right); cs('Make it my default', mk, ['font-size', 'font-weight', 'height']); }
  const del = all('button', form).find((b) => /^Delete/.test(b.textContent.trim())); if (del) cs('Delete', del, ['font-weight', 'font-size', 'padding-left']);
  if (line && /^Used/.test(line.textContent)) { const ms = all('.mem'), m = ms[0], bs = all('button', m); out['Take out words'] = bs[2] ? bs[2].textContent.trim() : ''; const mt = all('.meta', m).pop(); cs('member voice words', mt, ['font-size', 'color', 'font-family']); cs('member name', m.children[1], ['font-size', 'color']); cs('arrow button', bs[0], ['width', 'font-weight', 'background-color']); out['last member to the row rule'] = 'n/a'; }
  // menus open
  const open = async (l) => { const r = row(l), b = r && r.querySelector('.dd'); if (!b) return; b.scrollIntoView({ block: 'center' }); b.click(); await sleep(350); const p = all('.menu')[0]; if (!p) { out[l + ' menu'] = 'ABSENT'; return; }
    cs(l + ' menu', p, ['box-shadow', 'background-color', 'border-top-color', 'max-height', 'padding-left', 'overflow-y']); out[l + ' menu: width'] = R(box(p).width); out[l + ' menu: under the button by'] = R(box(p).top - box(b).bottom);
    const mi = all('.mi', p); const on = mi.find((x) => /mion/.test(x.className)), off = mi.find((x) => !/mion/.test(x.className)); cs(l + ' menu row', off, ['font-size', 'color', 'padding-left', 'padding-top', 'column-gap', 'text-align', 'font-weight']); if (on) cs(l + ' chosen row', on, ['background-color', 'color', 'font-weight']);
    const nt = off && off.querySelector('.meta'); if (nt) cs(l + ' menu note', nt, ['font-size', 'color', 'font-weight']); const mh = all('.mh', p)[0]; if (mh && l === 'Voice') cs(l + ' menu heading', mh, ['font-size', 'color', 'letter-spacing', 'font-family', 'padding-left']); b.click(); await sleep(200); };
  for (const l of ['Speaking style', 'Language', 'Voice', 'Focus', 'Team', 'Segments']) await open(l);
  // the person's own prompt
  const sp = row('System prompt'); if (sp) { const b = all('button', sp).pop(); out['prompt button words'] = b.textContent.trim(); b.click(); await sleep(350); const s2 = row('System prompt'), b2 = all('button', s2)[0], tx = all('textarea', s2)[0]; out['prompt button words, own'] = b2.textContent.trim(); out['prompt line, own'] = all('.meta', s2)[0].textContent.trim();
    if (tx) { cs('own prompt box', tx, ['font-size', 'min-height', 'color', 'background-color', 'padding-left', 'line-height']); out['own prompt box: height'] = R(box(tx).height); } out['rows left with an own prompt'] = String(!!row('Personality')); b2.click(); await sleep(250); }
  out['card background'] = 'n/a';
  return JSON.stringify(out);
})()
