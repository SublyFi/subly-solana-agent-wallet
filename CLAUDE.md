# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 現状: 設計ドキュメント段階、コードはまだ無い

このリポジトリは **実装前** である。中身は Subly の設計仕様（正本）であり、ソースコードではない。ビルド/lint/テストのツールも `package.json` もアプリケーションコードも無い。現時点の成果物はドキュメントで、実装は `docs/11-implementation-plan.md` の計画に従って進める。

「実装して」と言われたら、`docs/01`–`docs/11` を正本とみなし、`docs/11-implementation-plan.md` の Phase 0 から始め、下記の確定決定に反するスコープを勝手に追加しないこと。

## Subly とは

**日本企業向けの非カストディ Solana AI エージェント Wallet**。プロダクトは Wallet そのもの（顧客がログインし、ポリシーを設定し、監査する口座）であり、見えない決済レイヤーではない。AI エージェントが、委譲されたポリシーの範囲内で x402 の有料 API・サービスを自律決済でき、監査証跡・税会計エクスポート・支出源としての DeFi 利回り（オプション）を備える。

Subly が**持つもの**: ポリシーエンジン、監査証跡、予算/利回り会計、買い手側 x402 payer、Kamino の DeFi オーケストレーション、日本のコンプラ/データレジデンシ層。Subly が**作らないもの**: 暗号鍵基盤（OWS / 自己保有鍵を利用）、独自の利回り Vault（既存の Kamino Vault を利用）。

## 守るべき不変条件（交渉不可）

確定決定（`docs/README.md`）と設計レビュー（`.superstack/build-context.md`）由来。いずれかを破るとプロダクト/規制上の根拠が崩れる:

- **Subly は秘密鍵を保持せず、ユーザー資金の authority として署名しない。** 鍵は Kova 型で自己保有し、ユーザー環境のローカル OWS signer または顧客 KMS-HSM に置く。Subly は canonical な Solana トランザクションの組み立てと submit のみを行う。Kamino 操作では Subly sponsor が **fee payer としてだけ**共署名し得るが、token authority / source / destination にはならない。署名コアに `getPrivateKey` 的な経路を**作らない**こと。
- **Subly の fee sponsor は fee payer と一時アカウントの close 先にしかなれない** — token authority / source / destination にはなれない。送金の authority は常に自己保有鍵の署名から来る。
- **自律エージェントはスコープ付き API トークンを使う。owner passphrase は使わない。** ただしトークンは2系統を分ける: Subly backend に提示する `subly_data_plane_token` と、ローカル OWS vault 内で署名権限を絞る `ows_local_agent_token`。Subly は OWS ローカルトークンの平文を受け取らない。ポリシーは agent-mode でのみ効き、owner-mode はポリシーをバイパスする（OWS の挙動）。全 Grant に per-tx 上限が必須（上限の無い Grant は構築不能にする）。
- **盲目署名（blind signing）の禁止。** signer は署名前に Solana トランザクションをデコードし、structured intent と突合する。不一致や上限超過は署名前に fail-closed で拒否する。
- **会計は raw integer のみ**（float 禁止）。USD 換算などの小数は表示・税用途に限り、内部の正本にしない。
- **DB の正本は監査ログのみ（イベントソーシング型）。** Subly の DB で唯一 *権威を持つ* のは `audit_log`（append-only hash-chain、`audit_sequences`、Phase 0 から DB 制約で強制）。残高・Kamino position・exchange rate は**チェーンを正本**にその都度ライブ取得し、spendable yield はそれと `principal_basis` から算出する。`principal_basis`・ローリング集計・position キャッシュ等は **`audit_log` ＋ チェーンから導出する非権威な投影（disposable cache）**で再構築可能（ただし Kamino UI 等の外部移動は exact に分類できず、チェーン突合＋保守的 baseline reset で対応、`docs/06` §6.4/§6.9）。`action_intents`/`approval_requests` は非権威な一時 working state。**事前 reservation テーブルは持たない**（二重払いガードは ATA 残高＋facilitator 再試行）。
- **DB を丸ごと失っても資金・custody は失わない。** ただしこれは**鍵を持たない署名アーキテクチャ（=非カストディの本体）の帰結**であって、DB 最小化が非カストディを強めるのではない。DB 最小化が効くのは別軸——**データ最小化・国内保管の blast-radius 縮小・"DB を失っても資金に影響しない" 復元性**。
- **二重払いガードは DB ロックではなくチェーン。** (1) ユーザー自身の USDC ATA のオンチェーン残高（足りなければ tx がオンチェーンで失敗）＋ (2) facilitator の同一支払い再試行セマンティクス。事前 reservation テーブルは持たない。「元本を割らない」保証は、利回りをユーザー ATA へ現金化してから ATA 残高を硬いガードに払う構成で担保する。
- **データレジデンシ:** DB（実質 `audit_log`）・PII は国内リージョンに置く。鍵も資金もそもそも Subly の DB に無い。
- **非カストディ ≠ 自動的に「カストディ非該当」。** 委譲署名の運用は実質的支配と見られ得る。これは法的意見でゲートする（コードのゲートではなく事業のゲート）— `docs/07-audit-compliance.md` 参照。

## 確定したプロダクト決定（ユーザー無しに蒸し返さない）

- **M1 の決済経路 = 標準の買い手側 x402（SVM `exact`）。Subly は純粋な x402 buyer で facilitator を設定しない。** x402 公式上、facilitator は**売り手側**のサービスで、買い手は 402 の `accepts[]` から払える要件を選ぶだけ（feePayer も `extra.feePayer` に載ってくる）。方針は **Solana x402 seller へ広く対応**だが、M1 で会計確定できる対象は **settlement tx を `PAYMENT-RESPONSE`（x402 v2）または legacy `X-PAYMENT-RESPONSE` 相当から観測できる売り手/facilitator** に限る。**実機確認は x402 を本番導入済みの実在 Solana 売り手で行う（例: Nansen。詳細は下記 S4）**。facilitator（PayAI/Coinbase CDP 等）は売り手側の都合で、買い手は依存しない。売り手は Subly を導入**しない**。
- **決済ターゲットの優先順**: ①標準 Solana x402（任意の売り手/facilitator）＝M1 → ②**Pay.sh エコシステム**（Solana Foundation × Google Cloud の Solana x402 ゲートウェイ。前段の有料 API は x402 を返すので buyer 経路でそのまま払える＝①に内包。Solana ネイティブのため優先）→ ③**Stripe MPP**（別 rail の後続 `PaymentAdapter`。**Pay.sh より後**）→ ④`subly-yield-exact`（premium・売り手側 SDK 経路）。決済 rail も §2.8 の PaymentAdapter として足す。
- **精算:** Subly は x402 の payment tx を submit しないため、facilitator の `settlement_tx_signature` を観測・検証してオンチェーン突合することで会計を確定する。
- **チェーン = Solana mainnet、決済は USDC 建て。** JPYC は Solana 未発行で顧客も必須としない（監視のみ。「JPYC 必須」要望が出たら再検討）。
- **利回り払いはオプションであって本体ビジネスではない。** 買い手側経路では2段になる: 利回りを**ユーザー自身の USDC ATA** に現金化（Kamino withdraw）してから標準 x402 を払う。Subly 側に USDC をプールしない。
- **最初の signer 実装 = ローカル OWS signer のみ。** 顧客 KMS-HSM ティア、Squads smart-wallet、メール作成 embedded wallet（Privy/Turnkey）は `AgentWalletSigner` 抽象の裏で後続フェーズに延期。
- **最初から本番品質。M1 → M2 → M3 の縦スライス順で出す。** フェーズ分けは依存順であってスコープ削減ではない。安全境界をモックでごまかさない。

## 想定技術スタック（`docs/02-architecture.md` §2.5）

TypeScript / Node バックエンド（`@solana/kit`, `klend-sdk`, `x402 v2`）、PostgreSQL（raw integer 会計・row lock・idempotency）、Web 管理コンソール（ログイン: 非エンプラ=Google OAuth＋MFA / エンプラ=SSO・SAML/OIDC＋SCIM、RBAC。`docs/08` §8.3）、Agent SDK + MCP tool。鍵層 = OWS（Open Wallet Standard）自己保有鍵。DeFi = Kamino Vault（**初期スコープはこれのみ**。アーキは将来の DeFi 追加に対応できる継ぎ目を持つ）。

## 拡張モデル（後から capability を足せる継ぎ目 — `docs/02-architecture.md` §2.8）

この Wallet ができることは**後から増やせる設計にする**。ただし**初期スコープの DeFi は Kamino のみ**。下記の Jupiter swap・他 lending・新チェーン等は**実装予定ではなく、拡張の手本（将来例）**。狙いは「後で機能を足すときに作り直しが要らない継ぎ目を最初から持つ」こと。機能追加は OWS ベストプラクティスに沿い「**レジストリへの opt-in 登録**」に閉じる。OWS は fork せず、署名コアも改造しない。default-deny を常に保つ（未登録の program/instruction は拒否のまま）。

- **OWS は capability 非依存**: `sign`/`signAndSend` はポリシーを通ったバイト列に署名するだけ。機能追加は OWS 変更にならず、**(1) adapter が新 tx を組む ＋ (2) Subly の custom executable が安全と判定**の2点に閉じる。
- **触る3レジストリ**: ①Capability/Adapter（backend・`action_intents` ＋ detail、`docs/06 §6.17`）②Program/Decoder（custom executable 内、`docs/03 §3.11.2`、Solana は `raw_hex` を自前デコード）③Policy schema（program 別制約を `policy_config` へ、`docs/04 §4.3`）。
- **新機能の本質コスト（"API 1本足すだけ" では済まない）**: adapter ＋ decoder module ＋ policy schema ＋ golden/mutation テスト ＋ SDK/MCP 露出 ＋ mainnet gate。盲目署名しない以上、新 program ごとに必須。
- **新チェーンは CAIP-2 の作法**（derivation/encoding/signing 定義のみ、OWS core 不変）。**CLI/MCP/SDK の表面追加は access layer の話で、コアセマンティクスを保てば安全モデルを変えない。**

## 実装順序（`docs/11-implementation-plan.md`）

mainnet 自律署名の前に spike（S1–S5）を front-load する。各 spike には失敗時の代替が定義済み。mainnet をゲートするもの:
- **S1 — OWS custom executable 内の Solana intent decoder。** OWS は Solana tx を `raw_hex` でしか渡さない（EVM はパースするが Solana はしない）ため、Subly が `subly-solana-intent-decoder` を実装・堅牢化し、改ざん tx（amount/seller/fee-payer/mint/extra-transfer/ALT/expired/unknown-instruction）に対して fail-closed であることを実証する必要がある。
- **S4 — x402 settlement-tx の取得/突合**（x402 v2 の `PAYMENT-RESPONSE`、または legacy `X-PAYMENT-RESPONSE` 相当の tx hash を観測しオンチェーン突合）。**実機確認は x402 を本番導入済みの実在 Solana 売り手で行う**（例: Nansen＝USDC on Solana・facilitator は PayAI・gasless、テスト用に無料 settlement 枠あり）。facilitator（CDP/PayAI 等）は売り手側の都合で、買い手は固定しない。目標は**settlement_tx を観測できる Solana x402 売り手で順次対応を広げること**（Pay.sh 含む）。
- **S3 — Kamino mainnet probe**（M2 gate）、**S5 — sponsor feePayer 提出**。

フェーズ: 0 基盤/gate → 1 署名コア → 2 ポリシー/委譲 → 3 x402 決済（**M1 デモ**）→ 4 利回り（**M2 デモ**）→ 5 監査/コンプラ → 6 エンプラ統制（**M3 デモ**）→ 7 SDK/Webhook/ハードニング（GA）。データモデル（`09`）と API（`10`）は全フェーズの土台として並走する。

## 開発ワークフロー（実装時の進め方・ユーザー指定）

実装を進めるときは**テストファースト（TDD）のループ**を回す。各機能・各 capability（§2.8 の adapter/decoder/policy 追加を含む）でこの順を守る:

1. **テスト内容を検討**（正常系・異常系・改ざんケースの担保範囲。decoder は golden＋mutation、`docs/03` §3.11.1）
2. **テストコードを実装**
3. **テストコードをレビュー**
4. レビュー内容を反映して**修正**
5. **コードを実装**
6. **実装内容をレビュー**
7. レビュー内容を反映して**修正**
8. **テストを実行**
9. **テスト結果に沿ってコードを修正**
→ グリーンになるまで（必要なら 1 に戻って）**繰り返す**。

- 安全境界（盲目署名拒否・default-deny・非カストディ不変条件・raw integer）は**必ずテストで実証してからマージ**。
- mainnet gate（`docs/11` §11.3 の S1/S3/S4 等）はテストが揃うまで本番自律署名に接続しない。

## リポジトリ構成

- `docs/01`–`docs/11` — **実装仕様の正本。** 構築時の読む順: `11`（計画）→ `09`（データモデル）+ `10`（API）→ `03`/`04`/`05`（M1 の署名/ポリシー/決済）→ `07`（監査/コンプラ。並走）→ `06`/`08`（M2/M3）。日本語。
- `docs/subly/` — **アーカイブ / Pivot 前の参考資料。実装には使わない。** 唯一の例外は `docs/06` が明示的に参照する Kamino 実測メモのみで、その場合も `01`–`11` の方針が常に優先する。
- `.superstack/idea-context.md`, `.superstack/build-context.md` — プロダクト/検証/競合の背景と設計レビュー結果。「なぜ」の理解に有用だが「何を作るか」の正本ではない。
- `.agents/skills/`, `skills-lock.json` — pin された Solana スキル群（Jupiter, Kamino, Pyth, Orca, Raydium, Sanctum, solana-dev, agentic-wallet など）。実装時の参考に使える。
