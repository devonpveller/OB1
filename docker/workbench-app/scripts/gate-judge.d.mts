// Types for gate-judge.mjs (how the image gate judges a finished vitest run), so the vitest suite type-checks.
export const TOLERATED_MESSAGE: string;
export type GateTask = { result?: { state?: string }; tasks?: GateTask[] };
export function judge(input: { files: GateTask[]; errors: { name?: string; message?: string }[]; failedTests: number; vitestExitCode: number | undefined }): { code: number; note: string | null };
