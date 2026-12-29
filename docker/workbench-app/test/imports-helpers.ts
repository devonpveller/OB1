// The Add form of the Imports screen, driven the way a person does (rw-imports-any-place): "Where it lands" is the library unless a chip or the
// "Another document or idea" menu says otherwise.
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { expect } from "vitest";

export const placesReady = () => waitFor(() => expect((screen.getByTestId("where-pick") as HTMLButtonElement).textContent).not.toMatch(/Loading/));
export async function places(): Promise<string[]> {
  await placesReady();
  if ((screen.getByTestId("where-pick") as HTMLButtonElement).disabled) return [];
  fireEvent.click(screen.getByTestId("where-pick"));
  const t = screen.getAllByTestId("choice").map((c) => c.textContent!.trim());
  fireEvent.click(screen.getByTestId("where-pick"));
  return t;
}
export async function choosePlace(text: string): Promise<void> {
  await placesReady();
  fireEvent.click(screen.getByTestId("where-pick"));
  fireEvent.click(screen.getAllByTestId("choice").find((c) => c.textContent!.includes(text))!);
  await waitFor(() => expect(screen.getByTestId("where-offered").getAttribute("aria-pressed")).toBe("true"));
}
