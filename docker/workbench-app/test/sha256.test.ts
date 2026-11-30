// The bundled SHA-256 (src/lib/sha256.ts) is the digest WebCrypto makes, for any length and any way of cutting the input; and
// sha256Hex falls back to it when crypto.subtle is absent (a page served over plain http).
import { describe, it, expect, vi, afterEach } from "vitest";
import { Sha256 } from "../src/lib/sha256";
import { sha256Hex } from "../src/lib/uploads";

const viaSubtle = async (b: Uint8Array) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource))).map((x) => x.toString(16).padStart(2, "0")).join("");
const bytes = (n: number) => new Uint8Array(n).map((_, i) => (i * 31 + 7) % 251);
afterEach(() => { vi.unstubAllGlobals(); });

describe("the bundled SHA-256", () => {
  it("equals crypto.subtle for the lengths that matter (0, 1, 55, 56, 63, 64, 65, 119, 120, 1000, 100000) in one update", async () => {
    for (const n of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000, 100000]) expect(new Sha256().update(bytes(n)).hex(), "n=" + n).toBe(await viaSubtle(bytes(n)));
  });
  it("is the same however the input is cut into updates", async () => {
    const b = bytes(5000), h = new Sha256();
    for (const [a, z] of [[0, 1], [1, 70], [70, 71], [71, 4096], [4096, 5000]]) h.update(b.subarray(a, z));
    expect(h.hex()).toBe(await viaSubtle(b));
  });
  it("sha256Hex without crypto.subtle gives the same digest as with it, for a file of several chunks", async () => {
    const f = new File([bytes(9 * 1024 * 1024 + 5)], "x.pdf");
    const want = await sha256Hex(f);
    vi.stubGlobal("crypto", {});
    expect(await sha256Hex(f)).toBe(want);
  });
});
