import { describe, it, expect } from "vitest";
import { canonicalJson, sha256Hex, computeRecordHash } from "./hash.js";

describe("canonicalJson: deterministic, key-sorted", () => {
  it("sorts object keys recursively", () => {
    expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
    expect(canonicalJson({ a: { d: 1, c: 2 }, b: 3 })).toBe('{"a":{"c":2,"d":1},"b":3}');
  });

  it("is stable regardless of insertion order", () => {
    const x = canonicalJson({ seller: "S", amount: "100", mint: "USDC" });
    const y = canonicalJson({ mint: "USDC", amount: "100", seller: "S" });
    expect(x).toBe(y);
  });

  it("preserves array order (arrays are ordered)", () => {
    expect(canonicalJson([3, 1, 2])).toBe("[3,1,2]");
  });

  it("handles null and nested", () => {
    expect(canonicalJson({ a: null, b: [{ z: 1, y: 2 }] })).toBe('{"a":null,"b":[{"y":2,"z":1}]}');
  });

  it("rejects non-finite numbers (no float surprises in audit payloads)", () => {
    expect(() => canonicalJson({ a: Number.NaN })).toThrow();
    expect(() => canonicalJson({ a: Infinity })).toThrow();
  });
});

describe("sha256Hex", () => {
  it("matches known vector for empty string", () => {
    expect(sha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
  });
  it("is deterministic", () => {
    expect(sha256Hex("subly")).toBe(sha256Hex("subly"));
  });
});

describe("computeRecordHash: chained over canonical fields", () => {
  const base = {
    orgId: "o1",
    seq: 1,
    prevHash: "",
    eventType: "payment",
    refId: "intent_1",
    payload: { amount_raw_usdc: "100", pay_to: "S" },
    onChainTx: "sig1",
    occurredAtUtc: "2026-06-29T00:00:00.000Z",
  };

  it("is deterministic for identical input", () => {
    expect(computeRecordHash(base)).toBe(computeRecordHash({ ...base }));
  });

  it("changes when any field changes (tamper-evident)", () => {
    const h0 = computeRecordHash(base);
    expect(computeRecordHash({ ...base, payload: { amount_raw_usdc: "101", pay_to: "S" } })).not.toBe(h0);
    expect(computeRecordHash({ ...base, prevHash: "x" })).not.toBe(h0);
    expect(computeRecordHash({ ...base, seq: 2 })).not.toBe(h0);
    expect(computeRecordHash({ ...base, refId: "intent_2" })).not.toBe(h0);
    expect(computeRecordHash({ ...base, onChainTx: "sig2" })).not.toBe(h0);
  });

  it("payload key order does not change the hash (canonicalized)", () => {
    const h0 = computeRecordHash(base);
    const reordered = computeRecordHash({
      ...base,
      payload: { pay_to: "S", amount_raw_usdc: "100" },
    });
    expect(reordered).toBe(h0);
  });
});
