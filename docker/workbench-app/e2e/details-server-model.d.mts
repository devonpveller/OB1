// Types for e2e/details-server-model.mjs (loose on purpose: test support).
export const groupOf: (status: string, openBranches: number) => string;
export function createServerModel(o?: { now?: () => number }): {
  m: { jobs: any[] };
  addJob(o: { id?: string; owner?: string; status?: string; question?: string; from?: "dialog" | "this" | "elsewhere"; path?: string; branches?: number; openBranches?: number; parent?: string | null; refinery?: string | null; created?: number; archived?: boolean }): any;
  runsList(owner: string, limit?: number): { runs: any[]; counts: any };
  coverageSessions(owner: string, path: string, refinery?: string | null): { id: string; status: string; created_at: string; by_status: Record<string, number>; credibility: string }[];
  referenceRows(records: { source: string; origin?: string }[]): { path: string; style: string; references: any[]; listed: any[] };
  uid(p: string): string;
};
