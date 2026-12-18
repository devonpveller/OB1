// Types for thoughts-fake.mjs (the shared fake own-thoughts search), so the vitest suite type-checks.
export const MARKER: string;
export type ThoughtRow = { id: string; owner: string; text: string; at: string; source: unknown };
export function createThoughtsFake(opts?: { now?: () => number }): {
  handle(who: { sub: string } | null, method: string, url: string): { status: number; body: any; headers?: Record<string, string> } | null;
  reset(): void;
  plant(owner: string, text: string, source?: unknown): string;
  rows(): ThoughtRow[];
};
export function sourceLabel(v: unknown): string;
