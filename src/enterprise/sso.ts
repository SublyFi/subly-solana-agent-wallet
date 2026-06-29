import type { Db } from "../db/client.js";
import type { Role } from "./rbac.js";

/**
 * SSO/OIDC/SAML JIT provisioning (08 §8.3). The transport (SAML/OIDC assertion verification)
 * is an integration detail; this module maps verified IdP claims → Subly roles and upserts the
 * org_user (JIT). IdP groups map to roles; an org can enforce SSO-only login.
 */
export interface IdpClaims {
  sub: string; // IdP subject (stable user id)
  email: string;
  groups: string[];
}

export interface SsoConfig {
  enforced: boolean; // if true, non-SSO login is refused
  groupRoleMap: Record<string, Role>;
  defaultRoles?: Role[];
}

export function mapGroupsToRoles(groups: string[], cfg: SsoConfig): Role[] {
  const roles = new Set<Role>();
  for (const g of groups) {
    const r = cfg.groupRoleMap[g];
    if (r) roles.add(r);
  }
  if (roles.size === 0) for (const r of cfg.defaultRoles ?? []) roles.add(r);
  return [...roles];
}

export class SsoError extends Error {
  readonly code: string;
  constructor(code: string, msg: string) {
    super(msg);
    this.code = code;
    this.name = "SsoError";
  }
}

/** Just-in-time provision (or update) an org_user from verified IdP claims. */
export async function provisionUserFromClaims(
  db: Db,
  orgId: string,
  claims: IdpClaims,
  cfg: SsoConfig,
): Promise<{ userSub: string; roles: Role[] }> {
  const roles = mapGroupsToRoles(claims.groups, cfg);
  if (roles.length === 0) {
    throw new SsoError("no_role_mapping", `no role mapped for groups ${JSON.stringify(claims.groups)}`);
  }
  await db.query(
    `INSERT INTO org_users (org_id, user_sub, email, roles, status)
     VALUES ($1,$2,$3,$4,'active')
     ON CONFLICT (org_id, user_sub)
     DO UPDATE SET email = EXCLUDED.email, roles = EXCLUDED.roles`,
    [orgId, claims.sub, claims.email, roles],
  );
  return { userSub: claims.sub, roles };
}

/** Enforce SSO-only login when the org requires it (08 §8.3). */
export function assertLoginMethodAllowed(cfg: SsoConfig, method: "sso" | "google_oauth" | "password"): void {
  if (cfg.enforced && method !== "sso") {
    throw new SsoError("sso_required", "org enforces SSO; non-SSO login refused");
  }
}
