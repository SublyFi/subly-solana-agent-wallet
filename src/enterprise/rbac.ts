/** RBAC (08 §8.4), least-privilege. */
export type Role = "owner" | "admin" | "operator" | "auditor" | "finance";

export type Permission =
  | "org.settings"
  | "billing.view"
  | "sso.configure"
  | "agent.manage"
  | "grant.create"
  | "grant.revoke"
  | "emergency.trigger"
  | "members.manage"
  | "audit.read"
  | "export.financial";

const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  owner: [
    "org.settings", "billing.view", "sso.configure", "agent.manage", "grant.create",
    "grant.revoke", "emergency.trigger", "members.manage", "audit.read", "export.financial",
  ],
  admin: ["agent.manage", "grant.create", "grant.revoke", "emergency.trigger", "members.manage", "audit.read"],
  operator: ["emergency.trigger", "audit.read"],
  auditor: ["audit.read"],
  finance: ["audit.read", "export.financial", "billing.view"],
};

export function permissionsFor(roles: Role[]): Set<Permission> {
  const out = new Set<Permission>();
  for (const r of roles) for (const p of ROLE_PERMISSIONS[r] ?? []) out.add(p);
  return out;
}

export function hasPermission(roles: Role[], perm: Permission): boolean {
  return permissionsFor(roles).has(perm);
}

export class AuthorizationError extends Error {
  readonly code = "forbidden";
  constructor(perm: Permission) {
    super(`forbidden: missing permission ${perm}`);
    this.name = "AuthorizationError";
  }
}

export function requirePermission(roles: Role[], perm: Permission): void {
  if (!hasPermission(roles, perm)) throw new AuthorizationError(perm);
}
