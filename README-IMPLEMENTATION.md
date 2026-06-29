# Subly — implementation

非カストディ Solana AI エージェント Wallet の実装。設計正本は `docs/01`–`docs/11`、本書は**実装の地図**。`docs/11-implementation-plan.md` の Phase 0→7 を TDD で縦に通した。

- **テスト**: `pnpm test`（167 tests / PGlite で実 Postgres-WASM・@solana/web3.js で実 tx を組み立て検証）
- **型**: `pnpm typecheck` / **ビルド**: `pnpm build`

## アーキテクチャ（実装済みモジュール）

| 層 | パス | 役割 |
|---|---|---|
| 会計 | `src/accounting/money.ts` | raw integer 専用（float 拒否）、丸め方向（増加=floor / コスト=ceil） |
| DB | `src/db/` | 09 スキーマ migration、PGlite クライアント。`audit_log` 追記専用トリガ・hash-chain・deferred FK・per-tx cap CHECK |
| 監査 | `src/audit/` | hash-chain append（org 連番・FOR UPDATE 直列化）・`verifyAuditChain`（改ざん/削除検知）・CSV/JSON export・JPY 税 export |
| 認証 | `src/auth/tokens.ts` | 2プレーン token。data-plane token は hash ref のみ保存、OWS local token 平文は非保持 |
| decoder | `src/decoder/` | **subly-solana-intent-decoder**。raw bytes→構造化、`SublyPolicyContext` sidecar 突合、payment を fail-closed 検証（golden + 改ざん 20+ ケース） |
| signer | `src/signer/` | `AgentWalletSigner` 抽象＋local OWS signer。秘密鍵は closure 内・`getPrivateKey` 無し・盲目署名拒否・撤回即時 |
| policy | `src/policy/` | Grant/policy（per-tx cap 必須・不変版管理）、Layer B（ローリング上限＝audit_log 投影・velocity・allowlist・agent/org 状態） |
| payments | `src/payments/` | x402 買い手 orchestrator: prepare→sign→settle-before-deliver→on-chain reconcile、二重払いガード、暗号化 payload |
| yield | `src/yield/` | spendable yield 会計・元本保護不変条件（property test）・流動性ゲート・route 判定・非アトミック realize |
| enterprise | `src/enterprise/` | RBAC・SSO/JIT・IP allowlist・緊急停止（Layer B に効く）・agent registry・active-agent 課金 |
| sdk | `src/sdk/` | `subly.fetch` 1関数自律決済・MCP tool 露出 |
| webhooks | `src/webhooks/` | HMAC 署名・リプレイ防止・冪等受信・指数バックオフ再送 |
| api | `src/api/rate-limit.ts` | token-bucket レート制限 |

## 守った不変条件（テストで実証）

- **Subly は秘密鍵を持たない** — signer に `getPrivateKey` 無し、`wallets` に秘密鍵列無し（`signer/`・`auth/` テスト）。
- **盲目署名の禁止 / fail-closed** — decoder が amount/seller/fee-payer/mint/extra-transfer/ALT/expired/unknown-instruction を全拒否（`decoder/payment.test.ts`）。
- **fee sponsor は authority を兼ねない** — `fee_payer_holds_authority` 拒否。
- **会計は raw integer のみ** — `money.ts`、NUMERIC(.,0)。
- **DB の正本は audit_log のみ（append-only hash-chain）** — DB トリガで update/delete 拒否、改ざん検知（`audit/`）。
- **per-tx 上限なし Grant は作れない** — DB CHECK＋サービス検証。
- **二重払いガードはチェーン＋再送**（事前 reservation 無し）— 同一 payload 再送・facilitator 冪等（`payments/`）。
- **元本を割らない** — `principalProtected` の property test（5000 ケース）。
- **緊急停止が効く** — pause/suspend が Layer B で即拒否（`enterprise/emergency.test.ts`）。

## 外部境界（インターフェース＋テストダブル）

安全境界はモックしない方針に従い、Solana RPC（`payments/rpc.ts`）・x402 seller（`payments/seller.ts`）・Kamino（`yield/kamino.ts`）のみ I/F 化し、in-memory fake で end-to-end 検証。署名・ポリシー・on-chain 突合・会計などの判定ロジックはすべて実コード。

## mainnet gate（実機検証が残る点）

`docs/gates/phase0-gates.md` 参照。S1 payment decoder は実装済み（golden+mutation）。**yield_realize の raw klend バイトデコーダ**（S3 と対）と **x402 実在 Solana 売り手での settlement 観測**（S4）は対象 vault / 実売り手での実機確認が gate。それまで mainnet 自律署名へは接続しない（構造化レベルの安全検証は実装・テスト済み）。
