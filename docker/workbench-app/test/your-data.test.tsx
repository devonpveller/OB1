// Your data (rwr-data-export): ask for an export, watch it being made, download it, see it expire. The back end is the shared fake of the real routes
// (e2e/export-fake.mjs); the e2e stub drives the same one. One describe per acceptance line of the anchor a person can see.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { YourData } from "../src/screens/your-data/YourData";
import { fileUrl } from "../src/screens/your-data/your-data-data";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { PEOPLE } from "../e2e/docs-fake.mjs";
import { createExportFake, NO_SUCH_EXPORT, zipOf } from "../e2e/export-fake.mjs";

type Person = "alice" | "bob";
let who: Person = "alice";
const fake = createExportFake();
let seen: { method: string; url: string; body: any; who: Person }[] = [];
let down = false;

function wire() {
  seen = [];
  setFetcher(async (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    seen.push({ method, url, body, who });
    const me = PEOPLE[who];
    const j = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    if (down && url.includes("/data-exports")) return j(500, { error: "database says: relation data_export_jobs does not exist" });
    const r = fake.handle(me, method, url, body);
    return r ? j(r.status, r.body) : j(404, { error: "no fake" });
  });
}
const alice = PEOPLE.alice, bob = PEOPLE.bob;
const ui = (subject: string | null) => <YourData subject={subject} />;
const ready = () => waitFor(() => expect(screen.getByTestId("yourdata").getAttribute("data-ready")).toBe("true"));
const rows = () => Array.from(document.querySelectorAll<HTMLElement>('[data-testid="export-row"]'));
const ask = (p: typeof alice, scope = "all", format = "markdown_json") => fake.handle(p, "POST", "/workbench/contract/data-exports", { scope, format })!;

beforeEach(() => { who = "alice"; fake.reset(); clearRequestLog(); resetState(); down = false; wire(); try { localStorage.clear(); sessionStorage.clear(); } catch { /* no storage */ } });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("what the export includes is said plainly", () => {
  it("lists the kinds it holds today and says more is coming, so 'all of mine' is not overstated", async () => {
    render(ui(alice.sub)); await ready();
    const inc = screen.getByTestId("yourdata-includes").textContent ?? "";
    for (const w of ["documents", "ideas", "private claims", "references", "settings", "saved items", "notification history"]) expect(inc).toContain(w);
    await waitFor(() => expect(screen.getByTestId("yourdata-more").textContent).toMatch(/not everything of yours yet/));
    await waitFor(() => expect(screen.getByTestId("yourdata-more").textContent).toMatch(/later update/));
    expect(document.body.textContent).not.toMatch(/Everything that is yours/);
  });
});

describe("making an export: choose what to include and what it is made of", () => {
  it("offers the three scopes and the two formats, asks for the chosen pair, and shows the queued export", async () => {
    render(ui(alice.sub)); await ready();
    await waitFor(() => expect(screen.getByTestId("yourdata-empty")).toBeTruthy());
    const scopes = within(screen.getByTestId("yourdata-scope")).getAllByRole("radio").map((r) => (r as HTMLInputElement).value);
    expect(scopes).toEqual(["all", "private", "shared"]);
    await waitFor(() => expect(within(screen.getByTestId("yourdata-format")).getAllByRole("radio").map((r) => (r as HTMLInputElement).value)).toEqual(["markdown_json", "csl_json"]));
    fireEvent.click(within(screen.getByTestId("yourdata-scope")).getByLabelText(/Only what is private/));
    fireEvent.click(within(screen.getByTestId("yourdata-format")).getByLabelText(/References only/));
    fireEvent.click(screen.getByTestId("yourdata-make-btn"));
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(seen.filter((r) => r.method === "POST").map((r) => r.body)).toEqual([{ scope: "private", format: "csl_json" }]);
    expect(rows()[0].getAttribute("data-state")).toBe("queued");
    await waitFor(() => expect(within(rows()[0]).getByTestId("export-state").textContent).toBe("waiting to start"));
    expect(within(rows()[0]).queryByTestId("export-download")).toBeNull(); // nothing to download until it is ready
  });
  it("the body has no user field: whose export it is comes from the server", async () => {
    render(ui(alice.sub)); await ready();
    fireEvent.click(screen.getByTestId("yourdata-make-btn"));
    await waitFor(() => expect(rows()).toHaveLength(1));
    const post = seen.find((r) => r.method === "POST")!;
    expect(Object.keys(post.body).sort()).toEqual(["format", "scope"]);
  });
});

describe("a notification and a download when it is ready; only the owner's", () => {
  it("polls while the export is being made, then offers the download with its size and the day it is deleted", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    render(ui(alice.sub)); await ready();
    fireEvent.click(screen.getByTestId("yourdata-make-btn"));
    await waitFor(() => expect(rows()).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId("yourdata-waiting")).toBeTruthy());
    await waitFor(() => expect((screen.getByTestId("yourdata-make-btn") as HTMLButtonElement).disabled).toBe(true)); // one at a time
    // the poll's setInterval is installed by a passive effect that can lag the row's render on a starved machine: flush it, or the 2.1 s below
    // is advanced over a clock that has no timer yet and the page never asks again
    await act(async () => {});
    act(() => fake.advance()); // running
    await act(async () => { vi.advanceTimersByTime(2100); });
    await waitFor(() => expect(rows()[0].getAttribute("data-state")).toBe("running"));
    await act(async () => {});
    act(() => fake.advance()); // ready
    await act(async () => { vi.advanceTimersByTime(2100); });
    await waitFor(() => expect(rows()[0].getAttribute("data-state")).toBe("ready"));
    const dl = within(rows()[0]).getByTestId("export-download") as HTMLAnchorElement;
    expect(dl.getAttribute("href")).toBe(fileUrl(rows()[0].getAttribute("data-export-id")!));
    expect(dl.textContent).toMatch(/Download \(\d+ bytes\)/);
    expect(rows()[0].textContent).toMatch(/Kept until .+, then deleted/);
    expect(screen.queryByTestId("yourdata-waiting")).toBeNull();
    await waitFor(() => expect((screen.getByTestId("yourdata-make-btn") as HTMLButtonElement).disabled).toBe(false));
    const polls = seen.length;
    await act(async () => { vi.advanceTimersByTime(10000); });
    expect(seen.length).toBe(polls); // nothing is waiting: the page stops asking
  });
  it("a failed export says so in the app's own fixed words, never the server's", async () => {
    const j = ask(alice).body.id;
    fake.advance(); fake.advance(j, { fail: true });
    render(ui(alice.sub)); await ready();
    expect(rows()[0].getAttribute("data-state")).toBe("failed");
    await waitFor(() => expect(within(rows()[0]).getByTestId("export-state").textContent).toBe("could not be made"));
    expect(within(rows()[0]).queryByTestId("export-download")).toBeNull();
  });
  it("the download link is the app's own same-origin /workbench route, the file route of the export, and nothing about the export leaves the page's storage or title", async () => {
    const j = ask(alice).body.id; fake.advance(); fake.advance();
    render(ui(alice.sub)); await ready();
    const href = (within(rows()[0]).getByTestId("export-download") as HTMLAnchorElement).getAttribute("href")!;
    expect(href).toBe(`/workbench/contract/data-exports/${j}/file`);
    expect(document.title).not.toContain(j);
    expect(Object.keys(localStorage).length + Object.keys(sessionStorage).length).toBe(0);
  });
});

describe("the file expires and is then gone", () => {
  it("an expired export is shown as expired with no download, and the plain words say the file was deleted", async () => {
    const j = ask(alice).body.id; fake.advance(); fake.advance();
    fake.expire(j);
    render(ui(alice.sub)); await ready();
    expect(rows()[0].getAttribute("data-state")).toBe("expired");
    await waitFor(() => expect(within(rows()[0]).getByTestId("export-state").textContent).toBe("expired: the file was deleted"));
    expect(within(rows()[0]).queryByTestId("export-download")).toBeNull();
  });
  it("a download of an expired export is the same 404 as a missing one (the fake copies the server)", () => {
    const j = ask(alice).body.id; fake.advance(); fake.advance();
    const ok = fake.handle(alice, "GET", fileUrl(j));
    expect(ok?.status).toBe(200);
    fake.expire(j);
    const gone = fake.handle(alice, "GET", fileUrl(j));
    const missing = fake.handle(alice, "GET", fileUrl("5b0e0000-0000-4000-8000-0000000000ff"));
    expect([gone?.status, gone?.body]).toEqual([404, NO_SUCH_EXPORT]);
    expect([gone?.status, gone?.body]).toEqual([missing?.status, missing?.body]);
  });
});

describe("two identities: another person's export is invisible", () => {
  it("bob sees none of alice's exports, and the page is bob's: no id, no state, no size", async () => {
    const j = ask(alice).body.id; fake.advance(); fake.advance();
    who = "bob";
    render(ui(bob.sub)); await ready();
    expect(rows()).toEqual([]);
    await waitFor(() => expect(screen.getByTestId("yourdata-empty")).toBeTruthy());
    expect(document.body.textContent).not.toContain(j);
    expect(seen.every((r) => r.who === "bob")).toBe(true);
  });
  it("another person's file, job and a missing one answer the same 404 body", () => {
    const j = ask(alice).body.id; fake.advance(); fake.advance();
    const miss = "5b0e0000-0000-4000-8000-0000000000ff";
    for (const suffix of ["", "/file"]) {
      const b = fake.handle(bob, "GET", `/workbench/contract/data-exports/${j}${suffix}`)!;
      const m = fake.handle(bob, "GET", `/workbench/contract/data-exports/${miss}${suffix}`)!;
      expect([b.status, b.body]).toEqual([m.status, m.body]);
      expect(b.status).toBe(404);
    }
    expect(JSON.stringify(fake.handle(bob, "GET", "/workbench/contract/data-exports")!.body)).not.toContain(j);
    expect(zipOf("u-alice")).toContain("u-alice"); // the plant is real
  });
  it("the person changes on the page (no reload): the old person's list, choices and notes are gone with the old tree, and the new person's is read afresh", async () => {
    ask(alice); fake.advance(); fake.advance();
    const view = render(ui(alice.sub)); await ready();
    await waitFor(() => expect(rows()).toHaveLength(1));
    fireEvent.click(within(screen.getByTestId("yourdata-scope")).getByLabelText(/Only what is private/));
    await waitFor(() => expect((within(screen.getByTestId("yourdata-scope")).getByLabelText(/Only what is private/) as HTMLInputElement).checked).toBe(true));
    who = "bob";
    view.rerender(ui(bob.sub));
    await waitFor(() => expect(screen.getByTestId("yourdata-empty")).toBeTruthy());
    expect(rows()).toEqual([]);
    await waitFor(() => expect((within(screen.getByTestId("yourdata-scope")).getByLabelText(/All of mine/) as HTMLInputElement).checked).toBe(true)); // back to the default
  });
});

describe("what goes wrong", () => {
  it("one export at a time: a second ask says so in the app's words and the list shows the one being made", async () => {
    ask(alice);
    render(ui(alice.sub)); await ready();
    await waitFor(() => expect((screen.getByTestId("yourdata-make-btn") as HTMLButtonElement).disabled).toBe(true));
    // another browser asked while this page was open and has not seen it: the server's 409 is a fixed sentence here
    cleanup(); fake.reset(); wire();
    render(ui(alice.sub)); await ready();
    ask(alice); // now the server has one waiting that this page does not know of
    fireEvent.click(screen.getByTestId("yourdata-make-btn"));
    await screen.findByTestId("yourdata-note");
    await waitFor(() => expect(screen.getByTestId("yourdata-note").textContent).toMatch(/already being made/));
    expect(document.body.textContent).not.toMatch(/relation|database says/);
  });
  it("a list that cannot be read says so (a fixed sentence) and offers a retry", async () => {
    down = true;
    render(ui(alice.sub));
    await screen.findByTestId("yourdata-error");
    expect(document.body.textContent).not.toMatch(/relation|database says/);
    down = false;
    fireEvent.click(screen.getByTestId("yourdata-retry"));
    await ready();
  });
  it("a start that fails says so in a fixed sentence and leaves the page as it was", async () => {
    render(ui(alice.sub)); await ready();
    setFetcher(async (_url, init) => (init?.method === "POST" ? new Response(JSON.stringify({ error: "internal" }), { status: 500 }) : new Response(JSON.stringify({ exports: [], total: 0 }), { status: 200 })));
    fireEvent.click(screen.getByTestId("yourdata-make-btn"));
    await screen.findByTestId("yourdata-note");
    await waitFor(() => expect(screen.getByTestId("yourdata-note").textContent).toMatch(/could not be started/));
    expect(rows()).toEqual([]);
  });
});

describe("house rules for the new files", () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? files(join(dir, n)) : [join(dir, n)]));
  const mine = files("src/screens/your-data").filter((f) => /\.(tsx?|css)$/.test(f));
  it("no drop-down list or datalist, and nothing written to the browser's storage or the page title", () => {
    expect(mine.length).toBeGreaterThanOrEqual(4);
    for (const f of mine.filter((x) => /\.tsx?$/.test(x))) {
      const t = readFileSync(f, "utf8");
      expect(t, f).not.toMatch(/<select|<datalist/);
      expect(t, f).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.title/);
    }
  });
  it("nothing of the screen may import a model, chat or cloud route", () => {
    for (const f of mine.filter((x) => /\.tsx?$/.test(x))) expect(readFileSync(f, "utf8"), f).not.toMatch(/chat|completion|\/v1\/|llm/i);
  });
  it("every stylesheet rule is under .yourdata, with no way out and nothing that pushes main sideways", () => {
    const css = readFileSync("src/screens/your-data/your-data.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const sels = [...css.matchAll(/(?:^|[}{;])\s*([^{}@;]+)\{/g)].flatMap((m) => m[1].split(",").map((s) => s.trim())).filter(Boolean);
    expect(sels.length).toBeGreaterThan(5);
    for (const s of sels) expect(s.replace(/\[[^\]]*\]/g, "[]").replace(/\([^)]*\)/g, "()"), s).toMatch(/^\.yourdata(\s+\S|$)/);
    expect(css).not.toMatch(/@(?!media)/);
  });
});
