// Types for insights-fake.mjs (the shared fake of the Insights and attention routes), so the vitest suite type-checks.
type P = "alice" | "bob";
export const NOTICE: Record<string, string>;
export function createInsightsFake(o?: { now?: () => number }): {
  reset(): void;
  plant(person: P, topic: string, kind: string, n?: number, daysAgo?: number): void;
  setState(person: P, state: "on" | "paused" | "off", asked?: boolean): void;
  setLibrary(person: P, o: Record<string, number>): void;
  untracked(person: P): string[];
  calls(): { person: string; method: string; url: string }[];
  handle(person: string, method: string, url: string, body?: any): { status: number; body: any } | null;
};
