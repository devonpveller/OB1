// The registry TEXT and the refusal WORDS of the Settings lab fake and the vitest fakes (rwr-set-pickers-r2): ONE module, so the lab never invents
// wording the server does not say. It ports, with the SQL named, docker/init-settings-labels.sql (slot 811):
//   slot811-rows.json      section 3 (label, help, unit, unit_divisor and the validation merged over the row) - test/settings-fake-drift.test.ts parses
//                          the SQL (slot811-parse.mjs) and fails when this file differs
//   setting_human_list     "a", "a or b", "a, b or c"                       -> humanList
//   setting_limits_phrase  "3 to 30 minutes", "5, 8, 10 or 15 items"        -> limitsPhrase  (the settings API's `limits`)
//   setting_limits_problem "must be 5, 8, 10 or 15 items (24 is not allowed)", "must be between 3 and 30 minutes (31 is not allowed)",
//                          "must be one of: Quick, Standard or Deep (slow is not a choice)"                         -> limitsProblem
//   store.ts KEY_COLS      every row carries unit, unit_divisor (a number, 1 by default) and limits (null when there is none)
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DATA = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "slot811-rows.json"), "utf8"));
export const SLOT811 = new Map(DATA.rows.map((r) => [r.key, r]));
export const STRICTNESS = DATA.strictness;
export const RETIRED = new Set(DATA.retired); // retired rows are not listed and not writable (store.ts: AND NOT retired)

export const humanList = (xs) => (xs.length === 0 ? "" : xs.length === 1 ? xs[0] : xs.slice(0, -1).join(", ") + " or " + xs[xs.length - 1]);
const isNum = (r) => r.type === "integer" || r.type === "number";
const trim = (x) => String(Math.round(x * 1e9) / 1e9); // trim_scale

// a registry row after slot 811: its text, unit, divisor and the merged validation; `limits` is the phrase the list route adds
export function withSlot811(row) {
  const t = SLOT811.get(row.key);
  const base = t ? { ...row, label: t.label, help: t.help, unit: t.unit, unit_divisor: t.divisor, validation: { ...row.validation, ...t.merge } } : { ...row, unit: row.unit ?? null, unit_divisor: row.unit_divisor ?? 1 };
  return { ...base, limits: limitsPhrase(base) };
}

export function limitsPhrase(r) {
  if (!isNum(r)) return null;
  const v = r.validation ?? {}, d = Number(r.unit_divisor ?? 1) || 1, u = r.unit ? " " + r.unit : "";
  if (Array.isArray(v.options) && v.options.length > 0) return humanList([...v.options].sort((a, b) => a - b).map((e) => trim(e / d))) + u;
  if ("min" in v && "max" in v) return trim(v.min / d) + " to " + trim(v.max / d) + u;
  if ("min" in v) return "at least " + trim(v.min / d) + u;
  if ("max" in v) return "at most " + trim(v.max / d) + u;
  return null;
}

// null = nothing to say (another rule may still refuse the value)
export function limitsProblem(r, value) {
  if (value === null || value === undefined) return null;
  const v = r.validation ?? {}, d = Number(r.unit_divisor ?? 1) || 1;
  if (isNum(r) && typeof value === "number") {
    if (r.type === "integer" && value !== Math.trunc(value)) return null;
    let ok = true;
    if (Array.isArray(v.options) && v.options.length > 0) ok = v.options.includes(value);
    if (ok && "min" in v && value < v.min) ok = false;
    if (ok && "max" in v && value > v.max) ok = false;
    if (ok) return null;
    let ph = limitsPhrase(r);
    if (ph && /^[0-9.]+ to [0-9.]+/.test(ph)) ph = "between " + ph.replace(" to ", " and ");
    return `must be ${ph ?? "within its limits"} (${trim(Math.round((value / d) * 10) / 10)} is not allowed)`;
  }
  if (r.type === "enum" && typeof value === "string" && Array.isArray(v.enum)) {
    if (v.enum.includes(value)) return null;
    return `must be one of: ${humanList(v.enum.map((e) => (v.labels ?? {})[e] ?? e))} (${value.slice(0, 40)} is not a choice)`;
  }
  return null;
}
