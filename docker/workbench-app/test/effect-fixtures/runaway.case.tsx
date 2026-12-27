import { useEffect, useState } from "react";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { it, expect, afterEach } from "vitest";
afterEach(cleanup);
// a product fault: once the answer is in, an effect sets its own dependency for ever. The wait must RETURN (and fail), never block the worker.
function C() {
  const [on, setOn] = useState(false);
  const [spin, setSpin] = useState(0);
  useEffect(() => { const t = setTimeout(() => setOn(true), 20); return () => clearTimeout(t); }, []);
  useEffect(() => { if (on) setSpin(spin + 1); }, [on, spin]);
  return <div><span data-testid="on">{on ? "on" : "off"}</span></div>;
}
it("a runaway effect ends the test red", async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;
  render(<C />);
  await waitFor(() => expect(screen.getByTestId("on").textContent).toBe("on"));
}, 8000);
