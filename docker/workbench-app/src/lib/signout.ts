// Sign out (rwr-signout-button): where the browser is sent, and the two numbers that bound the wait. The clear itself is in state.ts
// (clearForSignOut); the control is shell/SignOut.tsx.

// The logout address /auth/me returned is used only when it is a path on this site or an https address: never a script, data, http-elsewhere
// or protocol-relative address. It is judged AFTER the browser's own parsing (`new URL(value, origin)`), and any control character,
// space or backslash is refused first, because a browser drops a tab or line break and reads "/\evil" as "//evil" (-> https://evil/).
export function safeLogoutUrl(u: unknown, origin: string = window.location.origin): string | null {
  if (typeof u !== "string") return null;
  const s = u.trim();
  if (s === "" || s.length > 2048 || /[\u0000-\u0020\u007f-\u009f\u005c]/.test(s)) return null;
  let p: URL;
  try { p = new URL(s, origin); } catch { return null; }
  if (s.startsWith("/")) return !s.startsWith("//") && p.origin === origin ? s : null; // a path on this site, and it stayed on this site
  return p.protocol === "https:" ? s : null;
}

let navigator_: (url: string) => void = (url) => { window.location.assign(url); };
export function setSignOutNavigator(f: (url: string) => void) { navigator_ = f; } // tests
export const goToLogout = (url: string) => navigator_(url);

// boundMs: how long the clear may take before the person is signed out anyway; noticeMs: how long the one sentence stays readable
// before the page leaves, when the clear did not happen.
const tuning = { boundMs: 5000, noticeMs: 2500 };
export function setSignOutTuning(t: Partial<typeof tuning>) { Object.assign(tuning, t); }
export const signOutTuning = (): Readonly<typeof tuning> => tuning;
