# Subly Idea Context

Updated: 2026-06-28 JST

## Idea

Subly should pivot from a standalone yield-funded x402 payment protocol into a **Japan-focused, non-custodial Solana AI agent Wallet** for enterprises.

The product IS a Wallet (the account/product/brand the customer logs into, sets policy in, and audits) — NOT an invisible layer. Owning the Wallet surface is required to capture the customer relationship and switching-cost moat. However, Subly does NOT rebuild the cryptographic custody/key-management primitive: it stays **non-custodial** and uses existing signer infrastructure (Privy / Turnkey / Dfns / Fireblocks / customer-managed KMS-HSM). "Build the Wallet product, buy the keystore." Non-custodial is a deliberate product and regulatory choice (keeps Subly out of crypto-exchange/custody licensing).

Subly owns: the policy engine, audit trail, budget accounting, x402/MPP buyer-side payer compatibility, DeFi deposit/swap/yield orchestration, and the Japan compliance/data-residency/tax-accounting layer.

## Decisions locked 2026-06-28

- **Build the full non-custodial Wallet.** The PoC is a fully implemented product, not mocks. (User: "PoC は一応全て実装する", "非カストディ Wallet にしたい".) A working demo is the enterprise sales vehicle — Japanese enterprises will not engage without a real Wallet to see.
- **Non-custodial architecture is a hard requirement.** Keys never held by Subly; signing via embedded/MPC/HSM/customer-managed signer. This is both the product stance and the primary regulatory de-risk under the 2026-06 amended Payment Services Act.
- **Signer = external non-custodial key infra; provider RE-EVALUATING for domestic data residency.** Requirement: email-login embedded wallet (create a Solana wallet with just an email, no seed phrase) + server-side/session signer for autonomous agent payments (no per-tx popup) + non-custodial + DOMESTIC (Japan) data residency. Finding (2026-06-28): Turnkey does NOT solve domestic residency (US company, AWS Nitro Enclave, key ciphertext in Turnkey US primary/DR DBs — same as Privy; its edge is the Solana policy engine, not region). Domestic option is Ginco Enterprise Wallet (Japanese, Solana since 2024, HSM + offline signing terminal, data stored in Japan, audit-grade, #1 domestic share) BUT it is treasury/human-approval-custody oriented, so fit for no-touch autonomous agent signing is unconfirmed. Core tension (the 'pick-two' problem): domestic residency + autonomous signing + clearly-non-custodial are hard to get all three. DECIDED (2026-06-28, user, REVISED — lean Kova-style first): swappable `AgentWalletSigner` abstraction, but the PRIMARY model is now Kova-style self-held keys (non-custodial): the key lives in the USER/CUSTOMER environment (local signer via CLI/SDK, or customer KMS-HSM); Subly never receives the private key; signing happens where the key is; Subly only builds the canonical tx and submits. Rationale: with Subly holding no key, single-party transfer is physically impossible — strongest non-custodial position under the JP custody test (resembles Komlock Kova, which deliberately keeps keys local/OWS, AES-256-GCM, never on their servers). Email-create embedded wallets (Privy/Turnkey) are DEPRIORITIZED to a later optional convenience tier (user explicitly lowered their priority) because email-create drifts toward the provider holding keys, weakening the non-custodial claim. The residual regulatory point (autonomous signing = transfer without per-tx user involvement) is independent of who holds the key and is handled via pre-delegation + caps + revocability + structural rejection. Self-held key also fits the CLI/SDK developer wedge (like Kova).

FURTHER DECISIONS (2026-06-28, after writing docs/03):
- ADOPT OWS (Open Wallet Standard, MoonPay open-sourced 2026-03-23, github open-wallet-standard/core). Its repo definition "Local, policy-gated signing and wallet management for every chain" IS Subly's exact model; supports Solana (Solana Foundation backer); ed25519; 7 sub-specs (storage/signing/policies/agent access/key isolation/lifecycle/chains); backed by Circle/PayPal/etc; Kova already uses it. Reuse OWS for key storage/isolation/signing/policy instead of building our own; differentiate on policy/yield/compliance/UX, not key format. Caveat: young standard, track versions.
- FIRST BUILD = local signer ONLY (3.6.1, OWS-based, runs in the USER's environment so Subly holds neither key nor signing = cleanest non-custodial, same as Kova). Customer KMS-HSM tier (3.6.2, the enterprise "own-key" build) and Squads smart-wallet (3.10) are DEFERRED to later phases (user: "AWS KMS is the enterprise custom-wallet part, defer it"; "Squads not needed initially"). AgentWalletSigner abstraction keeps them pluggable later.
- Custody precedent: Kova keeps keys local, AES-256-GCM, never on its servers; "platform cannot independently transact" => likely non-custodial per FSA carve-out (operator holds no key). Treat Kova's in-market operation (TDSE PoC etc.) as a practical precedent; still confirm with a lawyer. The local-signer model where the signer runs in the user's environment puts Subly in the same position.
- SSO/OIDC clarified as TWO layers: (1) human control plane (admin console login via corporate IdP — standard B2B SaaS SSO, gates who can create/revoke delegation Grants) and (2) the agent's signing is NOT SSO (service creds + delegated AgentWalletSigner). OIDC workload-identity to authorize an agent to a Grant is a future option. Reflected in docs/02 §2.2 and docs/03 §3.5.
- **No throwaway prototypes. Full production implementation from the start.** (User rejected PoC/mock framing.) Built with Claude Code: implement the whole surface for real — including enterprise controls (SSO/SAML, IP allowlist, admin roles, emergency pause) — not UI-only stubs. Build order is dependency sequencing only, not scope-cutting.
- **Solana, deliberately contrarian.** Japan EVM+JPYC lane is already contested (Kova etc.); the Solana lane is open. User has a strong private leading indicator: 20+ Japanese enterprises at a closed Solana event, Minna no Bank-led enterprise adoption. Bet on Solana to be first where incumbents are not.
- **Use standard x402 / Stripe MPP as-is (buyer-side payer).** Do NOT require sellers to integrate Subly. This kills the two-sided GTM problem of the original seller-side `subly-yield-exact` SDK, which is kept only as a premium path. Matches buyer-side-yield-payment-strategy.md Phase 1.
- **Yield-funded autopay is an option, not the business model.** Surfaced as a conversational option to the agent ("you could pay from yield"), not the core pitch. De-risks the weak yield unit economics.
- **Distribution asset: SMBC Nikko Securities accelerator.** Gives enterprise trust + buyer access (the previously-weak distribution dimension). Note: a securities-firm accelerator means compliance claims get real scrutiny — back "we handle regulation" with a credible non-custodial / intermediary-classification posture, not vapor.

FURTHER DECISIONS (2026-06-28, after writing docs/04–11 + open-item triage):
- **Stablecoin: USDC-on-Solana settlement is DECIDED** (downgraded from blocker to monitor-only). JPYC is not on Solana and the user confirms customers do NOT require JPYC, so USDC-on-Solana is fine for now; revisit only if a "JPYC-required" demand surfaces. (User: "JPYC必須ではない。そもそもSolanaにはまだJPYCがない。")
- **Primary x402 facilitator = Coinbase CDP (DECIDED).** Verified 2026-06-28: Coinbase CDP facilitator supports Solana; exact(SVM) is client-partial-sign → facilitator signs as `extra.feePayer` and submits (gasless for the agent) — IDENTICAL to docs/05 §5.2/§5.9. Chains: Base/Polygon/Arbitrum/World/Solana; free tier 1,000 tx/mo. S4 spike reduced to detail-confirmation only (current Solana exact API, `/supported`, settlement_tx retrieval); no architecture rework risk. Source: github.com/coinbase/x402 specs/schemes/exact/scheme_exact_svm.md; docs.cdp.coinbase.com/x402.
- **Open-item triage (which unresolved items gate the build):** Existential/front-loaded = (A1) custody legal opinion [07 §7.11] (user parked this for now), (A2/S1) OWS Layer A expressiveness, (A3/S2) revoke/sync immediacy. De-risked now = stablecoin (USDC decided) + facilitator (Coinbase decided). The "vault" is NOT built by Subly in either sense: the key-vault is OWS (adopted), and the yield-vault is an existing Kamino vault (own-vault creation is a Non-goal). Subly builds the Layer A policy content, AgentWalletSigner adapter, backend, API/SDK, console.
- **S1/S2 investigated against OWS spec (2026-06-28, deepwiki on open-wallet-standard/core) — both DE-RISKED:**
  - **S1 (Layer A expressiveness) = ✅ feasible.** OWS Policy Engine = declarative rules (only `allowed_chains` + `expires_at` today) + **custom executables** (external programs, receive full `PolicyContext` JSON on stdin: chain_id/wallet_id/api_key_id/transaction{to,value,raw_hex,data}/spending/timestamp/policy_config; output {allow,reason}; run BEFORE decryption; fail-closed on any error/timeout). per-tx cap, instruction/address allowlist, feePayer check, intent-match are ALL expressible via custom executable (none are declarative). **KEY SOLANA CAVEAT: for Solana the transaction is provided as `raw_hex` ONLY — OWS parses EVM (to/value/data) but NOT Solana.** So Subly must implement Solana tx deserialization + SPL-amount/instruction extraction INSIDE the custom executable. Risk drops from "can OWS do it?" to "Subly writes & hardens a correct Solana decoder" (engineering). ALSO: policy applies in agent-mode (API token) only — owner-mode (passphrase) BYPASSES policy, so autonomous agents must use scoped API tokens, never the owner passphrase.
  - **S2 (revoke/sync immediacy) = ✅ OWS-internal is immediate; latency is only Subly's propagation channel.** Policy evaluated locally from `~/.ows/policies/` per signing request → updates effective immediately. `ows key revoke` (SDK `revokeApiKey`) deletes the API-key file (which held the mnemonic re-encrypted under that token) → token can no longer decrypt → immediately useless. So the "propagation latency" in docs/08 §8.6 is NOT OWS — it's backend→agent-local-vault delivery. Online agent = immediate; residual gaps = (1) offline/partitioned agent, (2) malicious agent that already exfiltrated the key (inherent to any self-held-key model; Subly never had the key anyway). Strongest immediate stop for high-assurance customers = future Squads on-chain guard.
  - Reflected in docs 03 §3.13 (new "実機調査の確定事項" block) + §3.12 #3, 04 §4.12 #1/#6, 08 §8.6, 11 §11.3 (S1/S2 rows + de-risk note). Net: the biggest REMAINING risk is the custody legal opinion (#1), not the technical signing architecture.

## Moat thesis

Building a Wallet is not itself a moat (UX is copyable). The Wallet is the vehicle; the moat is what it accumulates, in priority order:
1. **Regulatory head-start (time moat):** non-custodial + domestic data + audit trail, compliant-by-design under the 2026-06 law, before competitors. Not permanent, but a real lead; SMBC Nikko backing makes it credible.
2. **Switching cost / lock-in:** once policies, accounting/finance integrations, and audit history are wired in, ripping Subly out is painful. Owning the account = owning the customer (impossible as an invisible layer).
3. **Solana × Japan enterprise relationships locked first** while the lane is uncontested.
4. **Yield spend-control tech:** hard to copy but a "vitamin," not a standalone moat.

## Open risk to probe in PoC

- **Stablecoin gap (RESOLVED → monitor-only, 2026-06-28):** Decided to proceed on USDC-on-Solana; JPYC is not on Solana and customers do not require it. Revisit only if a JPYC-required demand surfaces. (No longer the #1 blocker.)
- **Timing/survival:** the Solana-Japan bet is a strong leading indicator but pre-revenue; runway must outlast adoption.

## Validation

```json
{
  "demand_signals": [
    {
      "type": "category_validation",
      "description": "Circle, Crossmint, Coinbase CDP/x402, Fireblocks, and wallet infrastructure providers are all moving into agent wallets, autonomous spend, programmable wallets, or x402-style payments.",
      "strength": "moderate"
    },
    {
      "type": "local_project_traction",
      "description": "Subly pitch materials report 580+ demo runs, 540+ feedback received, 270+ waitlist sign-ups, and 620+ X followers. This validates curiosity for yield-funded agent payments, but not yet Japanese enterprise willingness to pay.",
      "strength": "moderate"
    },
    {
      "type": "unvalidated_segment_hypothesis",
      "description": "Japanese enterprise demand for domestic data residency, audit controls, tax/accounting export, and Solana-specific agent wallet operations is plausible but not yet proven by paid pilots or LOIs.",
      "strength": "weak"
    },
    {
      "type": "private_solana_enterprise_signal",
      "description": "Founder reports 20+ Japanese enterprises attended a closed Solana event and Minna no Bank-led enterprise Solana adoption is underway, with more Solana enterprise initiatives expected. This materially de-risks the earlier 'empty room' chain-bet concern: the Solana-Japan lane is uncontested by agent-wallet competitors (who are on EVM/JPYC) but about to fill. Leading indicator, still pre-revenue.",
      "strength": "moderate"
    },
    {
      "type": "distribution_asset",
      "description": "Founder is in the SMBC Nikko Securities-led accelerator, providing enterprise trust and buyer access — directly addresses the previously-weak distribution dimension.",
      "strength": "moderate"
    }
  ],
  "risks": [
    {
      "category": "market",
      "description": "The global agent wallet and agent payment market is crowded. A broad wallet provider positioning would compete directly with well-funded infrastructure companies.",
      "severity": "high"
    },
    {
      "category": "business_model",
      "description": "A 10% share of DeFi yield is not enough revenue at realistic early AUM levels. SaaS, usage fees, integration fees, and audit/compliance features must become primary revenue.",
      "severity": "high"
    },
    {
      "category": "regulatory",
      "description": "Japan's amended Payment Services Act took effect 2026-06-01. It creates a new intermediary license category for entities doing 'baikai (intermediation) only', moves crypto exchange into a FIEA crypto-trading business, and adds domestic asset-holding orders. This is tailwind for the domestic-data/compliance differentiation, BUT the new intermediary category may capture Subly's 'we are just a connector, not custody' position. Requires a one-page legal opinion before building. Avoid payer pools / advance settlement until reviewed.",
      "severity": "high"
    },
    {
      "category": "market_chain_bet",
      "description": "DECIDED (downgraded high->medium). Solana is a deliberate contrarian bet: EVM+JPYC is contested (Kova etc.), Solana is open, and a private leading indicator (20+ enterprises at a closed Solana event, Minna no Bank-led adoption) suggests the lane is about to fill. Residual risk shifts from 'wrong chain' to 'stablecoin fit (USDC vs JPYC-on-Solana)' and 'timing/survival to revenue'.",
      "severity": "medium"
    },
    {
      "category": "distribution",
      "description": "Current traction appears developer/crypto-native. The pivot needs enterprise buyer access, not just more developer demos.",
      "severity": "medium"
    },
    {
      "category": "technical",
      "description": "Standard x402 payer compatibility, realized-yield buffers, policy dashboard, audit export, and tax lot exports are additional product work beyond the current subly-yield-exact path.",
      "severity": "medium"
    }
  ],
  "go_no_go": "pivot",
  "confidence": 0.62,
  "central_unvalidated_assumption": "That the 20+ Solana-curious Japanese enterprises will (a) accept USDC-on-Solana settlement despite JPYC not being on Solana, and (b) pay for a non-custodial agent Wallet. Chain choice itself is now considered decided (deliberate contrarian bet, backed by private leading indicator); the residual unknown is stablecoin fit + willingness to pay.",
  "next_steps": [
    "Reposition as a Japan-focused, non-custodial Solana AI agent Wallet for enterprises (own the Wallet product; buy the keystore).",
    "Fully implement (production, no throwaway prototypes): standard x402/MPP buyer-side payer, per-agent policy engine, audit log + CSV/API export, tax/accounting export, DeFi deposit/swap/yield orchestration, yield-funded autopay as an option.",
    "Yield-pay consequence of buyer-side x402: realize yield to the USER's own USDC ATA first, then pay standard x402/MPP (the one-tx subly-yield-exact settlement is NOT used on this path). Never pool USDC in a Subly buffer (stays non-custodial). Differentiation is principal-preserving accounting + spend control, not a one-tx trick.",
    "Non-custodial is a hard requirement, but 'no keys held' does NOT auto-imply 'not a crypto-exchange/custodian' — operating delegated autonomous signers may be read as effective control. Get a legal opinion; document the non-classification argument (delegated-signer scope caps, user can reclaim authority, over-limit signatures structurally rejected).",
    "Signer: lead with Kova-style self-held keys (non-custodial) — key in user/customer environment (local CLI/SDK signer or customer KMS-HSM), Subly never holds it; sign where the key is. Email-create embedded wallets (Privy/Turnkey) are deprioritized to a later optional tier. Use a swappable AgentWalletSigner abstraction.",
    "Implement enterprise controls for real (SSO/SAML, IP allowlist, admin roles, emergency pause), not stubs; sequence by dependency, not by cutting scope.",
    "Use the PoC as the enterprise sales vehicle through the SMBC Nikko accelerator; target 2 paid pilots or 1 paid pilot + 2 LOIs.",
    "In every PoC conversation, probe the stablecoin gap: do they accept USDC-on-Solana, or do they require JPYC (i.e. need JPYC-on-Solana first)?",
    "Prepare a one-page regulatory posture (non-custodial => not crypto-exchange/custody; intermediary-classification stance) appropriate for a securities-firm accelerator.",
    "Keep yield as a conversational option, not the business model; revenue story is enterprise per-active-agent subscription + advanced security/audit/tax features (see Business Model Update)."
  ]
}
```

## Business Model Update - 2026-06-28

General domestic builders should not be expected to pay a recurring subscription at the start. The developer wedge should be free-to-start and monetize only value-added usage:

- normal wallet / x402 payment: free or pass-through cost only
- yield-funded autopay: 10-20% of realized/spent yield
- swap: 10-30 bps via Jupiter platform fee style monetization
- fee sponsorship: pass-through fee debt, no early markup
- DeFi deposit/withdraw orchestration: free or 5-10 bps, avoid charging principal heavily

However, usage fees alone are not enough for a strong early business:

- 1,000 builders with average 500 USD AUM, 8% APY, 20% yield take, 200 USD/month swap volume at 20 bps, and small x402 payments produces roughly 1,000 USD/month.
- 10,000 builders with average 1,000 USD AUM and higher swap volume produces roughly 20,000-25,000 USD/month.
- Payment bps on micropayments is especially weak; it should not be the main revenue engine.

Enterprise monetization should be included in the first serious demo:

- Developer: 0 JPY/month + usage fee
- Team: 9,800-29,800 JPY/month + 500-1,000 JPY per active agent/month + usage
- Business: 100,000-300,000 JPY/month + 3,000-10,000 JPY per active agent/month + usage
- Enterprise Secure: 500,000 JPY+/month + 10,000 JPY+ per active agent/month + setup fee

Enterprise demo requirements:

- agent registry and active-agent billing counter
- per-agent policy engine
- audit log and CSV/API export
- tax/accounting export, but not a full tax SaaS replacement
- security modes: standard signer, customer-managed signer/KMS/HSM, private deployment
- SSO/SAML, IP allowlist, admin roles, emergency pause shown in UI, some can be mock initially

Verdict: developer usage-fee model is good for distribution, not for revenue. Enterprise per-active-agent subscription plus advanced security and audit/tax features should be the revenue story from the first demo.

## Landscape

```json
{
  "direct_competitors": [
    {
      "name": "Crossmint Wallets / Agents",
      "url": "https://docs.crossmint.com/wallets/overview",
      "status": "live",
      "strength": "Broad agent wallet/payments stack with wallets, signers, cards, stablecoin wallets, x402/MPP, on/off-ramp, and spending rules.",
      "weakness": "Not obviously optimized for Japanese enterprise data, tax, and Solana DeFi yield-specific controls."
    },
    {
      "name": "Circle Agent Stack / Wallets",
      "url": "https://developers.circle.com/agent-stack",
      "status": "live",
      "strength": "Strong USDC, compliance, agent wallet, and payment infrastructure brand.",
      "weakness": "Agent Wallet chain support appears EVM-focused; Circle Wallets have Solana support but not the same Solana-specific agent wallet wedge."
    },
    {
      "name": "Coinbase CDP x402",
      "url": "https://docs.cdp.coinbase.com/x402/",
      "status": "live",
      "strength": "Strong x402 rail/facilitator and AI agent payment positioning.",
      "weakness": "More protocol/payment rail than Japan-specific enterprise policy/audit product."
    },
    {
      "name": "Fireblocks",
      "url": "https://www.fireblocks.com/platforms/wallets-as-a-service/",
      "status": "live",
      "strength": "Enterprise wallet, policy, custody, and deployment credibility.",
      "weakness": "May be heavy/expensive for a focused Solana agent spending control wedge."
    },
    {
      "name": "Kova / Komlock lab",
      "url": "https://komlock-lab.com/ , https://zenn.dev/komlock_lab/articles/kova-agent-wallet-2026",
      "status": "live",
      "strength": "STRONGER THAN INITIALLY ASSESSED. Not a Circle-JPYC clone but a full agent execution layer (init/balance/send/sign/swap + skills like JPYC EC, lending). Multi-chain EVM (ETH/Base/Polygon/Arbitrum/Optimism/Avalanche). Tight JPYC alignment (Stablecoin Assist enterprise onboarding service, self-built x402 facilitator on Polygon JPYC, prolific thought-leadership e.g. agent-payments 6-layer stack). Enterprise PoC with TDSE for autonomous JPYC settlement. ALREADY AHEAD on the exact Japan-enterprise agent-payment wedge Subly is targeting.",
      "weakness": "EVM/JPYC only (no Solana). No yield-backed spend control. Subly's only real edges vs Kova reduce to (1) Solana and (2) yield-budgeted spend control."
    }
  ],
  "substitutes": [
    {
      "name": "Corporate cards / SaaS subscriptions / AWS or Stripe billing",
      "approach": "Use existing procurement and API billing instead of crypto payments.",
      "why_users_stay": "Finance and legal teams already understand the workflow."
    },
    {
      "name": "Solana Agent Kit / GOAT SDK plus internal scripts",
      "approach": "Developers wire their own wallet actions, swaps, and transfers.",
      "why_users_stay": "Cheaper and flexible for crypto-native teams that do not need enterprise audit controls."
    },
    {
      "name": "Existing embedded wallet providers",
      "approach": "Privy, Turnkey, Dynamic, or CDP wallets with custom policy code.",
      "why_users_stay": "Mature key management and developer APIs."
    }
  ],
  "dead_projects": [
    {
      "name": "Not confirmed in this pass",
      "why_failed": "The required local solana-new catalogs were not installed at the documented path, and no specific dead Solana agent-wallet project was confirmed during the quick scan."
    }
  ],
  "crowdedness": "crowded globally; sparse-to-moderate for Japan + Solana + enterprise spending controls",
  "moat_type": "distribution / ecosystem lock-in / trust / operational data",
  "differentiation": "Japan-focused Solana agent spending control with non-custodial policy enforcement, yield-aware budgets, x402 payer compatibility, audit export, and tax/accounting workflows."
}
```
