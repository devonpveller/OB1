// Reports as nodes in Discover's centre view (rwr-report-nodes). The back end is the shared fake (e2e/library-fake.mjs: library/reports/linked
// and library/reports/{id} as contracts/repo/library_reports.ts answers them; test/report-drift.test.ts holds them to the server's files).
import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, act } from "@testing-library/react";
import { Discover } from "../src/screens/discover/Discover";
import { drawnOf, focusLayout, reportNeighbours, type FocusNbr } from "../src/screens/discover/focus-model";
import { REPORT_READ, countWords, reportDate, reportName, startedWords } from "../src/screens/discover/report-data";
import { OPEN_WHY } from "../src/screens/discover/ReportPanel";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { titles } from "../src/lib/recent";
import { todayNum } from "../src/lib/timeline";
import { createFake, PEOPLE } from "../e2e/docs-fake.mjs";
import { createLibraryFake, SRC_HIDDEN, CLAIM_TORQUE } from "../e2e/library-fake.mjs";
import { createSavedFake } from "../e2e/saved-fake.mjs";

type Person = "alice" | "bob";
type Fault = "500" | "401" | "drop" | "never" | "html" | "404" | { hold: Promise<void> };
const docs = createFake();
const lib = createLibraryFake({ docs });
const saved = createSavedFake();
let who: Person;
let seen: string[];
let faults: { linked?: Fault; card?: Fault; topics?: boolean };
let signals: AbortSignal[];
const SERVER_TEXT = "SECRET-SERVER-TEXT db.internal:5432";

function wire() {
  setFetcher(async (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    seen.push(url);
    const asker = who; // the answer is for who asked
    const j = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    const p = url.split("?")[0];
    const fault = p.startsWith("/workbench/contract/library/reports/") ? (p.endsWith("/linked") ? faults.linked : faults.card) : undefined;
    if (faults.topics && p === "/workbench/contract/neighbours" && decodeURIComponent(url).includes("id=content/source/")) return j(500, { error: SERVER_TEXT });
    if (fault) {
      if (init?.signal) signals.push(init.signal);
      if (fault === "500") return j(500, { error: SERVER_TEXT });
      if (fault === "401") return j(401, { error: SERVER_TEXT });
      if (fault === "404") return j(404, { error: "not found" });
      if (fault === "drop") throw new TypeError("network");
      if (fault === "html") return new Response("<html>gateway</html>", { status: 200 });
      if (fault === "never") return new Promise<Response>(() => {}); // ignores the abort: the screen's own limit must end the wait
      const early = lib.handle(asker, method, url, body)!;
      await fault.hold;
      return j(early.status, early.body);
    }
    const r = lib.handle(asker, method, url, body) ?? saved.handle(PEOPLE[asker], method, url, body) ?? docs.handle(asker, method, url, body);
    return r ? j(r.status, r.body) : j(404, { error: "no fake" });
  });
}

let F: ReturnType<typeof lib.plantFocus>;
const Q = (id: string) => screen.queryByTestId(id);
const all = (id: string) => screen.queryAllByTestId(id);
const nodes = () => all("dv-fnode");
const reportNodes = () => nodes().filter((n) => n.getAttribute("data-kind") === "report");
const attr = (id: string, a: string) => screen.getByTestId(id).getAttribute(a);
let view: ReturnType<typeof render>;

async function boot(plant: () => void = () => {}, as: Person = "alice", range?: { from: number; to: number }) {
  cleanup(); clearRequestLog(); resetState(); titles.clear(); lib.reset(); docs.reset(); saved.reset();
  who = as; seen = []; signals = [];
  F = lib.plantFocus();
  plant();
  wire();
  view = render(<Discover subject={PEOPLE[as].sub} whoAnswered range={range ?? null} />);
  await waitFor(() => expect(Q("dv-map")).toBeTruthy());
}
const openTopic = async (re: RegExp) => {
  fireEvent.click(all("dv-hood-open").find((b) => re.test(b.textContent ?? ""))!);
  await waitFor(() => expect(Q("dv-focus")).toBeTruthy());
  await waitFor(() => expect(Q("dv-centre-wait")).toBeNull());
};
// the focus source F: 8 claims, 3 other sources, 3 topics = 14 neighbours before any report. Under a range no overview is used.
const toF = async () => {
  await openTopic(/Focus mid topic/);
  fireEvent.click(nodes().find((n) => n.getAttribute("data-key") === `source:${F.F}`)!);
  await waitFor(() => expect(attr("dv-centre", "data-kind")).toBe("source"));
  await settled();
};
const settled = async () => {
  await waitFor(() => expect(Q("dv-centre-wait")).toBeNull());
  await waitFor(() => expect(Q("dv-topics-wait")).toBeNull());
  await waitFor(() => expect(Q("dv-focus")).toBeTruthy());
  await waitFor(() => expect(Q("dv-fnote")?.textContent ?? "").not.toMatch(/Still reading/));
};
// SIX is the one source of "Focus one topic" and has no claim: its picture is its topic and its reports. A and B sit in "Focus three topic".
const leafId = (n: number) => `b6000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const SIX = leafId(300), A = leafId(200), B = leafId(201);
const pickSource = (id: string) => fireEvent.click(nodes().find((n) => n.getAttribute("data-key") === `source:${id}`)!);
const toSix = async () => {
  await openTopic(/Focus one topic/);
  pickSource(SIX);
  await waitFor(() => expect(attr("dv-centre", "data-kind")).toBe("source"));
  await settled();
};
const plantN = (n: number, cites: string[], extra: Record<string, unknown> = {}) => {
  for (let i = 1; i <= n; i++) lib.plantReport({ n: i, cites, title: `Which boards fit, number ${i}`, ...extra });
};
const pickFirst = async () => { fireEvent.click(reportNodes()[0]); await waitFor(() => expect(Q("dv-report")).toBeTruthy()); };
const cardIn = () => waitFor(() => expect(Q("dv-report-box")).toBeTruthy());

beforeEach(() => { faults = {}; REPORT_READ.ms = 12000; });
afterEach(() => { cleanup(); REPORT_READ.ms = 12000; });

describe("reports in the picture", () => {
  it("a source cited by 2 reports shows 2 report neighbours: leaf shape, grey line, 'cited by'", async () => {
    await boot(() => plantN(2, [SIX]));
    await toSix();
    expect(reportNodes().length).toBe(2);
    for (const n of reportNodes()) {
      expect(n.getAttribute("data-rel")).toBe("cited by");
      expect(n.getAttribute("data-edge")).toBe("link");
      const shape = n.querySelector(".dv-fshape")!;
      expect(shape.tagName.toLowerCase()).toBe("path");
      expect(shape.getAttribute("class")).toContain("dv-fk-report");
      expect(n.textContent).toMatch(/^Report: Which boards/);
    }
    expect(all("dv-fedge").filter((e) => e.getAttribute("data-key")!.startsWith("report:")).every((e) => e.getAttribute("data-edge") === "link")).toBe(true);
    expect(screen.getByTestId("dv-reports-head").textContent).toBe("Cited by reports");
    expect(all("dv-report-row").length).toBe(2);
    expect(Q("dv-freports")).toBeNull();
    expect(screen.getByRole("group", { name: /and the 3 items connected to it/ })).toBeTruthy();
  });
  it("a claim's picture shows the reports that produced it, 'produced by', and the legend names it", async () => {
    await boot(() => { lib.plantReport({ n: 1, claims: [F.claims[0]] }); lib.plantReport({ n: 2, cites: [F.F] }); });
    await toF();
    expect(reportNodes().map((n) => n.getAttribute("data-key"))).toEqual(["report:e6000000-0000-4000-8000-000000000002"]);
    expect(screen.getByTestId("dv-legend").textContent).not.toMatch(/produced/);
    fireEvent.click(nodes().find((n) => n.getAttribute("data-key") === `claim:${F.claims[0]}`)!);
    await waitFor(() => expect(attr("dv-centre", "data-kind")).toBe("claim"));
    await settled();
    expect(reportNodes().map((n) => [n.getAttribute("data-key"), n.getAttribute("data-rel")])).toEqual([["report:e6000000-0000-4000-8000-000000000001", "produced by"]]);
    expect(screen.getByTestId("dv-reports-head").textContent).toBe("Produced by reports");
    expect(screen.getByTestId("dv-legend").textContent).toMatch(/cites, produced, belongs to or links/);
  });
  it("0 reports: no node, no list, no number, no sentence about reports", async () => {
    await boot();
    await toSix();
    expect(reportNodes().length).toBe(0);
    for (const id of ["dv-freports", "dv-reports-head", "dv-reports", "dv-reports-error", "dv-fmore"]) expect(Q(id), id).toBeNull();
    expect(attr("dv-focus", "data-total")).toBe("1");
    expect(screen.getByTestId("dv-focus-box").textContent).not.toMatch(/a report opens|produced/);
  });
  for (const n of [1, 3, 11, 20, 23]) {
    it(`${n} reports on a source with one other connection: all places the others do not need, the exact total said`, async () => {
      await boot(() => plantN(n, [SIX]));
      await toSix();
      const drawn = Math.min(n, 11);
      expect(reportNodes().length).toBe(drawn);
      expect(all("dv-report-row").length).toBe(Math.min(n, 20));
      expect(attr("dv-focus", "data-total")).toBe(String(n + 1));
      if (n > drawn) expect(screen.getByTestId("dv-freports").textContent).toBe(`Cited by ${n} reports; ${drawn} are drawn.`);
      else expect(Q("dv-freports")).toBeNull();
      if (n + 1 > 12) expect(screen.getByTestId("dv-fmore").textContent).toMatch(new RegExp(`^\\+${n + 1 - 12} more`)); else expect(Q("dv-fmore")).toBeNull();
      if (n > 20) {
        expect(screen.getByTestId("dv-reports-cap").textContent).toBe(`Showing the newest 20 of ${n} reports.`);
        expect(screen.getByTestId("dv-fmore").textContent).toMatch(/except that only the newest 20 reports are\.$/);
      } else { expect(Q("dv-reports-cap")).toBeNull(); expect(screen.getByTestId("dv-focus-box").textContent).not.toMatch(/except that/); }
      // the placement rule: evenly from 12 o'clock over what is drawn, reports after the others
      const step = 360 / nodes().length;
      nodes().forEach((x, i) => expect(Number(x.getAttribute("data-angle"))).toBeCloseTo(-90 + i * step, 0));
      expect(nodes()[0].getAttribute("data-kind")).toBe("topic");
    });
  }
  it("a source with 14 other connections and 20 reports keeps 4 places for reports", async () => {
    await boot(() => plantN(23, [F.F]));
    await toF();
    expect(nodes().length).toBe(12);
    expect(reportNodes().length).toBe(4);
    expect(attr("dv-focus", "data-total")).toBe("37");
    expect(screen.getByTestId("dv-fmore").textContent).toMatch(/^\+25 more connections: 12 are drawn;/);
    expect(screen.getByTestId("dv-freports").textContent).toBe("Cited by 23 reports; 4 are drawn.");
    expect(reportNodes().map((n) => n.getAttribute("data-key")!.slice(-2))).toEqual(["23", "22", "21", "20"]); // newest first
  });
  it("a report that cites several sources is drawn at each; a topic's picture and a hidden source ask for no reports", async () => {
    await boot(() => { lib.plantReport({ n: 1, cites: [A, B, SRC_HIDDEN] }); });
    await openTopic(/Focus three topic/);
    expect(seen.some((u) => u.includes("library/reports"))).toBe(false);
    for (const s of [A, B]) {
      pickSource(s);
      await waitFor(() => expect(attr("dv-centre", "data-id")).toBe(s));
      await settled();
      expect(reportNodes().length).toBe(1);
      fireEvent.click(screen.getByTestId("dv-back"));
      await waitFor(() => expect(attr("dv-centre", "data-kind")).toBe("topic"));
      await waitFor(() => expect(Q("dv-centre-wait")).toBeNull());
    }
    const asked = () => seen.filter((u) => u.includes("library/reports/linked")).map((u) => u.split("ids=")[1]);
    expect(asked()).toEqual([A, B]);
    await boot(() => { lib.plantReport({ n: 1, cites: [SRC_HIDDEN] }); });
    await toF();
    fireEvent.click(screen.getAllByTestId("dv-step-source").find((b) => /hidden/i.test(b.closest("li")!.textContent!))!);
    await waitFor(() => expect(attr("dv-centre", "data-id")).toBe(SRC_HIDDEN));
    expect(seen.some((u) => u.includes(`linked?ids=${SRC_HIDDEN}`))).toBe(false);
    expect(Q("dv-reports-head")).toBeNull();
  });
});

describe("two people", () => {
  const plantMixed = () => {
    lib.plantReport({ n: 1, cites: [SIX], title: "Shared boards report" });
    lib.plantReport({ n: 2, cites: [SIX], owner: "alice", title: "ALICE-PRIVATE-REPORT", question: "ALICE-PRIVATE-QUESTION" });
  };
  const picture = () => `${screen.getByTestId("discover").innerHTML}`.replace(/dv-[a-z]+-\d+/g, "");
  it("alice sees her private report; bob sees no node, no number and no gap: his picture is the one without it", async () => {
    await boot(plantMixed, "alice");
    await toSix();
    expect(reportNodes().length).toBe(2);
    await boot(plantMixed, "bob");
    await toSix();
    expect(reportNodes().length).toBe(1);
    expect(picture()).not.toMatch(/ALICE-PRIVATE|000000000002/);
    const withIt = picture();
    await boot(() => lib.plantReport({ n: 1, cites: [SIX], title: "Shared boards report" }), "bob");
    await toSix();
    expect(withIt).toBe(picture());
  });
  it("a shared report that is hidden leaves nothing either", async () => {
    await boot(() => { lib.plantReport({ n: 1, cites: [SIX], lifecycle: "suppressed", title: "HIDDEN-REPORT" }); }, "bob");
    await toSix();
    expect(reportNodes().length).toBe(0);
    expect(picture()).not.toMatch(/HIDDEN-REPORT|report:/);
    expect(attr("dv-focus", "data-total")).toBe("1");
  });
  it("a report the card read refuses (404) leaves the picture, the list and the number", async () => {
    await boot(() => plantN(3, [SIX]));
    await toSix();
    faults.card = "404";
    fireEvent.click(reportNodes()[0]);
    await waitFor(() => expect(Q("dv-report-gone")).toBeTruthy());
    expect(Q("dv-report")).toBeNull();
    expect(reportNodes().length).toBe(2);
    expect(all("dv-report-row").length).toBe(2);
    expect(attr("dv-focus", "data-total")).toBe("3");
    expect(document.activeElement).toBe(screen.getByTestId("dv-centre-title"));
  });
});

describe("the chip and the time range", () => {
  it("the Reports chip dims report nodes and nothing else, and moves nothing", async () => {
    await boot(() => plantN(2, [SIX]));
    await toSix();
    const chip = all("dv-kchip").find((c) => c.getAttribute("data-kind") === "report")!;
    const where = () => nodes().map((n) => n.getAttribute("data-angle")).join();
    const before = where();
    fireEvent.click(chip);
    expect(chip.getAttribute("aria-pressed")).toBe("false");
    expect(reportNodes().every((n) => n.getAttribute("opacity") === "0.15" && n.getAttribute("data-dim") === "kind")).toBe(true);
    expect(nodes().filter((n) => n.getAttribute("data-kind") !== "report").every((n) => n.getAttribute("data-dim") === "")).toBe(true);
    expect(where()).toBe(before);
    fireEvent.click(chip);
    expect(nodes().every((n) => n.getAttribute("data-dim") === "")).toBe(true);
  });
  it("a report dated outside the range is dimmed, by its own date, and the sentence does not say it 'joined'", async () => {
    const today = todayNum();
    const day = (d: number) => new Date(d * 86400e3).toISOString().slice(0, 10);
    await boot(() => {
      lib.plantReport({ n: 1, cites: [F.F], date: day(today) });
      lib.plantReport({ n: 2, cites: [F.F], date: day(today - 30) });
      lib.setJoined(F.F, new Date(today * 86400e3).toISOString());
    }, "alice", { from: today - 2, to: today });
    await toF();
    await waitFor(() => expect(reportNodes().some((n) => n.getAttribute("data-dim") === "range")).toBe(true));
    expect(reportNodes().filter((n) => n.getAttribute("data-dim") === "range").map((n) => n.getAttribute("data-key")!.slice(-1))).toEqual(["2"]);
    expect(screen.getByTestId("dv-frange").textContent).toMatch(/drawn are outside the time range/);
  });
});

describe("the card", () => {
  it("shows the caller's own question, date, counts, what it started from, and a disabled Open the report that says why", async () => {
    await boot(() => lib.plantReport({ n: 1, cites: [SIX, A], claims: [CLAIM_TORQUE], title: "Gaskets", date: "2026-11-18", runOwner: "alice", question: "Which gasket creeps?", startedKind: "document" }));
    await toSix();
    await pickFirst();
    await cardIn();
    expect(screen.getByTestId("dv-report-question").textContent).toBe("Which gasket creeps?");
    expect(screen.getByTestId("dv-report-counts").textContent).toBe("18 Nov 2026 · 2 sources cited, 1 claim produced");
    expect(screen.getByTestId("dv-report-started").textContent).toBe("Started from a document");
    const open = screen.getByTestId("dv-report-open") as HTMLButtonElement;
    expect(open.disabled).toBe(true);
    expect(open.textContent).toBe("Open the report");
    expect(screen.getByTestId("dv-report-openwhy").textContent).toBe(OPEN_WHY);
    expect(OPEN_WHY).toMatch(/rwr-report-page.*rw-report-reads/);
    expect(open.getAttribute("aria-describedby")).toBe(screen.getByTestId("dv-report-openwhy").id);
    expect(attr("dv-centre", "data-id")).toBe(SIX); // it did not become the centre
    expect(reportNodes()[0].getAttribute("aria-expanded")).toBe("true");
    expect(Q("dv-fpicked")).toBeTruthy();
  });
  it("another person's run: no question, no start, no gap for them", async () => {
    await boot(() => lib.plantReport({ n: 1, cites: [SIX], runOwner: "alice", question: "ALICE-QUESTION", startedKind: "idea" }), "bob");
    await toSix();
    await pickFirst();
    await cardIn();
    expect(Q("dv-report-question")).toBeNull();
    expect(Q("dv-report-started")).toBeNull();
    expect(screen.getByTestId("dv-report").textContent).not.toMatch(/ALICE|Run question|Started/);
  });
  it("the keyboard: Enter opens it with the focus on its title; Escape and Close return to where it was opened", async () => {
    await boot(() => plantN(2, [SIX]));
    await toSix();
    const node = reportNodes()[0] as unknown as SVGElement;
    node.focus();
    fireEvent.keyDown(node, { key: "Enter" });
    await waitFor(() => expect(Q("dv-report")).toBeTruthy());
    expect(document.activeElement).toBe(screen.getByTestId("dv-report-title"));
    fireEvent.keyDown(screen.getByTestId("dv-report-title"), { key: "Escape" });
    expect(Q("dv-report")).toBeNull();
    expect(document.activeElement).toBe(node);
    const row = all("dv-report-row")[1];
    row.focus();
    fireEvent.click(row);
    await cardIn();
    fireEvent.click(screen.getByTestId("dv-report-close"));
    expect(document.activeElement).toBe(row);
  });
  it("picking another report replaces the card; a late card for the first is dropped", async () => {
    let release!: () => void;
    await boot(() => plantN(2, [SIX]));
    await toSix();
    faults.card = { hold: new Promise<void>((r) => (release = r)) };
    fireEvent.click(all("dv-report-row")[0]);
    faults.card = undefined;
    fireEvent.click(all("dv-report-row")[1]);
    await cardIn();
    const id = attr("dv-report", "data-id");
    expect(signals.at(-1)!.aborted).toBe(true); // the first read was given up: it holds no connection
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 20)); });
    expect(attr("dv-report", "data-id")).toBe(id);
    expect(screen.getByTestId("dv-report-title").textContent).toBe("Which boards fit, number 1");
  });
});

describe("reads that fail, are slow or never answer", () => {
  for (const fault of ["500", "401", "drop", "html", "never"] as const) {
    it(`the reports read: ${fault} - the rest of the picture stands, it is said, Retry reads again`, async () => {
      await boot(() => plantN(2, [SIX]));
      faults.linked = fault;
      REPORT_READ.ms = 60;
      await openTopic(/Focus one topic/);
      pickSource(SIX);
      await waitFor(() => expect(Q("dv-reports-error")).toBeTruthy());
      await waitFor(() => expect(Q("dv-topics-wait")).toBeNull());
      expect(screen.getByTestId("dv-fnote").textContent).toBe("The reports that cite it are not drawn: they could not be read.");
      expect(reportNodes().length).toBe(0);
      expect(nodes().length).toBe(1);
      expect(Q("dv-fnone")).toBeNull();
      expect(document.body.textContent).not.toContain("SECRET-SERVER-TEXT");
      if (fault === "never") expect(signals[0].aborted).toBe(true);
      faults.linked = undefined;
      fireEvent.click(screen.getByTestId("dv-reports-retry"));
      await waitFor(() => expect(reportNodes().length).toBe(2));
      expect(Q("dv-reports-error")).toBeNull();
      expect(document.activeElement).toBe(screen.getByTestId("dv-centre-title"));
    });
  }
  it("slow: it says it is still reading, and never says nothing is connected before every read has answered", async () => {
    let release!: () => void;
    await boot(() => lib.plantReport({ n: 1, claims: [F.claims[0]] }));
    await toF();
    faults.linked = { hold: new Promise<void>((r) => (release = r)) };
    fireEvent.click(nodes().find((n) => n.getAttribute("data-key") === `claim:${F.claims[0]}`)!);
    await waitFor(() => expect(attr("dv-centre", "data-kind")).toBe("claim"));
    expect(screen.getByTestId("dv-fnote").textContent).toBe("Still reading the reports that produced it.");
    expect(Q("dv-fnone")).toBeNull();
    await act(async () => { release(); });
    await waitFor(() => expect(reportNodes().length).toBe(1));
    expect(Q("dv-fnote")).toBeNull();
  });
  it("nothing is connected is not said while the topics of a source could not be read", async () => {
    await boot();
    await openTopic(/Focus one topic/);
    faults.topics = true;
    pickSource(SIX);
    await waitFor(() => expect(Q("dv-topics-error")).toBeTruthy());
    await waitFor(() => expect(Q("dv-fnote")?.textContent ?? "").toBe("The topics it sits in are not drawn: they could not be read."));
    expect(nodes().length).toBe(0);
    expect(Q("dv-fnone")).toBeNull();
  });
  for (const what of ["linked", "card"] as const) {
    it(`an answer that arrives after the page's person was reset is dropped (${what})`, async () => {
      let release!: () => void;
      await boot(() => lib.plantReport({ n: 1, cites: [SIX], owner: "alice", title: "ALICE-PRIVATE-REPORT", question: "ALICE-PRIVATE-QUESTION" }));
      if (what === "linked") {
        await openTopic(/Focus one topic/);
        faults.linked = { hold: new Promise<void>((r) => (release = r)) };
        pickSource(SIX);
        await waitFor(() => expect(attr("dv-centre", "data-id")).toBe(SIX));
      } else {
        await toSix();
        faults.card = { hold: new Promise<void>((r) => (release = r)) };
        await pickFirst();
      }
      await act(async () => { resetState(); release(); await new Promise((r) => setTimeout(r, 20)); });
      if (what === "linked") expect(reportNodes().length).toBe(0);
      else expect(document.body.textContent).not.toMatch(/ALICE-PRIVATE-QUESTION/);
    });
  }
  it("a late reports answer for an earlier centre never lands in the next one", async () => {
    let release!: () => void;
    await boot(() => lib.plantReport({ n: 1, cites: [SIX] }));
    await openTopic(/Focus one topic/);
    faults.linked = { hold: new Promise<void>((r) => (release = r)) };
    pickSource(SIX);
    await waitFor(() => expect(attr("dv-centre", "data-id")).toBe(SIX));
    faults.linked = undefined;
    fireEvent.click(screen.getByTestId("dv-back"));
    await waitFor(() => expect(attr("dv-centre", "data-kind")).toBe("topic"));
    await waitFor(() => expect(Q("dv-centre-wait")).toBeNull());
    fireEvent.click(screen.getByTestId("dv-back"));
    await waitFor(() => expect(Q("dv-map")).toBeTruthy());
    await openTopic(/Focus three topic/);
    pickSource(A);
    await settled();
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 20)); });
    expect(reportNodes().length).toBe(0);
  });
  it("the person changes while the read is out: the next person never gets it", async () => {
    let release!: () => void;
    await boot(() => lib.plantReport({ n: 1, cites: [SIX], owner: "alice", title: "ALICE-PRIVATE-REPORT" }));
    await openTopic(/Focus one topic/);
    faults.linked = { hold: new Promise<void>((r) => (release = r)) };
    pickSource(SIX);
    await waitFor(() => expect(attr("dv-centre", "data-id")).toBe(SIX));
    faults.linked = undefined;
    who = "bob";
    view.rerender(<Discover subject={PEOPLE.bob.sub} whoAnswered range={null} />);
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 20)); });
    expect(document.body.textContent).not.toMatch(/ALICE-PRIVATE/);
  });
  for (const fault of ["500", "401", "drop", "html", "never"] as const) {
    it(`the card read: ${fault} - said on the card, Retry reads again, no server text`, async () => {
      await boot(() => plantN(1, [SIX]));
      await toSix();
      faults.card = fault;
      REPORT_READ.ms = 60;
      await pickFirst();
      await waitFor(() => expect(Q("dv-report-error")).toBeTruthy());
      expect(Q("dv-report-box")).toBeNull();
      fireEvent.click(screen.getByTestId("dv-report-details"));
      expect(screen.getByTestId("dv-report-why").textContent).not.toContain("SECRET");
      expect(screen.getByTestId("dv-report-why").textContent).not.toMatch(/topics/);
      expect(reportNodes().length).toBe(1); // a failed read removes nothing
      faults.card = undefined;
      fireEvent.click(screen.getByTestId("dv-report-retry"));
      await cardIn();
      expect(document.activeElement).toBe(screen.getByTestId("dv-report-title"));
    });
  }
});

describe("the pure rules", () => {
  const n = (key: string, kind: FocusNbr["kind"]): FocusNbr => ({ key, kind, name: key, rel: "r", edge: "link", state: "active", payload: { kind: "topic", slug: key, title: key } });
  const list = (o: number, r: number) => [...Array.from({ length: o }, (_, i) => n(`o${i}`, "claim")), ...Array.from({ length: r }, (_, i) => n(`r${i}`, "report"))];
  it("drawnOf: never more than 12; reports keep at least 4 places or what the others leave", () => {
    for (let o = 0; o <= 30; o++) for (let r = 0; r <= 20; r++) {
      const d = drawnOf(list(o, r));
      const dr = d.filter((x) => x.kind === "report").length;
      expect(d.length).toBe(Math.min(12, o + r));
      expect(dr).toBe(o + r <= 12 ? r : Math.min(r, Math.max(4, 12 - o)));
    }
  });
  it("the node you came from is drawn even when cut, in an 'others' place, never a report's", () => {
    const d = drawnOf(list(20, 6), "o17");
    expect(d.some((x) => x.key === "o17")).toBe(true);
    expect(d.filter((x) => x.kind === "report").length).toBe(4);
    expect(focusLayout({ key: "c" }, list(20, 6), undefined, "o17").items.map((i) => i.nbr.key)).toEqual(d.map((x) => x.key));
  });
  it("words", () => {
    expect(reportName("Report: x")).toBe("Report: x");
    expect(reportName("  ")).toBe("Report: An untitled report");
    expect(reportNeighbours("claim", [{ id: "a", title: "T", date: "2026-01-01", private: false }])[0]).toMatchObject({ rel: "produced by", edge: "link", key: "report:a" });
    expect(countWords(1, 0)).toBe("1 source cited, 0 claims produced");
    expect(reportDate("2026-09-01")).toBe("1 Sep 2026");
    expect(reportDate("soon")).toBe("soon");
    expect(startedWords("refinery")).toBe("Started from an idea");
    expect(startedWords("constructor")).toBe("Started from something this page cannot name");
  });
});
