// Sign out (rwr-signout-button): where the browser is sent, and the two numbers that bound the wait. The clear itself is in state.ts
// (clearForSignOut); the control is shell/SignOut.tsx.

// The logout address /auth/me returned is used only when it is a web address or a path on this site: never a script or data address.
export function safeLogoutUrl(u: unknown): string | null {
  if (typeof u !== "string") return null;
  const s = u.trim();
  if (s === "" || s.length > 2048) return null;
  if (s.startsWith("/") && !s.startsWith("//")) return s;
  try { const p = new URL(s); return p.protocol === "https:" || p.protocol === "http:" ? s : null; } catch { return null; }
}

let navigator_: (url: string) => void = (url) => { window.location.assign(url); };
export function setSignOutNavigator(f: (url: string) => void) { navigator_ = f; } // tests
export const goToLogout = (url: string) => navigator_(url);

// boundMs: how long the clear may take before the person is signed out anyway; noticeMs: how long the one sentence stays readable
// before the page leaves, when the clear did not happen.
const tuning = { boundMs: 5000, noticeMs: 2500 };
export function setSignOutTuning(t: Partial<typeof tuning>) { Object.assign(tuning, t); }
export const signOutTuning = (): Readonly<typeof tuning> => tuning;
