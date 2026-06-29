# Phase 0 — Gate status (S1/S2/S4/S5)

最終更新: 2026-06-29 / 実装トラッキング用。正本の方針は `docs/11-implementation-plan.md` §11.3。

各 gate は「設計前提を実装で検証する」もの。Phase 0 ではコードで検証できる部分を実装基盤として用意し、
外部依存（mainnet・実在 seller・Kamino vault）が要る検証は当該フェーズで実機確認する。

| # | gate | Phase 0 での状態 | どこで合格を実証するか |
|---|------|----------------|----------------------|
| **S1** | OWS Layer A / Solana decoder（M1 mainnet gate） | `subly-solana-intent-decoder` を Phase 1 で実装。raw bytes を自前デコードし fail-closed を golden+mutation で実証 | **Phase 1**（`src/decoder/`）。改ざん tx 8系統（amount/seller/fee-payer/mint/extra-transfer/ALT/expired/unknown-instruction）を fail-closed |
| **S2** | Layer A 同期/撤回の即時性 | backend grant 無効化はDBで即時（`delegation_grants.status`、`resolveDataPlaneToken` が revoke を反映）。vault への revoke command 配送は Phase 6 | Phase 0（backend 失効）／Phase 6（vault 伝播 SLA） |
| **S4** | x402 settlement 観測互換（M1 gate） | settlement_tx_signature を観測しオンチェーン突合する reconcile を Phase 3 で実装。実在 Solana 売り手での実機確認は別途 | **Phase 3**（`src/payments/`）＋ 実機（Nansen 等） |
| **S5** | sponsor feePayer 提出 | sponsor は fee payer / close 先のみという不変条件を decoder/policy で強制（Phase 1/2）。実 submit は Phase 4 Kamino | Phase 1（fee-payer 制約）／Phase 4（実 submit） |

## Phase 0 で実装済みの基盤（DoD 充足）

- **DB の唯一の正本 = `audit_log`**（append-only を DB トリガで強制、hash-chain、org 単位連番）。改ざん検知は `verifyAuditChain` で検証可能。
- **テナント分離**: 全業務テーブルに `org_id`。
- **投影/作業状態の分離**: `spend_counters`/`wallet_positions` は再構築可能な投影 cache、`action_intents`/`approval_requests` は working state。事前 `reservations` テーブルは持たない。
- **raw integer 会計**: `NUMERIC(.,0)` 列＋app 層 `money.ts`（float 拒否）。
- **per-tx 上限必須**: `signing_policies.per_tx_cap_raw_usdc > 0` を DB CHECK で強制（無制限 Grant 不能）。
- **非カストディ**: `wallets` は公開鍵と `ows_key_ref` のみ（秘密鍵列なし）。2プレーン token は hash ref のみ保存（OWS local token 平文は受領しない）。
