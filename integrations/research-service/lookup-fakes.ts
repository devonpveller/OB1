/** rw-link-lookup-repair: the fake internet the lookup tests share (not a test file): the table (lookup-cases.json) and a
 *  proxy-bound fetch behind which each DoH service answers as its script says. */
import { proxiedFetch } from "./scholarly.ts";

type Script = { addrs?: string[]; nx?: boolean; rcode?: number; http?: number; readable?: boolean; extra?: boolean; damage?: "notresponse" | "cutrecord" | "oversized" | "trailing" | "wrongcount" } | "timeout" | "drop" | "garbage";
export interface Case {
  name: string;
  services: { a: Script; aaaa: Script }[];
  expect: { outcome: "public" | "not_public" | "lookup_failed"; asked: number[] };
}
export const CASES: Case[] = JSON.parse(await Deno.readTextFile(new URL("./fixtures/lookup-cases.json", import.meta.url))).cases;
export const CLIENT = { proxy: "http://vpn:8888" };
export const urlOf = (i: number) => `https://doh${i}.test/dns-query`;

function ip4(a: string): number[] { return a.split(".").map(Number); }
function ip6(a: string): number[] {
  // enough of an IPv6 parser for the table: "::", "a:b::c", "::ffff:10.0.0.5"
  let tail: number[] = [];
  const m = /(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (m) { tail = ip4(m[1]); a = a.slice(0, -m[1].length) + "0:0"; }
  const [l, r] = a.split("::");
  const left = l ? l.split(":") : [], right = r ? r.split(":") : [];
  const groups = [...left, ...Array(8 - left.length - right.length).fill("0"), ...right];
  const b = groups.flatMap((g) => { const n = parseInt(g || "0", 16); return [n >> 8, n & 255]; });
  if (m) b.splice(12, 4, ...tail);
  return b;
}
/** A DNS reply to query `q` carrying `addrs` (A or AAAA by the query's type). */
export function reply(q: Uint8Array, s: { addrs?: string[]; nx?: boolean; rcode?: number; extra?: boolean }): Uint8Array {
  const type = q[q.length - 3];
  const rcode = s.nx ? 3 : s.rcode ?? 0;
  const rrs: number[] = [];
  const addrs = rcode === 0 ? s.addrs ?? [] : [];
  for (const a of addrs) {
    const rd = type === 1 ? ip4(a) : ip6(a);
    rrs.push(0xc0, 12, 0, type, 0, 1, 0, 0, 0, 60, 0, rd.length, ...rd);
  }
  // extra: one authority record (an SOA) and one additional record (glue), as an IPv4-only site's empty AAAA reply carries
  const soa = [0xc0, 12, 0, 6, 0, 1, 0, 0, 0, 60, 0, 22, 0, 0, ...new Array(20).fill(0)];
  const glue = [0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 192, 0, 2, 53];
  const extra = s.extra && rcode === 0 ? { ns: 1, ar: 1, bytes: [...soa, ...glue] } : { ns: 0, ar: 0, bytes: [] as number[] };
  return new Uint8Array([q[0], q[1], 0x81, 0x80 | rcode, 0, 1, addrs.length >> 8, addrs.length & 255, 0, extra.ns, 0, extra.ar, ...q.subarray(12), ...rrs, ...extra.bytes]);
}

/** A reply damaged in one of the ways a real service or a middlebox can: no usable answer whatever it says. */
export function damaged(bytes: Uint8Array, kind: string): Uint8Array {
  const b = Array.from(bytes);
  if (kind === "notresponse") b[2] &= 0x7f; // the query form, not a response
  else if (kind === "cutrecord") b.length -= 3; // the last record runs past the end
  else if (kind === "oversized") b.push(...new Array(70_000).fill(0)); // over 64 KiB (a DNS message is 65535 bytes at most)
  else if (kind === "trailing") b.push(1, 2, 3, 4); // bytes after the last record
  else if (kind === "wrongcount") b[7] += 1; // one more answer than the message holds
  return new Uint8Array(b);
}

/** A fake internet behind the proxy-bound fetch: each DoH service answers as its script says. */
export function fakeDoh(services: Case["services"]) {
  const asked: number[] = [];
  const requests: { url: string; client: unknown }[] = [];
  const raw = (url: string, init: RequestInit & { client?: unknown } = {}): Promise<Response> => {
    requests.push({ url, client: init.client });
    const i = services.findIndex((_, k) => url.startsWith(urlOf(k) + "?"));
    if (i < 0) return Promise.reject(new Error("no such service " + url));
    if (!asked.includes(i)) asked.push(i);
    const b64 = new URL(url).searchParams.get("dns")!.replace(/-/g, "+").replace(/_/g, "/");
    const q = Uint8Array.from(atob(b64 + "=".repeat((4 - b64.length % 4) % 4)), (c) => c.charCodeAt(0));
    const script = q[q.length - 3] === 1 ? services[i].a : services[i].aaaa;
    if (script === "timeout") {
      return new Promise((_, rej) => init.signal?.addEventListener("abort", () => rej(new DOMException("timed out", "TimeoutError"))));
    }
    if (script === "drop") return Promise.reject(new TypeError("connection reset"));
    if (script === "garbage") return Promise.resolve(new Response(new Uint8Array([1, 2, 3, 4, 5]) as BodyInit, { status: 200 }));
    if (script.http) return Promise.resolve(new Response(script.readable ? reply(q, script) as BodyInit : "nope", { status: script.http }));
    if (script.damage) return Promise.resolve(new Response(damaged(reply(q, script), script.damage) as BodyInit, { status: 200 }));
    return Promise.resolve(new Response(reply(q, script) as BodyInit, { status: 200, headers: { "content-type": "application/dns-message" } }));
  };
  return { asked, requests, fetch: proxiedFetch(raw, CLIENT) };
}

