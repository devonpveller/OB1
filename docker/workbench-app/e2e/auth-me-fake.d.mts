export type MeWho = { sub: string; name: string; admin?: boolean; kind?: string; actor?: string; actorName?: string; impersonating?: unknown };
export function authMe(mode: string, who: MeWho, signOutUrl?: string | null): Record<string, unknown>;
export const AUTH_ME_KEYS: string[];
