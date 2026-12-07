// Types for export-fake.mjs (the shared fake data-export back end), so the vitest suite type-checks.
export const SCOPES: string[];
export const FORMATS: string[];
export const NO_SUCH_EXPORT: { error: string };
export const zipOf: (owner: string) => string;
export type ExportJob = { id: string; owner: string; scope: string; format: string; state: string; created: number; ready: number | null; expires: number | null; problem?: string };
export function createExportFake(opts?: { now?: () => number; days?: number }): {
  handle(who: { sub: string; key?: string }, method: string, url: string, body?: any): { status: number; body: any; headers?: Record<string, string> } | null;
  reset(): void;
  jobs(): ExportJob[];
  advance(id?: string, opts?: { fail?: boolean }): void;
  expire(id: string): void;
};
