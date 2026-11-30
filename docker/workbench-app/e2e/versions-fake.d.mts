// Types for versions-fake.mjs (the shared fake versions back end), so the vitest suite type-checks.
export function unifiedDiff(path: string, a: string, b: string): string;
export function createVersionsFake(opts: { docs: { db(): any }; now?: () => number }): {
  handle(person: string, method: string, url: string, body?: Record<string, unknown>): { status: number; body: any } | null;
  reset(): void;
  snapshots(): { id: string; owner: string; commit: string; blob: string; name: string; kind: string; created_at: string }[];
};
