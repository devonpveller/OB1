// Types for changes-fake.mjs (the shared fake proposed-changes back end), so the vitest suite type-checks.
export type PlantPart = { start: number; old: string[]; neu: string[] };
export type Planted = { id: string; owner: string; path: string; title: string; state: string; parts: { id: string; idx: number; decision: string; comment: string }[] };
export function createChangesFake(opts: { docs: { db(): any }; vers?: { handle(person: string, method: string, url: string, body?: Record<string, unknown>): { status: number; body: any } | null } | null; now?: () => number }): {
  handle(person: string, method: string, url: string, body?: Record<string, unknown>): { status: number; body: any } | null;
  reset(): void;
  plant(o: { owner: string; path: string; title: string; origin_kind?: string; origin_ref?: string; origin_class?: string; parts: PlantPart[] }): Planted;
  // the History tab's form (rwr-history-changes): by person, answers the new id
  plant(person: string, c: { path: string; title: string; kind?: string; ref?: string; cls?: string; state?: string; parts?: number }): string;
  setState(id: string, state: string): void;
  rows(): Record<string, any>[];
  all(): Planted[];
};
