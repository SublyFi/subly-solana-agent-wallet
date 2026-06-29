/**
 * IP allowlist for the admin console / management API (08 §8.5). IPv4 CIDR matching.
 * Empty allowlist = unrestricted. Buyer/agent payment APIs are wallet-signature authed and
 * are intentionally not gated by this (agent runtime IPs are variable).
 */
function ipv4ToInt(ip: string): number | null {
  const parts = ip.trim().split(".");
  if (parts.length !== 4) return null;
  let v = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    v = (v << 8) | n;
  }
  return v >>> 0;
}

export function ipInCidr(ip: string, cidr: string): boolean {
  const [base, bitsStr] = cidr.split("/");
  if (base === undefined || bitsStr === undefined) return false;
  const bits = Number(bitsStr);
  if (!Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  const ipInt = ipv4ToInt(ip);
  const baseInt = ipv4ToInt(base);
  if (ipInt === null || baseInt === null) return false;
  if (bits === 0) return true;
  const mask = bits === 32 ? 0xffffffff : (0xffffffff << (32 - bits)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

export function isIpAllowed(ip: string, allowlistCidr: string[]): boolean {
  if (allowlistCidr.length === 0) return true; // unrestricted
  return allowlistCidr.some((c) => ipInCidr(ip, c));
}

export class IpNotAllowedError extends Error {
  readonly code = "ip_not_allowed";
  constructor(ip: string) {
    super(`ip ${ip} not in allowlist`);
    this.name = "IpNotAllowedError";
  }
}

export function assertIpAllowed(ip: string, allowlistCidr: string[]): void {
  if (!isIpAllowed(ip, allowlistCidr)) throw new IpNotAllowedError(ip);
}
