// Types for chat-fake.mjs (loose on purpose: the fake is test support).
export type Who = "alice" | "bob" | "nobody";
export const NIL: string;
export const MAX_QUESTION: number;
export function createChatFake(o?: { now?: () => number }): {
  handle(method: string, url: string, body?: any, who?: Who): { status: number; body: any; stream?: boolean; drop?: boolean; hang?: boolean; headers?: Record<string, string> };
  hook(name: string, arg?: any): any;
  state: { mode: Who; chat: "on" | "off" | "refused"; locality: string; actAs: boolean; failList: boolean; answerCites: number; log: { method: string; url: string; who: string; body?: any }[]; inject: any[] };
  people: Record<Who, { sub: string; name: string }>;
  refs: any;
  runs: any;
  ideas: any;
  rooms: Map<string, any>;
  choices: Map<string, any>;
  priv: Map<string, { owner: string; title: string }>;
  saved: any; flags: any; gaps: any; claimsAt: Map<string, { source: string; chunk: number }>;
  addRoom(owner: string, kind: string, subject: string, o?: { id?: string; age?: number }): string;
  addEntry(room: any, kind: string, body: string, context?: any[], meta?: any): any;
  id(p?: string): string;
  iso(ms?: number): string;
  subOf(who: Who): string | null;
  account: Record<string, Map<string, { value: any; version: number }>>;
  docRow(listingId: string, sub: string): any;
  CPU: string; BRAVO: string; S_SOCKET: string; S_POWER: string; S_COOL: string; S_NEW: string; S_BRAVO: string; C_POWER: string; CL_SOCKET: string;
};
export function plant(fake: ReturnType<typeof createChatFake>): Record<string, string>;
