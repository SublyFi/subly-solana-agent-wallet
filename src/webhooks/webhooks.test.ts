import { describe, it, expect } from "vitest";
import {
  serializeWebhook,
  signWebhook,
  verifyWebhook,
  nextRetryDelayMs,
  shouldRetry,
  IdempotentWebhookReceiver,
  type WebhookEvent,
} from "./webhooks.js";

const secret = "whsec_test";
const event: WebhookEvent = {
  id: "evt_1",
  type: "payment.settled",
  occurredAt: "2026-06-29T03:00:00.000Z",
  payload: { intent_id: "i1", amount_raw_usdc: "100000" },
};

describe("webhook signing & verification", () => {
  it("verifies a correctly signed, fresh webhook", () => {
    const body = serializeWebhook(event);
    const t = Math.floor(Date.parse(event.occurredAt) / 1000);
    const header = signWebhook(secret, body, t);
    expect(verifyWebhook(secret, body, header, { now: new Date(event.occurredAt) })).toBe(true);
  });

  it("rejects a tampered body", () => {
    const body = serializeWebhook(event);
    const t = Math.floor(Date.parse(event.occurredAt) / 1000);
    const header = signWebhook(secret, body, t);
    const tampered = serializeWebhook({ ...event, payload: { intent_id: "i1", amount_raw_usdc: "999999" } });
    expect(verifyWebhook(secret, tampered, header, { now: new Date(event.occurredAt) })).toBe(false);
  });

  it("rejects a wrong secret", () => {
    const body = serializeWebhook(event);
    const t = Math.floor(Date.parse(event.occurredAt) / 1000);
    const header = signWebhook(secret, body, t);
    expect(verifyWebhook("whsec_other", body, header, { now: new Date(event.occurredAt) })).toBe(false);
  });

  it("rejects a stale timestamp (replay protection)", () => {
    const body = serializeWebhook(event);
    const t = Math.floor(Date.parse(event.occurredAt) / 1000);
    const header = signWebhook(secret, body, t);
    const muchLater = new Date(Date.parse(event.occurredAt) + 10 * 60 * 1000);
    expect(verifyWebhook(secret, body, header, { now: muchLater, toleranceSec: 300 })).toBe(false);
  });
});

describe("retry policy", () => {
  it("exponential backoff capped at maxDelay", () => {
    expect(nextRetryDelayMs(1)).toBe(1000);
    expect(nextRetryDelayMs(2)).toBe(2000);
    expect(nextRetryDelayMs(3)).toBe(4000);
    expect(nextRetryDelayMs(20)).toBe(60_000); // capped
  });
  it("stops after maxAttempts", () => {
    expect(shouldRetry(5)).toBe(true);
    expect(shouldRetry(6)).toBe(false);
  });
});

describe("idempotent receiver", () => {
  it("runs a handler once per event id even on redelivery", async () => {
    const recv = new IdempotentWebhookReceiver();
    let calls = 0;
    const handler = async () => {
      calls++;
    };
    expect(await recv.receive(event, handler)).toBe("processed");
    expect(await recv.receive(event, handler)).toBe("duplicate");
    expect(calls).toBe(1);
  });
});
