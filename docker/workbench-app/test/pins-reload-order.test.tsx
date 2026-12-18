// rwr-list-reload-r2: usePins (the pins of the episode the player holds) keeps the last APPLIED answer: a slow older read that succeeds is shown when the newer
// read failed; the other orders still hold (an older success after a newer success never replaces it; a newer failure after a loaded list keeps it; an
// unmount, another episode or another player session drops what arrives later).
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, act, fireEvent } from "@testing-library/react";
import type { Pin } from "../src/screens/podcasts/podcasts-data";

type D = { resolve: (v: Pin[]) => void; reject: (e: Error) => void };
const pending: D[] = [];
vi.mock("../src/screens/podcasts/pins-data", async (orig) => {
  const real = await orig<typeof import("../src/screens/podcasts/pins-data")>();
  return { ...real, readEpisodePins: () => new Promise<Pin[]>((resolve, reject) => { pending.push({ resolve, reject }); }) };
});
import { usePins } from "../src/screens/podcasts/PinsPanel";

const pin = (id: string): Pin => ({ id, episodeId: "ep1", position: 1, note: "", createdAt: "" } as unknown as Pin);
function View({ ep, session }: { ep: string | null; session: number }) {
  const [r, reload] = usePins(ep, session);
  return <div><span data-testid="s">{r === null ? "none" : r.state === "ok" ? r.pins.map((p) => p.id).join(",") : r.state}</span><button type="button" data-testid="reload" onClick={reload}>r</button></div>;
}
const text = () => screen.getByTestId("s").textContent;
afterEach(() => { cleanup(); pending.length = 0; });

describe("usePins: ordered reads", () => {
  it("read A is slow, read B (a reload) fails, then A answers: A's pins, not the failed card", async () => {
    render(<View ep="ep1" session={1} />);
    fireEvent.click(screen.getByTestId("reload"));
    expect(pending).toHaveLength(2);
    await act(async () => { pending[1].reject(new Error("b")); });
    await act(async () => { pending[0].resolve([pin("A")]); });
    expect(text()).toBe("A");
  });
  it("an older success after a newer success never replaces the newer one", async () => {
    render(<View ep="ep1" session={1} />);
    fireEvent.click(screen.getByTestId("reload"));
    await act(async () => { pending[1].resolve([pin("NEW")]); });
    await act(async () => { pending[0].resolve([pin("OLD")]); });
    expect(text()).toBe("NEW");
  });
  it("a newer failure after a loaded list keeps the list", async () => {
    render(<View ep="ep1" session={1} />);
    await act(async () => { pending[0].resolve([pin("A")]); });
    fireEvent.click(screen.getByTestId("reload"));
    await act(async () => { pending[1].reject(new Error("x")); });
    expect(text()).toBe("A");
  });
  it("an older FAILURE while a newer read is still in flight does not show 'failed' (mutant: failure-always-applies)", async () => {
    render(<View ep="ep1" session={1} />);
    fireEvent.click(screen.getByTestId("reload"));
    await act(async () => { pending[0].reject(new Error("late")); });
    expect(text()).toBe("loading");
    await act(async () => { pending[1].resolve([pin("NEW")]); });
    expect(text()).toBe("NEW");
  });
  it("the only read fails -> failed", async () => {
    render(<View ep="ep1" session={1} />);
    await act(async () => { pending[0].reject(new Error("x")); });
    expect(text()).toBe("failed");
  });
  it("another player session: an answer to the earlier session is dropped, also when the newer read failed", async () => {
    const r = render(<View ep="ep1" session={1} />);
    r.rerender(<View ep="ep1" session={2} />);
    await act(async () => { pending[1].reject(new Error("x")); });
    await act(async () => { pending[0].resolve([pin("PREVIOUS-SESSION")]); });
    expect(text()).toBe("failed");
  });
  it("an unmount takes the sequence: nothing arrives after it", async () => {
    const r = render(<View ep="ep1" session={1} />);
    r.unmount();
    await act(async () => { pending[0].resolve([pin("late")]); });
    expect(screen.queryByTestId("s")).toBeNull();
  });
});
