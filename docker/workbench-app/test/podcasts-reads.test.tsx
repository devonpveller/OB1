// The Make dialog's source list (Podcasts.tsx MakeDialog, readSources): switching the kind while an older read is still in flight must not show the older
// kind's things. The read is ordered by its effect (cleaned up when the kind changes). The other read sites of the screen are held by test/use-list.test.tsx
// (the three lists), test/podcasts-player-guards*.test.tsx (the script) and the tab's single read at mount (useTab).
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, act } from "@testing-library/react";
import { WithPlayer } from "./with-player";
import { setFetcher } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { resetPlayerForTests } from "../src/lib/player";
import { createFake } from "../e2e/podcasts-fake.mjs";

let fake = createFake();
let held: { url: string; release: () => void }[] = [];
let holdRe: RegExp | null = null;
beforeEach(() => {
  cleanup(); fake = createFake(); held = []; holdRe = null; resetPlayerForTests(); resetState(); window.history.pushState({}, "", "/podcasts");
  const A = fake.people.alice.sub;
  fake.seed.team(A, { name: "Morning team" });
  fake.seed.run(A, { question: "RUN-SOURCE-ONLY" });
  fake.seed.idea(A, { title: "IDEA-SOURCE-ONLY" });
  setFetcher(async (u, init) => {
    const a = fake.handle((init?.method ?? "GET").toUpperCase(), u, init?.body ? JSON.parse(String(init.body)) : undefined, "alice");
    const make = () => new Response(JSON.stringify(a.body ?? {}), { status: a.status });
    if (holdRe && holdRe.test(u)) return new Promise<Response>((res) => { held.push({ url: u, release: () => res(make()) }); });
    return make();
  });
});
afterEach(() => cleanup());

describe("the Make dialog's source list is read in order", () => {
  it("the kind is switched while the first kind's read is in flight: the older kind's things never replace the newer kind's", async () => {
    render(<WithPlayer subject="u-alice" whoAnswered />);
    await waitFor(() => expect(screen.queryByTestId("podcasts-loading")).toBeNull());
    holdRe = /research\/runs/;
    fireEvent.click(screen.getByTestId("open-studio"));
    await screen.findByTestId("make-dialog");
    await waitFor(() => expect(held).toHaveLength(1)); // the run list, held
    holdRe = null;
    fireEvent.click(screen.getAllByRole("radio").find((r) => (r as HTMLInputElement).value === "idea")!); // switch to ideas: its read answers at once
    await waitFor(() => expect(screen.getAllByTestId("make-source").map((e) => e.parentElement!.textContent).join("|")).toContain("IDEA-SOURCE-ONLY"));
    await act(async () => { held[0].release(); await new Promise((r) => setTimeout(r, 30)); }); // the older run read answers last
    const txt = screen.getAllByTestId("make-source").map((e) => e.parentElement!.textContent).join("|");
    expect(txt).toContain("IDEA-SOURCE-ONLY");
    expect(txt).not.toContain("RUN-SOURCE-ONLY");
  });
});
