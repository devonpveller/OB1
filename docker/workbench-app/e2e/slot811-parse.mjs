// Reads the registry text slot 811 writes (docker/init-settings-labels.sql, section 3, the slot811_rows VALUES) into rows:
// { key, label, help, unit, divisor, merge }. The Settings lab fake (settings-fake.mjs) carries these rows as slot811-rows.json; test/settings-fake-drift.test.ts
// parses the SQL with THIS function and fails when the JSON differs, so the fake cannot drift from the server's text.
export function parseSlot811(sql) {
  const a = sql.indexOf("INSERT INTO slot811_rows");
  const v = sql.indexOf("VALUES", a);
  const end = sql.indexOf(");\n", v);
  const body = sql.slice(v + 6, end + 1);
  const rows = [];
  let i = 0;
  const skipWs = () => { while (i < body.length && /[\s,]/.test(body[i])) i++; };
  const lit = () => {
    skipWs();
    if (body[i] === "'") { let o = ""; i++; for (;;) { if (body[i] === "'" && body[i + 1] === "'") { o += "'"; i += 2; } else if (body[i] === "'") { i++; return o; } else o += body[i++]; } }
    const m = /^(NULL|\d+(?:\.\d+)?)/.exec(body.slice(i));
    i += m[0].length;
    return m[1] === "NULL" ? null : Number(m[1]);
  };
  for (;;) {
    skipWs();
    if (i >= body.length) break;
    if (body[i] !== "(") throw new Error("slot811 parse: expected ( at " + i);
    i++;
    const [key, label, help, unit, divisor, merge] = [lit(), lit(), lit(), lit(), lit(), lit()];
    skipWs();
    if (body[i] !== ")") throw new Error("slot811 parse: expected ) at " + i + " in " + key);
    i++;
    rows.push({ key, label, help, unit, divisor, merge: JSON.parse(merge) });
  }
  return rows;
}
// the strictness key slot 811 inserts (section 3, "D7"): its row as the registry lists it
export function parseStrictness(sql) {
  const a = sql.indexOf("('research.strictness'");
  const e = sql.indexOf("ON CONFLICT", a);
  const t = sql.slice(a, e);
  const validation = /'(\{"enum":\["loose","balanced","strict"\][^']*)'/.exec(t)[1];
  const label = /'research\.strictness', 'user', 'enum', 'research', (\d+), '([^']*)',\s*'([^']*)'/.exec(t);
  return { key: "research.strictness", position: Number(label[1]), label: label[2], help: label[3], validation: JSON.parse(validation) };
}
// the keys slot 811 retires (not listed, not writable): UPDATE settings_keys SET retired = true WHERE key IN (...)
export function parseRetired(sql) {
  const m = /SET retired = true WHERE key IN \(([^)]*)\)/.exec(sql);
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
}
