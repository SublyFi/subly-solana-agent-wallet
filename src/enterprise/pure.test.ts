import { describe, it, expect } from "vitest";
import { hasPermission, requirePermission, permissionsFor, AuthorizationError } from "./rbac.js";
import { ipInCidr, isIpAllowed } from "./ip-allowlist.js";
import { mapGroupsToRoles, assertLoginMethodAllowed, SsoError, type SsoConfig } from "./sso.js";

describe("RBAC", () => {
  it("admin can create/revoke grants and trigger emergency stop", () => {
    expect(hasPermission(["admin"], "grant.create")).toBe(true);
    expect(hasPermission(["admin"], "grant.revoke")).toBe(true);
    expect(hasPermission(["admin"], "emergency.trigger")).toBe(true);
  });
  it("auditor is read-only; cannot create grants", () => {
    expect(hasPermission(["auditor"], "audit.read")).toBe(true);
    expect(hasPermission(["auditor"], "grant.create")).toBe(false);
  });
  it("finance can export financial but not manage agents", () => {
    expect(hasPermission(["finance"], "export.financial")).toBe(true);
    expect(hasPermission(["finance"], "agent.manage")).toBe(false);
  });
  it("operator can trigger emergency stop but not create policy/grant", () => {
    expect(hasPermission(["operator"], "emergency.trigger")).toBe(true);
    expect(hasPermission(["operator"], "grant.create")).toBe(false);
  });
  it("multiple roles union their permissions", () => {
    expect(permissionsFor(["auditor", "finance"]).has("export.financial")).toBe(true);
  });
  it("requirePermission throws for missing permission", () => {
    expect(() => requirePermission(["auditor"], "grant.create")).toThrow(AuthorizationError);
    expect(() => requirePermission(["owner"], "grant.create")).not.toThrow();
  });
});

describe("IP allowlist (CIDR)", () => {
  it("matches an address inside a /24", () => {
    expect(ipInCidr("10.0.0.5", "10.0.0.0/24")).toBe(true);
    expect(ipInCidr("10.0.1.5", "10.0.0.0/24")).toBe(false);
  });
  it("/32 exact match", () => {
    expect(ipInCidr("203.0.113.7", "203.0.113.7/32")).toBe(true);
    expect(ipInCidr("203.0.113.8", "203.0.113.7/32")).toBe(false);
  });
  it("empty allowlist = unrestricted", () => {
    expect(isIpAllowed("1.2.3.4", [])).toBe(true);
  });
  it("allows only listed ranges", () => {
    expect(isIpAllowed("192.168.1.10", ["192.168.1.0/24", "10.0.0.0/8"])).toBe(true);
    expect(isIpAllowed("172.16.0.1", ["192.168.1.0/24", "10.0.0.0/8"])).toBe(false);
  });
  it("rejects malformed input fail-closed", () => {
    expect(ipInCidr("not.an.ip", "10.0.0.0/24")).toBe(false);
    expect(ipInCidr("10.0.0.1", "10.0.0.0/33")).toBe(false);
  });
});

describe("SSO group→role mapping + enforcement", () => {
  const cfg: SsoConfig = {
    enforced: true,
    groupRoleMap: { "okta-admins": "admin", "okta-auditors": "auditor" },
    defaultRoles: ["finance"],
  };
  it("maps IdP groups to roles", () => {
    expect(mapGroupsToRoles(["okta-admins"], cfg)).toEqual(["admin"]);
    expect(mapGroupsToRoles(["okta-admins", "okta-auditors"], cfg).sort()).toEqual(["admin", "auditor"]);
  });
  it("falls back to default roles when no group matches", () => {
    expect(mapGroupsToRoles(["unknown"], cfg)).toEqual(["finance"]);
  });
  it("enforces SSO-only login when configured", () => {
    expect(() => assertLoginMethodAllowed(cfg, "sso")).not.toThrow();
    expect(() => assertLoginMethodAllowed(cfg, "google_oauth")).toThrow(SsoError);
    expect(() => assertLoginMethodAllowed({ ...cfg, enforced: false }, "google_oauth")).not.toThrow();
  });
});
