// The Details and Export tabs of the document screen (rwr-doc-details-export). One describe per acceptance item of the anchor:
//   1  an export with a broken citation is refused with the reason and offers no file
//   2  a past export re-exports the RECORDED version (the request names it), never the current text
//   3  Details numbers are the numbers of the reads they link to
//   4  two identities: another person starts from nothing; nothing of A's is on B's screen; a refusal for a row that is not there
//      reads as one sentence; 403 / 5xx bodies never reach the screen
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { DetailsTab } from "../src/screens/document-editor/DetailsTab";
import { ExportTab } from "../src/screens/document-editor/ExportTab";
import { bodyText, folderOf, sectionCount, wordCount } from "../src/screens/document-editor/details-data";
import { GENERIC, GONE } from "../src/screens/document-editor/export-data";
import { clearRequestLog, requestLog, setFetcher } from "../src/lib/api";
import { settle } from "./helpers";
import { resetState } from "../src/lib/state";

const PATH = "documents/k-a/Hardware/cpu.md";
const MARK_A = "PRIVATE-EXPORT-MARKER-A-5521";
const MARK_SRV = "SERVER-BODY-MARKER-9917";
type Who = "alice" | "bob";
let who: Who = "alice";
let seen: { method: string; url: string; who: Who }[] = [];
let exportReply: (url: string) => Response = () => new Response("x", { status: 500 });
let holders: any[] = [];
let versionsTotal = 7;
let failHolders = false;
let runsFor: Record<Who, any[]> = { alice: [], bob: [] };
let created: Blob[] = [];
let onRuns: (() => void) | null = null; // runs while the list of past exports is being read

const json = (o: unknown, status = 200, h: Record<string, string> = {}) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", ...h } });
const pdf = (v: number | null, filename = "cpu.pdf") => new Response("%PDF-1.7 fake", {
  status: 200, headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${filename}"`, ...(v ? { "x-export-version": String(v) } : {}), "x-export-gate": "passed" },
});

function stub() {
  seen = [];
  clearRequestLog();
  setFetcher(async (u, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    seen.push({ method, url: u, who });
    const path = u.split("?")[0];
    if (path === "/workbench/documents/references") return failHolders ? json({ error: MARK_SRV }, 500) : json({ references: holders, listed: true });
    if (path === "/workbench/documents/versions") return json({ path: PATH, current_version: versionsTotal, unsaved_changes: false, total: versionsTotal, versions: [], next: null });
    if (path === "/workbench/export/about") return json({ styles: [{ key: "ieee", title: "IEEE", default: true }, { key: "apa", title: "APA", default: false }] });
    if (path === "/workbench/exports") { onRuns?.(); return json({ exports: runsFor[who] }); }
    if (/^\/workbench\/exports\/[^/]+\/file$/.test(path)) return pdf(2, "past.pdf");
    if (path === "/workbench/export") return exportReply(u);
    return json({ error: "no fake" }, 404);
  });
}

const cov = (open = 4): any => ({ read: { s: "ready", list: { gaps: [], total: 7, counts: { open, researching: 1, covered: 2, dismissed: 0 } }, stale: false } });
const same = async (f: () => any) => ({ ran: true as const, value: await f() });
const run = (id: string, o: Record<string, unknown> = {}) => ({ id, format: "pdf", style: "ieee", status: "passed", version: 2, filename: "cpu.pdf", created_at: new Date().toISOString(), ...o });

beforeEach(() => {
  who = "alice";
  holders = [{ origin: "cited", reference_id: "r1", source_id: "s1", title: "A" }, { origin: "cited", reference_id: "r2", source_id: "s2", title: "B" }, { origin: "added", reference_id: "r3", source_id: "s3", title: "C" }];
  versionsTotal = 7; failHolders = false;
  runsFor = { alice: [], bob: [] };
  exportReply = () => pdf(3);
  created = []; onRuns = null;
  (URL as any).createObjectURL = (b: Blob) => { created.push(b); return "blob:fake"; };
  (URL as any).revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {}); // the browser's own download is not driven here
  stub();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const TEXT = `---\ntitle: "T"\n---\n# One\n\nAlpha beta gamma [@ref:a1000000-0000-4000-8000-000000000001].\n\n## Two\n\n\`\`\`\nnot counted words here\n\`\`\`\n\nDelta {{ref:a1000000-0000-4000-8000-000000000002}}quoted bit{{/ref}} [[source:b1000000-0000-4000-8000-000000000001|the link]].\n`;

describe("helpers", () => {
  it("count the document's own words and headings, not the front matter, the code or the citation marks", () => {
    expect(sectionCount(TEXT)).toBe(2);
    expect(bodyText(TEXT)).not.toMatch(/not counted|title|ref:/);
    expect(wordCount(TEXT)).toBe(2 + 3 + 1 + 2 + 2); // One Two | Alpha beta gamma | Delta | quoted bit | the link
  });
  it("name the folder from the path", () => {
    expect(folderOf("documents/k-a/Hardware/cpu.md")).toBe("Hardware");
    expect(folderOf("documents/k-a/cpu.md")).toBe("");
    expect(folderOf("documents/k-a/.trash/Hardware/cpu.md")).toBe("Hardware");
  });
});

describe("3: Details numbers match the reads they link to", () => {
  it("shows the numbers of the References, Coverage and History reads and the text in the box, and links to those tabs", async () => {
    const go = vi.fn();
    render(<DetailsTab path={PATH} subject="alice" getBody={() => TEXT} cov={cov(4)} pending={2} go={go} />);
    await waitFor(() => expect(screen.getByTestId("dtl-sources-n").textContent).toBe("3"));
    expect(screen.getByTestId("dtl-sources").textContent).toContain("2 cited in the text, 1 attached");
    expect(screen.getByTestId("dtl-gaps-n").textContent).toBe("4");
    expect(screen.getByTestId("dtl-gaps").textContent).toContain("1 being researched, 2 covered");
    expect(screen.getByTestId("dtl-changes-n").textContent).toBe("2");
    expect(screen.getByTestId("dtl-versions-n").textContent).toBe("7");
    expect(screen.getByTestId("dtl-words-n").textContent).toBe(String(wordCount(TEXT)));
    expect(screen.getByTestId("dtl-sections-n").textContent).toBe("2");
    expect(screen.getByTestId("dtl-folder-n").textContent).toBe("Hardware");
    fireEvent.click(screen.getByTestId("dtl-sources-go")); fireEvent.click(screen.getByTestId("dtl-gaps-go")); fireEvent.click(screen.getByTestId("dtl-versions-go"));
    expect(go.mock.calls.map((c) => c[0])).toEqual(["references", "coverage", "history"]);
    // only the reads that already exist were made (no new back end)
    expect(seen.map((r) => r.url.split("?")[0]).sort()).toEqual(["/workbench/documents/references", "/workbench/documents/versions"]);
  });
  it("a read that failed is 'not known', never a zero, and the server's text is not shown", async () => {
    failHolders = true;
    render(<DetailsTab path={PATH} subject="alice" getBody={() => TEXT} cov={cov(0)} pending={null} go={() => {}} />);
    await waitFor(() => expect(screen.getByTestId("dtl-versions-n").textContent).toBe("7"));
    expect(screen.getByTestId("dtl-sources-n").textContent).toBe("not known");
    expect(screen.getByTestId("dtl-changes-n").textContent).toBe("not known");
    expect(document.body.textContent).not.toContain(MARK_SRV);
  });
});

describe("1: a broken citation is refused with the reason and offers no file", () => {
  it("shows the reasons from the 422 and creates no download", async () => {
    exportReply = () => json({ error: "export refused: 1 of 3 references could not be resolved", references: [{ number: 2, reason: "the document cites a suppressed source; remove the citation to export", title: null }] }, 422);
    render(<ExportTab path={PATH} subject="alice" settle={async () => true} ifSamePerson={same} />);
    await waitFor(() => expect(screen.getByTestId("exp-none")).toBeTruthy());
    fireEvent.click(screen.getByTestId("exp-go"));
    const box = await screen.findByTestId("exp-refused");
    expect(box.textContent).toContain("export refused: 1 of 3 references could not be resolved");
    expect(box.textContent).toContain("Reference 2: the document cites a suppressed source");
    expect(created).toHaveLength(0);
    expect(screen.queryByTestId("exp-done")).toBeNull();
  });
  it("a layout-gate refusal shows each finding's detail", async () => {
    exportReply = () => json({ error: "export blocked by the verification gate: 1 blocking finding(s)", code: "layout-gate", blocking_findings: [{ code: "overflow", detail: "a table runs off page 2" }] }, 422);
    render(<ExportTab path={PATH} subject="alice" settle={async () => true} ifSamePerson={same} />);
    fireEvent.click(await screen.findByTestId("exp-go"));
    expect((await screen.findByTestId("exp-refused")).textContent).toContain("a table runs off page 2");
    expect(created).toHaveLength(0);
  });
  it("a good export downloads, names its version, and the list is read again", async () => {
    render(<ExportTab path={PATH} subject="alice" settle={async () => true} ifSamePerson={same} />);
    await waitFor(() => expect(screen.getByTestId("exp-none")).toBeTruthy());
    runsFor.alice = [run("11111111-1111-4111-8111-111111111111", { version: 3 })];
    fireEvent.click(screen.getByTestId("exp-go"));
    expect((await screen.findByTestId("exp-done")).textContent).toContain("from v3");
    expect(created).toHaveLength(1);
    await waitFor(() => expect(screen.getByTestId("exp-run-version").textContent).toBe("from v3"));
    const ex = seen.find((r) => r.url.startsWith("/workbench/export?"))!;
    expect(ex.url).toBe(`/workbench/export?path=${encodeURIComponent(PATH)}&format=pdf&style=ieee`);
    expect(ex.url).not.toContain("version");
  });
  it("a failed save first exports nothing", async () => {
    render(<ExportTab path={PATH} subject="alice" settle={async () => false} ifSamePerson={same} />);
    fireEvent.click(await screen.findByTestId("exp-go"));
    expect((await screen.findByTestId("exp-err")).textContent).toContain("Nothing was exported");
    expect(seen.some((r) => r.url.startsWith("/workbench/export?"))).toBe(false);
  });
});

describe("2: a past export re-exports the recorded version", () => {
  it("the request names the recorded version, format and style - not the current text", async () => {
    runsFor.alice = [run("22222222-2222-4222-8222-222222222222", { version: 2, format: "pdf", style: "apa" }), run("33333333-3333-4333-8333-333333333333", { version: null })];
    exportReply = (u) => pdf(Number(/version=(\d+)/.exec(u)?.[1]));
    const settleSpy = vi.fn(async () => true);
    render(<ExportTab path={PATH} subject="alice" settle={settleSpy} ifSamePerson={same} />);
    const again = await screen.findByTestId("exp-run-again");
    expect(again.textContent).toBe("Export v2 again");
    expect(screen.getAllByTestId("exp-run-again")).toHaveLength(1); // the run with no recorded version has none
    expect(screen.getByText("version not recorded")).toBeTruthy();
    fireEvent.click(again);
    expect((await screen.findByTestId("exp-done")).textContent).toContain("v2 again");
    const ex = seen.find((r) => r.url.startsWith("/workbench/export?"))!;
    expect(ex.url).toBe(`/workbench/export?path=${encodeURIComponent(PATH)}&format=pdf&style=apa&version=2`);
    expect(settleSpy).not.toHaveBeenCalled(); // a past version needs no save of the box
  });
  it("a version that is gone is one sentence; a past file downloads as it was made", async () => {
    runsFor.alice = [run("22222222-2222-4222-8222-222222222222", { version: 2 })];
    exportReply = () => json({ error: MARK_SRV }, 404);
    render(<ExportTab path={PATH} subject="alice" settle={async () => true} ifSamePerson={same} />);
    fireEvent.click(await screen.findByTestId("exp-run-again"));
    expect((await screen.findByTestId("exp-err")).textContent).toBe(GONE);
    fireEvent.click(screen.getByTestId("exp-run-file"));
    await waitFor(() => expect(created).toHaveLength(1));
    expect(seen.some((r) => /\/workbench\/exports\/2{8}-2{4}-4222-8222-2{12}\/file$/.test(r.url))).toBe(true);
    expect(document.body.textContent).not.toContain(MARK_SRV);
  });
});

describe("4: two identities, and what never reaches the screen", () => {
  it.each([403, 500, 503, 502])("a %i body is never shown; one fixed sentence is", async (status) => {
    exportReply = () => json({ error: MARK_SRV, detail: MARK_SRV, references: [{ number: 1, reason: MARK_SRV }] }, status);
    render(<ExportTab path={PATH} subject="alice" settle={async () => true} ifSamePerson={same} />);
    fireEvent.click(await screen.findByTestId("exp-go"));
    expect((await screen.findByTestId("exp-err")).textContent).toBe(GENERIC);
    expect(document.body.textContent).not.toContain(MARK_SRV);
    expect(screen.queryByTestId("exp-refused")).toBeNull();
  });
  it("another person starts from nothing: no list, no message, no file of the last one", async () => {
    runsFor.alice = [run("44444444-4444-4444-8444-444444444444", { filename: `${MARK_A}.pdf` })];
    exportReply = () => json({ error: `refused ${MARK_A}`, references: [{ number: 1, reason: MARK_A }] }, 422);
    const { rerender } = render(<ExportTab path={PATH} subject="alice" settle={async () => true} ifSamePerson={same} />);
    fireEvent.click(await screen.findByTestId("exp-go"));
    await screen.findByTestId("exp-refused");
    expect(screen.getAllByTestId(/^exp-run-4444/).length).toBeGreaterThan(0);
    who = "bob";
    rerender(<ExportTab path={PATH} subject="bob" settle={async () => true} ifSamePerson={same} />);
    await waitFor(() => expect(screen.getByTestId("exp-none")).toBeTruthy());
    expect(screen.queryByTestId("exp-refused")).toBeNull();
    expect(document.body.textContent).not.toContain(MARK_A);
    expect(seen.filter((r) => r.who === "bob").every((r) => !r.url.includes("version"))).toBe(true);
  });
  it("a write is sent only for the person who opened the document", async () => {
    render(<ExportTab path={PATH} subject="alice" settle={async () => true} ifSamePerson={async () => ({ ran: false as const })} />);
    fireEvent.click(await screen.findByTestId("exp-go"));
    expect((await screen.findByTestId("exp-err")).textContent).toContain("Nothing was sent");
    expect(seen.some((r) => r.url.startsWith("/workbench/export?"))).toBe(false);
  });
  it("Details: another person starts from nothing", async () => {
    const { rerender } = render(<DetailsTab path={PATH} subject="alice" getBody={() => `# ${MARK_A}`} cov={cov(4)} go={() => {}} />);
    await waitFor(() => expect(screen.getByTestId("dtl-versions-n").textContent).toBe("7"));
    rerender(<DetailsTab path={PATH} subject="bob" getBody={() => "# nothing"} cov={cov(1)} go={() => {}} />);
    await waitFor(() => expect(screen.getByTestId("dtl-gaps-n").textContent).toBe("1"));
    expect(document.body.textContent).not.toContain(MARK_A);
  });
});

// who is signed in NOW, as DocEditor's ifSamePerson reads it: the write runs only while it is still alice (the tab was opened for alice)
const realSame = async <T,>(f: () => Promise<T> | T) => (who === "alice" ? { ran: true as const, value: await f() } : { ran: false as const });
const noSend = () => seen.filter((r) => r.url.startsWith("/workbench/export?"));

describe("4b: the person changes in the MIDDLE of the chain (each check has its own case; removing one goes red)", () => {
  // two ways a person changes: whoami names someone else (`who`), or the shell has noticed and bumped the state epoch (resetState)
  it.each(["whoami", "epoch"])("P1 (%s): the person changes during the save of the box: no export request leaves", async (how) => {
    exportReply = () => pdf(3);
    const sv = async () => { if (how === "whoami") who = "bob"; else resetState(); return true; };
    render(<ExportTab path={PATH} subject="alice" settle={sv} ifSamePerson={realSame} />);
    fireEvent.click(await screen.findByTestId("exp-go"));
    await waitFor(() => expect(screen.getByTestId("exp-err").textContent).toContain("Nothing was sent"));
    expect(noSend()).toEqual([]);
    expect(created).toHaveLength(0);
  });
  it.each(["whoami", "epoch"])("P2a (%s): the person changes while the export is in flight: A's file is not downloaded", async (how) => {
    exportReply = () => { if (how === "whoami") who = "bob"; else resetState(); return pdf(3, `${MARK_A}.pdf`); };
    render(<ExportTab path={PATH} subject="alice" settle={async () => true} ifSamePerson={realSame} />);
    fireEvent.click(await screen.findByTestId("exp-go"));
    await waitFor(() => expect(noSend()).toHaveLength(1));
    await settle(20);
    expect(created).toHaveLength(0);
    expect(screen.queryByTestId("exp-done")).toBeNull();
    expect(document.body.textContent).not.toContain(MARK_A);
  });
  it.each(["whoami", "epoch"])("P2b (%s): the person changes while the export is in flight: A's refusal reasons are not shown", async (how) => {
    exportReply = () => { if (how === "whoami") who = "bob"; else resetState(); return json({ error: `refused ${MARK_A}`, references: [{ number: 1, reason: MARK_A }] }, 422); };
    render(<ExportTab path={PATH} subject="alice" settle={async () => true} ifSamePerson={realSame} />);
    fireEvent.click(await screen.findByTestId("exp-go"));
    await waitFor(() => expect(noSend()).toHaveLength(1));
    await settle(20);
    expect(screen.queryByTestId("exp-refused")).toBeNull();
    expect(document.body.textContent).not.toContain(MARK_A);
  });
  it("P2c: the same for a re-export and for a past file's download (no save step, one request)", async () => {
    runsFor.alice = [run("22222222-2222-4222-8222-222222222222", { version: 2, filename: `${MARK_A}.pdf` })];
    exportReply = () => { who = "bob"; return pdf(2, `${MARK_A}.pdf`); };
    render(<ExportTab path={PATH} subject="alice" settle={async () => true} ifSamePerson={realSame} />);
    fireEvent.click(await screen.findByTestId("exp-run-again"));
    await waitFor(() => expect(noSend()).toHaveLength(1));
    await settle(20);
    expect(created).toHaveLength(0);
  });
  it("the first check: a person who has already changed at the click sends nothing at all", async () => {
    render(<ExportTab path={PATH} subject="alice" settle={async () => true} ifSamePerson={realSame} />);
    const go = await screen.findByTestId("exp-go");
    resetState();
    fireEvent.click(go);
    await waitFor(() => expect(screen.getByTestId("exp-err").textContent).toContain("Nothing was sent"));
    expect(noSend()).toEqual([]);
  });
  it("the first check, for a step with no save before it: a re-export clicked after the person changed sends nothing", async () => {
    runsFor.alice = [run("22222222-2222-4222-8222-222222222222", { version: 2 })];
    render(<ExportTab path={PATH} subject="alice" settle={async () => true} ifSamePerson={realSame} />);
    const again = await screen.findByTestId("exp-run-again");
    resetState();
    fireEvent.click(again);
    await waitFor(() => expect(screen.getByTestId("exp-err").textContent).toContain("Nothing was sent"));
    expect(noSend()).toEqual([]);
  });
  it("the list of past exports read for the previous person (the epoch moved while it was out) is not shown", async () => {
    runsFor.alice = [run("22222222-2222-4222-8222-222222222222", { version: 2, filename: `${MARK_A}.pdf` })];
    onRuns = () => resetState();
    render(<ExportTab path={PATH} subject="alice" settle={async () => true} ifSamePerson={realSame} />);
    await settle(20);
    expect(screen.queryByTestId("exp-runs")).toBeNull();
    expect(document.body.textContent).not.toContain("from v2");
  });
  it("Details: what was read for the previous person (the epoch moved while the read was out) is dropped, not shown", async () => {
    render(<DetailsTab path={PATH} subject="alice" getBody={() => "# x"} cov={cov(4)} go={() => {}} />);
    resetState();
    await settle(20);
    expect(screen.getByTestId("dtl-versions-n").textContent).toBe("not known");
    expect(screen.getByTestId("dtl-sources-n").textContent).toBe("not known");
  });
});

describe("the door", () => {
  it("every request of both tabs is a same-origin /workbench path through lib/api", async () => {
    runsFor.alice = [run("22222222-2222-4222-8222-222222222222")];
    render(<><DetailsTab path={PATH} subject="alice" getBody={() => TEXT} cov={cov()} go={() => {}} /><ExportTab path={PATH} subject="alice" settle={async () => true} ifSamePerson={same} /></>);
    await waitFor(() => expect(requestLog().length).toBeGreaterThan(3)); // rw-app-gate-under-load: the thing happened (an event), then the wait proves nothing more follows
    await settle(10);
    expect(requestLog().length).toBeGreaterThan(3);
    expect(requestLog().every((r) => r.url.startsWith("/workbench/"))).toBe(true);
  });
});
