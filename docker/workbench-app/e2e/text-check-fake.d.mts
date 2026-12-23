// Types for text-check-fake.mjs (loose on purpose: the fake is test support).
export type FakePart = { start: number; end: number; kind: string; word: string };
export const PLANTED: [string, string, string][];
export const RESEARCH_CAP: number, MAX_TEXT: number, MAX_TEXTS: number, MAX_SHOWN: number;
export const NOT_REVIEWED: string, NEEDS_LOOK: string;
export function partsOf(text: string): FakePart[];
export function textCheck(body: any): { status: number; body: any };
export function sameWords(t: string): string;
export function reviewRefusal(review: any, texts: string[], o?: { typed?: boolean; cut?: number }): { status: number; body: any } | null;
