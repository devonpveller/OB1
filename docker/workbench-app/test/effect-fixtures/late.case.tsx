import { useEffect, useState } from "react";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { it, expect, afterEach } from "vitest";
afterEach(cleanup);
// the screen is drawn "on" by an update that does not come from the test (outside act, as a network answer would); a useEffect then sets the value a person reads
function C() {
  const [on, setOn] = useState(false);
  const [v, setV] = useState("early");
  useEffect(() => { const t = setTimeout(() => setOn(true), 20); return () => clearTimeout(t); }, []);
  useEffect(() => { if (on) setV("late"); }, [on]);
  return <div><span data-testid="on">{on ? "on" : "off"}</span><span data-testid="v">{v}</span></div>;
}
it("what an effect sets after the commit that waitFor saw is there when the test reads it", async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = false; // the update comes from a timer, as an answer would
  render(<C />);
  await waitFor(() => expect(screen.getByTestId("on").textContent).toBe("on"));
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  expect(screen.getByTestId("v").textContent).toBe("late");
});
