import { createHmac, timingSafeEqual } from "node:crypto";
import { canonicalJson, type Json } from "../audit/hash.js";

/**
 * Webhook delivery (10 §10.8 / §10.11): HMAC-signed, replay-protected, idempotent receive,
 * retried with exponential backoff.
 */
export type WebhookType =
  | "payment.settled"
  | "payment.failed"
  | "policy.denied"
  | "grant.revoked"
  | "emergency.paused"
  | "position.needs_baseline_reset"
  | "settlement.unconfirmed";

export interface WebhookEvent {
  id: string; // unique per event (idempotency key for receivers)
  type: WebhookType;
  occurredAt: string; // ISO
  payload: Json;
}

/** Canonical serialized body that is signed and sent. */
export function serializeWebhook(e: WebhookEvent): string {
  return canonicalJson({ id: e.id, type: e.type, occurredAt: e.occurredAt, payload: e.payload });
}

/** Signature header: t=<unixSeconds>,v1=<hex hmac of `${t}.${body}`>. */
export function signWebhook(secret: string, body: string, timestampSec: number): string {
  const mac = createHmac("sha256", secret).update(`${timestampSec}.${body}`).digest("hex");
  return `t=${timestampSec},v1=${mac}`;
}

function parseHeader(header: string): { t: number; v1: string } | null {
  const parts = Object.fromEntries(header.split(",").map((kv) => kv.split("=") as [string, string]));
  if (!parts.t || !parts.v1) return null;
  const t = Number(parts.t);
  if (!Number.isFinite(t)) return null;
  return { t, v1: parts.v1 };
}

export interface VerifyOptions {
  toleranceSec?: number;
  now?: Date;
}

/** Verify HMAC + timestamp freshness (anti-replay). Constant-time compare. */
export function verifyWebhook(secret: string, body: string, header: string, opts: VerifyOptions = {}): boolean {
  const parsed = parseHeader(header);
  if (!parsed) return false;
  const tolerance = opts.toleranceSec ?? 300;
  const nowSec = Math.floor((opts.now ?? new Date()).getTime() / 1000);
  if (Math.abs(nowSec - parsed.t) > tolerance) return false;
  const expected = createHmac("sha256", secret).update(`${parsed.t}.${body}`).digest();
  let provided: Buffer;
  try {
    provided = Buffer.from(parsed.v1, "hex");
  } catch {
    return false;
  }
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(provided, expected);
}

/** Exponential backoff retry policy with jitter-free cap. */
export interface RetryPolicy {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

export const DEFAULT_RETRY: RetryPolicy = { maxAttempts: 6, baseDelayMs: 1000, maxDelayMs: 60_000 };

export function nextRetryDelayMs(attempt: number, p: RetryPolicy = DEFAULT_RETRY): number {
  const d = p.baseDelayMs * 2 ** Math.max(0, attempt - 1);
  return Math.min(d, p.maxDelayMs);
}

export function shouldRetry(attempt: number, p: RetryPolicy = DEFAULT_RETRY): boolean {
  return attempt < p.maxAttempts;
}

/**
 * Idempotent receiver: a handler runs at most once per event id even if the webhook is
 * re-delivered (at-least-once delivery is expected from retries).
 */
export class IdempotentWebhookReceiver {
  private readonly seen = new Set<string>();

  async receive(event: WebhookEvent, handler: (e: WebhookEvent) => Promise<void>): Promise<"processed" | "duplicate"> {
    if (this.seen.has(event.id)) return "duplicate";
    await handler(event);
    this.seen.add(event.id);
    return "processed";
  }

  has(id: string): boolean {
    return this.seen.has(id);
  }
}
