// GET /workbench/auth/me as the REAL server answers it (workbench/src/routes/auth.ts `me()`): one function, used by the Settings lab stub and pinned to the
// server's source by test/settings-privacy-drift.test.ts, so the fake cannot answer a field the server does not have, nor miss one it does.
// `who` = { sub, name, admin, kind, impersonating }; `mode` = the identity seam's mode.
export function authMe(mode, who, signOutUrl = null) {
  const fa = mode === "forward-auth";
  const anon = who.kind === "anonymous";
  return {
    mode,
    signed_in: fa ? who.kind === "user" : true,
    kind: who.kind ?? "default",
    subject_sub: anon ? null : who.sub,
    actor_sub: anon ? null : who.actor ?? who.sub,
    name: who.name,
    actor_name: who.actorName ?? who.name,
    admin: !!who.admin,
    impersonating: who.impersonating ?? null,
    logout: fa ? signOutUrl : null,
    private_views: "off",
  };
}
export const AUTH_ME_KEYS = ["mode", "signed_in", "kind", "subject_sub", "actor_sub", "name", "actor_name", "admin", "impersonating", "logout", "private_views"];
