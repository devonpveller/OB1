// Types for timeline-fake.mjs (the shared fake of the Insights days read), so the vitest suite type-checks.
export function createDaysFake(o?: { now?: () => number }): {
  reset(): void;
  plant(person: "alice" | "bob", day: string, points: number, events?: number): void;
  setState(person: "alice" | "bob", s: "on" | "paused" | "off"): void;
  calls(): { person: string; url: string }[];
  handle(person: string, method: string, url: string): { status: number; body: any } | null;
};
