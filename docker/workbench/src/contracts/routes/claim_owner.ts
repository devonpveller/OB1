// rw-private-claim-d2 / rw-private-claim-d2-dossier: whose private-only claims a shared read may include. Rule D2
// (identity/private_view.ts): only the identity the seam resolved, signed in as itself (or the default identity with
// sign-in off) - never the raw subject, so an admin impersonating the owner, an on-behalf caller (openbrain-mcp, Open
// WebUI), a service or no seam gets null: the non-owner's answer, which says nothing about whether a private claim exists.
import { privateEligible, privateViewConfig } from "../../identity/private_view.ts";
import { seamIdentity } from "../../middleware/identity.ts";
import type { ContractDeps } from "./http.ts";

export function claimOwnerOf(deps: ContractDeps) {
  const cfg = deps.privateView ?? privateViewConfig();
  return (c: Parameters<typeof seamIdentity>[0]): string | null => {
    const who = seamIdentity(c);
    return privateEligible(who, cfg) ? who!.sub : null;
  };
}
