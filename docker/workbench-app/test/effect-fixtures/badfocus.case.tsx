import { useEffect, useRef, useState } from "react";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { it, expect, afterEach } from "vitest";
afterEach(cleanup);
// a product fault: after the answer is drawn, an effect takes the focus away from the link the person is on. "The focus stays on the link" must catch it.
function C() {
  const [on, setOn] = useState(false);
  const other = useRef<HTMLButtonElement>(null);
  useEffect(() => { const t = setTimeout(() => setOn(true), 20); return () => clearTimeout(t); }, []);
  useEffect(() => { if (on) other.current?.focus(); }, [on]);
  return <div><a href="#x" data-testid="link">link</a><button ref={other} data-testid="other">other</button><span data-testid="on">{on ? "on" : "off"}</span></div>;
}
it("a late focus move that must not happen is caught", async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;
  render(<C />);
  screen.getByTestId("link").focus();
  await waitFor(() => expect(screen.getByTestId("on").textContent).toBe("on"));
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  expect(document.activeElement).toBe(screen.getByTestId("link"));
});
