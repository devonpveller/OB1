// Types for insights-fake.mjs (the shared fake of the Insights and attention routes), so the vitest suite type-checks.
type P = "alice" | "bob";
export const NOTICE: Record<string, string>;
export function createInsightsFake(o?: { now?: () => number }): {
  reset(): void;
  plant(person: P, topic: string, kind: string, n?: number, daysAgo?: number): void;
  setState(person: P, state: "on" | "paused" | "off", asked?: boolean): void;
  setLibrary(person: P, o: Record<string, number>): void;
  untracked(person: P): string[];
  setPlace(person: P, topic: string, place: { kind: string; id: string } | null): void;
  setNewSince(person: P, topic: string, v: Record<string, unknown>): void;
  plantWarming(person: P, pair: Record<string, unknown>): void;
  plantShifted(person: P, topic: Record<string, unknown>): void;
  setInlets(person: P, o: { inlets: Record<string, unknown>[]; interests: Record<string, unknown>[] }): void;
  plantAdjacent(person: P, row: Record<string, unknown>): void;
  ideasMade(): { person: string; id: string; summary: string; title: string }[];
  calls(): { person: string; method: string; url: string }[];
  handle(person: string, method: string, url: string, body?: any): { status: number; body: any } | null;
};
