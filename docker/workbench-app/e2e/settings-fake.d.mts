import type { Slot811Row } from "./slot811-parse.mjs";
export type FakeRow = { key: string; type?: string; unit?: string | null; unit_divisor?: number; validation?: Record<string, unknown>; [k: string]: unknown };
export const SLOT811: Map<string, Slot811Row>;
export const STRICTNESS: { key: string; position: number; label: string; help: string; validation: Record<string, unknown> };
export const RETIRED: Set<string>;
export function humanList(xs: string[]): string;
export function withSlot811<T extends FakeRow>(row: T): T & { unit: string | null; unit_divisor: number; limits: string | null };
export function limitsPhrase(row: FakeRow): string | null;
export function limitsProblem(row: FakeRow, value: unknown): string | null;
