import { useEffect, useState } from "react";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { it, expect, afterEach } from "vitest";
afterEach(cleanup);
// an effect that sets state for a second effect, which sets state for a third: all of it is there after the wait
function C() {
  const [a, setA] = useState(false);
  const [b, setB] = useState(false);
  const [c, setC] = useState(false);
  const [v, setV] = useState("early");
  useEffect(() => { const t = setTimeout(() => setA(true), 20); return () => clearTimeout(t); }, []);
  useEffect(() => { if (a) setB(true); }, [a]);
  useEffect(() => { if (b) setC(true); }, [b]);
  useEffect(() => { if (c) setV("late"); }, [c]);
  return <div><span data-testid="on">{a ? "on" : "off"}</span><span data-testid="v">{v}</span></div>;
}
it("a chain of effects has settled when the test reads it", async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;
  render(<C />);
  await waitFor(() => expect(screen.getByTestId("on").textContent).toBe("on"));
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  expect(screen.getByTestId("v").textContent).toBe("late");
});
