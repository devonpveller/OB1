// Types for private-fake.mjs (the fake owner-private routes), so the vitest suite type-checks.
export const PRIV_CLAIM_PRIVATE: number;
export const PRIV_CLAIM_MIXED: number;
export const PRIV_MAIL: number;
export const PRIV_POD: number;
export const PRIV_JOBS: number;
export const PRIV_MARK: string;
export const BOB_MARK: string;
export const SHARED_GROUNDING: string;
export const MAX_CLAIMS_PAGE: number;
export const CLAIM_ID: (n: number) => string;
export const MSRC_ID: (n: number) => string;
export const JOB_ID: (n: number) => string;
export function createPrivateFake(opts?: { now?: () => number; signIn?: boolean }): {
  handle(person: string, method: string, url: string): { status: number; body: any; headers?: Record<string, string> } | null;
  reset(): void;
  ownerRows(person: string): { claims: string[]; jobs: string[]; sources: string[] };
  plantClaims(person: string, k: number, text?: string): void;
  plantSources(person: string, k: number, o?: { tie?: number; kind?: string; text?: string }): void;
  setSources(person: string, k: number, o?: { tie?: number; kind?: string; text?: string }): void;
  dropAll(person: string): void;
};
