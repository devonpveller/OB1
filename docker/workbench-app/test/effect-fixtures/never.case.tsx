import { useEffect, useState } from "react";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { it, expect, afterEach } from "vitest";
afterEach(cleanup);
// a screen whose effect NEVER sets the value: the wrapper must not make this test pass
function C() {
  const [on, setOn] = useState(false);
  const [v] = useState("early");
  useEffect(() => { const t = setTimeout(() => setOn(true), 20); return () => clearTimeout(t); }, []);
  return <div><span data-testid="on">{on ? "on" : "off"}</span><span data-testid="v">{v}</span></div>;
}
it("an effect that never runs still fails the test", async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;
  render(<C />);
  await waitFor(() => expect(screen.getByTestId("on").textContent).toBe("on"));
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  expect(screen.getByTestId("v").textContent).toBe("late");
});
