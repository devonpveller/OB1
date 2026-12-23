// Types for saved-fake.mjs (the shared fake Saved back end), so the vitest suite type-checks.
export const SAVED_KINDS: string[];
export const SAVED_ITEM_KINDS: string[];
export const MAX_SAVED: number;
export const SRC: (n: number) => string;
export const SRC_HIDDEN: string;
export const SRC_ERASED: string;
export const SRC_PRIVATE_A: string;
export const CLAIM: (n: number) => string;
export const CLAIM_PRIVATE_A: string;
export const REF: (n: number) => string;
export const PRIVATE_MARKER: string;
export type SavedRow = { id: string; owner_sub: string; item_kind: string; item_id: string; kind: string; read_at: string | null; created_at: string };
export function createSavedFake(opts?: { now?: () => number }): {
  handle(who: { sub: string; key?: string }, method: string, url: string, body?: any): { status: number; body: any } | null;
  reset(): void;
  rows(): SavedRow[];
  hide(id: string, reason?: string): void;
  erase(id: string, reason?: string): void;
  retractClaim(id: string): void;
  plant(kind: "source" | "claim", id: string, o?: { title?: string }): void;
};
