// The ordered reads of the Podcasts lists (useList, src/screens/podcasts/use-list.ts): every read takes the next sequence number and only the LATEST request's
// answer is kept. The three lists of the screen (episodes, requests, pins) are this hook, so one out-of-order case per way a list is re-read (a reload after a
// poll, a Retry, a closed player, a pin) is this case with a different reload; a source scan holds that no list of the screen reads around it.
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup, act, fireEvent } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { useList } from "../src/screens/podcasts/use-list";
import { peekCached, resetKept } from "../src/lib/kept-query";

type Deferred = { resolve: (v: string[]) => void; reject: (e: Error) => void };
afterEach(() => cleanup());

function harness(cached?: string) {
  const pending: Deferred[] = [];
  const read = () => new Promise<string[]>((resolve, reject) => { pending.push({ resolve, reject }); });
  function View() {
    const [s, reload] = useList(read, cached);
    return <div><span data-testid="s">{s.state === "ok" ? s.data.join(",") : s.state}</span><button type="button" data-testid="reload" onClick={reload}>reload</button></div>;
  }
  return { pending, View };
}
const text = () => screen.getByTestId("s").textContent;

describe("useList: ordered reads", () => {
  it("an OLDER read answering after a newer one never puts old data back", async () => {
    const { pending, View } = harness();
    render(<View />);
    expect(pending).toHaveLength(1);
    fireEvent.click(screen.getByTestId("reload")); // the newer read (a poll, a Retry, a closed player, a pin)
    expect(pending).toHaveLength(2);
    await act(async () => { pending[1].resolve(["new"]); });
    expect(text()).toBe("new");
    await act(async () => { pending[0].resolve(["old"]); });
    expect(text()).toBe("new");
  });
  it("an older FAILURE arriving last changes nothing", async () => {
    const { pending, View } = harness();
    render(<View />);
    fireEvent.click(screen.getByTestId("reload"));
    await act(async () => { pending[1].resolve(["new"]); });
    await act(async () => { pending[0].reject(new Error("late")); });
    expect(text()).toBe("new");
  });
  it("a failed newer read keeps what is on screen, and an older answer after it does not replace it", async () => {
    const { pending, View } = harness();
    render(<View />);
    await act(async () => { pending[0].resolve(["first"]); });
    fireEvent.click(screen.getByTestId("reload"));
    fireEvent.click(screen.getByTestId("reload"));
    await act(async () => { pending[2].reject(new Error("x")); });
    expect(text()).toBe("first");
    await act(async () => { pending[1].resolve(["stale"]); });
    expect(text()).toBe("first");
  });
  it("nothing arrives after the screen is gone", async () => {
    const { pending, View } = harness();
    const r = render(<View />);
    r.unmount();
    await act(async () => { pending[0].resolve(["late"]); });
    expect(screen.queryByTestId("s")).toBeNull();
  });
  it("an older failure arriving while a newer read is still in flight does not show 'failed'", async () => {
    const { pending, View } = harness();
    render(<View />);
    fireEvent.click(screen.getByTestId("reload"));
    await act(async () => { pending[0].reject(new Error("late")); });
    expect(text()).toBe("loading");
    await act(async () => { pending[1].resolve(["new"]); });
    expect(text()).toBe("new");
  });
  it("an answer that arrives after the screen is gone is not remembered for the next person (the in-memory cache)", async () => {
    resetKept();
    const { pending, View } = harness("episodes");
    const r = render(<View />);
    r.unmount();
    await act(async () => { pending[0].resolve(["PREVIOUS-PERSONS-EPISODE"]); });
    expect(peekCached("podcasts", "episodes")).toBeUndefined();
  });
  it("every list of the Podcasts screen is a useList (none reads around the ordering)", () => {
    const s = readFileSync("src/screens/podcasts/Podcasts.tsx", "utf8");
    for (const l of ["readEpisodes", "readRequests", "readPins"]) expect(s.includes("useList(" + l), l).toBe(true);
    expect(s).not.toMatch(/(readEpisodes|readRequests|readPins)\(\)\.then/);
  });
});
