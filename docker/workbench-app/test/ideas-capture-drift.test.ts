// The capture the Ideas fake answers (e2e/ideas-fake.mjs POST /workbench/ideas) and the app's own limit must not drift from the real server: this reads
// the server's source (contracts/routes/idea_capture.ts, contracts/schemas/idea_capture.ts, ideas/repo.ts, init-idea-functions.sql) and checks the
// path, the limits, the refusal sentences, the answer's fields and status, and the title rule. It runs in the repo checkout, where the server source is
// beside the app; in the app image build (whose context holds only the app) the server files are absent and these cases are skipped.
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createFake, MAX_SUMMARY, MAX_TITLE } from "../e2e/ideas-fake.mjs";
import { MAX_CAPTURE } from "../src/screens/ideas/ideas-data";

const SERVER = resolve(__dirname, "../../workbench/src");
const SQL = resolve(__dirname, "../../init-idea-functions.sql");
const have = existsSync(resolve(SERVER, "ideas/repo.ts")) && existsSync(SQL);
const rd = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const FAKE = rd(resolve(__dirname, "../e2e/ideas-fake.mjs"));

describe.skipIf(!have)("the Ideas fake's capture and the app's limit match the server's source", () => {
  it("the limits are the server's, and the app's limit is the same number", () => {
    const repo = rd(resolve(SERVER, "ideas/repo.ts"));
    expect(repo).toContain(`MAX_SUMMARY = ${MAX_SUMMARY};`);
    expect(repo).toContain(`MAX_TITLE = ${MAX_TITLE};`);
    expect(MAX_CAPTURE).toBe(MAX_SUMMARY);
  });
  it("the route, its status and its refusals are the fake's", () => {
    const route = rd(resolve(SERVER, "contracts/routes/idea_capture.ts"));
    expect(route).toContain('CAPTURE_PATH = "/workbench/ideas"');
    expect(route).toContain('method: "post"');
    expect(route).toContain("201: json(IdeaCaptured");
    expect(route).toContain('"invalid request: the body must be a JSON object"');
    expect(FAKE).toContain('"invalid request: the body must be a JSON object"');
    const repo = rd(resolve(SERVER, "ideas/repo.ts"));
    for (const sentence of ["summary is the idea's text", "summary is the idea's new text", "title is text", "an idea is at most ${MAX_SUMMARY} characters"]) {
      expect(repo).toContain(sentence);
      expect(FAKE).toContain(sentence);
    }
    expect(rd(resolve(SERVER, "contracts/schemas/idea_capture.ts"))).toContain("}).strict().openapi(\"IdeaCaptureRequest\")");
  });
  it("the answer has the server's fields, and a captured idea is new, the caller's, with the first line as its title", () => {
    const sch = rd(resolve(SERVER, "contracts/schemas/idea_capture.ts"));
    for (const f of ["idea_id:", "title: z.string()", "status: z.string()", "research: IdeaCaptureResearch", "mode: z.string()", "queued: z.boolean()", "job_id:", "next_start:"]) expect(sch).toContain(f);
    const sql = rd(SQL);
    expect(sql).toContain("left(coalesce(nullif(btrim(p_title), ''), split_part(v_body, E'\\n', 1)), 120)");
    expect(sql).toContain("'new', 1, p_owner");
    const fake = createFake();
    const a = fake.handle("POST", "/workbench/ideas", { summary: "  First line of the idea\nsecond line  " }, "alice");
    expect(a.status).toBe(201);
    expect(Object.keys(a.body).sort()).toEqual(["idea_id", "research", "status", "title"]);
    expect(Object.keys(a.body.research).sort()).toEqual(["job_id", "mode", "next_start", "queued"]);
    expect(a.body.title).toBe("First line of the idea");
    expect(a.body.status).toBe("new");
    expect(fake.ideas.get(a.body.idea_id)!.owner).toBe(fake.people.alice.sub);
    expect(fake.ideas.get(a.body.idea_id)!.summary).toBe("First line of the idea\nsecond line");
  });
  it("the fake refuses what the server refuses", () => {
    const fake = createFake();
    const post = (b: unknown) => fake.handle("POST", "/workbench/ideas", b, "alice").status;
    expect(post({})).toBe(400);
    expect(post({ summary: "   " })).toBe(400);
    expect(post({ summary: 7 })).toBe(400);
    expect(post({ summary: "x".repeat(MAX_SUMMARY + 1) })).toBe(400);
    expect(post({ summary: "x".repeat(MAX_SUMMARY) })).toBe(201);
    expect(post({ summary: "ok", owner: "u-bob" })).toBe(400); // no owner field: the owner is the signed-in person
    expect(post({ summary: "ok", title: 5 })).toBe(400);
    expect(post("text")).toBe(400);
    expect(post(null)).toBe(400);
    expect(fake.ideas.size).toBe(1);
  });
});
