import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Encrypt the signed payment payload at rest (05 §5.7): it is a bearer that can be submitted
 * to the facilitator, so it must be encrypted, short-TTL, and never logged. AES-256-GCM with
 * a 32-byte key (production: KMS-managed; tests: a fixed key). Format: iv(12) | tag(16) | ct.
 */
export function encryptPayload(key: Buffer, plaintext: Uint8Array): Buffer {
  if (key.length !== 32) throw new Error("payload key must be 32 bytes");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(Buffer.from(plaintext)), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ct]);
}

export function decryptPayload(key: Buffer, blob: Buffer): Buffer {
  if (key.length !== 32) throw new Error("payload key must be 32 bytes");
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const ct = blob.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]);
}
