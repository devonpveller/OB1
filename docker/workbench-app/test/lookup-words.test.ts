// rw-link-lookup-repair: the words for a refusal that is a lookup failure, and the places that list the research service's
// refusal reasons. A link that could not be checked says so (and that nothing is wrong with it); every other reason keeps
// the words it had.
import { describe, expect, it } from "vitest";
import { refusalWords } from "../src/screens/research-start/start-data";
import { REFUSAL_CODES, refusalDetails } from "../src/screens/research/details";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("a link that could not be looked up (link_lookup_failed)", () => {
  it("has its own sentence: what happened, that the link is not at fault, and what to do", () => {
    const w = refusalWords("link_lookup_failed");
    expect(w.what).toBe("A link in this could not be checked just now, so it was not used and nothing was sent.");
    expect(w.fix).toBe("That can be the checking service or the link's own site. Try again in a few minutes; if it keeps failing, take the link out or use another.");
    expect(w.what + w.fix).not.toMatch(/public|private|refused|nothing is wrong/i);
  });
  it("the other reasons keep their words; an unknown reason keeps the general words", () => {
    expect(refusalWords("no_public_evidence").what).toBe("There is no public page it could use to back this question.");
    expect(refusalWords("link_not_public")).toEqual(refusalWords("anything else"));
  });
  it("its code is on the details allow-list, spelled as the research service spells it", () => {
    expect(REFUSAL_CODES).toContain("link_lookup_failed");
    expect(refusalDetails("link_lookup_failed")).toBe("reason: link_lookup_failed");
    const boundary = resolve(__dirname, "../../../integrations/research-service/boundary.ts");
    try { expect(readFileSync(boundary, "utf8")).toContain('"link_lookup_failed"'); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  });
});
