// Types for changes-fake.mjs (the shared fake proposed-changes list route), so the vitest suite type-checks.
export function createChangesFake(opts: { docs: { db(): any }; vers: { handle(person: string, method: string, url: string, body?: Record<string, unknown>): { status: number; body: any } | null }; now?: () => number }): {
  handle(person: string, method: string, url: string): { status: number; body: any } | null;
  plant(person: string, c: { path: string; title: string; kind?: string; ref?: string; cls?: string; state?: string; parts?: number }): string;
  setState(id: string, state: string): void;
  reset(): void;
  rows(): { id: string; owner: string; path: string; title: string; state: string; base_version: number | null }[];
};
