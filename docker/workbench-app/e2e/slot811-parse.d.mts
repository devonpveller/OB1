export type Slot811Row = { key: string; label: string; help: string; unit: string | null; divisor: number; merge: Record<string, unknown> };
export function parseSlot811(sql: string): Slot811Row[];
export function parseStrictness(sql: string): { key: string; position: number; label: string; help: string; validation: Record<string, unknown> };
export function parseRetired(sql: string): string[];
