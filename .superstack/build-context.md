# Subly Build Context

Updated: 2026-06-28 JST

## Review

```json
{
  "security_score": "B-",
  "quality_score": "B",
  "ready_for_mainnet": false,
  "scope": "Design-doc remediation for docs/README.md, docs/01-product-overview.md, docs/02-architecture.md, docs/03-wallet-and-signing.md, docs/04-policy-engine.md, docs/05-payments-x402-mpp.md, docs/06-defi-yield.md, docs/07-audit-compliance.md, docs/08-enterprise-controls.md, docs/09-data-model.md, docs/10-api.md, docs/11-implementation-plan.md, docs/subly/README.md, docs/subly/technical-design.md, docs/subly/buyer-side-yield-payment-strategy.md",
  "findings": [
    {
      "severity": "High",
      "category": "Security architecture",
      "description": "Resolved in docs: launch path now uses local OWS signer only; embedded/Privy and customer KMS-HSM are later options. Remaining gate is implementation proof that the local signer never runs in owner/passphrase mode for agents and evaluates Layer A policy before signing.",
      "fix": "docs/03-wallet-and-signing.md now defines agent-runtime profile, scoped API token requirements, revoke/version behavior, and M1 mainnet gate for runtime key isolation."
    },
    {
      "severity": "High",
      "category": "Execution scope",
      "description": "Resolved in docs: 'all features from day one' was replaced by production-quality vertical slices. M1 is x402 direct payment, M2 is yield, M3 is enterprise controls.",
      "fix": "docs/README.md, docs/01-product-overview.md, docs/08-enterprise-controls.md, and docs/11-implementation-plan.md now use M1/M2/M3 boundaries."
    },
    {
      "severity": "High",
      "category": "Correctness",
      "description": "Resolved in docs: M1 is x402 SVM exact only. Stripe MPP is explicitly a later PaymentAdapter because credentials/network/settlement rails differ.",
      "fix": "docs/README.md, docs/01-product-overview.md, docs/02-architecture.md, docs/03-wallet-and-signing.md, and docs/05-payments-x402-mpp.md were updated."
    },
    {
      "severity": "High",
      "category": "Security architecture",
      "description": "Remaining M1 gate: OWS custom executable receives Solana transactions as raw bytes, so Subly must implement and test a fail-closed Solana intent decoder before mainnet autonomous signing.",
      "fix": "docs/03-wallet-and-signing.md and docs/11-implementation-plan.md now define subly-solana-intent-decoder, required checks, golden/mutated tx tests, and mainnet gating."
    },
    {
      "severity": "High",
      "category": "Payments correctness",
      "description": "Remaining M1 gate: because Subly does not submit x402 payment transactions, accounting cannot settle unless the SDK/backend can observe and verify the facilitator settlement transaction.",
      "fix": "docs/05-payments-x402-mpp.md, docs/10-api.md, and docs/11-implementation-plan.md now require settlement_tx_signature, SDK direct X-PAYMENT retry, on-chain reconciliation, and controlled seller/facilitator for M1."
    },
    {
      "severity": "Medium",
      "category": "Data model",
      "description": "Resolved in docs: reservation normalization, audit hash-chain sequencing, and approval persistence are no longer left as open schema decisions.",
      "fix": "docs/09-data-model.md now adopts reservations, audit_sequences, and approval_requests; docs/10-api.md adds approval endpoints and re-evaluation rules."
    },
    {
      "severity": "Medium",
      "category": "Documentation consistency",
      "description": "Resolved in docs: older buyer-side strategy and legacy technical design could be misread as recommending M1 Payer Pool/private payer behavior or subly-yield-exact as the current MVP.",
      "fix": "Duplicate copy files and the stale root review HTML were removed. docs/subly/README.md and docs/subly/technical-design.md now mark docs/subly as archive/legacy; docs/subly/buyer-side-yield-payment-strategy.md marks Payer Pool/advancing/pooled liquidity as Non-goal until legal/accounting review."
    }
  ]
}
```
