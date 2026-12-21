// deno test --allow-all src/export/judge_deadline_test.ts - rw-budget-worker-deadline.
// The export verifier's time budget means the same thing in the judging worker as on the export's thread.
// Before: judge_pool.ts sent the worker an ABSOLUTE deadline (the export thread's timeOrigin + its
// performance.now() deadline) and judge_worker.ts read it back against the WORKER's timeOrigin. timeOrigin
// is wall-clock at thread start, now() is monotonic, so in a long-lived process (the in-image gate ran
// 101 min) the two origins drift apart and an expired budget could land in the future: verifyDocx with
// new Budget(0) answered "ok" (deploy window 19, resolve2_cost_test.ts A7-5v). Now the pool sends the time
// LEFT at send, and the worker starts its own deadline from its own performance.now().
//   D1  Budget(0) is verification-budget whatever the export thread's timeOrigin skew (0, 5, 50, 500,
//       -500 ms) or age (its performance.now() pushed 100 min ahead): the diagnosis's skew mutant, and the
//       stand-in for a long-lived process
//   D2  a real budget still runs out in a held worker (judging a text that needs seconds), no sooner than
//       the budget and no later than the budget + DEADLINE_TOLERANCE_MS, under the same skews and age
//   D3  checkTime: a deadline that has been reached is out of time (>=, not >)
//   D4  source scan: no timeOrigin arithmetic crosses the postMessage; the remainder is computed at send
//       on the export's clock and turned into a deadline on the worker's
import { assert, assertEquals } from "jsr:@std/assert@1";
import { judgeSecret, OutOfTime, secretForms, views } from "./credentials.ts";
import { JudgePool } from "./judge_pool.ts";
import { Budget, OutputRejected, verifyDocx, verifyText } from "./verify.ts";

const KEY = "Tz5QwN8mVb3Kx7Lc2Rp9Hs4Dg6Yf1Ja0"; // synthetic, 32
const MAIL = "deadline-probe@probe.invalid"; // synthetic
const SECRETS = secretForms([KEY, MAIL]);

const SKEWS = [0, 5, 50, 500, -500];
const AGES = [0, 100 * 60 * 1000]; // a fresh thread, and one 100 minutes old (the gate's 101 min)
// How late a budget may run out in the worker: the message's trip to the worker (a cold worker's start
// included; the remainder is read when it arrives) plus one stretch between two checkTime calls. Measured
// on the dev host: 10-35 ms over. Below 500 ms on purpose: a +500 ms origin skew leaking into the deadline
// (the absolute-deadline mutant) overshoots by 500 and fails here as well as in D1.
const DEADLINE_TOLERANCE_MS = 450;

// The export thread's clocks, shifted: `skew` moves performance.timeOrigin (the diagnosis's mutant: the
// main thread's wall-clock origin drifting from the worker's), `age` moves performance.now() (a thread
// that has run that long). The worker's clocks are never touched.
const realNow = performance.now.bind(performance);
const realOrigin = performance.timeOrigin;
async function withClock<T>(skew: number, age: number, f: () => Promise<T>): Promise<T> {
  Object.defineProperty(performance, "timeOrigin", { value: realOrigin + skew, configurable: true });
  Object.defineProperty(performance, "now", { value: () => realNow() + age, configurable: true });
  try {
    return await f();
  } finally {
    delete (performance as unknown as Record<string, unknown>).timeOrigin;
    delete (performance as unknown as Record<string, unknown>).now;
  }
}
const code = async (f: () => Promise<unknown>) => {
  try {
    await f();
    return "ok";
  } catch (e) {
    return e instanceof OutputRejected ? `${e.code}: ${e.message}` : `thrown: ${String(e)}`;
  }
};

const WORDS = "the check reads every view of a note before it is served evidence model source claim result method".split(" ");
function prose(n: number, seed = 11): string {
  let a = seed;
  const r = () => (a = (a * 1103515245 + 12345) % 2147483648) / 2147483648;
  const out: string[] = [];
  let len = 0;
  while (len < n) {
    // words and short encoded runs, so every decoder has work to do (judging is slow, not instant)
    const w = WORDS[Math.floor(r() * WORDS.length)] + (r() < 0.2 ? " aGVsbG8gd29ybGQ= 0x4a6f &#65; %41 " : " ");
    out.push(w);
    len += w.length;
  }
  return out.join("");
}
// a ZIP of one stored (uncompressed) part, as resolve2_cost_test.ts builds its DOCX
function storedZip(name: string, body: string): Uint8Array {
  const enc = new TextEncoder();
  const n = enc.encode(name), d = enc.encode(body);
  let crc = 0xffffffff;
  for (const x of d) {
    crc ^= x;
    for (let k = 0; k < 8; k++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  crc = (crc ^ 0xffffffff) >>> 0;
  const h = new DataView(new ArrayBuffer(30)), c = new DataView(new ArrayBuffer(46)), e = new DataView(new ArrayBuffer(22));
  h.setUint32(0, 0x04034b50, true), h.setUint16(4, 20, true), h.setUint32(14, crc, true);
  h.setUint32(18, d.length, true), h.setUint32(22, d.length, true), h.setUint16(26, n.length, true);
  c.setUint32(0, 0x02014b50, true), c.setUint16(4, 20, true), c.setUint16(6, 20, true), c.setUint32(16, crc, true);
  c.setUint32(20, d.length, true), c.setUint32(24, d.length, true), c.setUint16(28, n.length, true), c.setUint32(42, 0, true);
  const local = 30 + n.length + d.length;
  e.setUint32(0, 0x06054b50, true), e.setUint16(8, 1, true), e.setUint16(10, 1, true);
  e.setUint32(12, 46 + n.length, true), e.setUint32(16, local, true);
  const all = [new Uint8Array(h.buffer), n, d, new Uint8Array(c.buffer), n, new Uint8Array(e.buffer)];
  const out = new Uint8Array(all.reduce((s, x) => s + x.length, 0));
  let o = 0;
  for (const x of all) out.set(x, o), o += x.length;
  return out;
}
const xml = (s: string) => `<?xml version="1.0"?><w:document><w:body><w:p><w:r><w:t>${s}</w:t></w:r></w:p></w:body></w:document>`;

Deno.test("D1: Budget(0) is verification-budget at every timeOrigin skew and thread age (txt and docx)", async () => {
  const clean = "A plain paragraph with nothing in it at all.";
  const docx = storedZip("word/a.xml", xml(prose(16 * 1024 + 4000, 99)));
  const got: string[] = [];
  for (const age of AGES) {
    for (const skew of SKEWS) {
      const t = await withClock(skew, age, () => code(() => verifyText(clean, SECRETS, "txt", new Budget(0))));
      const d = await withClock(skew, age, () => code(() => verifyDocx(docx, SECRETS, "docx", new Budget(0))));
      got.push(`age ${age} skew ${skew}: txt ${t.split(":")[0]}, docx ${d.split(":")[0]}`);
      assert(t.startsWith("verification-budget"), `age ${age} ms, skew ${skew} ms, txt: ${t}`);
      assert(d.startsWith("verification-budget"), `age ${age} ms, skew ${skew} ms, docx: ${d}`);
    }
  }
  console.log(`D1:\n  ${got.join("\n  ")}`);
});

Deno.test("D2: a real budget runs out in a held worker no sooner than the budget and within the tolerance", async () => {
  const text = prose(1_000_000); // about 3 s to judge whole on the dev host
  const BUDGET = 600;
  const pool = new JudgePool(1);
  const rows: string[] = [];
  try {
    for (const [skew, age] of [[0, 0], [500, 0], [-500, 0], [0, AGES[1]], [500, AGES[1]]]) {
      const { verdict, took } = await withClock(skew, age, async () => {
        const s = pool.open();
        try {
          const t0 = performance.now();
          const verdict = await s.judge(text, SECRETS, performance.now() + BUDGET);
          return { verdict, took: performance.now() - t0 };
        } finally {
          s.close();
        }
      });
      rows.push(`skew ${skew} age ${age}: ${Math.round(took)} ms ${JSON.stringify(verdict)}`);
      assert(verdict && "unjudged" in verdict, `skew ${skew} age ${age}: the budget never ran out (${JSON.stringify(verdict)}, ${Math.round(took)} ms)`);
      assert(took >= BUDGET - 1, `skew ${skew} age ${age}: ran out after ${took} ms, before its ${BUDGET} ms budget`);
      assert(took <= BUDGET + DEADLINE_TOLERANCE_MS, `skew ${skew} age ${age}: ran out after ${took} ms, later than ${BUDGET} + ${DEADLINE_TOLERANCE_MS} ms`);
    }
  } finally {
    console.log(`D2 (budget ${BUDGET} ms, tolerance ${DEADLINE_TOLERANCE_MS} ms):\n  ${rows.join("\n  ")}`);
  }
});

Deno.test("D3: checkTime - a deadline that has been reached is out of time", () => {
  // the clock frozen AT the deadline: the first decoding is not started (>=); a strict > would judge on
  const T = 1_000_000;
  Object.defineProperty(performance, "now", { value: () => T, configurable: true });
  try {
    let thrown: unknown = null;
    try {
      views("aGVsbG8gd29ybGQ= plain words", T);
    } catch (e) {
      thrown = e;
    }
    assert(thrown instanceof OutOfTime, `views() at its deadline: ${String(thrown)}`);
    const v = judgeSecret("aGVsbG8gd29ybGQ= plain words", SECRETS, T);
    assert(v && "unjudged" in v, `judgeSecret at its deadline: ${JSON.stringify(v)}`);
    // one ms before the deadline it still judges
    assertEquals(judgeSecret("aGVsbG8gd29ybGQ= plain words", SECRETS, T + 1), null);
  } finally {
    delete (performance as unknown as Record<string, unknown>).now;
  }
});

Deno.test("D4: source scan - no absolute cross-thread time in judge_pool.ts / judge_worker.ts", async () => {
  const code = (src: string) => src.split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
  const pool = code(await Deno.readTextFile(new URL("./judge_pool.ts", import.meta.url)));
  const worker = code(await Deno.readTextFile(new URL("./judge_worker.ts", import.meta.url)));
  for (const [name, src] of [["judge_pool.ts", pool], ["judge_worker.ts", worker]]) {
    assert(!/timeOrigin/.test(src), `${name} reads performance.timeOrigin`);
    assert(!/Date\.now\(\)|new Date\(/.test(src), `${name} reads the wall clock`);
  }
  // the pool sends what is LEFT, measured on its own clock at send
  const post = pool.match(/postMessage\(\{[^}]*\}\)/g) ?? [];
  assertEquals(post.length, 1, `judge_pool.ts posts once: ${post.join(" | ")}`);
  const msg = post[0] ?? "";
  assert(/\bleft:/.test(msg) && !/\bat:|\bdeadline:/.test(msg), `the pool posts the remainder, not a deadline: ${msg}`);
  assert(/job\.deadline\s*-\s*performance\.now\(\)/.test(pool), "judge_pool.ts computes the remainder as job.deadline - performance.now()");
  // the worker turns it into a deadline on its own clock
  assert(/performance\.now\(\)\s*\+\s*left/.test(worker), "judge_worker.ts sets its deadline as its performance.now() + left");
  assert(!/\bat\b\s*-/.test(worker), "judge_worker.ts subtracts nothing from an absolute time");
});
